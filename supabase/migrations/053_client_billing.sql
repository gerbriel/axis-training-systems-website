-- ============================================================
-- Axis Training Systems, 053: what each client pays, and when it is due
-- ============================================================
--
-- AXIS RECORDS BILLING. IT DOES NOT CHARGE ANYONE. Coaching fees are collected
-- somewhere else today (Zen Planner, Venmo, cash at the front desk), and the
-- owner's decision is that this does not change: there is no card on file, no
-- processor, no webhook and no edge function anywhere in this file. What the
-- sales staff are missing is the LEDGER: who is on which plan, for how much,
-- how often, when the next payment is expected, and what has actually come in.
-- That lives in a spreadsheet and somebody's memory, and the spreadsheet does
-- not know that Friday has passed.
--
-- Two tables:
--
--   client_billing_plans   what a client has agreed to pay, and how often.
--                          A client can hold several over time (moved from
--                          monthly to quarterly, paused for a meet block,
--                          came back a year later). Rows are kept, never
--                          overwritten into a new plan: a plan change is a new
--                          row, and the old one is ended or cancelled.
--   client_payments        what they actually paid, on which day, by what
--                          route. Optionally against a plan.
--
-- THE DUE DATE IS ADVANCED BY THE SERVER, NOT THE SCREEN. Recording a payment
-- against a recurring plan moves that plan's `next_due_date` forward exactly
-- one billing cycle, inside the same statement that inserts the payment
-- (section 4). A screen that did "insert payment, then update plan" would be
-- two requests, and the second one failing (a dropped connection, a closed
-- tab) leaves a payment on record and a client still showing as overdue. A
-- trigger cannot half-happen.
--
-- MONTH ENDS. "Monthly from the 31st" is the case every naive date library
-- gets wrong: Jan 31 + 1 month = Feb 28, then + 1 month = Mar 28, and the
-- client has silently drifted three days earlier for the rest of their life.
-- Each plan therefore carries an `anchor_day` (the day of the month it bills
-- on), and month-based cycles land on min(anchor_day, days in that month):
-- Jan 31, Feb 28, Mar 31, Apr 30. The anchor is never typed by a person. It
-- is taken from the due date on insert, and re-taken only when somebody edits
-- the due date by hand to a day that the current anchor could not have
-- produced (section 3). `src/lib/billing.ts` implements the same arithmetic
-- for the screens and its tests pin both down.
--
-- DELETING A PAYMENT MOVES THE DATE BACK. The behaviour the owner was asked to
-- decide is "a payment recorded by mistake, then removed", and the rule here
-- is that removing a payment undoes exactly what recording it did:
--
--   * Each payment remembers the due date it settled (`advanced_from`) and the
--     one it moved the plan to (`advanced_to`).
--   * Deleting the most recent advance (plan still sits on `advanced_to`)
--     restores `advanced_from` exactly.
--   * Deleting an OLDER payment, or one whose plan was edited since, steps the
--     plan back one cycle from wherever it is now. One fewer payment means one
--     cycle less paid, whatever the date has been set to in between. With the
--     anchor above, one step forward and one step back are exact inverses.
--   * A one-time plan that a payment closed (status 'ended') reopens to
--     'active' when its last closing payment is removed.
--
-- So deleting never leaves a plan claiming a cycle is paid that no longer has
-- a payment behind it. Correcting a payment's amount, date, method, reference
-- or note is an ordinary edit and moves no date. Moving a payment to a
-- different client or plan is refused (section 4): that is a delete and a
-- re-record, which keeps both plans' dates honest.
--
-- PERMISSIONS. Two new keys, BOTH SENSITIVE:
--
--   view_billing     read every plan and payment, and the client directory
--                    the billing screen draws on.
--   manage_billing   create, edit, pause, cancel plans; record, correct and
--                    delete payments.
--
-- Sensitive because this is what clients pay, which is personal financial data
-- about people who are not staff, and 016's sensitive flag is precisely the
-- rule "only an admin can hand this to somebody". A head coach holding
-- `manage_permissions` can distribute the blog and the shop; they cannot
-- distribute the ledger. No role default is seeded for coaches: a coach sees
-- none of this until an admin grants it to that one person. Athletes never see
-- these tables at all, including their own rows: there is no client-read
-- policy, by design, so a note like "pays late, chase on Fridays" never reaches
-- the person it is about.
--
-- Money is integer cents, as in 026. Re-runnable.
-- ============================================================


