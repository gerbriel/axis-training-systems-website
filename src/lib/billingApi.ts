import { supabase, supabaseConfigured } from './supabase.ts'
import {
  addDays, advanceDate, anchorAfterEdit, todayLocal,
} from './billing.ts'
import type {
  BillingPayment, BillingPlan, DirectoryPerson, PaymentInput, PlanInput,
} from './billing.ts'

/**
 * Client billing: the data functions behind the Sales "Clients" sub-tab.
 *
 * Records only. Nothing here talks to a payment processor, because nothing in
 * Axis does: payment happens in Zen Planner, Venmo or cash, and this is the
 * ledger of it (migration 053).
 *
 * THE DUE DATE IS THE SERVER'S. `recordPayment` inserts a payment and nothing
 * else; the trigger (053, tightened in 054 so only an ACTIVE plan moves) shifts
 * the plan's `next_due_date` one cycle in the same statement, and
 * `deletePayment` relies on the matching delete trigger to move it back.
 * Callers refetch the plan afterwards rather than computing the date
 * themselves. The write and the refetch are separate statements, so a write
 * that landed is reported as landed even when the refetch fails
 * (`reloadFailed`); a caller must never retry the write on a reload error.
 * The demo store below imitates the triggers with the same arithmetic from
 * ./billing.ts so a demo session tells the same story.
 *
 * Reads and writes throw an Error carrying a sentence a person can be shown,
 * the ExpensesPanel convention, so a panel can put `err.message` straight on
 * screen. An UPDATE or DELETE that RLS narrows to zero rows is not a PostgREST
 * error; it is checked by row count and reported as a permission problem.
 */

const CANNOT_CHANGE = 'You can see billing but not change it.'

const offline = (isDemo: boolean) => isDemo || !supabaseConfigured

const PLAN_COLUMNS =
  'id,client_id,coach_id,plan_name,amount_cents,billing_cycle,start_date,next_due_date,end_date,anchor_day,status,payment_method,notes,created_at,updated_at'
const PAYMENT_COLUMNS =
  'id,client_id,plan_id,amount_cents,paid_on,method,reference,note,advanced_from,advanced_to,ended_plan,recorded_by,created_at'

type Row = Record<string, unknown>

const str = (v: unknown): string | null => (v == null ? null : String(v))

function mapPlan(r: Row): BillingPlan {
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    coachId: str(r.coach_id),
    planName: String(r.plan_name ?? ''),
    amountCents: Number(r.amount_cents ?? 0),
    cycle: r.billing_cycle as BillingPlan['cycle'],
    startDate: String(r.start_date),
    nextDueDate: str(r.next_due_date),
    endDate: str(r.end_date),
    anchorDay: r.anchor_day == null ? null : Number(r.anchor_day),
    status: r.status as BillingPlan['status'],
    paymentMethod: str(r.payment_method),
    notes: str(r.notes),
    createdAt: String(r.created_at ?? ''),
    updatedAt: String(r.updated_at ?? ''),
  }
}

function mapPayment(r: Row): BillingPayment {
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    planId: str(r.plan_id),
    amountCents: Number(r.amount_cents ?? 0),
    paidOn: String(r.paid_on),
    method: str(r.method),
    reference: str(r.reference),
    note: str(r.note),
    advancedFrom: str(r.advanced_from),
    advancedTo: str(r.advanced_to),
    endedPlan: Boolean(r.ended_plan),
    recordedBy: str(r.recorded_by),
    createdAt: String(r.created_at ?? ''),
  }
}

function mapPerson(r: Row): DirectoryPerson {
  return {
    id: String(r.id),
    role: r.role as DirectoryPerson['role'],
    status: r.status as DirectoryPerson['status'],
    name: String(r.name ?? r.email ?? ''),
    email: String(r.email ?? ''),
    coachIds: Array.isArray(r.coach_ids) ? (r.coach_ids as unknown[]).map(String) : [],
  }
}

interface PgError { code?: string; message?: string }

