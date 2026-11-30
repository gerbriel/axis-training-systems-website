/**
 * Client billing: the arithmetic.
 *
 * Axis RECORDS what clients pay. It charges nobody (migration 053 has the
 * owner's decision and the why). Everything in this module is pure: no
 * Supabase, no clock it did not get handed, so `tests/billing.test.ts` can pin
 * every rule down under `node --test`. The data functions live in
 * `./billingApi.ts`.
 *
 * DATES ARE `YYYY-MM-DD` STRINGS, NEVER `Date` OBJECTS. A due date is a day on
 * a calendar, not an instant, and a `Date` built from "2026-03-01" is midnight
 * UTC, which is the evening of Feb 28 in Fresno. Every function here does
 * integer y/m/d arithmetic and hands back a string, so a time zone cannot move
 * a due date by a day.
 *
 * THE CYCLE MATH MIRRORS `public.billing_shift_date` IN 053 line for line.
 * The server is the one that actually advances a plan when a payment lands;
 * this copy exists so a screen can say "next due Mar 31" before it asks, and
 * so demo mode behaves the same as the real thing. Change one, change both.
 */

export type BillingCycle = 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly' | 'one_time'
export type PlanStatus = 'active' | 'paused' | 'cancelled' | 'ended'

export const BILLING_CYCLES: readonly BillingCycle[] =
  ['weekly', 'biweekly', 'monthly', 'quarterly', 'yearly', 'one_time']
export const PLAN_STATUSES: readonly PlanStatus[] = ['active', 'paused', 'cancelled', 'ended']

export const CYCLE_LABELS: Record<BillingCycle, string> = {
  weekly: 'Weekly', biweekly: 'Every 2 weeks', monthly: 'Monthly',
  quarterly: 'Quarterly', yearly: 'Yearly', one_time: 'One time',
}
/** "$250 / month". The short unit after an amount. */
export const CYCLE_UNITS: Record<BillingCycle, string> = {
  weekly: 'wk', biweekly: '2 wk', monthly: 'mo', quarterly: 'qtr', yearly: 'yr', one_time: 'once',
}
export const STATUS_LABELS: Record<PlanStatus, string> = {
  active: 'Active', paused: 'Paused', cancelled: 'Cancelled', ended: 'Ended',
}

export interface BillingPlan {
  id: string
  clientId: string
  coachId: string | null
  planName: string
  amountCents: number
  cycle: BillingCycle
  startDate: string
  nextDueDate: string | null
  endDate: string | null
  /** Day of the month a month-based plan bills on. Kept by the server. */
  anchorDay: number | null
  status: PlanStatus
  paymentMethod: string | null
  notes: string | null
  createdAt: string
  updatedAt: string
}

export interface BillingPayment {
  id: string
  clientId: string
  planId: string | null
  amountCents: number
  paidOn: string
  method: string | null
  reference: string | null
  note: string | null
  /** The due date this payment settled, and where it moved the plan. Server-written. */
  advancedFrom: string | null
  advancedTo: string | null
  endedPlan: boolean
  recordedBy: string | null
  createdAt: string
}

// ── Dates ────────────────────────────────────────────────────────────────────

interface Ymd { y: number; m: number; d: number }

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/

export function isIsoDate(s: string | null | undefined): s is string {
  if (!s) return false
  const m = ISO.exec(s)
  if (!m) return false
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo)
}

function parse(s: string): Ymd {
  if (!isIsoDate(s)) throw new Error(`Not a calendar date: ${s}`)
  const [y, m, d] = s.split('-').map(Number)
  return { y, m, d }
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')
function fmt({ y, m, d }: Ymd): string { return `${pad(y, 4)}-${pad(m)}-${pad(d)}` }

function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
}

