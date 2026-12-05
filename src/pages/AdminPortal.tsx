import { Keep } from '../components/dashboard/KeepAlive'
import { useEffect, useMemo, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import {
  useUrlTab, useMediaQuery, MOBILE_QUERY,
  DEMO_ENABLED, demoParamActive, setDemoParam, useDemoParamSync,
  fetchPendingCounts, ZERO_PENDING,
} from '../lib/dashboard'
import type { PendingCounts } from '../lib/dashboard'
import AdminLogin from './admin/AdminLogin'
import CalendarHub, { CALENDAR_KEYS } from './admin/CalendarHub'   // Calendar / Bookings / Availability
import ClientsHub, { CLIENTS_KEYS } from './admin/ClientsHub'      // Roster / Forms
import MessagesHub from './admin/MessagesHub'                       // Inbox / Newsletters
import ContentHub, { CONTENT_KEYS } from './admin/ContentHub'      // Waiting on you / Blog / Meets / Testimonials / Resources
import StoreHub, { STORE_KEYS } from './admin/StoreHub'            // Catalog / Sales
import InsightsPanel from './admin/InsightsPanel'                   // Reports / Analytics / Custom / Marketing / Announcements
import SettingsPanel, { SETTINGS_KEYS } from './admin/SettingsPanel'
import { useRequirePortalAccess } from '../lib/useGuard'
import { usePermissions } from '../lib/usePermissions'
import { useAuth } from '../context/AuthContext'
import { useUnreadCount } from '../lib/useUnreadCount'

/**
 * The master portal: seven rail entries, each a hub.
 *
 * It used to be sixteen entries in five labelled groups, plus ten Settings
 * sub-tabs. The groups are gone because seven entries do not need them, and
 * the screens that were separate entries now sit as sub-tabs inside the entry
 * they belong to (see components/dashboard/HubTabs.tsx for the pattern and
 * the reasoning about `?view=`). Old `?tab=` bookmarks still open the right
 * screen: `migrateLegacyUrl` below rewrites them once, on load.
 */
type Tab = 'calendar' | 'clients' | 'messages' | 'content' | 'store' | 'insights' | 'settings'

const TABS: readonly Tab[] = ['calendar', 'clients', 'messages', 'content', 'store', 'insights', 'settings']

const TITLES: Record<Tab, string> = {
  calendar: 'Calendar',
  clients:  'Clients',
  messages: 'Messages',
  content:  'Content',
  store:    'Store',
  insights: 'Insights',
  settings: 'Settings',
}

/**
 * What each entry needs. ANY of the listed keys is enough, and each hub
 * exports the union of its own screens' keys so this list cannot drift from
 * what the hub actually shows.
 *
 * Messages has NO key of its own: it is the staff inbox, and anybody who
 * cleared the portal guard at all belongs in it.
 *
 * THIS IS SIGNAGE. Every panel behind these reads through RLS; the list decides
 * which rail entries render, never what a request returns. A key that appears
 * here and is not yet adopted by a policy (016 says a permission is inert until
 * one is) hides an entry and grants nothing.
 */
const TAB_KEYS: Record<Tab, readonly string[]> = {
  calendar: CALENDAR_KEYS,
  clients:  CLIENTS_KEYS,
  messages: [],
  content:  CONTENT_KEYS,
  store:    STORE_KEYS,
  insights: ['view_analytics', 'view_marketing', 'send_marketing', 'manage_announcements'],
  settings: SETTINGS_KEYS,
}

/**
 * Every key that opens the front door. A coach holding none of these has no
 * entry to land on, so the portal is an empty shell and the guard sends them
 * home. Derived rather than listed so an entry added above cannot be
 * unreachable.
 */
const PORTAL_KEYS: readonly string[] = [...new Set(Object.values(TAB_KEYS).flat())]

/**
 * Where the old sixteen tabs went. A bookmark, a link in an email, or a
 * browser's autocomplete may still carry any of them. Each is rewritten with
 * replaceState before the tab hook first reads the URL, so Back does not land
 * on a tab that no longer exists.
 */
const LEGACY: Record<string, { tab: Tab; view?: string; hash?: string }> = {
  crm:          { tab: 'clients' },
  bookings:     { tab: 'calendar', view: 'bookings' },
  timeclock:    { tab: 'calendar' },
  forms:        { tab: 'clients',  view: 'forms' },
  approvals:    { tab: 'content',  view: 'approvals' },
  blog:         { tab: 'content',  view: 'blog' },
  meets:        { tab: 'content',  view: 'meets' },
  testimonials: { tab: 'content',  view: 'testimonials' },
  resources:    { tab: 'content',  view: 'resources' },
  catalog:      { tab: 'store',    view: 'catalog' },
  sales:        { tab: 'store',    view: 'sales' },
  invitations:  { tab: 'settings', view: 'invitations', hash: 'team' },
  // Older still: entries retired before today, which useUrlTab used to drop
  // back to Clients. Cheap to send to the right place instead.
  availability: { tab: 'calendar', view: 'availability' },
  users:        { tab: 'settings', view: 'users', hash: 'team' },
  marketing:    { tab: 'insights' },
  analytics:    { tab: 'insights' },
  newsletter:   { tab: 'messages', hash: 'newsletters' },
}

function migrateLegacyUrl(): void {
  const url = new URL(window.location.href)
  const t = url.searchParams.get('tab') ?? ''
  const hash = url.hash.replace(/^#/, '')

  let target = LEGACY[t]
  // Two Settings sub-tabs moved as well.
  if (!target && t === 'settings' && hash === 'availability') target = { tab: 'calendar', view: 'availability', hash: '' }
  if (!target && t === 'settings' && hash === 'users')        target = { tab: 'settings', view: 'users', hash: 'team' }
  if (!target) return

  url.searchParams.set('tab', target.tab)
  if (target.view) url.searchParams.set('view', target.view)
  else url.searchParams.delete('view')
  if (target.hash !== undefined) url.hash = target.hash
  window.history.replaceState({}, '', url)
}

function Nav({ tab, tabs, counts, unread, onSelect, onSignOut, signOutLabel }: {
  tab: Tab
  /** Already filtered to what this person may open. */
  tabs: Tab[]
  counts: PendingCounts
  unread: number
  onSelect: (t: Tab) => void
  onSignOut?: () => void
  signOutLabel?: string
}) {
  return (
    <>
      <div>
        {tabs.map(t => (
          <button
            key={t}
            className="dash-navitem"
            data-active={tab === t}
            aria-current={tab === t ? 'page' : undefined}
            onClick={() => onSelect(t)}
          >
            {TITLES[t]}
            {t === 'content' && counts.total > 0 && (
              <span className="dash-badge">{counts.total}</span>
            )}
            {t === 'messages' && unread > 0 && (
              <span className="dash-badge">{unread}</span>
            )}
          </button>
        ))}
      </div>
      {onSignOut && (
        <div style={{ marginTop: 'auto', paddingTop: '1rem', borderTop: '1px solid var(--surface)' }}>
          <button className="dash-navitem" onClick={onSignOut}>{signOutLabel}</button>
        </div>
      )}
    </>
  )
}

export default function AdminPortal() {
  // Before useUrlTab reads the URL, and only once per mount.
  useState(() => { migrateLegacyUrl(); return true })

  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  // Clients is the landing, as it was before the hubs: a bare /admin bookmark
  // keeps opening the roster.
  const [tab, setTab] = useUrlTab(TABS, 'clients')
  const [isDemo, setIsDemo] = useState(demoParamActive)
  const [counts, setCounts] = useState<PendingCounts>(ZERO_PENDING)
  const [sheetOpen, setSheetOpen] = useState(false)
  const isMobile = useMediaQuery(MOBILE_QUERY)
  const unread = useUnreadCount('admin-unread', isDemo)

  // One resolution of the effective set, shared by the entry guard and the rail,
  // so the portal makes a single `effective_permissions` round trip rather than
  // one per consumer.
  //
  // `can('*')` is usePermissions' admin short-circuit, mirroring 016. Demo is
  // ORed separately because a demo session on a CONFIGURED deployment has no
  // profile at all, so the hook answers with the empty set and every tab would
  // vanish from the demo.
  const permissions = usePermissions()
  const { can } = permissions
  const fullAccess = isDemo || can('*')

  // THE SET IS NOT MEANINGFUL UNTIL THE PROFILE IS. usePermissions answers with
  // the EMPTY set while `profile` is still in flight, and empty is a real
  // answer for a signed-out visitor, so the two are indistinguishable from
  // inside the hook. Without this an admin's first frame filters the rail down
  // to Messages and the fallback below rewrites their ?tab= before the true set
  // lands. AuthContext's `loading` is documented as "true until the first
  // profile fetch settles", and `permissions.settled` is the authoritative-set
  // flag.
  const { loading: authLoading } = useAuth()
  const settled = isDemo || (!authLoading && permissions.settled)

  // An entry is visible when the person could do something on it. The rail is
  // recomputed as the authoritative set lands: usePermissions paints the role
  // default first, so an entry can appear a beat late, which is the direction
  // that hook was written to fail in.
  const visible = useMemo<Tab[]>(
    () => TABS.filter(t => {
      if (fullAccess) return true
      const keys = TAB_KEYS[t]
      return keys.length === 0 || keys.some(k => can(k))
    }),
    [can, fullAccess]
  )

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setLoading(false)
    })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => subscription.unsubscribe()
  }, [])

  useDemoParamSync(setIsDemo)

  // A signed-in athlete reaching /admin is sent where they belong. RLS already
  // returns them nothing here; this is what turns that into a sentence rather
  // than a dozen empty panels. A coach is not turned away on sight: entry is
  // the union of the tab keys, so a coach granted one area gets that area.
  useRequirePortalAccess({ skip: isDemo, permissions, keys: PORTAL_KEYS })

  // useUrlTab defaults to Clients, which needs manage_leads. Somebody who was
  // let in on view_blog alone would land on an entry that is not in their
  // rail, so the first visible one takes over. Also covers a stale ?tab=
  // bookmark from before a permission was revoked. Replaced, not pushed: a
  // pushed correction is a Back button that returns to the bad URL.
  useEffect(() => {
    if (!settled) return
    if (visible.length > 0 && !visible.includes(tab)) setTab(visible[0], { replace: true })
  }, [settled, visible, tab, setTab])

  // Refetched on every tab change so approving/rejecting inside a panel is
  // reflected in the badge as soon as the owner navigates anywhere. Keyed on
  // the user id, not the session object: supabase mints a new session object
  // on every token refresh and each would refire both fetches.
  const userId = session?.user.id ?? null
  useEffect(() => {
    if (!userId && !isDemo) return
    let live = true
    fetchPendingCounts(isDemo).then(c => { if (live) setCounts(c) })
    return () => { live = false }
  }, [isDemo, userId, tab])

  // The sheet is a modal: page must not scroll under it, Escape closes it,
  // and Back (which changes the tab) should never leave it hanging open.
  useEffect(() => {
    if (!sheetOpen) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSheetOpen(false) }
    const onPop = () => setSheetOpen(false)
    window.addEventListener('keydown', onKey)
    window.addEventListener('popstate', onPop)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('popstate', onPop)
    }
  }, [sheetOpen])

  const enterDemo = DEMO_ENABLED ? () => { setDemoParam(true); setIsDemo(true) } : undefined

  const signOut = async () => {
    if (isDemo) { setDemoParam(false); setIsDemo(false); return }
    await supabase.auth.signOut()
    setSession(null)
  }

  const waiting = (
    <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--bg)' }}>
      <p style={{ color: 'var(--text-3)', fontSize: '.8rem', letterSpacing: '.15em', textTransform: 'uppercase' }}>Loading…</p>
    </div>
  )

  if (loading && !isDemo) return waiting

  if (!session && !isDemo) return <AdminLogin onDemo={enterDemo} />

  // The rail is drawn FROM the permission set, so painting the shell before the
  // set is known shows a person entries that are about to disappear and lands
  // them on one of them. One more beat on the screen they were already looking at.
  if (!settled) return waiting

  const signOutLabel = isDemo ? 'Exit Demo' : 'Sign Out'

  // Changing entry drops the previous one's `?view=` and `#hash` in the SAME
  // history entry as the new tab: Content's "blog" view and Messages'
  // "#newsletters" are that entry's business, and a fresh entry opens on its
  // own default. One push, so Back returns to exactly the screen that was left.
  const selectTab = (t: Tab) => {
    setTab(t, { strip: ['view'], clearHash: true })
    setSheetOpen(false)
  }

  return (
    <div className="dash-shell">
      <header className="dash-topbar">
        {isMobile && (
          <button className="dash-menu-btn" aria-label="Open navigation" onClick={() => setSheetOpen(true)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
          </button>
        )}
        <a href={(import.meta as any).env?.BASE_URL ?? '/'}>
          <img src={`${(import.meta as any).env?.BASE_URL ?? '/'}logo.svg`} alt="Axis" style={{ height: 22, filter: 'var(--logo-filter)', display: 'block' }} />
        </a>
        <span style={{ color: 'var(--text-3)', fontSize: '.65rem', fontWeight: 700, letterSpacing: '.25em', textTransform: 'uppercase' }}>Admin</span>

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '1.25rem' }}>
          {isDemo ? (
            <span style={{ color: 'var(--text)', fontWeight: 900, fontSize: '.7rem', letterSpacing: '.1em', textTransform: 'uppercase' }}>Demo Mode</span>
          ) : (
            <span className="dash-hide-mobile" style={{ color: 'var(--text-3)', fontSize: '.75rem' }}>{session?.user.email}</span>
          )}
          <button
            className="dash-hide-mobile"
            onClick={signOut}
            style={{ background: 'none', border: '1px solid var(--border)', color: 'var(--text-2)', fontSize: '.65rem', fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase', padding: '.35rem .875rem', borderRadius: '.25rem', cursor: 'pointer', fontFamily: 'inherit' }}
          >
            {signOutLabel}
          </button>
        </div>
      </header>

      {isMobile && sheetOpen && (
        <>
          <div className="dash-sheet-backdrop" onClick={() => setSheetOpen(false)} />
          <nav className="dash-sheet" aria-label="Admin navigation">
            <Nav tab={tab} tabs={visible} counts={counts} unread={unread} onSelect={selectTab} onSignOut={signOut} signOutLabel={signOutLabel} />
          </nav>
        </>
      )}

      <div className="dash-layout">
        {!isMobile && (
          <nav className="dash-sidebar" aria-label="Admin navigation">
            <Nav tab={tab} tabs={visible} counts={counts} unread={unread} onSelect={selectTab} />
          </nav>
        )}

        <main className="dash-main">
          <div className="dash-pagehead">
            <h1 style={{ color: 'var(--text)', fontWeight: 900, fontSize: '1.25rem', textTransform: 'uppercase', letterSpacing: '-.01em' }}>
              {TITLES[tab]}
            </h1>
          </div>

          {/* Parked, not unmounted, between visits (KeepAlive): an open
              editor or a half-written form survives a trip to another tab. */}
          <Keep active={tab === 'calendar'}><CalendarHub isDemo={isDemo} /></Keep>
          <Keep active={tab === 'clients'}><ClientsHub isDemo={isDemo} /></Keep>
          <Keep active={tab === 'messages'}><MessagesHub isDemo={isDemo} /></Keep>
          <Keep active={tab === 'content'}><ContentHub isDemo={isDemo} counts={counts} /></Keep>
          <Keep active={tab === 'store'}><StoreHub isDemo={isDemo} /></Keep>
          <Keep active={tab === 'insights'}><InsightsPanel isDemo={isDemo} /></Keep>
          <Keep active={tab === 'settings'}><SettingsPanel isDemo={isDemo} /></Keep>
        </main>
      </div>
    </div>
  )
}
