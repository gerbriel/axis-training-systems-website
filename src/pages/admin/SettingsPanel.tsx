import { Keep } from '../../components/dashboard/KeepAlive'
import { useEffect, useMemo } from 'react'
import { usePermissions } from '../../lib/usePermissions'
import { useHashSubTab } from '../../lib/useHashSubTab'
import AdminSettings from './AdminSettings'
import UserManagementPanel from './UserManagementPanel'
import InvitationsPanel from './InvitationsPanel'
import SchedulingPanel from './settings/SchedulingPanel'
import ServicesPanel from './settings/ServicesPanel'
import WaitlistRulesPanel from './settings/WaitlistRulesPanel'
import ClientNotificationsPanel from './settings/ClientNotificationsPanel'
import TeamPanel from './settings/TeamPanel'
import ImportExportPanel from './settings/ImportExportPanel'
import LegalPanel from './settings/LegalPanel'
import { HubTabs, HubEmpty, useHubView, type HubView } from '../../components/dashboard/HubTabs'

/**
 * Settings, in three short sections.
 *
 * Ten flat entries became eight in three groups (2026-11-29). Set Availability
 * moved to the Calendar hub, where the hours are felt. Users & permissions and
 * Invitations folded into Team & users: one entry for everything about who
 * works here, with its own row of sub-tabs. The section labels are the same
 * ones the rail used to carry, so a person who knew the old layout still finds
 * Scheduling under Scheduling.
 *
 * EACH ENTRY IS ITS OWN PERMISSION. 029 split business settings into separate
 * keys so an admin can delegate one area at a time, and this list is where
 * that split becomes visible: a coach granted `manage_legal` and nothing else
 * sees Legal and no neighbours. Signage only; every panel behind these reads
 * and writes through its own RLS.
 *
 * THE ACTIVE ENTRY LIVES IN THE URL HASH, the same slot Messages and Insights
 * use, so `?tab=settings#services` is a link somebody can be sent. Team & users
 * keeps its own sub-tab in `?view=`, like every hub.
 */

type SettingsTab =
  | 'general' | 'team' | 'legal'
  | 'scheduling' | 'services' | 'waitlist' | 'notifications'
  | 'import'

const SECTIONS: { label: string; tabs: { key: SettingsTab; label: string }[] }[] = [
  { label: 'Business', tabs: [
    { key: 'general', label: 'General' },
    { key: 'team',    label: 'Team & users' },
    { key: 'legal',   label: 'Legal' },
  ] },
  { label: 'Scheduling', tabs: [
    { key: 'scheduling',    label: 'Booking rules' },
    { key: 'services',      label: 'Services & pricing' },
    { key: 'waitlist',      label: 'Waitlist' },
    { key: 'notifications', label: 'Client notifications' },
  ] },
  { label: 'Data', tabs: [
    { key: 'import', label: 'Import & export' },
  ] },
]

const ALL_TABS = SECTIONS.flatMap(s => s.tabs)

/** Module-level so useHashSubTab does not rebuild its listener every render. */
const SUB_KEYS: readonly SettingsTab[] = ALL_TABS.map(t => t.key)

/**
 * Which key opens which entry. ANY of them is enough.
 *
 * `general` and `import` are `manage_site_settings`, which 016 flags sensitive
 * and admin-only to GRANT: between them they hold coach routing, the Resend key
 * and the content importer, the machinery the other rules are enforced with.
 *
 * `team` opens for `manage_staff` or `manage_permissions`, and ALSO for anyone
 * who holds any other settings key: the roster read inside it is the context
 * every other entry needs. That second rule is applied below, not here.
 */
const TAB_KEYS: Record<SettingsTab, readonly string[]> = {
  general:       ['manage_site_settings'],
  team:          ['manage_staff', 'manage_permissions'],
  legal:         ['manage_legal'],
  scheduling:    ['manage_scheduling'],
  services:      ['manage_services'],
  waitlist:      ['manage_waitlist'],
  notifications: ['manage_notifications'],
  import:        ['manage_site_settings'],
}

/** Every key that opens Settings at all. The rail entry's gate. */
export const SETTINGS_KEYS: readonly string[] = [...new Set(Object.values(TAB_KEYS).flat())]

// ── Team & users ─────────────────────────────────────────────────────────────

type TeamView = 'team' | 'users' | 'invitations'

const TEAM_VIEWS: readonly HubView<TeamView>[] = [
  { key: 'team',        label: 'Team',                keys: [] },
  { key: 'users',       label: 'Users & permissions', keys: ['manage_staff', 'manage_permissions'] },
  // Issuing a staff invitation is how an account becomes staff, so it stays
  // with the admin, where 012 put it. No key opens it.
  { key: 'invitations', label: 'Invitations',         keys: [], adminOnly: true },
]
const TEAM_VIEW_KEYS: readonly TeamView[] = TEAM_VIEWS.map(v => v.key)