/** `m` is 1-12. */
export function daysInMonth(y: number, m: number): number {
  return [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
}

/** Days since 1970-01-01 for a calendar date. Pure integer math, no time zone. */
function toDayNumber(s: string): number {
  const { y, m, d } = parse(s)
  // Howard Hinnant's days_from_civil.
  const yy = m <= 2 ? y - 1 : y
  const era = Math.floor(yy / 400)
  const yoe = yy - era * 400
  const mp = (m + 9) % 12
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  return era * 146097 + doe - 719468
}

function fromDayNumber(z0: number): string {
  const z = z0 + 719468
  const era = Math.floor(z / 146097)
  const doe = z - era * 146097
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1
  const m = mp < 10 ? mp + 3 : mp - 9
  return fmt({ y: (m <= 2 ? 1 : 0) + yoe + era * 400, m, d })
}

export function addDays(s: string, days: number): string {
  return fromDayNumber(toDayNumber(s) + days)
}

/** Whole days from `a` to `b`. Positive when `b` is later. */
export function daysBetween(a: string, b: string): number {
  return toDayNumber(b) - toDayNumber(a)
}

/** Today as a calendar date in the viewer's own time zone. */
export function todayLocal(now: Date = new Date()): string {
  return fmt({ y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() })
}

const MONTHS_PER: Partial<Record<BillingCycle, number>> = { monthly: 1, quarterly: 3, yearly: 12 }

/**
 * Move a due date by `steps` cycles (negative moves it back).
 *
 * Month-based cycles land on min(anchor, days in the target month), so a plan
 * that bills on the 31st goes Jan 31, Feb 28, Mar 31 rather than drifting to
 * the 28th forever. `anchorDay` defaults to the date's own day. One-time plans
 * have no next cycle and return their input.
 */
export function advanceDate(date: string, cycle: BillingCycle, steps = 1, anchorDay?: number | null): string {
  if (cycle === 'weekly') return addDays(date, 7 * steps)
  if (cycle === 'biweekly') return addDays(date, 14 * steps)
  if (cycle === 'one_time') { parse(date); return date }

  const { y, m, d } = parse(date)
  const anchor = anchorDay ?? d
  const total = (y * 12 + (m - 1)) + steps * (MONTHS_PER[cycle] as number)
  const ty = Math.floor(total / 12)
  const tm = total - ty * 12 + 1
  return fmt({ y: ty, m: tm, d: Math.min(anchor, daysInMonth(ty, tm)) })
}

// ── Money ────────────────────────────────────────────────────────────────────

/** "$1,234.50", or "$1,234" when there are no cents. */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(Math.round(cents))
  const dollars = Math.floor(abs / 100).toLocaleString('en-US')
  const rem = abs % 100
  return `${sign}$${dollars}${rem ? '.' + pad(rem) : ''}`
}

/**
 * Parse "42", "42.5", ".50", "$1,250.00" into integer cents. Null on anything
 * else. A comma is accepted only as a thousands separator in its proper place,
 * so "1,2" is a typo, not $12.
 */
export function dollarsToCents(input: string): number | null {
  let cleaned = input.replace(/[$\s]/g, '')
  if (cleaned.includes(',')) {
    if (!/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(cleaned)) return null
    cleaned = cleaned.replace(/,/g, '')
  }
  if (!/^(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(cleaned)) return null
  const [whole, frac = ''] = cleaned.split('.')
  return Number(whole || '0') * 100 + Number((frac + '00').slice(0, 2))
}

export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2)
}

/**
 * What one cycle of this plan is worth per month, exactly (not rounded).
 * Weekly is x52/12, biweekly x26/12, quarterly /3, yearly /12. A one-time
 * plan is not recurring revenue and counts zero.
 */
export function monthlyValueExact(amountCents: number, cycle: BillingCycle): number {
  switch (cycle) {
    case 'weekly':    return amountCents * 52 / 12
    case 'biweekly':  return amountCents * 26 / 12
    case 'monthly':   return amountCents
    case 'quarterly': return amountCents / 3
    case 'yearly':    return amountCents / 12
    case 'one_time':  return 0
  }
}

/** Is this plan bringing money in right now? Active and not past its end date. */
export function isRecurringLive(plan: BillingPlan, today: string): boolean {
  if (plan.status !== 'active' || plan.cycle === 'one_time') return false
  return !plan.endDate || plan.endDate >= today
}

/**
 * Monthly recurring revenue in cents: active recurring plans normalised to a
 * month, summed exactly, rounded once at the end so three weekly plans do not
 * each lose half a cent.
 */
export function monthlyRecurringCents(plans: readonly BillingPlan[], today: string): number {
  let total = 0
  for (const p of plans) if (isRecurringLive(p, today)) total += monthlyValueExact(p.amountCents, p.cycle)
  return Math.round(total)
}

// ── Due, overdue, due soon ───────────────────────────────────────────────────

/** A plan that still expects a payment on its next due date. */
function expectsPayment(plan: BillingPlan): plan is BillingPlan & { nextDueDate: string } {
  if (plan.status !== 'active' || !plan.nextDueDate) return false
  // Paid through the end: the next date is past the plan's last day.
  if (plan.endDate && plan.nextDueDate > plan.endDate) return false
  return true
}

