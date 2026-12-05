import { Keep } from '../../components/dashboard/KeepAlive'
import ApprovalsPanel from './ApprovalsPanel'
import BlogWorkspace from './BlogWorkspace'
import MeetsPanel from './MeetsPanel'
import TestimonialsPanel from './TestimonialsPanel'
import ResourcesHub from './ResourcesHub'
import type { PendingCounts } from '../../lib/dashboard'
import { HubTabs, HubEmpty, hubKeys, useHubView, type HubView } from '../../components/dashboard/HubTabs'

/**
 * Content: everything that ends up on the public site. The review queue goes
 * first because it is the one with a number on it; the rest are in the order a
 * visitor meets them.
 */
type View = 'approvals' | 'blog' | 'meets' | 'testimonials' | 'resources'

const VIEWS: readonly HubView<View>[] = [
  // The queue is mostly pending_content, but it also surfaces testimonials
  // waiting on moderation, so a moderator-only holder gets it too.
  { key: 'approvals',    label: 'Waiting on you',    keys: ['view_blog', 'manage_blog', 'moderate_testimonials'] },
  { key: 'blog',         label: 'Blog',              keys: ['view_blog', 'manage_blog'] },
  { key: 'meets',        label: 'Meet listings',     keys: ['manage_content'] },
  { key: 'testimonials', label: 'Testimonials',      keys: ['moderate_testimonials'] },
  { key: 'resources',    label: 'Resources & tools', keys: ['manage_resource_library', 'manage_calculators'] },
]
const VIEW_KEYS: readonly View[] = VIEWS.map(v => v.key)

export const CONTENT_KEYS = hubKeys(VIEWS)

export default function ContentHub({ isDemo = false, counts }: { isDemo?: boolean; counts: PendingCounts }) {
  const { view, setView, available, open, settled } = useHubView(VIEWS, VIEW_KEYS, 'approvals', isDemo)

  return (
    <div>
      <HubTabs
        label="Content sections"
        views={available}
        active={view}
        onSelect={setView}
        badges={{ approvals: counts.total }}
      />
      <Keep active={open('approvals')}><ApprovalsPanel isDemo={isDemo} /></Keep>
      <Keep active={open('blog')}><BlogWorkspace isDemo={isDemo} /></Keep>
      <Keep active={open('meets')}><MeetsPanel isDemo={isDemo} /></Keep>
      <Keep active={open('testimonials')}><TestimonialsPanel isDemo={isDemo} /></Keep>
      <Keep active={open('resources')}><ResourcesHub isDemo={isDemo} /></Keep>
      {available.length === 0 && (
        <HubEmpty settled={settled}>You do not have access to any content area.</HubEmpty>
      )}
    </div>
  )
}