/** Turn a PostgREST error into something a sales person can act on. */
function billingErrorMessage(err: PgError | null | undefined, fallback: string): string {
  if (!err) return fallback
  if (err.code === '23503') return 'This plan has payments recorded against it, so it cannot be deleted. Cancel or end it instead.'
  if (err.code === '42501') {
    return err.message && !/row-level security|permission denied/i.test(err.message)
      ? err.message
      : 'You do not have permission to change billing records.'
  }
  if (err.code === '22023' && err.message) return err.message
  if (err.code === '23514') return 'One of the values is out of range. Check the amount and the dates.'
  return err.message || fallback
}

function planRow(p: Partial<PlanInput>): Row {
  const out: Row = {}
  if (p.clientId !== undefined) out.client_id = p.clientId
  if (p.coachId !== undefined) out.coach_id = p.coachId
  if (p.planName !== undefined) out.plan_name = p.planName.trim()
  if (p.amountCents !== undefined) out.amount_cents = p.amountCents
  if (p.cycle !== undefined) out.billing_cycle = p.cycle
  if (p.startDate !== undefined) out.start_date = p.startDate
  if (p.nextDueDate !== undefined) out.next_due_date = p.nextDueDate
  if (p.endDate !== undefined) out.end_date = p.endDate
  if (p.status !== undefined) out.status = p.status
  if (p.paymentMethod !== undefined) out.payment_method = p.paymentMethod
  if (p.notes !== undefined) out.notes = p.notes
  return out
}

// ── Reads ────────────────────────────────────────────────────────────────────

/** Everyone the billing screen may name: athletes as clients, staff as coaches. */
export async function fetchBillingDirectory(isDemo = false): Promise<DirectoryPerson[]> {
  if (offline(isDemo)) return demo().people.map(p => ({ ...p, coachIds: [...p.coachIds] }))
  const { data, error } = await supabase.rpc('billing_directory')
  if (error) throw new Error(billingErrorMessage(error, 'Could not load the client list.'))
  return ((data ?? []) as Row[]).map(mapPerson)
}

export async function fetchBillingPlans(isDemo = false): Promise<BillingPlan[]> {
  if (offline(isDemo)) return demo().plans.map(p => ({ ...p }))
  const { data, error } = await supabase
    .from('client_billing_plans')
    .select(PLAN_COLUMNS)
    .order('start_date', { ascending: false })
    .limit(5000)
  if (error) throw new Error(billingErrorMessage(error, 'Could not load billing plans.'))
  return ((data ?? []) as Row[]).map(mapPlan)
}