/** Due before today and not paid. Due TODAY is due, not overdue. */
export function isOverdue(plan: BillingPlan, today: string): boolean {
  return expectsPayment(plan) && plan.nextDueDate < today
}

/** Due between today and today + `days`, inclusive. Overdue plans are not "due soon". */
export function isDueWithin(plan: BillingPlan, today: string, days: number): boolean {
  if (!expectsPayment(plan)) return false
  return plan.nextDueDate >= today && plan.nextDueDate <= addDays(today, days)
}

/** Safety stop for a plan left unpaid for decades. */
const MAX_CYCLES = 1000

/**
 * How many due dates this plan has passed without a payment: the next due
 * date and every cycle after it that is also before today, stopping at the
 * end date. A one-time plan owes at most once.
 */
export function missedCycles(plan: BillingPlan, today: string): number {
  if (!isOverdue(plan, today)) return 0
  if (plan.cycle === 'one_time') return 1
  let n = 0
  let d = plan.nextDueDate as string
  while (d < today && (!plan.endDate || d <= plan.endDate) && n < MAX_CYCLES) {
    n++
    d = advanceDate(d, plan.cycle, 1, plan.anchorDay)
  }
  return n
}

/** What is owed on this plan as of today, in cents. */
export function overdueCents(plan: BillingPlan, today: string): number {
  return missedCycles(plan, today) * plan.amountCents
}

export type DueState = 'overdue' | 'due_soon' | 'current' | 'paused' | 'cancelled' | 'ended' | 'none'

/** One word for a plan's row, with 7 days as "soon". */
export function dueState(plan: BillingPlan, today: string, soonDays = 7): DueState {
  if (plan.status === 'paused') return 'paused'
  if (plan.status === 'cancelled') return 'cancelled'
  if (plan.status === 'ended') return 'ended'
  if (isOverdue(plan, today)) return 'overdue'
  if (isDueWithin(plan, today, soonDays)) return 'due_soon'
  return expectsPayment(plan) ? 'current' : 'none'
}

// ── Payments ─────────────────────────────────────────────────────────────────

export function lifetimeValueCents(payments: readonly BillingPayment[], clientId: string): number {
  let t = 0
  for (const p of payments) if (p.clientId === clientId) t += p.amountCents
  return t
}

function lifetimeByClient(payments: readonly BillingPayment[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const p of payments) out.set(p.clientId, (out.get(p.clientId) ?? 0) + p.amountCents)
  return out
}

/** Sum of payments from the 1st of today's month through today, inclusive. */
export function collectedThisMonth(payments: readonly BillingPayment[], today: string): number {
  const from = today.slice(0, 8) + '01'
  let t = 0
  for (const p of payments) if (p.paidOn >= from && p.paidOn <= today) t += p.amountCents
  return t
}

/** What the next due date will be once a payment lands on this plan. Null when nothing moves. */
export function nextDueAfterPayment(plan: BillingPlan): string | null {
  if (plan.cycle === 'one_time' || !plan.nextDueDate) return null
  return advanceDate(plan.nextDueDate, plan.cycle, 1, plan.anchorDay)
}

/**
 * The anchor the server would keep after a hand edit of the due date: the old
 * anchor if the new date is one it could have produced, otherwise the new day.
 */
export function anchorAfterEdit(oldAnchor: number | null, newDue: string): number {
  const { y, m, d } = parse(newDue)
  if (oldAnchor != null && d === Math.min(oldAnchor, daysInMonth(y, m))) return oldAnchor
  return d
}

// ── The KPI row ──────────────────────────────────────────────────────────────

/** Every count is CLIENTS (distinct client ids), never plans; the cents sum every plan. */
export interface BillingSummary {
  mrrCents: number
  activeClients: number
  overdueCount: number
  overdueCents: number
  due7Count: number
  due7Cents: number
  due30Count: number
  due30Cents: number
  collectedThisMonthCents: number
}

