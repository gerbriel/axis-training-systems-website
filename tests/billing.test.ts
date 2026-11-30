import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addDays,
  advanceDate,
  anchorAfterEdit,
  buildClientRows,
  collectedThisMonth,
  daysBetween,
  daysInMonth,
  dollarsToCents,
  dueState,
  formatCents,
  formatDay,
  isDueWithin,
  isIsoDate,
  isOverdue,
  lifetimeValueCents,
  matchesFilter,
  matchesSearch,
  missedCycles,
  monthlyRecurringCents,
  monthlyValueExact,
  nextDueAfterPayment,
  overdueCents,
  primaryPlan,
  relativeDue,
  sortClientRows,
  summarizeBilling,
  todayLocal,
  validatePayment,
  validatePlan,
} from '../src/lib/billing.ts'
import type { BillingPayment, BillingPlan, DirectoryPerson, PlanInput } from '../src/lib/billing.ts'

// Pure functions only. The due-date advance itself runs in Postgres
// (053's client_payments_before_insert); advanceDate is its mirror, and the
// month-end cases below are the same ones 053's verify block runs.

const plan = (over: Partial<BillingPlan> = {}): BillingPlan => ({
  id: 'p1', clientId: 'c1', coachId: null, planName: 'Online coaching',
  amountCents: 25000, cycle: 'monthly', startDate: '2026-01-01',
  nextDueDate: '2026-12-01', endDate: null, anchorDay: 1, status: 'active',
  paymentMethod: null, notes: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  ...over,
})

const pay = (over: Partial<BillingPayment> = {}): BillingPayment => ({
  id: 'x1', clientId: 'c1', planId: 'p1', amountCents: 25000, paidOn: '2026-11-01',
  method: null, reference: null, note: null, advancedFrom: null, advancedTo: null,
  endedPlan: false, recordedBy: null, createdAt: '2026-11-01T00:00:00Z',
  ...over,
})

const person = (id: string, name: string, over: Partial<DirectoryPerson> = {}): DirectoryPerson => ({
  id, name, role: 'athlete', status: 'active', email: `${id}@example.test`, coachIds: [], ...over,
})

// ── Dates ────────────────────────────────────────────────────────────────────

test('daysInMonth handles leap years and century rules', () => {
  assert.equal(daysInMonth(2024, 2), 29)
  assert.equal(daysInMonth(2026, 2), 28)
  assert.equal(daysInMonth(1900, 2), 28)
  assert.equal(daysInMonth(2000, 2), 29)
  assert.equal(daysInMonth(2026, 4), 30)
  assert.equal(daysInMonth(2026, 12), 31)
})

test('isIsoDate accepts real calendar days only', () => {
  assert.ok(isIsoDate('2026-02-28'))
  assert.ok(isIsoDate('2024-02-29'))
  assert.equal(isIsoDate('2026-02-29'), false)
  assert.equal(isIsoDate('2026-13-01'), false)
  assert.equal(isIsoDate('2026-1-01'), false)
  assert.equal(isIsoDate(''), false)
  assert.equal(isIsoDate(null), false)
})

test('addDays crosses months, years and leap days', () => {
  assert.equal(addDays('2026-12-28', 7), '2027-01-04')
  assert.equal(addDays('2024-02-28', 1), '2024-02-29')
  assert.equal(addDays('2024-03-01', -1), '2024-02-29')
  assert.equal(addDays('2026-01-01', 0), '2026-01-01')
  assert.equal(daysBetween('2026-01-01', '2027-01-01'), 365)
  assert.equal(daysBetween('2024-01-01', '2025-01-01'), 366)
  assert.equal(daysBetween('2026-03-10', '2026-03-01'), -9)
})

test('todayLocal reads the local calendar day, not UTC', () => {
  assert.equal(todayLocal(new Date(2026, 10, 29, 23, 30)), '2026-11-29')
  assert.equal(todayLocal(new Date(2026, 0, 1, 0, 5)), '2026-01-01')
})

// ── Cycle math ───────────────────────────────────────────────────────────────

