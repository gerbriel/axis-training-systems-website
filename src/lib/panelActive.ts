import { createContext, useContext } from 'react'

/**
 * Whether the panel a hook runs inside is the one on screen.
 *
 * Dashboard panels are PARKED rather than unmounted when the person moves to
 * another tab (see components/dashboard/KeepAlive.tsx), so a half-written meet
 * listing or an open product editor is still there when they come back. A
 * parked panel keeps its state but must stop reacting to the URL: `?view=` and
 * the hash belong to whichever panel is showing, and a hidden hub that kept
 * correcting them would fight the visible one.
 *
 * Defaults to true, so a panel rendered outside any KeepAlive behaves exactly
 * as it always did.
 */
export const PanelActiveContext = createContext(true)

export function usePanelActive(): boolean {
  return useContext(PanelActiveContext)
}