-- ── 1. Permission catalogue ─────────────────────────────────────────────────
--
-- `do update`, the 016 section 10 idiom: a re-run restores the is_sensitive
-- flag if somebody edited it by hand, and that flag is a security control only
-- this statement asserts. After this file there are FIVE sensitive keys, not
-- the three 016 and 040 counted.

insert into public.permissions (key, label, description, is_sensitive) values
  ('view_billing', 'See client billing',
   'Every client''s plans, amounts, due dates and payment history. '
   'Read-only: it records no payment and changes no plan. Admin-only to grant, '
   'because it is what clients pay.', true),
  ('manage_billing', 'Manage client billing',
   'Add, edit, pause and cancel client plans, and record, correct and delete '
   'payments. Records only: Axis charges nobody. Admin-only to grant.', true)
on conflict (key) do update
  set label        = excluded.label,
      description  = excluded.description,
      is_sensitive = excluded.is_sensitive;

-- The admin column of the matrix, selected from the catalogue (016 section 11)
-- so it cannot fall behind. Never the answer: an admin short-circuits in
-- profile_has_permission. NO coach row is written, on purpose.
insert into public.role_permissions (role, permission)
select 'admin'::public.user_role, key from public.permissions
on conflict do nothing;


-- ── 2. Types and the cycle arithmetic ───────────────────────────────────────

do $$
begin
  if not exists (select 1 from pg_type where typname = 'billing_cycle'
                   and typnamespace = 'public'::regnamespace) then
    create type public.billing_cycle as enum
      ('weekly', 'biweekly', 'monthly', 'quarterly', 'yearly', 'one_time');
  end if;
  if not exists (select 1 from pg_type where typname = 'billing_plan_status'
                   and typnamespace = 'public'::regnamespace) then
    create type public.billing_plan_status as enum
      ('active', 'paused', 'cancelled', 'ended');
  end if;
end $$;

/**
 * Move a due date by `p_steps` cycles (negative steps move it back).
 *
 * Weekly and biweekly are plain day arithmetic. Month-based cycles go to the
 * first of the target month and then to min(anchor, days in that month), which
 * is what keeps a plan that bills on the 31st on the 31st. A one-time plan has
 * no next cycle, so it returns its input unchanged. Pure and immutable, so it
 * is safe in an index or a check, and it is mirrored line for line by
 * `advanceDate` in src/lib/billing.ts.
 */
create or replace function public.billing_shift_date(
  p_date   date,
  p_cycle  public.billing_cycle,
  p_anchor smallint,
  p_steps  int default 1
)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_months int;
  v_first  date;
  v_dim    int;
  v_anchor int := coalesce(p_anchor, extract(day from p_date)::int);
begin
  if p_date is null then return null; end if;

  if p_cycle = 'weekly'   then return p_date + 7  * p_steps; end if;
  if p_cycle = 'biweekly' then return p_date + 14 * p_steps; end if;
  if p_cycle = 'one_time' then return p_date; end if;

  v_months := p_steps * case p_cycle
                          when 'monthly'   then 1
                          when 'quarterly' then 3
                          when 'yearly'    then 12
                        end;
  v_first := (date_trunc('month', p_date) + make_interval(months => v_months))::date;
  v_dim   := extract(day from (v_first + interval '1 month - 1 day'))::int;
  return v_first + (least(v_anchor, v_dim) - 1);
end $$;

-- Callable by the screens' owners only through the triggers below; nothing in
-- the client calls it. Revoked from every client role per 017.
revoke all on function public.billing_shift_date(date, public.billing_cycle, smallint, int)
  from public, anon, authenticated;


-- ── 3. Plans ────────────────────────────────────────────────────────────────