export async function fetchBillingPayments(isDemo = false): Promise<BillingPayment[]> {
  if (offline(isDemo)) return demo().payments.map(p => ({ ...p }))
  const { data, error } = await supabase
    .from('client_payments')
    .select(PAYMENT_COLUMNS)
    .order('paid_on', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(10000)
  if (error) throw new Error(billingErrorMessage(error, 'Could not load payments.'))
  return ((data ?? []) as Row[]).map(mapPayment)
}

async function fetchPlan(id: string): Promise<BillingPlan> {
  const { data, error } = await supabase.from('client_billing_plans').select(PLAN_COLUMNS).eq('id', id).single()
  if (error) throw new Error(billingErrorMessage(error, 'Could not reload the plan.'))
  return mapPlan(data as Row)
}

// ── Plans ────────────────────────────────────────────────────────────────────

export async function createPlan(input: PlanInput, isDemo = false): Promise<BillingPlan> {
  if (offline(isDemo)) return demoCreatePlan(input)
  const { data, error } = await supabase
    .from('client_billing_plans')
    .insert(planRow(input))
    .select(PLAN_COLUMNS)
    .single()
  if (error) throw new Error(billingErrorMessage(error, 'Could not save the plan.'))
  return mapPlan(data as Row)
}

export async function updatePlan(id: string, patch: Partial<PlanInput>, isDemo = false): Promise<BillingPlan> {
  if (offline(isDemo)) return demoUpdatePlan(id, patch)
  const { data, error } = await supabase
    .from('client_billing_plans')
    .update(planRow(patch))
    .eq('id', id)
    .select(PLAN_COLUMNS)
    .maybeSingle()
  if (error) throw new Error(billingErrorMessage(error, 'Could not save the plan.'))
  if (!data) throw new Error(CANNOT_CHANGE)
  return mapPlan(data as Row)
}

/** Only a plan with no payments can be deleted; the database refuses the rest (23503). */
export async function deletePlan(id: string, isDemo = false): Promise<void> {
  if (offline(isDemo)) return demoDeletePlan(id)
  const { data, error } = await supabase.from('client_billing_plans').delete().eq('id', id).select('id')
  if (error) throw new Error(billingErrorMessage(error, 'Could not delete the plan.'))
  if (!data || data.length === 0) throw new Error(CANNOT_CHANGE)
}

// ── Payments ─────────────────────────────────────────────────────────────────

/**
 * The result of a payment write. `plan` is the plan reloaded after the server
 * moved its date; null when the payment is a one-off, or when the reload
 * failed, in which case `reloadFailed` is true and the write still landed.
 */
export interface PaymentWrite { payment: BillingPayment; plan: BillingPlan | null; reloadFailed: boolean }
export interface PaymentDelete { plan: BillingPlan | null; reloadFailed: boolean }

/** The plan after a write, or null with the flag set. Never throws: the write already happened. */
async function reloadPlan(planId: string | null): Promise<Pick<PaymentWrite, 'plan' | 'reloadFailed'>> {
  if (!planId) return { plan: null, reloadFailed: false }
  try {
    return { plan: await fetchPlan(planId), reloadFailed: false }
  } catch {
    return { plan: null, reloadFailed: true }
  }
}

/** Record a payment. When it is against a plan, the plan comes back with its new due date. */
export async function recordPayment(input: PaymentInput, isDemo = false): Promise<PaymentWrite> {
  if (offline(isDemo)) return demoRecordPayment(input)
  const { data, error } = await supabase
    .from('client_payments')
    .insert({
      client_id: input.clientId,
      plan_id: input.planId,
      amount_cents: input.amountCents,
      paid_on: input.paidOn,
      method: input.method,
      reference: input.reference,
      note: input.note,
    })
    .select(PAYMENT_COLUMNS)
    .single()
  if (error) throw new Error(billingErrorMessage(error, 'Could not record the payment.'))
  const payment = mapPayment(data as Row)
  return { payment, ...(await reloadPlan(payment.planId)) }
}

/** Correct the amount, date, method, reference or note. Moves no date. */
export async function updatePayment(
  id: string,
  patch: Partial<Pick<PaymentInput, 'amountCents' | 'paidOn' | 'method' | 'reference' | 'note'>>,
  isDemo = false,
): Promise<BillingPayment> {
  if (offline(isDemo)) return demoUpdatePayment(id, patch)
  const row: Row = {}
  if (patch.amountCents !== undefined) row.amount_cents = patch.amountCents
  if (patch.paidOn !== undefined) row.paid_on = patch.paidOn
  if (patch.method !== undefined) row.method = patch.method
  if (patch.reference !== undefined) row.reference = patch.reference
  if (patch.note !== undefined) row.note = patch.note
  const { data, error } = await supabase
    .from('client_payments').update(row).eq('id', id).select(PAYMENT_COLUMNS).maybeSingle()
  if (error) throw new Error(billingErrorMessage(error, 'Could not save the payment.'))
  if (!data) throw new Error(CANNOT_CHANGE)
  return mapPayment(data as Row)
}

/** Delete a payment. The server moves its plan's due date back; the plan comes back reloaded. */
export async function deletePayment(payment: BillingPayment, isDemo = false): Promise<PaymentDelete> {
  if (offline(isDemo)) return { plan: demoDeletePayment(payment.id), reloadFailed: false }
  const { data, error } = await supabase.from('client_payments').delete().eq('id', payment.id).select('id')
  if (error) throw new Error(billingErrorMessage(error, 'Could not delete the payment.'))
  if (!data || data.length === 0) throw new Error(CANNOT_CHANGE)
  return reloadPlan(payment.planId)
}

// ── Demo store ───────────────────────────────────────────────────────────────
//
// In memory, per tab, seeded relative to today so the KPI row always has an
// overdue client, one due this week and one paused.

interface DemoStore { people: DirectoryPerson[]; plans: BillingPlan[]; payments: BillingPayment[] }
let store: DemoStore | null = null
let seq = 0
const nextId = (p: string) => `demo-${p}-${++seq}`

function demo(): DemoStore {
  if (store) return store
  const today = todayLocal()
  const now = new Date().toISOString()
  const people: DirectoryPerson[] = [
    { id: 'demo-coach-1', role: 'coach', status: 'active', name: 'Coach Jordan', email: 'jordan@example.test', coachIds: [] },
    { id: 'demo-coach-2', role: 'coach', status: 'active', name: 'Coach Sam', email: 'sam@example.test', coachIds: [] },
    { id: 'demo-ath-1', role: 'athlete', status: 'active', name: 'Maya Torres', email: 'maya@example.test', coachIds: ['demo-coach-1'] },
    { id: 'demo-ath-2', role: 'athlete', status: 'active', name: 'Luis Herrera', email: 'luis@example.test', coachIds: ['demo-coach-1'] },
    { id: 'demo-ath-3', role: 'athlete', status: 'active', name: 'Priya Nair', email: 'priya@example.test', coachIds: ['demo-coach-2'] },
    { id: 'demo-ath-4', role: 'athlete', status: 'active', name: 'Evan Brooks', email: 'evan@example.test', coachIds: ['demo-coach-2'] },
    { id: 'demo-ath-5', role: 'athlete', status: 'active', name: 'Nora Kim', email: 'nora@example.test', coachIds: [] },
  ]
  const mk = (o: Partial<BillingPlan> & Pick<BillingPlan, 'clientId' | 'planName' | 'amountCents' | 'cycle'>): BillingPlan => {
    const nextDueDate = o.nextDueDate ?? today
    return {
      id: nextId('plan'), coachId: null, startDate: addDays(today, -120), nextDueDate, endDate: null,
      anchorDay: Number(nextDueDate.slice(8, 10)), status: 'active', paymentMethod: null, notes: null,
      createdAt: now, updatedAt: now, ...o,
    }
  }
  const plans: BillingPlan[] = [
    mk({ clientId: 'demo-ath-1', coachId: 'demo-coach-1', planName: 'Online coaching', amountCents: 25000, cycle: 'monthly', nextDueDate: addDays(today, 3), paymentMethod: 'Zen Planner' }),
    mk({ clientId: 'demo-ath-2', coachId: 'demo-coach-1', planName: 'In-person coaching', amountCents: 9000, cycle: 'weekly', nextDueDate: addDays(today, -9), paymentMethod: 'Venmo' }),
    mk({ clientId: 'demo-ath-3', coachId: 'demo-coach-2', planName: 'Meet prep', amountCents: 60000, cycle: 'quarterly', nextDueDate: addDays(today, 24), paymentMethod: 'Zen Planner' }),
    mk({ clientId: 'demo-ath-4', coachId: 'demo-coach-2', planName: 'Online coaching', amountCents: 25000, cycle: 'monthly', nextDueDate: addDays(today, 12), status: 'paused', notes: 'Paused for a shoulder rehab block.' }),
    mk({ clientId: 'demo-ath-5', planName: 'Gym membership', amountCents: 6500, cycle: 'monthly', nextDueDate: addDays(today, 18), paymentMethod: 'Cash' }),
  ]
  const payments: BillingPayment[] = []
  for (const p of plans) {
    for (let k = 1; k <= 3; k++) {
      const paidOn = advanceDate(p.nextDueDate as string, p.cycle, -k, p.anchorDay)
      payments.push({
        id: nextId('pay'), clientId: p.clientId, planId: p.id, amountCents: p.amountCents, paidOn,
        method: p.paymentMethod, reference: null, note: null,
        advancedFrom: paidOn, advancedTo: advanceDate(paidOn, p.cycle, 1, p.anchorDay),
        endedPlan: false, recordedBy: null, createdAt: now,
      })
    }
  }
  store = { people, plans, payments }
  return store
}

function demoPlan(id: string): BillingPlan {
  const p = demo().plans.find(x => x.id === id)
  if (!p) throw new Error('That plan does not exist.')
  return p
}

function demoCreatePlan(input: PlanInput): BillingPlan {
  const now = new Date().toISOString()
  const nextDueDate = input.nextDueDate ?? (input.status === 'active' ? input.startDate : null)
  const plan: BillingPlan = {
    id: nextId('plan'), clientId: input.clientId, coachId: input.coachId, planName: input.planName.trim(),
    amountCents: input.amountCents, cycle: input.cycle, startDate: input.startDate, nextDueDate,
    endDate: input.endDate, anchorDay: Number((nextDueDate ?? input.startDate).slice(8, 10)),
    status: input.status, paymentMethod: input.paymentMethod, notes: input.notes, createdAt: now, updatedAt: now,
  }
  demo().plans.unshift(plan)
  return { ...plan }
}

function demoUpdatePlan(id: string, patch: Partial<PlanInput>): BillingPlan {
  const p = demoPlan(id)
  const before = p.nextDueDate
  Object.assign(p, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)))
  if (p.nextDueDate && p.nextDueDate !== before) p.anchorDay = anchorAfterEdit(p.anchorDay, p.nextDueDate)
  p.updatedAt = new Date().toISOString()
  return { ...p }
}

