#!/usr/bin/env node
/**
 * Turn a Shopify collection feed into SQL for the Axis catalog.
 *
 * Drop-ship vendors (LWKY for apparel) run Shopify stores, and every Shopify
 * store serves its catalog as JSON at
 *   https://<store>/collections/<handle>/products.json?limit=250
 * Save that file, run this script on it, and paste the SQL it prints into the
 * Supabase SQL editor, the same way the migrations are run. Nothing here talks
 * to a network or a database: it is a pure file-to-text converter.
 *
 *   node scripts/import-shopify-collection.mjs <products.json> \
 *     --store https://lwkybrand.com --label LWKY [--category apparel] > out.sql
 *
 * What each product becomes (051 drop-ship rules):
 *   • external_url   the vendor's product page, so the shop links out;
 *   • external_label the store name on the "Buy on <label>" button;
 *   • price_cents    the lowest variant price (the vendor sets the price; the
 *                    shop shows it as a guide and the vendor charges);
 *   • image_url      the product's first image;
 *   • description    body_html with the tags stripped, capped;
 *   • variants       one per size, stock 0: Axis holds no inventory for them.
 *
 * Re-runnable: products upsert on slug, variants upsert on (product, name).
 * Products that have left the vendor's collection are NOT touched; deactivate
 * those from the catalog panel.
 */

import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const file = args.find(a => !a.startsWith('--'))
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const store = (opt('store', '') || '').replace(/\/+$/, '')
const label = (opt('label', '') || '').trim()
const categorySlug = opt('category', 'apparel')
const descriptionMax = 400

if (!file || !store || !label) {
  console.error('usage: node scripts/import-shopify-collection.mjs <products.json> --store https://vendor.com --label "Vendor" [--category apparel]')
  process.exit(2)
}
if (!/^https:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(store)) {
  console.error('--store must be an https origin with no path, for example https://lwkybrand.com')
  process.exit(2)
}
if (label.length > 40) {
  console.error('--label must be 40 characters or fewer (051 CHECK)')
  process.exit(2)
}

const feed = JSON.parse(readFileSync(file, 'utf8'))
const products = Array.isArray(feed) ? feed : feed.products
if (!Array.isArray(products)) {
  console.error('That file is not a Shopify products feed (expected { "products": [...] })')
  process.exit(2)
}

/** SQL string literal. Standard quoting with E'' is avoided so a backslash is just a backslash. */
const lit = s => (s == null ? 'null' : `'${String(s).replace(/'/g, "''")}'`)

/** body_html to one plain paragraph, entities decoded, whitespace collapsed, capped at a sentence. */
function plainText(html) {
  if (!html) return null
  let t = String(html)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6])>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\s+/g, ' ')
    .trim()
  if (!t) return null
  if (t.length > descriptionMax) {
    const cut = t.slice(0, descriptionMax)
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.'))
    t = end > descriptionMax / 2 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '')
  }
  return t
}

const toCents = price => {
  const n = Number(price)
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0
}

/** Product slugs are site-wide unique; prefix with the vendor so two vendors' "classic-tee" never collide. */
const slugify = handle => `${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${handle}`.replace(/-+/g, '-').replace(/^-|-$/g, '')

const sizeOf = v => {
  const name = (v.title || '').trim()
  return name && name.toLowerCase() !== 'default title' ? name : 'Default'
}

const rows = []
const variantRows = []
for (const p of products) {
  if (!p.handle || !p.title) continue
  const url = `${store}/products/${p.handle}`
  if (url.length > 500) { console.error(`skipping ${p.handle}: URL over 500 characters`); continue }
  const variants = Array.isArray(p.variants) ? p.variants : []
  const price = variants.length ? Math.min(...variants.map(v => toCents(v.price))) : 0
  const image = p.images?.[0]?.src || p.image?.src || null
  rows.push({
    name: p.title.trim().slice(0, 120),
    slug: slugify(p.handle),
    description: plainText(p.body_html),
    price,
    sku: p.variants?.[0]?.sku ? `${label.toUpperCase()}-${p.handle}`.slice(0, 60) : null,
    image: image && /^https?:\/\//i.test(image) ? image : null,
    url,
  })
  const seen = new Set()
  for (const v of variants) {
    const size = sizeOf(v)
    if (seen.has(size)) continue
    seen.add(size)
    const cents = toCents(v.price)
    variantRows.push({ slug: slugify(p.handle), size, override: cents === price ? null : cents, sku: v.sku || null })
  }
}

if (!rows.length) {
  console.error('No products in the feed')
  process.exit(1)
}

const out = []
out.push(`-- Generated by scripts/import-shopify-collection.mjs on ${new Date().toISOString().slice(0, 10)}`)
out.push(`-- Source: ${store} collection feed (${rows.length} products). Drop-ship: every row links out, stock stays 0.`)
out.push(`-- Re-runnable. Paste into the Supabase SQL editor.`)
out.push('')
out.push(`insert into public.product_categories (name, slug, sort_order)`)
out.push(`values (${lit(categorySlug[0].toUpperCase() + categorySlug.slice(1))}, ${lit(categorySlug)}, 10)`)
out.push(`on conflict (slug) do nothing;`)
out.push('')
out.push(`insert into public.products (name, slug, description, category_id, price_cents, sku, image_url, external_url, external_label, is_active) values`)
out.push(rows.map(r =>
  `  (${lit(r.name)}, ${lit(r.slug)}, ${lit(r.description)}, (select id from public.product_categories where slug = ${lit(categorySlug)}), ${r.price}, ${lit(r.sku)}, ${lit(r.image)}, ${lit(r.url)}, ${lit(label)}, true)`,
).join(',\n'))
out.push(`on conflict (slug) do update set`)
out.push(`  name = excluded.name, description = excluded.description, category_id = excluded.category_id,`)
out.push(`  price_cents = excluded.price_cents, image_url = excluded.image_url,`)
out.push(`  external_url = excluded.external_url, external_label = excluded.external_label, is_active = true;`)
out.push('')
if (variantRows.length) {
  out.push(`insert into public.product_variants (product_id, name, sku, price_cents_override, stock_qty) values`)
  out.push(variantRows.map(v =>
    `  ((select id from public.products where slug = ${lit(v.slug)}), ${lit(v.size)}, ${lit(v.sku)}, ${v.override == null ? 'null' : v.override}, 0)`,
  ).join(',\n'))
  out.push(`on conflict (product_id, name) where name is not null do update set`)
  out.push(`  sku = excluded.sku, price_cents_override = excluded.price_cents_override;`)
  out.push('')
}
out.push(`-- Verify:`)
out.push(`--   select name, price_cents, external_url from public.products where external_label = ${lit(label)} order by name;`)

process.stdout.write(out.join('\n') + '\n')