test('weekly and biweekly are plain day arithmetic', () => {
  assert.equal(advanceDate('2026-12-28', 'weekly'), '2027-01-04')
  assert.equal(advanceDate('2026-12-28', 'biweekly'), '2027-01-11')
  assert.equal(advanceDate('2027-01-11', 'biweekly', -1), '2026-12-28')
  assert.equal(advanceDate('2026-01-01', 'weekly', 52), '2026-12-31')
})

test('monthly from the 31st clamps to month end and returns to the 31st', () => {
  assert.equal(advanceDate('2026-01-31', 'monthly', 1, 31), '2026-02-28')
  assert.equal(advanceDate('2026-02-28', 'monthly', 1, 31), '2026-03-31')
  assert.equal(advanceDate('2026-03-31', 'monthly', 1, 31), '2026-04-30')
  assert.equal(advanceDate('2026-04-30', 'monthly', 1, 31), '2026-05-31')
  assert.equal(advanceDate('2024-01-31', 'monthly', 1, 31), '2024-02-29')
})

test('without an anchor, the date’s own day is the anchor', () => {
  assert.equal(advanceDate('2026-01-31', 'monthly'), '2026-02-28')
  // ...which is why the server stores one: naively continuing from Feb 28 drifts.
  assert.equal(advanceDate('2026-02-28', 'monthly'), '2026-03-28')
})

test('stepping back is the exact inverse when an anchor is kept', () => {
  let d = '2026-01-31'
  const seen = [d]
  for (let i = 0; i < 14; i++) { d = advanceDate(d, 'monthly', 1, 31); seen.push(d) }
  for (let i = 14; i > 0; i--) {
    d = advanceDate(d, 'monthly', -1, 31)
    assert.equal(d, seen[i - 1])
  }
  assert.equal(advanceDate('2026-03-31', 'monthly', -1, 31), '2026-02-28')
})

test('quarterly and yearly use month arithmetic with the same clamp', () => {
  assert.equal(advanceDate('2026-11-30', 'quarterly', 1, 30), '2027-02-28')
  assert.equal(advanceDate('2027-02-28', 'quarterly', 1, 30), '2027-05-30')
  assert.equal(advanceDate('2026-10-15', 'quarterly', 1), '2027-01-15')
  assert.equal(advanceDate('2024-02-29', 'yearly', 1, 29), '2025-02-28')
  assert.equal(advanceDate('2027-02-28', 'yearly', 1, 29), '2028-02-29')
  assert.equal(advanceDate('2026-01-15', 'quarterly', -1), '2025-10-15')
  assert.equal(advanceDate('2026-12-15', 'monthly', 1), '2027-01-15')
  assert.equal(advanceDate('2027-01-15', 'monthly', -1), '2026-12-15')
})

test('one-time plans do not advance', () => {
  assert.equal(advanceDate('2026-12-05', 'one_time'), '2026-12-05')
  assert.equal(nextDueAfterPayment(plan({ cycle: 'one_time', nextDueDate: '2026-12-05' })), null)
})

test('advanceDate rejects a non-date', () => {
  assert.throws(() => advanceDate('2026-02-30', 'monthly'))
  assert.throws(() => advanceDate('soon', 'weekly'))
})

test('nextDueAfterPayment previews the server advance', () => {
  assert.equal(nextDueAfterPayment(plan({ nextDueDate: '2026-01-31', anchorDay: 31 })), '2026-02-28')
  assert.equal(nextDueAfterPayment(plan({ nextDueDate: '2026-02-28', anchorDay: 31 })), '2026-03-31')
  assert.equal(nextDueAfterPayment(plan({ nextDueDate: null })), null)
})

test('anchorAfterEdit keeps the anchor for on-anchor dates and adopts a new day otherwise', () => {
  assert.equal(anchorAfterEdit(31, '2026-02-28'), 31)
  assert.equal(anchorAfterEdit(31, '2026-04-30'), 31)
  assert.equal(anchorAfterEdit(31, '2026-03-15'), 15)
  assert.equal(anchorAfterEdit(null, '2026-03-15'), 15)
  assert.equal(anchorAfterEdit(15, '2026-03-15'), 15)
})