function demoDeletePlan(id: string): void {
  const s = demo()
  if (s.payments.some(x => x.planId === id)) {
    throw new Error(billingErrorMessage({ code: '23503' }, ''))
  }
  s.plans = s.plans.filter(p => p.id !== id)
}

function demoRecordPayment(input: PaymentInput): PaymentWrite {
  const payment: BillingPayment = {
    id: nextId('pay'), clientId: input.clientId, planId: input.planId, amountCents: input.amountCents,
    paidOn: input.paidOn, method: input.method, reference: input.reference, note: input.note,
    advancedFrom: null, advancedTo: null, endedPlan: false, recordedBy: null, createdAt: new Date().toISOString(),
  }
  let plan: BillingPlan | null = null
  if (input.planId) {
    const p = demoPlan(input.planId)
    if (p.clientId !== input.clientId) throw new Error('That plan belongs to a different client.')
    if (p.cycle === 'one_time') {
      if (p.status === 'active' || p.status === 'paused') { p.status = 'ended'; payment.endedPlan = true }
    } else if (p.nextDueDate && p.status === 'active') {
      // 054: a payment on a paused or cancelled plan is recorded and moves nothing.
      payment.advancedFrom = p.nextDueDate
      payment.advancedTo = advanceDate(p.nextDueDate, p.cycle, 1, p.anchorDay)
      p.nextDueDate = payment.advancedTo
    }
    plan = { ...p }
  }
  demo().payments.unshift(payment)
  return { payment: { ...payment }, plan, reloadFailed: false }
}

function demoUpdatePayment(
  id: string,
  patch: Partial<Pick<PaymentInput, 'amountCents' | 'paidOn' | 'method' | 'reference' | 'note'>>,
): BillingPayment {
  const pay = demo().payments.find(x => x.id === id)
  if (!pay) throw new Error('That payment does not exist.')
  Object.assign(pay, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)))
  return { ...pay }
}

function demoDeletePayment(id: string): BillingPlan | null {
  const s = demo()
  const pay = s.payments.find(x => x.id === id)
  if (!pay) return null
  s.payments = s.payments.filter(x => x.id !== id)
  if (!pay.planId) return null
  const p = s.plans.find(x => x.id === pay.planId)
  if (!p) return null
  if (pay.endedPlan) {
    if (p.status === 'ended' && !s.payments.some(x => x.planId === p.id && x.endedPlan)) p.status = 'active'
  } else if (pay.advancedFrom) {
    p.nextDueDate = !p.nextDueDate || p.nextDueDate === pay.advancedTo
      ? pay.advancedFrom
      : advanceDate(p.nextDueDate, p.cycle, -1, p.anchorDay)
  }
  return { ...p }
}