create table if not exists public.client_billing_plans (
  id              uuid primary key default gen_random_uuid(),
  -- Cascade: a client whose account is erased takes their billing with them,
  -- which is the privacy answer. An ended client is `status = 'ended'`, not a
  -- deleted profile, so ordinary churn never reaches this.
  client_id       uuid not null references public.profiles (id) on delete cascade,
  -- Which coach the fee is for. Optional (a gym-only membership has none) and
  -- set null on delete: a coach leaving is not a client's plan vanishing.
  coach_id        uuid references public.profiles (id) on delete set null,
  plan_name       text not null check (length(btrim(plan_name)) between 1 and 120),
  amount_cents    int  not null check (amount_cents >= 0),
  billing_cycle   public.billing_cycle not null default 'monthly',
  start_date      date not null default current_date,
  -- Null only when nothing more is expected (a one-time plan that has been
  -- settled keeps its date; see section 4). The overdue and due-soon reads
  -- all key on this column.
  next_due_date   date,
  end_date        date,
  -- Maintained by the trigger below, never by a person. See the header.
  anchor_day      smallint check (anchor_day between 1 and 31),
  status          public.billing_plan_status not null default 'active',
  -- Where they pay: "Zen Planner", "Venmo @handle", "Cash". Free text because
  -- the owner listed three systems and there will be a fourth.
  payment_method  text check (payment_method is null or length(payment_method) <= 120),
  notes           text check (notes is null or length(notes) <= 2000),
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint client_billing_plans_end_after_start
    check (end_date is null or end_date >= start_date)
);

-- The per-client read (the detail view, the lifetime totals).
create index if not exists client_billing_plans_client_idx
  on public.client_billing_plans (client_id, start_date desc);
-- The overdue / due-soon read: active plans ordered by when they are due.
create index if not exists client_billing_plans_due_idx
  on public.client_billing_plans (next_due_date)
  where status = 'active' and next_due_date is not null;
create index if not exists client_billing_plans_coach_idx
  on public.client_billing_plans (coach_id) where coach_id is not null;

/**
 * Housekeeping on every write to a plan:
 *   * `updated_at`.
 *   * `created_by` is whoever is signed in, not whatever the request claimed.
 *   * The client must be an athlete account and the coach a staff account,
 *     checked here because it is a fact about another table.
 *   * `anchor_day` is taken from the due date on insert. On update it is kept
 *     unless the new due date is one the old anchor could not produce (a hand
 *     edit to a different day of the month), in which case the new day wins.
 *     A trigger advance always lands on-anchor, so it never moves the anchor.
 *
 * SECURITY DEFINER only so it can read `profiles` for the role check whatever
 * the caller's profile visibility is; it reads, it never writes another table.
 */
create or replace function public.client_billing_plans_prepare()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role public.user_role;
  v_dim  int;
  v_day  int;
begin
  new.updated_at := now();

  if tg_op = 'INSERT' then
    if auth.uid() is not null then new.created_by := auth.uid(); end if;
    if new.next_due_date is null and new.status = 'active' then
      new.next_due_date := new.start_date;
    end if;
    new.anchor_day := extract(day from coalesce(new.next_due_date, new.start_date))::smallint;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.anchor_day := coalesce(old.anchor_day,
                               extract(day from coalesce(new.next_due_date, new.start_date))::smallint);
    if new.next_due_date is not null
       and new.next_due_date is distinct from old.next_due_date then
      v_day := extract(day from new.next_due_date)::int;
      v_dim := extract(day from (date_trunc('month', new.next_due_date)
                                 + interval '1 month - 1 day'))::int;
      if v_day <> least(new.anchor_day::int, v_dim) then
        new.anchor_day := v_day::smallint;
      end if;
    end if;
  end if;

  if tg_op = 'INSERT' or new.client_id is distinct from old.client_id then
    select p.role into v_role from public.profiles p where p.id = new.client_id;
    if v_role is null then
      raise exception 'That client account does not exist.' using errcode = '22023';
    end if;
    if v_role <> 'athlete' then
      raise exception 'Billing plans are for client accounts. That person is staff.'
        using errcode = '22023';
    end if;
  end if;

  if new.coach_id is not null
     and (tg_op = 'INSERT' or new.coach_id is distinct from old.coach_id) then
    select p.role into v_role from public.profiles p where p.id = new.coach_id;
    if v_role is null or v_role not in ('coach', 'admin') then
      raise exception 'The coach on a plan must be a coach or admin account.'
        using errcode = '22023';
    end if;
  end if;

  return new;
