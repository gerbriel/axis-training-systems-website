import { Keep } from '../../components/dashboard/KeepAlive'
import CatalogPanel from './CatalogPanel'
import SalesPanel from './SalesPanel'
import { HubTabs, HubEmpty, hubKeys, useHubView, type HubView } from '../../components/dashboard/HubTabs'

/**
 * Store: what is for sale and what sold. Catalog hosts products, categories
 * and stock; Sales hosts the takings, orders, expenses and client billing.
 */
type View = 'catalog' | 'sales'

const VIEWS: readonly HubView<View>[] = [
  { key: 'catalog', label: 'Catalog', keys: ['view_store', 'manage_products', 'manage_categories', 'manage_inventory'] },
  { key: 'sales',   label: 'Sales',   keys: ['view_store', 'view_sales', 'manage_orders', 'manage_expenses', 'view_billing', 'manage_billing'] },
]
const VIEW_KEYS: readonly View[] = VIEWS.map(v => v.key)

export const STORE_KEYS = hubKeys(VIEWS)

export default function StoreHub({ isDemo = false }: { isDemo?: boolean }) {
  const { view, setView, available, open, settled } = useHubView(VIEWS, VIEW_KEYS, 'catalog', isDemo)

  return (
    <div>
      <HubTabs label="Store sections" views={available} active={view} onSelect={setView} />
      <Keep active={open('catalog')}><CatalogPanel isDemo={isDemo} /></Keep>
      <Keep active={open('sales')}><SalesPanel isDemo={isDemo} /></Keep>
      {available.length === 0 && (
        <HubEmpty settled={settled}>You do not have access to the catalog or sales.</HubEmpty>
      )}
    </div>
  )
}