export function summarizeBilling(
  plans: readonly BillingPlan[],
  payments: readonly BillingPayment[],
  today: string,
): BillingSummary {
  const active = new Set<string>()
  const overdueClients = new Set<string>()
  const due7Clients = new Set<string>()
  const due30Clients = new Set<string>()
  let overdue = 0, d7c = 0, d30c = 0
  for (const p of plans) {
    if (isRecurringLive(p, today)) active.add(p.clientId)
    if (isOverdue(p, today)) { overdueClients.add(p.clientId); overdue += overdueCents(p, today) }
    if (isDueWithin(p, today, 7)) { due7Clients.add(p.clientId); d7c += p.amountCents }
    if (isDueWithin(p, today, 30)) { due30Clients.add(p.clientId); d30c += p.amountCents }
  }
  return {
    mrrCents: monthlyRecurringCents(plans, today),
    activeClients: active.size,
    overdueCount: overdueClients.size,
    overdueCents: overdue,
    due7Count: due7Clients.size, due7Cents: d7c,
    due30Count: due30Clients.size, due30Cents: d30c,
    collectedThisMonthCents: collectedThisMonth(payments, today),
  }
}

// ── The client list ──────────────────────────────────────────────────────────

export interface DirectoryPerson {
  id: string
  role: 'athlete' | 'coach' | 'admin'
  status: 'pending' | 'active' | 'suspended'
  name: string
  email: string
  coachIds: string[]
}

export interface ClientRow {
  client: DirectoryPerson
  /** The plan the row speaks for. See `primaryPlan`. */
  plan: BillingPlan | null
  planCount: number
  coachId: string | null
  state: DueState
  nextDue: string | null
  totalPaidCents: number
  lastPaidOn: string | null
  owedCents: number
}

const STATUS_RANK: Record<PlanStatus, number> = { active: 0, paused: 1, cancelled: 2, ended: 2 }

/**
 * The plan a client's row shows: the soonest-due active plan, else the most
 * recent paused one, else the most recent of the rest.
 */
export function primaryPlan(plans: readonly BillingPlan[]): BillingPlan | null {
  if (plans.length === 0) return null
  return [...plans].sort((a, b) =>
    STATUS_RANK[a.status] - STATUS_RANK[b.status]
    || (a.status === 'active'
      ? (a.nextDueDate ?? '9999-12-31').localeCompare(b.nextDueDate ?? '9999-12-31')
      : b.startDate.localeCompare(a.startDate))
    || b.createdAt.localeCompare(a.createdAt),
  )[0]
}

/**
 * One row per client who has a plan or a payment. A client in the directory
 * with neither is not a billing client yet and is left to the "Add a client"
 * picker rather than padding the list.
 */
export function buildClientRows(
  directory: readonly DirectoryPerson[],
  plans: readonly BillingPlan[],
  payments: readonly BillingPayment[],
  today: string,
): ClientRow[] {
  const byClient = new Map<string, BillingPlan[]>()
  for (const p of plans) {
    const list = byClient.get(p.clientId) ?? []
    list.push(p); byClient.set(p.clientId, list)
  }
  const paid = lifetimeByClient(payments)
  const lastPaid = new Map<string, string>()
  for (const p of payments) {
    const cur = lastPaid.get(p.clientId)
    if (!cur || p.paidOn > cur) lastPaid.set(p.clientId, p.paidOn)
  }

  const rows: ClientRow[] = []
  for (const person of directory) {
    const own = byClient.get(person.id) ?? []
    if (own.length === 0 && !paid.has(person.id)) continue
    const plan = primaryPlan(own)
    // Worst state across every plan, so a second plan that is overdue is not
    // hidden behind a first one that is current.
    const anyOverdue = own.some(p => isOverdue(p, today))
    const state = anyOverdue ? 'overdue' : plan ? dueState(plan, today) : 'none'
    rows.push({
      client: person,
      plan,
      planCount: own.length,
      coachId: plan?.coachId ?? person.coachIds[0] ?? null,
      state,
      nextDue: plan && plan.status === 'active' ? plan.nextDueDate : null,
      totalPaidCents: paid.get(person.id) ?? 0,
      lastPaidOn: lastPaid.get(person.id) ?? null,
      owedCents: own.reduce((s, p) => s + overdueCents(p, today), 0),
    })
  }
  return rows
}

export type ClientFilter = 'all' | 'overdue' | 'due_soon' | 'active' | 'paused' | 'cancelled'

export const CLIENT_FILTERS: readonly ClientFilter[] = ['all', 'overdue', 'due_soon', 'active', 'paused', 'cancelled']
export const FILTER_LABELS: Record<ClientFilter, string> = {
  all: 'All', overdue: 'Overdue', due_soon: 'Due in 7 days', active: 'Active', paused: 'Paused', cancelled: 'Cancelled',
}