end $$;

revoke all on function public.client_billing_plans_prepare() from public, anon, authenticated;

drop trigger if exists client_billing_plans_prepare_trg on public.client_billing_plans;
create trigger client_billing_plans_prepare_trg
  before insert or update on public.client_billing_plans
  for each row execute function public.client_billing_plans_prepare();


-- ── 4. Payments, and the due-date rule ──────────────────────────────────────

create table if not exists public.client_payments (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.profiles (id) on delete cascade,
  -- NO ACTION rather than RESTRICT or SET NULL. A plan with payments cannot be
  -- deleted on its own (cancel or end it instead, so the history keeps the
  -- plan it was paid against), but erasing a client cascades both tables in
  -- one statement and NO ACTION is checked at the end of that statement.
  plan_id        uuid references public.client_billing_plans (id),
  amount_cents   int  not null check (amount_cents > 0),
  paid_on        date not null default current_date,
  method         text check (method is null or length(method) <= 120),
  reference      text check (reference is null or length(reference) <= 200),
  note           text check (note is null or length(note) <= 2000),
  -- Written by the trigger only. What recording this payment did to its plan,
  -- so deleting it can undo exactly that.
  advanced_from  date,
  advanced_to    date,
  ended_plan     boolean not null default false,
  recorded_by    uuid references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now()
);

create index if not exists client_payments_client_idx
  on public.client_payments (client_id, paid_on desc);
create index if not exists client_payments_plan_idx
  on public.client_payments (plan_id, created_at desc) where plan_id is not null;
-- "Collected this month" and any date-range report.
create index if not exists client_payments_paid_on_idx
  on public.client_payments (paid_on desc);

/**
 * Recording a payment.
 *
 * The plan row is locked (`for update`) before it is read, so two staff
 * recording the same client's payment at the same moment advance the plan
 * twice, in order, rather than both reading the old date and writing the same
 * new one. Then:
 *
 *   * recurring plan with a due date: settle that date, move one cycle on.
 *   * one-time plan still open: mark it 'ended'. Its date stays as it was.
 *   * no plan, or a plan with nothing due: a payment and nothing else.
 *
 * The bookkeeping columns are overwritten from scratch, so a request cannot
 * claim a payment advanced something it did not.
 *
 * SECURITY INVOKER on purpose: the plan update below is made as the person
 * recording the payment and meets the same RLS a direct edit would. A holder
 * of manage_billing passes it; nobody else reaches this trigger at all, since
 * the payment insert itself needs manage_billing.
 */
create or replace function public.client_payments_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_plan public.client_billing_plans%rowtype;
begin
  -- Asked first, in words. RLS would refuse this insert anyway, but only after
  -- the plan lookup below had come back empty through the read policy of
  -- somebody who may see plans and not lock them, and "That plan does not
  -- exist" is the wrong sentence to show a person who is looking at it.
  if auth.uid() is not null
     and not (public.is_axis_admin() or public.has_permission('manage_billing')) then
    raise exception 'You can see billing but not record payments.' using errcode = '42501';
  end if;

  new.advanced_from := null;
  new.advanced_to   := null;
  new.ended_plan    := false;
  new.created_at    := now();
  if auth.uid() is not null then new.recorded_by := auth.uid(); end if;

  if new.plan_id is null then
    return new;
  end if;

  select * into v_plan from public.client_billing_plans
   where id = new.plan_id for update;

  if not found then
    raise exception 'That plan does not exist.' using errcode = '22023';
  end if;
  if new.client_id is null then
    new.client_id := v_plan.client_id;
  elsif new.client_id <> v_plan.client_id then
    raise exception 'That plan belongs to a different client.' using errcode = '22023';
  end if;

  if v_plan.billing_cycle = 'one_time' then
    if v_plan.status in ('active', 'paused') then
      update public.client_billing_plans set status = 'ended' where id = v_plan.id;
      new.ended_plan := true;
    end if;
  elsif v_plan.next_due_date is not null then
    new.advanced_from := v_plan.next_due_date;
    new.advanced_to   := public.billing_shift_date(
      v_plan.next_due_date, v_plan.billing_cycle, v_plan.anchor_day, 1);
    update public.client_billing_plans
       set next_due_date = new.advanced_to
     where id = v_plan.id;
  end if;

  return new;