// ── Money ────────────────────────────────────────────────────────────────────

test('dollarsToCents parses plain, decimal and formatted input without float error', () => {
  assert.equal(dollarsToCents('250'), 25000)
  assert.equal(dollarsToCents('249.99'), 24999)
  assert.equal(dollarsToCents('0.29'), 29)
  assert.equal(dollarsToCents('1.1'), 110)
  assert.equal(dollarsToCents('$1,250.00'), 125000)
  assert.equal(dollarsToCents('1,234,567.89'), 123456789)
  assert.equal(dollarsToCents(' 42 '), 4200)
  assert.equal(dollarsToCents('.50'), 50)
  assert.equal(dollarsToCents('.5'), 50)
  assert.equal(dollarsToCents('-5'), null)
  assert.equal(dollarsToCents('1.234'), null)
  assert.equal(dollarsToCents('42.'), null)
  assert.equal(dollarsToCents('.'), null)
  assert.equal(dollarsToCents('abc'), null)
  assert.equal(dollarsToCents(''), null)
})

test('dollarsToCents takes a comma only as a thousands separator in its place', () => {
  assert.equal(dollarsToCents('1,2'), null)        // a typo, not $12
  assert.equal(dollarsToCents('1,25'), null)       // not $125, not $1.25
  assert.equal(dollarsToCents('12,345'), 1234500)
  assert.equal(dollarsToCents('1234,567'), null)   // group of four before the comma
  assert.equal(dollarsToCents(',500'), null)
  assert.equal(dollarsToCents('1,,000'), null)
})

test('formatCents', () => {
  assert.equal(formatCents(25000), '$250')
  assert.equal(formatCents(24999), '$249.99')
  assert.equal(formatCents(123456705), '$1,234,567.05')
  assert.equal(formatCents(0), '$0')
  assert.equal(formatCents(-1050), '-$10.50')
})

test('monthly value normalises every cycle and excludes one-time', () => {
  assert.equal(monthlyValueExact(1200, 'weekly'), 5200)
  assert.equal(monthlyValueExact(1200, 'biweekly'), 2600)
  assert.equal(monthlyValueExact(1200, 'monthly'), 1200)
  assert.equal(monthlyValueExact(1200, 'quarterly'), 400)
  assert.equal(monthlyValueExact(1200, 'yearly'), 100)
  assert.equal(monthlyValueExact(1200, 'one_time'), 0)
})

test('MRR counts active recurring plans only and rounds once', () => {
  const today = '2026-11-29'
  const plans = [
    plan({ id: 'a', amountCents: 25000 }),                                  // 25000
    plan({ id: 'b', amountCents: 100, cycle: 'quarterly' }),                // 33.33..
    plan({ id: 'c', amountCents: 100, cycle: 'quarterly' }),                // 33.33..
    plan({ id: 'd', amountCents: 100, cycle: 'quarterly' }),                // 33.33.. -> 100 together
    plan({ id: 'e', amountCents: 9999, status: 'paused' }),
    plan({ id: 'f', amountCents: 9999, status: 'cancelled' }),
    plan({ id: 'g', amountCents: 9999, cycle: 'one_time' }),
    plan({ id: 'h', amountCents: 9999, endDate: '2026-11-28' }),            // ended yesterday
    plan({ id: 'i', amountCents: 6000, cycle: 'weekly', endDate: today }),  // ends today, still live
  ]
  assert.equal(monthlyRecurringCents(plans, today), 25000 + 100 + 26000)
  assert.equal(monthlyRecurringCents([], today), 0)
})

// ── Overdue and due soon ─────────────────────────────────────────────────────

