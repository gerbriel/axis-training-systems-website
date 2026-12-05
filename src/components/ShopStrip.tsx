import { useEffect, useRef, useState } from 'react'
import { fetchStoreProducts, money, type StoreProduct } from '../lib/store'
import { externalHref, externalStoreName, isExternalProduct } from '../lib/externalProducts'
import { href } from '../utils/nav'

const ACCENT = '#272C84'

/**
 * A row of shop items for the foot of a public page. Reads the same active
 * products the shop sells, in the same order, and renders them as a snapping
 * horizontal strip: swipe on a phone, arrows on a desktop.
 *
 * Each card carries one action. A drop-ship item (051) links out to the
 * vendor's product page in a new tab, as it does in the shop; an Axis-stocked
 * item links to the shop, where sizes and the cart live. Nothing is sold from
 * this strip itself, so there is no cart state here.
 *
 * Renders nothing until the products are known and nothing at all when there
 * are none or the fetch fails: an empty "Shop" band on a coach's page would
 * say less than no band.
 */
export default function ShopStrip({
  eyebrow = 'Axis Apparel',
  heading = 'Wear the mark',
  lede = 'Official Axis Training Systems apparel.',
}: {
  eyebrow?: string
  heading?: string
  lede?: string
}) {
  const [products, setProducts] = useState<StoreProduct[] | null>(null)
  const track = useRef<HTMLDivElement>(null)
  const [canPrev, setCanPrev] = useState(false)
  const [canNext, setCanNext] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetchStoreProducts()
      .then(rows => { if (!cancelled) setProducts(rows) })
      .catch(() => { if (!cancelled) setProducts([]) })
    return () => { cancelled = true }
  }, [])

  // The arrows only show when there is somewhere to go.
  useEffect(() => {
    const el = track.current
    if (!el) return
    const update = () => {
      setCanPrev(el.scrollLeft > 4)
      setCanNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(el)
    return () => { el.removeEventListener('scroll', update); ro?.disconnect() }
  }, [products])

  if (!products || products.length === 0) return null

  const scrollBy = (dir: 1 | -1) => {
    const el = track.current
    if (!el) return
    const card = el.querySelector<HTMLElement>('[data-card]')
    const step = card ? card.offsetWidth + 16 : el.clientWidth * 0.8
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    el.scrollBy({ left: dir * step * (card ? Math.max(1, Math.floor(el.clientWidth / step)) : 1), behavior: reduce ? 'auto' : 'smooth' })
  }

  return (
    <section aria-labelledby="shop-strip-heading" style={{ padding: '4rem 0 4.5rem', borderTop: '1px solid var(--surface)', background: 'var(--bg)' }}>
      <div className="shop-strip-head">
        <div>
          <p style={{ color: 'var(--text-3)', fontSize: '.65rem', fontWeight: 900, letterSpacing: '.35em', textTransform: 'uppercase', marginBottom: '.5rem' }}>{eyebrow}</p>
          <h2 id="shop-strip-heading" style={{ color: 'var(--text)', fontWeight: 900, fontSize: 'clamp(1.5rem, 3vw, 2.25rem)', textTransform: 'uppercase', letterSpacing: '-.02em', lineHeight: 1 }}>{heading}</h2>
          <p style={{ color: 'var(--text-3)', fontSize: '.85rem', lineHeight: 1.6, marginTop: '.6rem' }}>{lede}</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <a
            href={href('/shop')}
            style={{ color: 'var(--text-2)', fontSize: '.7rem', fontWeight: 800, letterSpacing: '.15em', textTransform: 'uppercase', textDecoration: 'none', whiteSpace: 'nowrap' }}
          >
            Shop all →
          </a>
          <div className="shop-strip-arrows">
            <ArrowButton dir={-1} enabled={canPrev} onClick={() => scrollBy(-1)} />
            <ArrowButton dir={1} enabled={canNext} onClick={() => scrollBy(1)} />
          </div>
        </div>
      </div>

      <div ref={track} className="shop-strip" role="list" aria-label="Shop items">
        {products.map(p => <StripCard key={p.id} product={p} />)}
      </div>
    </section>
  )
}

function ArrowButton({ dir, enabled, onClick }: { dir: 1 | -1; enabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!enabled}
      aria-label={dir === 1 ? 'Next items' : 'Previous items'}
      style={{
        width: 36, height: 36, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        background: 'transparent', border: '1px solid var(--border)', color: enabled ? 'var(--text)' : 'var(--text-4)',
        cursor: enabled ? 'pointer' : 'default', fontFamily: 'inherit', transition: 'border-color .15s, color .15s',
      }}
      onMouseEnter={e => { if (enabled) e.currentTarget.style.borderColor = ACCENT }}
      onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border)' }}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {dir === 1 ? <polyline points="9 6 15 12 9 18" /> : <polyline points="15 6 9 12 15 18" />}
      </svg>
    </button>
  )
}

function StripCard({ product }: { product: StoreProduct }) {
  const external = isExternalProduct(product)
  const store = external ? externalStoreName(product) : null
  const target = external ? externalHref(product) : href('/shop')
  const label = external ? `Buy on ${store} ↗` : 'View in shop'
  const aria = external
    ? `Buy ${product.name} on ${store} (opens in a new tab)`
    : `View ${product.name} in the shop`

  return (
    <div role="listitem" data-card className="shop-strip-card" style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '.5rem', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '.75rem' }}>
      {/* Product shots are shown whole on white, never cropped: a tee with its
          sleeves cut off is a different product. */}
      <div style={{ aspectRatio: '1 / 1', borderRadius: '.3rem', background: '#fff', overflow: 'hidden', padding: '.5rem' }}>
        {product.imageUrl && (
          <img src={product.imageUrl} alt={product.name} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
        )}
      </div>
      <div style={{ flex: 1 }}>
        <h3 style={{ color: 'var(--text)', fontSize: '.9rem', fontWeight: 800, lineHeight: 1.25 }}>{product.name}</h3>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '.5rem', marginTop: '.25rem' }}>
          {product.priceCents > 0 && (
            <span style={{ color: 'var(--text)', fontSize: '.8rem', fontWeight: 700 }}>{money(product.priceCents)}</span>
          )}
          {store && <span style={{ color: 'var(--text-3)', fontSize: '.65rem', fontWeight: 600 }}>Sold by {store}</span>}
        </div>
      </div>
      {target && (
        <a
          href={target}
          target={external ? '_blank' : undefined}
          rel={external ? 'noopener noreferrer' : undefined}
          aria-label={aria}
          style={{
            display: 'block', textAlign: 'center', textDecoration: 'none',
            border: `1px solid ${ACCENT}`, color: ACCENT,
            fontSize: '.65rem', fontWeight: 800, letterSpacing: '.1em', textTransform: 'uppercase',
            padding: '.55rem', borderRadius: '.3rem', transition: 'background .15s, color .15s',
          }}
          onMouseEnter={e => { e.currentTarget.style.background = ACCENT; e.currentTarget.style.color = '#fff' }}
          onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = ACCENT }}
        >
          {label}
        </a>
      )}
    </div>
  )
}