end $$;

revoke all on function public.client_payments_before_insert() from public, anon, authenticated;

/**
 * Correcting a payment: amount, date, method, reference and note are free.
 * Who it belongs to, which plan it settled, what it did to that plan and who
 * recorded it are not, because changing any of those would make the plan's
 * due date wrong without anything noticing. A move is a delete (which steps
 * the old plan back) plus a new record (which steps the new one forward).
 */
create or replace function public.client_payments_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.client_id is distinct from old.client_id
     or new.plan_id is distinct from old.plan_id then
    raise exception 'A payment cannot be moved to another client or plan. Delete it and record it again.'
      using errcode = '22023';
  end if;
  new.advanced_from := old.advanced_from;
  new.advanced_to   := old.advanced_to;
  new.ended_plan    := old.ended_plan;
  new.recorded_by   := old.recorded_by;
  new.created_at    := old.created_at;
  return new;
end $$;

revoke all on function public.client_payments_before_update() from public, anon, authenticated;

/**
 * Removing a payment undoes what recording it did (the header has the why).
 * AFTER DELETE so the "is any other closing payment left" count for a one-time
 * plan no longer sees the row being removed. Invoker, for the same reason as
 * the insert trigger.
 */
create or replace function public.client_payments_after_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_plan public.client_billing_plans%rowtype;
begin
  if old.plan_id is null then return old; end if;

  select * into v_plan from public.client_billing_plans
   where id = old.plan_id for update;
  -- The plan is gone too (a client erased in the same statement). Nothing to fix.
  if not found then return old; end if;

  if old.ended_plan then
    if v_plan.status = 'ended'
       and not exists (select 1 from public.client_payments p
                        where p.plan_id = old.plan_id and p.ended_plan) then
      update public.client_billing_plans set status = 'active' where id = v_plan.id;
    end if;
  elsif old.advanced_from is not null then
    update public.client_billing_plans
       set next_due_date = case
             when v_plan.next_due_date is null
               or v_plan.next_due_date = old.advanced_to then old.advanced_from
             else public.billing_shift_date(
                    v_plan.next_due_date, v_plan.billing_cycle, v_plan.anchor_day, -1)
           end
     where id = v_plan.id;
  end if;

  return old;
end $$;

revoke all on function public.client_payments_after_delete() from public, anon, authenticated;

drop trigger if exists client_payments_before_insert_trg on public.client_payments;
create trigger client_payments_before_insert_trg
  before insert on public.client_payments
  for each row execute function public.client_payments_before_insert();

drop trigger if exists client_payments_before_update_trg on public.client_payments;
create trigger client_payments_before_update_trg
  before update on public.client_payments
  for each row execute function public.client_payments_before_update();

drop trigger if exists client_payments_after_delete_trg on public.client_payments;
create trigger client_payments_after_delete_trg
  after delete on public.client_payments
  for each row execute function public.client_payments_after_delete();

-- The triggers above call this as the invoking user, so `authenticated` needs
-- EXECUTE after all. It is immutable date arithmetic with no table access, so
-- the grant hands out nothing but a calculator.
grant execute on function public.billing_shift_date(date, public.billing_cycle, smallint, int)
  to authenticated, service_role;


-- ── 5. The client directory the billing screen draws on ─────────────────────
--
-- "staff read profiles" (011) admits a coach WITH a slug or an admin. A person
-- granted view_billing is staff, but not every staff account has a slug, and
-- the billing screen must not depend on that. So the directory is a definer
-- function behind the billing keys: every athlete account (clients), every
-- staff account (for the coach picker), and each athlete's assigned coaches
-- from 023. Name and email only. Phone, avatar and everything else stay where
-- they were.