test('overdue means before today; due today is not overdue', () => {
  const today = '2026-11-29'
  assert.ok(isOverdue(plan({ nextDueDate: '2026-11-28' }), today))
  assert.equal(isOverdue(plan({ nextDueDate: today }), today), false)
  assert.equal(isOverdue(plan({ nextDueDate: '2026-11-28', status: 'paused' }), today), false)
  assert.equal(isOverdue(plan({ nextDueDate: '2026-11-28', status: 'cancelled' }), today), false)
  assert.equal(isOverdue(plan({ nextDueDate: null }), today), false)
})

test('a plan paid through its end date is not overdue', () => {
  const today = '2026-11-29'
  assert.equal(isOverdue(plan({ nextDueDate: '2026-11-01', endDate: '2026-10-31' }), today), false)
  assert.ok(isOverdue(plan({ nextDueDate: '2026-10-31', endDate: '2026-10-31' }), today))
})

test('due within N days is inclusive and excludes overdue', () => {
  const today = '2026-11-29'
  assert.ok(isDueWithin(plan({ nextDueDate: today }), today, 7))
  assert.ok(isDueWithin(plan({ nextDueDate: '2026-12-06' }), today, 7))
  assert.equal(isDueWithin(plan({ nextDueDate: '2026-12-07' }), today, 7), false)
  assert.ok(isDueWithin(plan({ nextDueDate: '2026-12-07' }), today, 30))
  assert.equal(isDueWithin(plan({ nextDueDate: '2026-11-28' }), today, 7), false)
  assert.equal(isDueWithin(plan({ nextDueDate: '2026-12-01', status: 'paused' }), today, 7), false)
})

test('missed cycles count every unpaid due date before today, bounded by the end date', () => {
  const today = '2026-11-29'
  assert.equal(missedCycles(plan({ nextDueDate: '2026-11-28' }), today), 1)
  assert.equal(missedCycles(plan({ nextDueDate: '2026-09-29', anchorDay: 29 }), today), 2)   // Sep 29, Oct 29; Nov 29 is today
  assert.equal(missedCycles(plan({ nextDueDate: '2026-08-31', anchorDay: 31 }), today), 3)   // Aug 31, Sep 30, Oct 31
  assert.equal(missedCycles(plan({ nextDueDate: '2026-11-01', cycle: 'weekly' }), today), 4) // 1, 8, 15, 22
  assert.equal(missedCycles(plan({ nextDueDate: '2026-08-01', endDate: '2026-09-15' }), today), 2)
  assert.equal(missedCycles(plan({ nextDueDate: '2025-01-01', cycle: 'one_time' }), today), 1)
  assert.equal(missedCycles(plan({ nextDueDate: today }), today), 0)
  assert.equal(overdueCents(plan({ nextDueDate: '2026-09-29', anchorDay: 29, amountCents: 10000 }), today), 20000)
})

test('missed cycles stop at a safety bound for ancient dates', () => {
  assert.equal(missedCycles(plan({ nextDueDate: '1900-01-01', cycle: 'weekly' }), '2026-11-29'), 1000)
})

test('dueState names each row', () => {
  const today = '2026-11-29'
  assert.equal(dueState(plan({ nextDueDate: '2026-11-01' }), today), 'overdue')
  assert.equal(dueState(plan({ nextDueDate: '2026-12-02' }), today), 'due_soon')
  assert.equal(dueState(plan({ nextDueDate: '2026-12-20' }), today), 'current')
  assert.equal(dueState(plan({ nextDueDate: '2026-12-20' }), today, 30), 'due_soon')
  assert.equal(dueState(plan({ status: 'paused' }), today), 'paused')
  assert.equal(dueState(plan({ status: 'cancelled' }), today), 'cancelled')
  assert.equal(dueState(plan({ status: 'ended' }), today), 'ended')
  assert.equal(dueState(plan({ nextDueDate: null }), today), 'none')
})

// ── Payments and the KPI row ─────────────────────────────────────────────────

test('lifetime value per client', () => {
  const payments = [pay({ amountCents: 100 }), pay({ amountCents: 250 }), pay({ clientId: 'c2', amountCents: 7 })]
  assert.equal(lifetimeValueCents(payments, 'c1'), 350)
  assert.equal(lifetimeValueCents(payments, 'c2'), 7)
  assert.equal(lifetimeValueCents(payments, 'nobody'), 0)
})