function TeamHub({ isDemo }: { isDemo: boolean }) {
  const { view, setView, available, open, settled } = useHubView(TEAM_VIEWS, TEAM_VIEW_KEYS, 'team', isDemo)
  return (
    <div>
      <HubTabs label="Team sections" views={available} active={view} onSelect={setView} />
      <Keep active={open('team')}><TeamPanel isDemo={isDemo} /></Keep>
      <Keep active={open('users')}><UserManagementPanel isDemo={isDemo} /></Keep>
      <Keep active={open('invitations')}><InvitationsPanel isDemo={isDemo} /></Keep>
      {available.length === 0 && <HubEmpty settled={settled}>You do not have access to the team screens.</HubEmpty>}
    </div>
  )
}

// ── Settings ─────────────────────────────────────────────────────────────────

export default function SettingsPanel({ isDemo = false }: { isDemo?: boolean }) {
  const permissions = usePermissions()
  const { can } = permissions
  const fullAccess = isDemo || can('*')
  const settled = isDemo || permissions.settled

  const availableKeys = useMemo<Set<SettingsTab>>(() => {
    if (fullAccess) return new Set(SUB_KEYS)
    // Nothing is decided on the role-default first paint (see HubTabs.tsx).
    if (!settled) return new Set()
    const held = new Set(SUB_KEYS.filter(k => TAB_KEYS[k].some(p => can(p))))
    // The roster is the context for every other entry, so anybody who may open
    // one of them may look at the team. It never shows alone.
    if (held.size > 0) held.add('team')
    return held
  }, [can, fullAccess, settled])

  const sections = useMemo(
    () => SECTIONS
      .map(s => ({ label: s.label, tabs: s.tabs.filter(t => availableKeys.has(t.key)) }))
      .filter(s => s.tabs.length > 0),
    [availableKeys]
  )

  // The hook validates against the FULL key list on purpose: a hash is a
  // bookmark, and what this person may OPEN is decided separately. An
  // unrecognised hash (Messages left #newsletters in the slot, say) is not an
  // error, it just falls back to the default.
  const [tab, setTab] = useHashSubTab(SUB_KEYS, 'general')

  // 'general' needs manage_site_settings, so it is exactly the wrong default
  // for everybody this delegation was built for. First available entry wins.
  useEffect(() => {
    if (!settled) return
    const first = sections[0]?.tabs[0]?.key
    if (first && !availableKeys.has(tab)) setTab(first, { replace: true })
  }, [settled, sections, availableKeys, tab, setTab])

  const open = (k: SettingsTab) => tab === k && availableKeys.has(k)

  if (!settled && sections.length === 0) {
    return (
      <p style={{ padding: '2rem', color: 'var(--text-3)', fontSize: '.75rem', letterSpacing: '.15em', textTransform: 'uppercase' }}>
        Loading…
      </p>
    )
  }

  if (sections.length === 0) {
    return (
      <p style={{ color: 'var(--text-3)', fontSize: '.8rem', padding: '2rem' }}>
        You do not have access to any settings area.
      </p>
    )
  }

  return (
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="Settings sections">
        {sections.map(section => (
          <div key={section.label}>
            <p className="dash-group-label">{section.label}</p>
            {section.tabs.map(t => (
              <button
                key={t.key}
                className="settings-navitem"
                data-active={tab === t.key}
                aria-current={tab === t.key ? 'page' : undefined}
                onClick={() => setTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
        ))}
      </nav>

      {/* `open` rather than a bare `tab ===`: the effect above corrects the
          active entry one frame AFTER a permission set narrows, and a panel
          that mounts and fetches for that frame is a request that only ever
          comes back refused. */}
      <div style={{ minWidth: 0 }}>
        <Keep active={open('general')}><AdminSettings isDemo={isDemo} /></Keep>
        <Keep active={open('team')}><TeamHub isDemo={isDemo} /></Keep>
        <Keep active={open('legal')}><LegalPanel isDemo={isDemo} /></Keep>
        <Keep active={open('scheduling')}><SchedulingPanel isDemo={isDemo} /></Keep>
        <Keep active={open('services')}><ServicesPanel isDemo={isDemo} /></Keep>
        <Keep active={open('waitlist')}><WaitlistRulesPanel isDemo={isDemo} /></Keep>
        <Keep active={open('notifications')}><ClientNotificationsPanel isDemo={isDemo} /></Keep>
        <Keep active={open('import')}><ImportExportPanel isDemo={isDemo} /></Keep>
      </div>
    </div>
  )
}
