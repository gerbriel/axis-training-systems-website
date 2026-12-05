import { Keep } from '../../components/dashboard/KeepAlive'
import CRMPanel from './CRMPanel'
import FormsPanel from './FormsPanel'
import { HubTabs, HubEmpty, hubKeys, useHubView, type HubView } from '../../components/dashboard/HubTabs'

/**
 * Clients: the people (contacts, roster, accounts) and the forms they fill
 * in. Forms was its own rail entry; it is here because a form is how a client
 * arrives and a response is something about a client.
 *
 * ONE ROW. Contacts and Roster are two halves of the CRM panel, which used to
 * draw its own tab strip under this one; the hub owns the choice now and
 * passes it down, so the screen has a single row of tabs.
 */
type View = 'contacts' | 'roster' | 'forms'

const VIEWS: readonly HubView<View>[] = [
  { key: 'contacts', label: 'Contacts', keys: ['manage_leads'] },
  { key: 'roster',   label: 'Roster',   keys: ['manage_leads'] },
  { key: 'forms',    label: 'Forms',    keys: ['manage_forms', 'view_form_submissions'] },
]
const VIEW_KEYS: readonly View[] = VIEWS.map(v => v.key)

export const CLIENTS_KEYS = hubKeys(VIEWS)

export default function ClientsHub({ isDemo = false }: { isDemo?: boolean }) {
  const { view, setView, available, open, settled } = useHubView(VIEWS, VIEW_KEYS, 'contacts', isDemo)

  return (
    <div>
      <HubTabs label="Client sections" views={available} active={view} onSelect={setView} />
      {/* One CRM instance for both halves: it loads the lead list once and
          parks whichever half is not showing. */}
      <Keep active={open('contacts') || open('roster')}>
        <CRMPanel isDemo={isDemo} sub={view === 'roster' ? 'roster' : 'contacts'} />
      </Keep>
      <Keep active={open('forms')}><FormsPanel isDemo={isDemo} /></Keep>
      {available.length === 0 && (
        <HubEmpty settled={settled}>You do not have access to the client list or the forms.</HubEmpty>
      )}
    </div>
  )
}