test('collected this month runs from the 1st through today, inclusive', () => {
  const payments = [
    pay({ paidOn: '2026-10-31', amountCents: 1 }),
    pay({ paidOn: '2026-11-01', amountCents: 10 }),
    pay({ paidOn: '2026-11-29', amountCents: 100 }),
    pay({ paidOn: '2026-11-30', amountCents: 1000 }),
  ]
  assert.equal(collectedThisMonth(payments, '2026-11-29'), 110)
  assert.equal(collectedThisMonth(payments, '2026-11-01'), 10)
  assert.equal(collectedThisMonth([], '2026-11-29'), 0)
})

test('summarizeBilling builds the KPI row: every count is clients, every cents figure sums plans', () => {
  const today = '2026-11-29'
  const plans = [
    plan({ id: 'a', clientId: 'c1', nextDueDate: '2026-11-15', anchorDay: 15, amountCents: 10000 }), // overdue 1 cycle
    plan({ id: 'b', clientId: 'c1', nextDueDate: '2026-12-10', cycle: 'yearly', amountCents: 120000 }), // due in 11 days
    plan({ id: 'c', clientId: 'c2', nextDueDate: '2026-12-01', amountCents: 5000 }),                 // due in 2 days
    plan({ id: 'd', clientId: 'c3', nextDueDate: '2026-12-01', status: 'paused', amountCents: 5000 }),
    plan({ id: 'e', clientId: 'c4', nextDueDate: '2026-11-20', cycle: 'one_time', amountCents: 3000 }), // overdue once
    plan({ id: 'f', clientId: 'c2', nextDueDate: '2026-12-03', cycle: 'weekly', amountCents: 1000 }),  // c2's second plan, due in 4 days
  ]
  const payments = [pay({ paidOn: '2026-11-03', amountCents: 10000 }), pay({ paidOn: '2026-10-03', amountCents: 10000 })]
  const s = summarizeBilling(plans, payments, today)
  assert.equal(s.mrrCents, 10000 + 10000 + 5000 + Math.round(1000 * 52 / 12))
  assert.equal(s.activeClients, 2)
  assert.equal(s.overdueCount, 2)
  assert.equal(s.overdueCents, 10000 + 3000)
  assert.equal(s.due7Count, 1)                 // c2 twice is one client
  assert.equal(s.due7Cents, 5000 + 1000)
  assert.equal(s.due30Count, 2)                // c1 and c2
  assert.equal(s.due30Cents, 125000 + 1000)
  assert.equal(s.collectedThisMonthCents, 10000)
})

// ── The client list ──────────────────────────────────────────────────────────

test('primaryPlan prefers the soonest active, then paused, then most recent', () => {
  const a = plan({ id: 'a', status: 'cancelled', startDate: '2026-06-01' })
  const b = plan({ id: 'b', status: 'paused', startDate: '2026-01-01' })
  const c = plan({ id: 'c', status: 'active', nextDueDate: '2026-12-20' })
  const d = plan({ id: 'd', status: 'active', nextDueDate: '2026-12-05' })
  assert.equal(primaryPlan([a, b, c, d])?.id, 'd')
  assert.equal(primaryPlan([a, b])?.id, 'b')
  assert.equal(primaryPlan([a, plan({ id: 'z', status: 'ended', startDate: '2026-08-01' })])?.id, 'z')
  assert.equal(primaryPlan([]), null)
})

