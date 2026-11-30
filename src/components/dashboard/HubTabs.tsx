import { useEffect, useMemo, type ReactNode } from 'react'
import { usePermissions } from '../../lib/usePermissions'
import { useUrlTab } from '../../lib/dashboard'

/**
 * A hub is one rail entry that hosts several screens behind a row of
 * sub-tabs: Calendar hosts the calendar, bookings and availability; Content
 * hosts the review queue, blog, meets, testimonials and resources; and so on.
 * The rail went from sixteen entries to seven this way (2026-11-29), and this
 * file is the one place the hub pattern lives so every hub reads the same.
 *
 * THE ACTIVE SCREEN LIVES IN `?view=`, NOT THE HASH. The hash is already taken:
 * most of the hosted panels keep their own sub-tab there (CRM, Forms,
 * Messages, Insights, Sales, Catalog, Settings), so a hub that also used it
 * would fight the panel it hosts for the same slot. A second query param keeps
 * both bookmarkable: `?tab=store&view=sales#orders` is Store, Sales, Orders.
 *
 * SIGNAGE, NOT SECURITY. A view renders when the person holds any of its keys;
 * the panel behind it still reads and writes through its own RLS. A view with
 * no keys is open to anyone who reached the hub at all. `adminOnly` is for the
 * one or two screens that have no permission key by design (issuing a staff
 * invitation is how an account becomes staff, so it stays with the admin).
 *
 * NOTHING IS DECIDED BEFORE THE SET IS SETTLED. usePermissions paints the role
 * default first and the authoritative set (per-person grants included) a beat
 * later. A `?view=` correction made on the first paint would erase a bookmark
 * that the real set makes valid, so until `settled` the hub shows nothing but
 * a quiet loading line and corrects nothing. Corrections use replaceState so
 * Back never returns to the URL that was just corrected.
 */
export interface HubView<T extends string> {
  key: T
  label: string
  /** ANY of these opens the view. Empty means anyone who reached the hub. */
  keys: readonly string[]
  adminOnly?: boolean
}

/** Every permission key that opens any view of a hub. The rail entry's gate. */
export function hubKeys<T extends string>(views: readonly HubView<T>[]): readonly string[] {
  return [...new Set(views.flatMap(v => v.keys))]
}

/**
 * Resolves which views this person may open and which one is active.
 *
 * `viewKeys` must be a module-level constant (useUrlTab reads it on every
 * popstate). `views` is the same list with its labels and keys.
 */
export function useHubView<T extends string>(
  views: readonly HubView<T>[],
  viewKeys: readonly T[],
  fallback: T,
  isDemo: boolean,
) {
  const permissions = usePermissions()
  const { can } = permissions
  const full = isDemo || can('*')
  const settled = isDemo || permissions.settled

  const available = useMemo(
    () => {
      if (!settled) return [] as HubView<T>[]
      return views.filter(v => {
        if (full) return true
        if (v.adminOnly) return false
        return v.keys.length === 0 || v.keys.some(k => can(k))
      })
    },
    [views, full, can, settled]
  )

  const [view, setView] = useUrlTab(viewKeys, fallback, 'view')

  // A ?view= is a bookmark, not a claim. Once the set is known, a view this
  // person does not hold gives way to the first one they do.
  useEffect(() => {
    if (!settled) return
    if (available.length > 0 && !available.some(v => v.key === view)) {
      setView(available[0].key, { replace: true })
    }
  }, [settled, available, view, setView])

  // `open` rather than a bare `view ===`: the effect above corrects the active
  // view one frame after the set narrows, and a panel that mounts and fetches
  // for that frame is a request that only comes back refused.
  const open = (k: T) => settled && view === k && available.some(v => v.key === k)

  return { view, setView, available, open, settled }
}

export function HubTabs<T extends string>({ views, active, onSelect, label, badges }: {
  /** Already filtered to what this person may open. */
  views: readonly HubView<T>[]
  active: T
  onSelect: (k: T) => void
  /** The nav's accessible name, e.g. "Calendar sections". */
  label: string
  /** Counts shown beside a tab, keyed by view. Zero and undefined show nothing. */
  badges?: Partial<Record<T, number>>
}) {
  // One screen needs no tabs. The hub reads as a plain page.
  if (views.length < 2) return null

  return (
    <nav className="dash-hubtabs" aria-label={label}>
      {views.map(v => {
        const n = badges?.[v.key] ?? 0
        return (
          <button
            key={v.key}
            className="dash-hubtab"
            data-active={active === v.key}
            aria-current={active === v.key ? 'page' : undefined}
            onClick={() => onSelect(v.key)}
          >
            {v.label}
            {n > 0 && <span className="dash-badge" style={{ marginLeft: '.5rem' }}>{n}</span>}
          </button>
        )
      })}
    </nav>
  )
}

/**
 * The hub's body when there is nothing to show: a loading line until the
 * permission set is known, then the "no access" sentence the hub supplies.
 * Hubs render this after their views, so it only ever appears alone.
 */
export function HubEmpty({ settled, children }: { settled: boolean; children: ReactNode }) {
  if (!settled) {
    return (
      <p style={{ padding: '2rem', color: 'var(--text-3)', fontSize: '.75rem', letterSpacing: '.15em', textTransform: 'uppercase' }}>
        Loading…
      </p>
    )
  }
  return (
    <div style={{ padding: '4rem 2rem', textAlign: 'center', color: 'var(--text-3)', fontSize: '.8rem', lineHeight: 1.7 }}>
      {children}
    </div>
  )
}
