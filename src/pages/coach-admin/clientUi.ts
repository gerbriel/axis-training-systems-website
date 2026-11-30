import type { CSSProperties } from 'react'

/**
 * The one look shared by the client screens (ClientsPanel, AddClientForm,
 * ClientAccessControls, and the cards on the admin RosterBoard).
 *
 * Colours and the badge recipe are the ones RosterBoard and CRMPanel already
 * use: a hex colour, the same hex at alpha `18` for the fill, a 1px border in
 * the colour. Keeping them here means a badge on a roster card and a badge on
 * the Clients tab cannot drift apart.
 */

export const ACCENT = '#272C84'
export const DANGER = '#c8102e'
export const GREEN = '#22c55e'
export const AMBER = '#eab308'

export type BadgeTone = 'muted' | 'info' | 'warn' | 'ok'

export const BADGE_TONES: Record<BadgeTone, { color: string; bg: string; border: string }> = {
  muted: { color: 'var(--text-3)', bg: 'transparent', border: 'var(--border-mid)' },
  info:  { color: ACCENT, bg: `${ACCENT}18`, border: ACCENT },
  warn:  { color: AMBER, bg: `${AMBER}18`, border: AMBER },
  ok:    { color: GREEN, bg: `${GREEN}18`, border: GREEN },
}

export const badgeStyle = (tone: BadgeTone): CSSProperties => ({
  display: 'inline-block',
  background: BADGE_TONES[tone].bg, border: `1px solid ${BADGE_TONES[tone].border}`, color: BADGE_TONES[tone].color,
  fontSize: '.58rem', fontWeight: 900, letterSpacing: '.12em', textTransform: 'uppercase',
  padding: '.22rem .5rem', borderRadius: '.2rem', whiteSpace: 'nowrap',
})

/**
 * The button recipe. `filled` is the primary action in ACCENT; otherwise an
 * outlined secondary. `small` is the size that fits inside a roster card.
 */
export const clientButton = (filled: boolean, small = false): CSSProperties => ({
  background: filled ? ACCENT : 'transparent',
  border: filled ? 'none' : '1px solid var(--border)',
  color: filled ? '#fff' : 'var(--text-2)',
  fontSize: small ? '.58rem' : '.62rem', fontWeight: 900,
  letterSpacing: small ? '.1em' : '.12em', textTransform: 'uppercase',
  padding: small ? '.45rem .75rem' : '.7rem 1.1rem', minHeight: small ? '2.25rem' : '2.5rem',
  borderRadius: '.2rem', cursor: 'pointer', fontFamily: 'inherit',
})

/** Text for screen readers only. The app has no utility class for this, so it is inline. */
export const visuallyHidden: CSSProperties = {
  position: 'absolute', width: 1, height: 1, padding: 0, margin: -1,
  overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0,
}
