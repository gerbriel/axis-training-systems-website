/**
 * Drop-ship products: listed in the Axis shop, bought and shipped elsewhere
 * (migration 051).
 *
 * A product with an `external_url` is SIGNAGE. The buyer clicks out to the
 * vendor's own store and pays there; Axis never takes money for it. Three
 * places enforce that, and this module is the shared rulebook for the two that
 * run in the browser:
 *
 *   • the shop renders a "Buy on <store>" link in place of add-to-cart, and
 *     `sellableCart` drops any external line before it can reach checkout;
 *   • the catalog editor validates the link with `externalUrlError`, which
 *     mirrors the CHECK constraint in 051 so the form refuses what the database
 *     would refuse, with a sentence instead of a 23514;
 *   • store-checkout (server side, the one that actually matters) refuses any
 *     cart line whose product has an external_url, whatever the browser sent.
 *
 * Pure on purpose: no Supabase import, so node --test can load it directly.
 */

/** Longest link we store. Matches the 051 CHECK. */
export const EXTERNAL_URL_MAX = 500

/** Longest store name on a button ("Buy on <label>"). Matches the 051 CHECK. */
export const EXTERNAL_LABEL_MAX = 40

/**
 * The shape the 051 CHECK accepts: https, a dotted host made of plain hostname
 * characters (so no `user:pass@` and no IDN tricks), an optional port, then an
 * optional path/query/fragment with no whitespace. Kept identical to the SQL so
 * the form and the database can never disagree.
 */
const EXTERNAL_URL_RE = /^https:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(:[0-9]{1,5})?([/?#][^\s\\]*)?$/

/** A sentence for the form, or null when the link is fine. Empty is "no link". */
export function externalUrlError(input: string): string | null {
  const url = input.trim()
  if (!url) return 'Add the link to the product on the other store.'
  if (url.length > EXTERNAL_URL_MAX) return `That link is too long. Keep it under ${EXTERNAL_URL_MAX} characters.`
  if (!/^https:\/\//i.test(url)) return 'The store link must start with https://'
  if (!EXTERNAL_URL_RE.test(url)) return 'That does not look like a full store link. Paste it straight from the address bar.'
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return 'The store link must start with https://'
    }
  } catch {
    return 'That does not look like a full store link. Paste it straight from the address bar.'
  }
  return null
}

/** A sentence for the form, or null when the store name is fine. */
export function externalLabelError(input: string): string | null {
  const label = input.trim()
  if (!label) return 'Add the store name shown on the button, for example the vendor name.'
  if (label.length > EXTERNAL_LABEL_MAX) return `Keep the store name to ${EXTERNAL_LABEL_MAX} characters or fewer.`
  return null
}

/**
 * A drop-ship card prints the vendor's price, so it has to have one. A sentence
 * for the form, or null when the price is fine. The shop is the backstop for
 * rows saved before this check existed: it hides the price line at 0 rather
 * than printing "$0.00".
 */
export function externalPriceError(priceCents: number): string | null {
  if (!Number.isFinite(priceCents) || priceCents <= 0) return 'Add the price the other store charges, so the card does not say $0.00.'
  return null
}

/**
 * Is this product bought somewhere else? ANY non-empty external_url counts, even
 * one that fails validation: a product someone meant to send elsewhere must
 * never fall back into the Axis cart because its link was malformed.
 */
export function isExternalProduct(p: { externalUrl?: string | null }): boolean {
  return typeof p.externalUrl === 'string' && p.externalUrl.trim().length > 0
}

/**
 * The href to render, or null when the stored link is not one we will put in
 * an <a>. The database CHECK means this is null only for hand-edited rows, but
 * the link is a foreign URL in a public page, so it is checked again here.
 */
export function externalHref(p: { externalUrl?: string | null }): string | null {
  if (!isExternalProduct(p)) return null
  const url = (p.externalUrl as string).trim()
  return externalUrlError(url) === null ? url : null
}

/** The store name for the button and the "Sold by" note, with a plain fallback. */
export function externalStoreName(p: { externalLabel?: string | null }): string {
  const label = (p.externalLabel ?? '').trim()
  return label ? label.slice(0, EXTERNAL_LABEL_MAX) : 'the partner store'
}

/**
 * The cart, minus anything that cannot be bought through Axis: lines for an
 * external product, and lines whose variant is no longer in the catalog. The
 * server refuses both anyway; dropping them here keeps the cart honest.
 */
export function sellableCart<L extends { variantId: string }>(
  cart: L[],
  products: { externalUrl?: string | null; variants: { id: string }[] }[],
): L[] {
  const sellable = new Set<string>()
  for (const p of products) {
    if (isExternalProduct(p)) continue
    for (const v of p.variants) sellable.add(v.id)
  }
  return cart.filter((l) => sellable.has(l.variantId))
}