export function matchesFilter(row: ClientRow, filter: ClientFilter): boolean {
  switch (filter) {
    case 'all':       return true
    case 'overdue':   return row.state === 'overdue'
    case 'due_soon':  return row.state === 'due_soon'
    case 'active':    return row.plan?.status === 'active'
    case 'paused':    return row.plan?.status === 'paused'
    case 'cancelled': return row.plan?.status === 'cancelled' || row.plan?.status === 'ended'
  }
}

/** Case-insensitive match on client name, email, plan name and coach name. */
export function matchesSearch(row: ClientRow, query: string, coachName?: string | null): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [row.client.name, row.client.email, row.plan?.planName, coachName]
    .some(v => v != null && v.toLowerCase().includes(q))
}

/** Overdue first (oldest first), then by next due date, then by name. */
export function sortClientRows(rows: readonly ClientRow[]): ClientRow[] {
  const rank = (r: ClientRow) => (r.state === 'overdue' ? 0 : r.state === 'due_soon' ? 1 : r.state === 'current' ? 2 : 3)
  return [...rows].sort((a, b) =>
    rank(a) - rank(b)
    || (a.nextDue ?? '9999-12-31').localeCompare(b.nextDue ?? '9999-12-31')
    || a.client.name.localeCompare(b.client.name),
  )
}

// ── Form validation ──────────────────────────────────────────────────────────

export interface PlanInput {
  clientId: string
  coachId: string | null
  planName: string
  amountCents: number
  cycle: BillingCycle
  startDate: string
  nextDueDate: string | null
  endDate: string | null
  status: PlanStatus
  paymentMethod: string | null
  notes: string | null
}

export interface PaymentInput {
  clientId: string
  planId: string | null
  amountCents: number
  paidOn: string
  method: string | null
  reference: string | null
  note: string | null
}

/**
 * A sentence for the first thing wrong with a plan, or null when it is fine.
 *
 * Pass `editing` (the saved plan) when the form is a correction. A saved plan
 * may carry a next due date past its end date, which is the server's "paid
 * through the end" state, so that date is allowed to stand only when it is
 * unchanged. Clearing the next due date on an active plan is refused rather
 * than nulled: on an UPDATE the server does not re-default it.
 */
export function validatePlan(p: PlanInput, editing: BillingPlan | null = null): string | null {
  if (!p.clientId) return 'Pick a client.'
  if (!p.planName.trim()) return 'Give the plan a name, for example "Online coaching".'
  if (p.planName.trim().length > 120) return 'Keep the plan name under 120 characters.'
  if (!Number.isInteger(p.amountCents) || p.amountCents < 0) return 'Enter an amount, for example 250 or 249.99.'
  if (!isIsoDate(p.startDate)) return 'Pick a start date.'
  if (p.endDate) {
    if (!isIsoDate(p.endDate)) return 'The end date is not a valid date.'
    if (p.endDate < p.startDate) return 'The end date is before the start date.'
  }
  if (p.nextDueDate) {
    if (!isIsoDate(p.nextDueDate)) return 'The next due date is not a valid date.'
    if (p.nextDueDate < p.startDate) return 'The next due date is before the start date.'
    if (p.endDate && p.nextDueDate > p.endDate && p.nextDueDate !== editing?.nextDueDate) {
      return 'The next due date is after the end date.'
    }
  } else if (editing && p.status === 'active') {
    return 'An active plan needs a next due date. Enter one, or enter the start date to begin again; it was not cleared.'
  }
  return null
}

/** `today` is the viewer's calendar day; a payment cannot be dated after it. */
export function validatePayment(p: PaymentInput, today?: string): string | null {
  if (!p.clientId) return 'Pick a client.'
  if (!Number.isInteger(p.amountCents) || p.amountCents <= 0) return 'Enter the amount paid, for example 250.'
  if (!isIsoDate(p.paidOn)) return 'Pick the date it was paid.'
  if (today && p.paidOn > today) return 'The paid date is in the future. Use the day the payment arrived.'
  return null
}

/** "Mar 31, 2026". */
export function formatDay(iso: string | null | undefined): string {
  if (!iso || !isIsoDate(iso)) return ''
  const { y, m, d } = parse(iso)
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${MON[m - 1]} ${d}, ${y}`
}

/** "in 3 days", "today", "5 days late". */
export function relativeDue(iso: string, today: string): string {
  const n = daysBetween(today, iso)
  if (n === 0) return 'today'
  if (n === 1) return 'tomorrow'
  if (n === -1) return '1 day late'
  return n > 0 ? `in ${n} days` : `${-n} days late`
}
