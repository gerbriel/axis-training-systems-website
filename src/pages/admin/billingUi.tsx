import type React from 'react'
import type { DueState } from '../../lib/billing'

/**
 * The small shared vocabulary of the billing screens: one accent, one label
 * style, one button pair, one status badge. Sizes are OrdersPanel's and
 * ExpensesPanel's (cell padding .9rem 1.25rem, .6rem column heads, .65rem
 * buttons, bordered badges, the #b47800 amber) so the Clients sub-tab reads as
 * part of the same panel.
 *
 * Type ramp, used and nothing else:
 *   .55rem  uppercase field labels
 *   .6rem   column heads and badges
 *   .65rem  buttons
 *   .7rem   secondary lines and table meta
 *   .82rem  body and table cells
 *   1.1rem  detail heading
 *   1.4rem  KPI values
 * Spacing steps: .25 / .5 / .75 / 1 / 1.5 / 2 rem.
 */

export const ACCENT = '#272C84'
export const DANGER = '#b42828'
const AMBER = '#b47800'
const MUTED = '#6b6b6b'

const labelText: React.CSSProperties = {
  display: 'block', color: 'var(--text-3)', fontSize: '.55rem', fontWeight: 700,
  letterSpacing: '.15em', textTransform: 'uppercase', marginBottom: '.25rem',
}

export const sectionTitle: React.CSSProperties = {
  color: 'var(--text-3)', fontSize: '.55rem', fontWeight: 800, letterSpacing: '.18em',
  textTransform: 'uppercase', margin: '0 0 .75rem',
}

export const primaryBtn = (busy = false): React.CSSProperties => ({
  background: ACCENT, border: 'none', color: '#fff', fontSize: '.65rem', fontWeight: 900,
  letterSpacing: '.12em', textTransform: 'uppercase', padding: '.6rem 1.25rem', borderRadius: '.25rem',
  cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.5 : 1, fontFamily: 'inherit', whiteSpace: 'nowrap',
})

export const ghostBtn: React.CSSProperties = {
  background: 'none', border: '1px solid var(--border)', color: 'var(--text-2)', fontSize: '.65rem',
  fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase', padding: '.6rem 1rem',
  borderRadius: '.25rem', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
}

export const linkBtn: React.CSSProperties = {
  background: 'none', border: 'none', color: ACCENT, fontSize: '.7rem', fontWeight: 700,
  cursor: 'pointer', fontFamily: 'inherit', padding: '.25rem .5rem',
}

/** OrdersPanel's filter chip: solid accent when selected, outlined otherwise. */
export const chip = (selected: boolean): React.CSSProperties => ({
  background: selected ? ACCENT : 'transparent',
  border: `1px solid ${selected ? ACCENT : 'var(--border)'}`,
  color: selected ? '#fff' : 'var(--text-3)',
  fontSize: '.6rem', fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase',
  padding: '.35rem .7rem', borderRadius: '.2rem', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
})

export const th: React.CSSProperties = {
  padding: '.9rem 1.25rem', textAlign: 'left', color: 'var(--text-3)', fontSize: '.6rem', fontWeight: 700,
  letterSpacing: '.15em', textTransform: 'uppercase', whiteSpace: 'nowrap',
}

export const td: React.CSSProperties = { padding: '.9rem 1.25rem', color: 'var(--text-2)', verticalAlign: 'top' }

export function Labeled({ label, style, children }: { label: string; style?: React.CSSProperties; children: React.ReactNode }) {
  return (
    <label style={{ display: 'block', ...style }}>
      <span style={labelText}>{label}</span>
      {children}
    </label>
  )
}

/** SalesPanel's Tile (not exported there), plus an optional sub line and danger tone. */
export function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'danger' }) {
  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '.35rem', padding: '1.1rem 1.25rem' }}>
      <div style={{ ...labelText, marginBottom: '.4rem' }}>{label}</div>
      <div style={{ color: tone === 'danger' ? DANGER : 'var(--text)', fontSize: '1.4rem', fontWeight: 900, letterSpacing: '-.01em', lineHeight: 1.1 }}>{value}</div>
      {sub && <div style={{ color: 'var(--text-3)', fontSize: '.7rem', marginTop: '.25rem' }}>{sub}</div>}
    </div>
  )
}

export function ErrorBox({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" style={{ padding: '.75rem 1rem', background: 'rgba(180,40,40,.08)', border: '1px solid rgba(180,40,40,.25)', borderRadius: '.25rem', color: 'var(--text)', fontSize: '.82rem' }}>
      {children}
    </div>
  )
}

export function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" style={{ padding: '.75rem 1rem', background: 'rgba(39,44,132,.08)', border: '1px solid rgba(39,44,132,.2)', borderRadius: '.25rem', color: 'var(--text)', fontSize: '.82rem' }}>
      {children}
    </div>
  )
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div style={{ padding: '4rem 2rem', textAlign: 'center', color: 'var(--text-3)', fontSize: '.82rem' }}>{children}</div>
}

const QUIET = { fg: MUTED, bg: 'rgba(120,120,120,.12)', bd: 'rgba(120,120,120,.35)' }

/** OrdersPanel's StatusBadge palette: tinted fill, matching border, strong text. */
const BADGE: Record<DueState, { label: string; fg: string; bg: string; bd: string }> = {
  overdue:   { label: 'Overdue',   fg: DANGER, bg: 'rgba(180,40,40,.12)',  bd: 'rgba(180,40,40,.35)' },
  due_soon:  { label: 'Due soon',  fg: AMBER,  bg: 'rgba(180,120,0,.12)',  bd: 'rgba(180,120,0,.35)' },
  current:   { label: 'Current',   fg: ACCENT, bg: 'rgba(39,44,132,.10)',  bd: 'rgba(39,44,132,.30)' },
  paused:    { label: 'Paused',    ...QUIET },
  cancelled: { label: 'Cancelled', ...QUIET },
  ended:     { label: 'Ended',     ...QUIET },
  none:      { label: 'No plan',   ...QUIET },
}

export function StatePill({ state }: { state: DueState }) {
  const b = BADGE[state]
  return (
    <span style={{ display: 'inline-block', background: b.bg, border: `1px solid ${b.bd}`, color: b.fg, fontSize: '.6rem', fontWeight: 800, letterSpacing: '.1em', textTransform: 'uppercase', padding: '.2rem .55rem', borderRadius: '.15rem', whiteSpace: 'nowrap' }}>
      {b.label}
    </span>
  )
}