create or replace function public.billing_directory()
returns table (
  id        uuid,
  role      public.user_role,
  status    public.profile_status,
  name      text,
  email     text,
  coach_ids uuid[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (public.is_axis_admin()
          or public.has_permission('view_billing')
          or public.has_permission('manage_billing')) then
    raise exception 'You do not have access to client billing.' using errcode = '42501';
  end if;

  return query
    select p.id, p.role, p.status,
           coalesce(nullif(btrim(p.display_name), ''),
                    nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''),
                    p.email) as name,
           p.email,
           coalesce((select array_agg(ac.coach_id order by ac.assigned_at)
                       from public.athlete_coaches ac
                      where ac.athlete_id = p.id), '{}'::uuid[]) as coach_ids
      from public.profiles p
     order by 4;
end $$;

revoke all     on function public.billing_directory() from public, anon;
grant  execute on function public.billing_directory() to authenticated, service_role;


-- ── 6. Grants and RLS ───────────────────────────────────────────────────────
--
-- Stated rather than assumed (the 015/025/026 idiom): Supabase hands anon and
-- authenticated everything on a new public table. anon gets nothing.
-- authenticated gets full DML, which RLS then narrows to the two keys.

revoke all on public.client_billing_plans from anon, authenticated;
revoke all on public.client_payments      from anon, authenticated;
grant select, insert, update, delete on public.client_billing_plans to authenticated;
grant select, insert, update, delete on public.client_payments      to authenticated;

alter table public.client_billing_plans enable row level security;
alter table public.client_payments      enable row level security;

-- READ: an admin, view_billing, or manage_billing (a person who may record a
-- payment has to be able to see the plan they are recording it against).
-- There is deliberately no client-reads-own policy; see the header.
drop policy if exists "billing_plans_read" on public.client_billing_plans;
create policy "billing_plans_read"
  on public.client_billing_plans for select to authenticated
  using (
    public.is_axis_admin()
    or public.has_permission('view_billing')
    or public.has_permission('manage_billing')
  );

drop policy if exists "billing_plans_write" on public.client_billing_plans;
create policy "billing_plans_write"
  on public.client_billing_plans for all to authenticated
  using      (public.is_axis_admin() or public.has_permission('manage_billing'))
  with check (public.is_axis_admin() or public.has_permission('manage_billing'));

drop policy if exists "billing_payments_read" on public.client_payments;
create policy "billing_payments_read"
  on public.client_payments for select to authenticated
  using (
    public.is_axis_admin()
    or public.has_permission('view_billing')
    or public.has_permission('manage_billing')
  );

drop policy if exists "billing_payments_write" on public.client_payments;
create policy "billing_payments_write"
  on public.client_payments for all to authenticated
  using      (public.is_axis_admin() or public.has_permission('manage_billing'))
  with check (public.is_axis_admin() or public.has_permission('manage_billing'));


-- ── 7. Verify ───────────────────────────────────────────────────────────────
--
--   -- Shape: five sensitive keys now, and no coach default for either new one.
--   select key from public.permissions where is_sensitive order by key;
--   select * from public.role_permissions
--    where permission in ('view_billing', 'manage_billing') and role <> 'admin';  -- 0 rows
--
--   -- Month ends hold their anchor.
--   select public.billing_shift_date('2026-01-31', 'monthly', 31::smallint, 1);   -- 2026-02-28
--   select public.billing_shift_date('2026-02-28', 'monthly', 31::smallint, 1);   -- 2026-03-31
--   select public.billing_shift_date('2026-03-31', 'monthly', 31::smallint, -1);  -- 2026-02-28
--
--   -- As an admin: a monthly plan due Jan 31, two payments, delete the first.
--   insert into public.client_billing_plans (client_id, plan_name, amount_cents,
--     billing_cycle, start_date) values ('<athlete>', 'Online coaching', 25000,
--     'monthly', '2026-01-31') returning id, next_due_date, anchor_day;  -- 2026-01-31, 31
--   insert into public.client_payments (plan_id, amount_cents) values ('<plan>', 25000);
--   insert into public.client_payments (plan_id, amount_cents) values ('<plan>', 25000);
--   select next_due_date from public.client_billing_plans where id = '<plan>';  -- 2026-03-31
--   delete from public.client_payments where id = '<first payment>';
--   select next_due_date from public.client_billing_plans where id = '<plan>';  -- 2026-02-28
--
--   -- As a coach with no grant, and as an athlete: zero rows from both tables,
--   -- an insert is refused by RLS, and billing_directory() raises 42501.
--   -- A coach trying to grant view_billing to a colleague is refused by 016's
--   -- staff_permissions_guard even when holding manage_permissions.
