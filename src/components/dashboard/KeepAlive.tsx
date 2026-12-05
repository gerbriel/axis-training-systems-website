import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { PanelActiveContext, usePanelActive } from '../../lib/panelActive'

/**
 * Keeps a panel mounted once it has been opened, hiding it instead of
 * unmounting it when another tab is active.
 *
 * Why: every tab switch used to unmount the panel, so an open editor, a
 * half-filled form, a filter, a scroll position, all vanished the moment the
 * person glanced at another tab. Now a panel is mounted the first time its tab
 * is opened and parked (`hidden`) thereafter, so whatever was in progress is
 * exactly where it was on return. Nothing is persisted across a reload; this
 * is working memory for one session.
 *
 *   {open('meets') && <MeetsPanel />}        before
 *   <Keep active={open('meets')}><MeetsPanel /></Keep>   now
 *
 * Nested Keeps compose: a parked hub parks every view inside it, whatever the
 * inner `active` says, because the context value is ANDed down the tree. The
 * URL hooks (useUrlTab, useHashSubTab) read that context and go quiet while
 * parked, which is what stops two hubs from fighting over `?view=`.
 *
 * `hidden` rather than a CSS class: it is the one display-none the UA
 * stylesheet, Tailwind's preflight and this app's own CSS all agree on, and it
 * takes the subtree out of the accessibility tree and the tab order with it.
 */
export function Keep({ active, children, style }: {
  active: boolean
  children: ReactNode
  /** For a panel that lives in a flex column and must keep filling it (the CRM). */
  style?: CSSProperties
}) {
  const parentActive = usePanelActive()
  const [visited, setVisited] = useState(active)

  useEffect(() => {
    if (active && !visited) setVisited(true)
  }, [active, visited])

  if (!visited && !active) return null

  return (
    <div hidden={!active} data-panel={active ? 'active' : 'parked'} style={active ? style : undefined}>
      <PanelActiveContext.Provider value={active && parentActive}>
        {children}
      </PanelActiveContext.Provider>
    </div>
  )
}
