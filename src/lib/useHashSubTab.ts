import { useCallback, useEffect, useRef, useState } from 'react'
import { usePanelActive } from './panelActive'

/**
 * Keeps a panel's sub-tab in the URL hash so a refresh or the Back button lands
 * where the studio left off, mirroring how the top-level tabs persist in
 * `?tab=` (see useUrlTab in ./dashboard).
 *
 * Every caller validates against its OWN list. Several panels use this hook and
 * they share one hash slot, so leaving Messages on #newsletter and opening
 * Insights hands Insights a hash it does not own. Falling back to that panel's
 * default is the whole point: an unrecognised hash is never an error, it is
 * just somebody else's bookmark.
 *
 * A PARKED panel (components/dashboard/KeepAlive.tsx) keeps its sub-tab in
 * memory and leaves the hash alone: it ignores hashchange and never writes.
 * When it comes back, a hash it recognises wins (somebody followed a link);
 * otherwise the sub-tab it was left on is written back, in place.
 *
 * Pass a module-level `valid` array. A fresh array literal on every render
 * would rebuild the hashchange listener on every render for no gain.
 */
export function useHashSubTab<T extends string>(
  valid: readonly T[],
  fallback: T,
): [T, (t: T, opts?: { replace?: boolean }) => void] {
  const read = useCallback((): T => {
    const h = window.location.hash.replace(/^#/, '')
    return (valid as readonly string[]).includes(h) ? (h as T) : fallback
  }, [valid, fallback])

  const [tab, setTab] = useState<T>(read)

  const active = usePanelActive()
  const activeRef = useRef(active)
  const tabRef = useRef(tab)
  useEffect(() => { activeRef.current = active }, [active])
  useEffect(() => { tabRef.current = tab }, [tab])

  useEffect(() => {
    const onHash = () => { if (activeRef.current) setTab(read()) }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [read])

  // `replace` is for corrections (the hash named a sub-tab this person may not
  // open): assigning location.hash pushes a history entry, and a pushed
  // correction leaves Back returning to the hash that gets corrected again.
  const write = useCallback((t: T, replace: boolean) => {
    try {
      if (replace) {
        const url = new URL(window.location.href)
        url.hash = t
        if (url.href !== window.location.href) window.history.replaceState({}, '', url)
      } else {
        window.location.hash = t
      }
    } catch { /* ignore */ }
  }, [])

  // Writing the hash fires hashchange, which re-reads and lands on the same
  // value. Setting state here too keeps the switch instant rather than waiting
  // a frame for the event.
  const select = useCallback((t: T, opts?: { replace?: boolean }) => {
    setTab(t)
    if (activeRef.current) write(t, opts?.replace === true)
  }, [write])

  const wasActive = useRef(active)
  useEffect(() => {
    const returned = active && !wasActive.current
    wasActive.current = active
    if (!returned) return
    const h = window.location.hash.replace(/^#/, '')
    if ((valid as readonly string[]).includes(h)) setTab(h as T)
    else if (tabRef.current !== fallback) write(tabRef.current, true)
  }, [active, valid, fallback, write])

  return [tab, select]
}
