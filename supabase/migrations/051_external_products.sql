-- ============================================================
-- Axis Training Systems, 051: drop-ship products sold on another site
-- ============================================================
--
-- The shop wants to list some items Axis does not stock or ship: a partner
-- drop-ship store sells them, packs them and takes the money. The decision made
-- with the owner is that the buyer CLICKS OUT. The Axis shop shows the item
-- (name, picture, description, price) with a "Buy on <store>" link, and the
-- sale happens entirely on the other site. Axis never charges for these.
--
-- So a product gains two columns:
--
--   * external_url  : where the item is really bought. null means an ordinary
--                      Axis product, which is every row that exists today, so
--                      nothing about the current catalog changes.
--   * external_label: the store name on the button. Required whenever there is
--                      a link, because "Buy on" with nothing after it is not a
--                      button anyone should click.
--
-- WHY THE CHECK IS STRICT. The link is a foreign URL rendered into a public
-- page as an <a href>, writable by anyone holding manage_products. 025 already
-- refuses a non-http(s) image_url for the same reason. This goes further:
-- https only (no mixed content, no `http:` downgrade), a plain dotted hostname
-- (so no `user:pass@host` lookalike and no `javascript:`), no whitespace, no
-- backslash, and a length cap. src/lib/externalProducts.ts carries the same
-- regex so the form refuses what this refuses, in words.
--
-- WHY THE MONEY PATH REFUSES THEM TWICE. The real guard is store-checkout, the
-- edge function that re-prices every cart line from the database: as of this
-- round it reads external_url and answers `external_product` rather than
-- charging. But order_items is the ledger revenue is reported from, so a second
-- refusal sits at the table itself (section 3): a line for an external product
-- cannot be inserted by anyone, the service role included. A bug in a future
-- edge function then fails loudly instead of recording a sale Axis never made.
--
-- WHAT IS NOT CHANGED. An external product keeps its variants, including the
-- implicit 'Default' line 025 gives every product, because 025 and 026 both
-- assume a product has one. Their stock_qty is simply meaningless; the
-- inventory screen labels such products "not stocked here" instead of showing
-- a zero that reads like "sold out". adjust_stock() is left alone: moving a
-- number nobody sells against is harmless, and a special case there would be
-- one more branch in the definer function that guards the ledger.
--
-- Re-runnable: columns are add-if-not-exists, constraints are dropped then
-- re-added under fixed names, the trigger function is create-or-replace.
-- ============================================================


-- ── 1. Columns ──────────────────────────────────────────────────────────────

alter table public.products add column if not exists external_url   text;
alter table public.products add column if not exists external_label text;

-- The regex is the one in src/lib/externalProducts.ts (EXTERNAL_URL_RE). The
-- doubled backslash is a literal backslash inside the bracket expression, so
-- `[^\s\\]` reads "not whitespace and not a backslash".
alter table public.products drop constraint if exists products_external_url_https;
alter table public.products add  constraint products_external_url_https check (
  external_url is null
  or (
    char_length(external_url) <= 500
    and external_url ~ '^https://[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(:[0-9]{1,5})?([/?#][^\s\\]*)?$'
  )
);

alter table public.products drop constraint if exists products_external_label_len;
alter table public.products add  constraint products_external_label_len check (
  external_label is null
  or char_length(btrim(external_label)) between 1 and 40
);

-- A link needs a name to put on the button. The reverse (a label with no link)
-- is allowed and harmless: it is what is left if someone clears the link to
-- bring an item back in house, and nothing reads the label without a link.
alter table public.products drop constraint if exists products_external_needs_label;
alter table public.products add  constraint products_external_needs_label check (
  external_url is null or external_label is not null
);


-- ── 2. Grants ───────────────────────────────────────────────────────────────
--
-- 025 gives anon a COLUMN list on products, not the table, so a new column is
-- invisible to the storefront until it is named here. The list is re-issued in
-- full (the 025 list plus the two new columns) so this file alone states what
-- anon can read. external_url and external_label are public by design: they
-- are rendered on the public shop.
--
-- authenticated holds table-level select/insert/update/delete from 025, which
-- covers new columns automatically, and RLS ("manage products") still decides
-- who may write a row. So staff with manage_products (or an admin) can set the
-- link, and nobody else can, without a new grant here. view_store readers
-- (040) see the columns through the same table-level select.

grant select (id, name, slug, description, category_id, price_cents, sku, image_url, is_active, created_at,
              external_url, external_label)
  on public.products to anon;


-- ── 3. order_items refuses an external product ──────────────────────────────
--
-- BEFORE INSERT, so the row never exists. A line is matched to its product by
-- product_id when present and by variant_id otherwise (026 keeps both, with no
-- foreign key, and either may be null). A line that matches no product at all
-- is left to the existing rules: 026 deliberately lets a receipt outlive a
-- deleted product.
--
-- Insert only. An order item is never re-pointed at another product after the
-- fact, and refusing UPDATEs would let a product that is switched to external
-- later lock its own past receipts against a legitimate correction.
--
-- Definer with an empty search_path (the 026 trigger idiom), revoked from every
-- role: a trigger function is fired, never called.

create or replace function public.order_items_refuse_external()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from public.products p
    where p.external_url is not null
      and (
        p.id = new.product_id
        or p.id = (select v.product_id from public.product_variants v where v.id = new.variant_id)
      )
  ) then
    raise exception 'external_product: this item is sold on another site and cannot be ordered through Axis'
      using errcode = 'P0001';
  end if;
  return new;
end $$;

revoke all on function public.order_items_refuse_external() from public, anon, authenticated;

drop trigger if exists order_items_refuse_external_trg on public.order_items;
create trigger order_items_refuse_external_trg
  before insert on public.order_items
  for each row execute function public.order_items_refuse_external();


-- ── Verify (run by hand after applying) ─────────────────────────────────────
--
--   -- anon sees the new columns on the storefront read:
--   set role anon;
--   select name, external_url, external_label from public.products where is_active;
--   reset role;
--
--   -- the CHECK refuses what the form refuses:
--   update public.products set external_url = 'http://example.com', external_label = 'X' where false;  -- fine (no rows)
--   insert into public.products (name, price_cents, external_url, external_label)
--     values ('t', 0, 'javascript:alert(1)', 'X');                                          -- 23514
--   insert into public.products (name, price_cents, external_url)
--     values ('t', 0, 'https://store.example.com/p/1');                                      -- 23514 (no label)
--
--   -- an order line for an external product is refused even as service role:
--   insert into public.order_items (order_id, product_id, name_snapshot, unit_price_cents, qty)
--     values ('<a pending order id>', '<an external product id>', 't', 100, 1);              -- P0001 external_product