test('buildClientRows lists only billing clients and rolls up their totals', () => {
  const today = '2026-11-29'
  const dir = [
    person('c1', 'Ana Ortiz', { coachIds: ['k1'] }),
    person('c2', 'Ben Lee'),
    person('c3', 'Cara Diaz'),        // nothing on record: left out
    person('c4', 'Dev Patel'),        // payment only, no plan
  ]
  const plans = [
    plan({ id: 'a', clientId: 'c1', nextDueDate: '2026-12-20', coachId: null }),
    plan({ id: 'b', clientId: 'c1', nextDueDate: '2026-11-01', planName: 'Meet prep' }), // overdue second plan
    plan({ id: 'c', clientId: 'c2', status: 'paused', coachId: 'k2' }),
  ]
  const payments = [
    pay({ clientId: 'c1', amountCents: 100, paidOn: '2026-10-01' }),
    pay({ clientId: 'c1', amountCents: 200, paidOn: '2026-11-02' }),
    pay({ clientId: 'c4', planId: null, amountCents: 500, paidOn: '2026-09-09' }),
  ]
  const rows = buildClientRows(dir, plans, payments, today)
  assert.deepEqual(rows.map(r => r.client.id), ['c1', 'c2', 'c4'])
  const ana = rows[0]
  assert.equal(ana.state, 'overdue')
  assert.equal(ana.plan?.id, 'b')
  assert.equal(ana.planCount, 2)
  assert.equal(ana.totalPaidCents, 300)
  assert.equal(ana.lastPaidOn, '2026-11-02')
  assert.equal(ana.coachId, 'k1')         // falls back to the assigned coach
  assert.equal(ana.owedCents, 25000)
  assert.equal(rows[1].state, 'paused')
  assert.equal(rows[1].nextDue, null)
  assert.equal(rows[1].coachId, 'k2')
  assert.equal(rows[2].plan, null)
  assert.equal(rows[2].state, 'none')
  assert.equal(rows[2].totalPaidCents, 500)
})

test('filters, search and sort', () => {
  const today = '2026-11-29'
  const dir = [person('c1', 'Ana Ortiz'), person('c2', 'Ben Lee'), person('c3', 'Cara Diaz'), person('c4', 'Dev Patel')]
  const plans = [
    plan({ id: 'a', clientId: 'c1', nextDueDate: '2026-12-20' }),
    plan({ id: 'b', clientId: 'c2', nextDueDate: '2026-11-10' }),
    plan({ id: 'c', clientId: 'c3', nextDueDate: '2026-12-01', planName: 'Hybrid' }),
    plan({ id: 'd', clientId: 'c4', status: 'cancelled' }),
  ]
  const rows = buildClientRows(dir, plans, [], today)
  const ids = (f: Parameters<typeof matchesFilter>[1]) => rows.filter(r => matchesFilter(r, f)).map(r => r.client.id)
  assert.deepEqual(ids('overdue'), ['c2'])
  assert.deepEqual(ids('due_soon'), ['c3'])
  assert.deepEqual(ids('active'), ['c1', 'c2', 'c3'])
  assert.deepEqual(ids('cancelled'), ['c4'])
  assert.deepEqual(ids('paused'), [])
  assert.equal(ids('all').length, 4)

  assert.ok(matchesSearch(rows[0], 'ana'))
  assert.ok(matchesSearch(rows[2], 'hyb'))
  assert.ok(matchesSearch(rows[0], 'c1@example'))
  assert.ok(matchesSearch(rows[0], 'coach kim', 'Coach Kim'))
  assert.equal(matchesSearch(rows[0], 'zzz'), false)
  assert.ok(matchesSearch(rows[0], '   '))

  assert.deepEqual(sortClientRows(rows).map(r => r.client.id), ['c2', 'c3', 'c1', 'c4'])
})

// ── Validation and display ───────────────────────────────────────────────────

