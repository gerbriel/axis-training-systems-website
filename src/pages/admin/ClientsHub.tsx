import { Keep } from '../../components/dashboard/KeepAlive'
import CRMPanel from './CRMPanel'
import FormsPanel from './FormsPanel'
import { HubTabs, HubEmpty, hubKeys, useHubView, type HubView } from '../../components/dashboard/HubTabs'

/**
 * Clients: the people (roster, applications, accounts) and the forms they fill
 * in. Forms was its own rail entry; it is here because a form is how a client
 * arrives and a response is something about a client.
 */
type View = 'roster' | 'forms'

const VIEWS: readonly HubView<View>[] = [
  { key: 'roster', label: 'Roster', keys: ['manage_leads'] },
  { key: 'forms',  label: 'Forms',  keys: ['manage_forms', 'view_form_submissions'] },
]
const VIEW_KEYS: readonly View[] = VIEWS.map(v => v.key)

export const CLIENTS_KEYS = hubKeys(VIEWS)

export default function ClientsHub({ isDemo = false }: { isDemo?: boolean }) {
  const { view, setView, available, open, settled } = useHubView(VIEWS, VIEW_KEYS, 'roster', isDemo)

  return (
    <div>
      <HubTabs label="Client sections" views={available} active={view} onSelect={setView} />
      <Keep active={open('roster')}><CRMPanel isDemo={isDemo} /></Keep>
      <Keep active={open('forms')}><FormsPanel isDemo={isDemo} /></Keep>
      {available.length === 0 && (
        <HubEmpty settled={settled}>You do not have access to the client roster or the forms.</HubEmpty>
      )}
    </div>
  )
}