test('validatePlan and validatePayment name the first problem', () => {
  const ok: PlanInput = {
    clientId: 'c1', coachId: null, planName: 'Online coaching', amountCents: 25000, cycle: 'monthly',
    startDate: '2026-11-01', nextDueDate: null, endDate: null, status: 'active', paymentMethod: null, notes: null,
  }
  assert.equal(validatePlan(ok), null)
  assert.match(validatePlan({ ...ok, clientId: '' }) ?? '', /client/)
  assert.match(validatePlan({ ...ok, planName: '  ' }) ?? '', /name/)
  assert.match(validatePlan({ ...ok, amountCents: -1 }) ?? '', /amount/)
  assert.match(validatePlan({ ...ok, endDate: '2026-10-01' }) ?? '', /before the start/)
  assert.equal(validatePlan({ ...ok, amountCents: 0 }), null)

  const p = { clientId: 'c1', planId: null, amountCents: 100, paidOn: '2026-11-29', method: null, reference: null, note: null }
  assert.equal(validatePayment(p), null)
  assert.match(validatePayment({ ...p, amountCents: 0 }) ?? '', /amount/)
  assert.match(validatePayment({ ...p, paidOn: '' }) ?? '', /date/)
})

test('validatePlan keeps the next due date inside the plan', () => {
  const ok: PlanInput = {
    clientId: 'c1', coachId: null, planName: 'Online coaching', amountCents: 25000, cycle: 'monthly',
    startDate: '2026-11-01', nextDueDate: '2026-11-15', endDate: '2026-12-31', status: 'active', paymentMethod: null, notes: null,
  }
  assert.equal(validatePlan(ok), null)
  assert.match(validatePlan({ ...ok, nextDueDate: '2026-10-31' }) ?? '', /before the start/)
  assert.match(validatePlan({ ...ok, nextDueDate: '2027-01-01' }) ?? '', /after the end/)
  assert.match(validatePlan({ ...ok, nextDueDate: '2026-02-30' }) ?? '', /not a valid date/)
  // The server's "paid through the end" state may stand on an edit when the date is untouched...
  const paidThrough = plan({ id: 'p', startDate: '2026-11-01', nextDueDate: '2027-01-01', endDate: '2026-12-31' })
  assert.equal(validatePlan({ ...ok, nextDueDate: '2027-01-01' }, paidThrough), null)
  // ...but not when the person typed a different date past the end.
  assert.match(validatePlan({ ...ok, nextDueDate: '2027-02-01' }, paidThrough) ?? '', /after the end/)
})

test('validatePlan refuses to clear the next due date on an active plan being edited', () => {
  const ok: PlanInput = {
    clientId: 'c1', coachId: null, planName: 'Online coaching', amountCents: 25000, cycle: 'monthly',
    startDate: '2026-11-01', nextDueDate: null, endDate: null, status: 'active', paymentMethod: null, notes: null,
  }
  assert.equal(validatePlan(ok), null, 'a new plan may leave it blank: the server defaults it to the start date')
  const saved = plan({ id: 'p', startDate: '2026-11-01', nextDueDate: '2026-12-01' })
  assert.match(validatePlan(ok, saved) ?? '', /needs a next due date/)
  assert.match(validatePlan(ok, saved) ?? '', /was not cleared/)
  assert.equal(validatePlan({ ...ok, status: 'paused' }, saved), null)
  assert.equal(validatePlan({ ...ok, nextDueDate: '2026-12-01' }, saved), null)
})

test('validatePayment refuses a paid date in the future', () => {
  const p = { clientId: 'c1', planId: null, amountCents: 100, paidOn: '2026-11-30', method: null, reference: null, note: null }
  assert.equal(validatePayment(p), null, 'without today there is nothing to compare against')
  assert.equal(validatePayment(p, '2026-11-30'), null)
  assert.equal(validatePayment(p, '2026-12-01'), null)
  assert.match(validatePayment(p, '2026-11-29') ?? '', /future/)
})

test('formatDay and relativeDue', () => {
  assert.equal(formatDay('2026-03-31'), 'Mar 31, 2026')
  assert.equal(formatDay(null), '')
  assert.equal(relativeDue('2026-11-29', '2026-11-29'), 'today')
  assert.equal(relativeDue('2026-11-30', '2026-11-29'), 'tomorrow')
  assert.equal(relativeDue('2026-12-04', '2026-11-29'), 'in 5 days')
  assert.equal(relativeDue('2026-11-28', '2026-11-29'), '1 day late')
  assert.equal(relativeDue('2026-11-19', '2026-11-29'), '10 days late')
})
