import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BILLING_CYCLES, CYCLE_LABELS, CYCLE_UNITS, PLAN_STATUSES, STATUS_LABELS,
  centsToInput, dollarsToCents, dueState, formatCents, formatDay, lifetimeValueCents,
  nextDueAfterPayment, overdueCents, primaryPlan, relativeDue, todayLocal, validatePayment, validatePlan,
} from '../../lib/billing'
import type {
  BillingCycle, BillingPayment, BillingPlan, DirectoryPerson, PaymentInput, PlanInput, PlanStatus,
} from '../../lib/billing'
import {
  createPlan, deletePayment, deletePlan, recordPayment, updatePayment, updatePlan,
} from '../../lib/billingApi'
import {
  DANGER, ErrorBox, Labeled, Notice, StatePill, ghostBtn, linkBtn, primaryBtn, sectionTitle, td, th,
} from './billingUi'

interface Props {
  isDemo: boolean
  canManage: boolean
  client: DirectoryPerson
  people: DirectoryPerson[]
  plans: BillingPlan[]
  payments: BillingPayment[]
  startWithNewPlan: boolean
  onBack: () => void
  onPlanSaved: (plan: BillingPlan) => void
  onPlanDeleted: (id: string) => void
  onPaymentSaved: (payment: BillingPayment, plan: BillingPlan | null) => void
  onPaymentDeleted: (id: string, plan: BillingPlan | null) => void
}

interface PlanForm {
  planName: string; amount: string; cycle: BillingCycle; coachId: string
  startDate: string; nextDueDate: string; endDate: string; status: PlanStatus
  paymentMethod: string; notes: string
}

interface PayForm { planId: string; amount: string; paidOn: string; method: string; reference: string; note: string }

const blankOrNull = (s: string) => (s.trim() ? s.trim() : null)

/** The write landed but the plan did not come back, so the due date on screen may be stale. */
const RELOAD_FAILED = 'Saved. The list could not refresh, reload to see the new due date.'
const RELOAD_FAILED_DELETE = 'Deleted. The list could not refresh, reload to see the new due date.'

/**
 * One client's billing: their plans, and every payment on record.
 *
 * Recording a payment against an active plan moves that plan's next due date
 * one cycle, on the server (053, 054). This screen previews the move before
 * saving and shows the server's answer after, so what the person reads is
 * what the database did. Deleting a payment moves the date back the same way.
 * A payment on a paused plan is recorded and moves nothing.
 */
export default function ClientBillingDetail({
  isDemo, canManage, client, people, plans, payments, startWithNewPlan,
  onBack, onPlanSaved, onPlanDeleted, onPaymentSaved, onPaymentDeleted,
}: Props) {
  const today = todayLocal()
  const coaches = useMemo(() => people.filter(p => p.role !== 'athlete' && p.status === 'active'), [people])
  const nameOf = useMemo(() => new Map(people.map(p => [p.id, p.name])), [people])
  // Only a coach the select can show; otherwise the form would read "No coach"
  // while Save submitted a hidden id.
  const defaultCoach = client.coachIds.find(id => coaches.some(c => c.id === id)) ?? ''

  const sortedPlans = useMemo(() => {
    const first = primaryPlan(plans)
    return [...plans].sort((a, b) => (a.id === first?.id ? -1 : b.id === first?.id ? 1 : b.startDate.localeCompare(a.startDate)))
  }, [plans])
  const sortedPayments = useMemo(
    () => [...payments].sort((a, b) => b.paidOn.localeCompare(a.paidOn) || b.createdAt.localeCompare(a.createdAt)),
    [payments],
  )
  const planById = useMemo(() => new Map(plans.map(p => [p.id, p])), [plans])
  const defaultPlan = primaryPlan(plans.filter(p => p.status === 'active')) ?? null

  const [error, setError]   = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy]     = useState(false)

  // ── Plan form ────────────────────────────────────────────────────────────
  const emptyPlan = (): PlanForm => ({
    planName: '', amount: '', cycle: 'monthly', coachId: defaultCoach, startDate: today,
    nextDueDate: '', endDate: '', status: 'active', paymentMethod: '', notes: '',
  })
  const [planEditId, setPlanEditId] = useState<string | 'new' | null>(startWithNewPlan && canManage ? 'new' : null)
  const [planForm, setPlanForm] = useState<PlanForm>(emptyPlan)
  const planNameRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (planEditId !== null) planNameRef.current?.focus() }, [planEditId])

  const openNewPlan = () => { setPlanForm(emptyPlan()); setPlanEditId('new'); setError(null); setNotice(null) }
  const openEditPlan = (p: BillingPlan) => {
    setPlanForm({
      planName: p.planName, amount: centsToInput(p.amountCents), cycle: p.cycle, coachId: p.coachId ?? '',
      startDate: p.startDate, nextDueDate: p.nextDueDate ?? '', endDate: p.endDate ?? '', status: p.status,
      paymentMethod: p.paymentMethod ?? '', notes: p.notes ?? '',
    })
    setPlanEditId(p.id); setError(null); setNotice(null)
  }

  const savePlan = async () => {
    setError(null); setNotice(null)
    const cents = dollarsToCents(planForm.amount)
    const input: PlanInput = {
      clientId: client.id,
      coachId: planForm.coachId || null,
      planName: planForm.planName,
      amountCents: cents ?? -1,
      cycle: planForm.cycle,
      startDate: planForm.startDate,
      nextDueDate: planForm.nextDueDate || null,
      endDate: planForm.endDate || null,
      status: planForm.status,
      paymentMethod: blankOrNull(planForm.paymentMethod),
      notes: blankOrNull(planForm.notes),
    }
    const problem = validatePlan(input, planEditId === 'new' ? null : planById.get(planEditId as string) ?? null)
    if (problem) { setError(problem); return }
    setBusy(true)
    try {
      const saved = planEditId === 'new' ? await createPlan(input, isDemo) : await updatePlan(planEditId as string, input, isDemo)
      onPlanSaved(saved)
      setNotice(planEditId === 'new'
        ? `Added ${saved.planName}.${saved.nextDueDate ? ` First payment due ${formatDay(saved.nextDueDate)}.` : ''}`
        : `Saved ${saved.planName}.`)
      setPlanEditId(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the plan.')
    } finally { setBusy(false) }
  }

  const setStatus = async (p: BillingPlan, status: PlanStatus) => {
    const verb = status === 'paused' ? 'Pause' : status === 'cancelled' ? 'Cancel' : 'Resume'
    if (status === 'cancelled' && !confirm(`Cancel ${p.planName} for ${client.name}? Payments stay on record. You can resume it later.`)) return
    setError(null); setNotice(null); setBusy(true)
    try {
      const saved = await updatePlan(p.id, { status }, isDemo)
      onPlanSaved(saved)
      setNotice(`${verb === 'Resume' ? 'Resumed' : verb === 'Pause' ? 'Paused' : 'Cancelled'} ${saved.planName}.${status === 'active' && saved.nextDueDate && saved.nextDueDate < today ? ` Its due date, ${formatDay(saved.nextDueDate)}, has passed: edit the plan if the next payment should be later.` : ''}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change the plan.')
    } finally { setBusy(false) }
  }

  const removePlan = async (p: BillingPlan) => {
    if (!confirm(`Delete ${p.planName}? Use this only for a plan added by mistake.`)) return
    setError(null); setNotice(null); setBusy(true)
    try {
      await deletePlan(p.id, isDemo)
      onPlanDeleted(p.id)
      if (planEditId === p.id) setPlanEditId(null)
      setNotice(`Deleted ${p.planName}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the plan.')
    } finally { setBusy(false) }
  }

  // ── Payment form ─────────────────────────────────────────────────────────
  const emptyPay = (plan: BillingPlan | null): PayForm => ({
    planId: plan?.id ?? '', amount: plan ? centsToInput(plan.amountCents) : '', paidOn: today,
    method: plan?.paymentMethod ?? '', reference: '', note: '',
  })
  const [payEditId, setPayEditId] = useState<string | 'new' | null>(null)
  const [payForm, setPayForm] = useState<PayForm>(() => emptyPay(defaultPlan))
  const payPlanRef = useRef<HTMLSelectElement>(null)
  const payAmountRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (payEditId === 'new') payPlanRef.current?.focus()
    else if (payEditId !== null) payAmountRef.current?.focus()
  }, [payEditId])

  // Ended and cancelled plans are history; only active and paused ones take a
  // payment. A correction keeps showing the plan it is on, whatever its state.
  const payablePlans = useMemo(
    () => sortedPlans.filter(p => p.status === 'active' || p.status === 'paused' || p.id === payForm.planId),
    [sortedPlans, payForm.planId],
  )

  // If the plan list loads or changes while no form is open, keep the default sensible.
  useEffect(() => { if (payEditId === null) setPayForm(emptyPay(defaultPlan)) }, [defaultPlan?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const openRecord = (plan: BillingPlan | null) => { setPayForm(emptyPay(plan)); setPayEditId('new'); setError(null); setNotice(null) }
  const openEditPay = (p: BillingPayment) => {
    setPayForm({ planId: p.planId ?? '', amount: centsToInput(p.amountCents), paidOn: p.paidOn, method: p.method ?? '', reference: p.reference ?? '', note: p.note ?? '' })
    setPayEditId(p.id); setError(null); setNotice(null)
  }

  const payPlan = payForm.planId ? planById.get(payForm.planId) ?? null : null
  const preview = payEditId === 'new' && payPlan ? (
    payPlan.cycle === 'one_time'
      ? (payPlan.status === 'active' || payPlan.status === 'paused' ? 'This settles the one-time plan and marks it ended.' : null)
      : payPlan.status === 'paused' ? `${payPlan.planName} is paused: the payment is recorded and the due date does not move.`
      : payPlan.status === 'active' && payPlan.nextDueDate ? `Next due moves from ${formatDay(payPlan.nextDueDate)} to ${formatDay(nextDueAfterPayment(payPlan))}.` : null
  ) : null

  const savePayment = async () => {
    setError(null); setNotice(null)
    const cents = dollarsToCents(payForm.amount)
    const input: PaymentInput = {
      clientId: client.id,
      planId: payForm.planId || null,
      amountCents: cents ?? -1,
      paidOn: payForm.paidOn,
      method: blankOrNull(payForm.method),
      reference: blankOrNull(payForm.reference),
      note: blankOrNull(payForm.note),
    }
    const problem = validatePayment(input, today)
    if (problem) { setError(problem); return }
    setBusy(true)
    try {
      if (payEditId === 'new') {
        const { payment, plan, reloadFailed } = await recordPayment(input, isDemo)
        // The payment is on the server either way; show it so a retry cannot record it twice.
        onPaymentSaved(payment, plan)
        setNotice(reloadFailed ? RELOAD_FAILED : `Recorded ${formatCents(payment.amountCents)} paid ${formatDay(payment.paidOn)}.${
          plan && payment.advancedTo ? ` ${plan.planName} is next due ${formatDay(plan.nextDueDate)}.`
            : plan && payment.endedPlan ? ` ${plan.planName} is settled.`
            : plan && plan.status === 'paused' ? ` ${plan.planName} is paused, so its due date did not move.` : ''}`)
      } else {
        const payment = await updatePayment(payEditId as string, {
          amountCents: input.amountCents, paidOn: input.paidOn, method: input.method, reference: input.reference, note: input.note,
        }, isDemo)
        onPaymentSaved(payment, null)
        setNotice('Payment corrected. Due dates are unchanged.')
      }
      setPayEditId(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the payment.')
    } finally { setBusy(false) }
  }

  const removePayment = async (p: BillingPayment) => {
    const plan = p.planId ? planById.get(p.planId) : null
    const effect = plan && p.advancedFrom
      ? ` ${plan.planName} moves back one cycle, so its next due date is earlier.`
      : plan && p.endedPlan ? ` ${plan.planName} reopens as unpaid.` : ''
    if (!confirm(`Delete the ${formatCents(p.amountCents)} payment from ${formatDay(p.paidOn)}?${effect}`)) return
    setError(null); setNotice(null); setBusy(true)
    try {
      const { plan: updated, reloadFailed } = await deletePayment(p, isDemo)
      // The row is gone on the server either way; drop it so the screen does not keep a deleted payment.
      onPaymentDeleted(p.id, updated)
      if (payEditId === p.id) setPayEditId(null)
      setNotice(reloadFailed ? RELOAD_FAILED_DELETE : `Deleted the ${formatCents(p.amountCents)} payment.${
        updated && p.advancedFrom ? ` ${updated.planName} is now due ${formatDay(updated.nextDueDate)}.`
          : updated && p.endedPlan ? ` ${updated.planName} is open again.` : ''}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the payment.')
    } finally { setBusy(false) }
  }

  const lifetime = lifetimeValueCents(payments, client.id)
  const owed = plans.reduce((s, p) => s + overdueCents(p, today), 0)
  const assigned = client.coachIds.map(id => nameOf.get(id)).filter(Boolean).join(', ')

  return (
    <div style={{ padding: '1.5rem 2rem 2rem' }}>
      <button onClick={onBack} style={{ ...linkBtn, padding: 0, marginBottom: '1rem' }}>← All clients</button>

      {/* Header */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.5rem', alignItems: 'flex-end', justifyContent: 'space-between', paddingBottom: '1.5rem', borderBottom: '1px solid var(--surface)' }}>
        <div>
          <h2 style={{ color: 'var(--text)', fontSize: '1.1rem', fontWeight: 900, margin: 0 }}>{client.name}</h2>
          <div style={{ color: 'var(--text-3)', fontSize: '.7rem', marginTop: '.25rem' }}>
            {client.email}{assigned ? ` · Coached by ${assigned}` : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: '2rem' }}>
          <Stat label="Total paid" value={formatCents(lifetime)} />
          <Stat label="Owed now" value={formatCents(owed)} danger={owed > 0} />
          <Stat label="Payments" value={String(payments.length)} />
        </div>
      </div>

      {(error || notice) && (
        <div style={{ marginTop: '1rem' }}>{error ? <ErrorBox>{error}</ErrorBox> : <Notice>{notice}</Notice>}</div>
      )}

      {/* Plans */}
      <section style={{ marginTop: '1.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem' }}>
          <h3 style={{ ...sectionTitle, margin: 0 }}>Plans</h3>
          {canManage && planEditId === null && <button onClick={openNewPlan} style={ghostBtn}>Add a plan</button>}
        </div>

        {canManage && planEditId !== null && (
          <div style={{ marginTop: '1rem', padding: '1rem', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '.35rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '.75rem' }}>
              <Labeled label="Plan name">
                <input ref={planNameRef} className="field" value={planForm.planName} onChange={(e) => setPlanForm({ ...planForm, planName: e.target.value })} placeholder="Online coaching" maxLength={120} />
              </Labeled>
              <Labeled label="Amount per cycle">
                <input className="field" value={planForm.amount} onChange={(e) => setPlanForm({ ...planForm, amount: e.target.value })} placeholder="250.00" inputMode="decimal" />
              </Labeled>
              <Labeled label="Billing cycle">
                <select className="field" value={planForm.cycle} onChange={(e) => setPlanForm({ ...planForm, cycle: e.target.value as BillingCycle })}>
                  {BILLING_CYCLES.map(c => <option key={c} value={c}>{CYCLE_LABELS[c]}</option>)}
                </select>
              </Labeled>
              <Labeled label="Coach">
                <select className="field" value={planForm.coachId} onChange={(e) => setPlanForm({ ...planForm, coachId: e.target.value })}>
                  <option value="">No coach</option>
                  {coaches.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Labeled>
              <Labeled label="Start date">
                <input className="field" type="date" value={planForm.startDate} onChange={(e) => setPlanForm({ ...planForm, startDate: e.target.value })} />
              </Labeled>
              <Labeled label={planEditId === 'new' ? 'First payment due' : 'Next due'}>
                <input className="field" type="date" value={planForm.nextDueDate} min={planForm.startDate} onChange={(e) => setPlanForm({ ...planForm, nextDueDate: e.target.value })} />
              </Labeled>
              <Labeled label="End date (optional)">
                <input className="field" type="date" value={planForm.endDate} min={planForm.startDate} onChange={(e) => setPlanForm({ ...planForm, endDate: e.target.value })} />
              </Labeled>
              {planEditId !== 'new' && (
                <Labeled label="Status">
                  <select className="field" value={planForm.status} onChange={(e) => setPlanForm({ ...planForm, status: e.target.value as PlanStatus })}>
                    {PLAN_STATUSES.map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
                  </select>
                </Labeled>
              )}
              <Labeled label="Where they pay">
                <input className="field" value={planForm.paymentMethod} onChange={(e) => setPlanForm({ ...planForm, paymentMethod: e.target.value })} placeholder="Zen Planner, Venmo, cash" maxLength={120} />
              </Labeled>
            </div>
            <Labeled label="Notes (staff only, never shown to the client)" style={{ marginTop: '.75rem' }}>
              <textarea className="field" rows={2} value={planForm.notes} onChange={(e) => setPlanForm({ ...planForm, notes: e.target.value })} maxLength={2000} placeholder="Anything worth remembering about this plan" />
            </Labeled>
            {planEditId === 'new' && !planForm.nextDueDate && (
              <p style={{ color: 'var(--text-3)', fontSize: '.7rem', margin: '.5rem 0 0' }}>Leave the first payment date blank and it is due on the start date.</p>
            )}
            <div style={{ display: 'flex', gap: '.5rem', marginTop: '1rem' }}>
              <button onClick={savePlan} disabled={busy} style={primaryBtn(busy)}>{busy ? 'Saving…' : planEditId === 'new' ? 'Add plan' : 'Save plan'}</button>
              <button onClick={() => setPlanEditId(null)} style={ghostBtn}>Cancel</button>
            </div>
          </div>
        )}

        {sortedPlans.length === 0 ? (
          <p style={{ color: 'var(--text-3)', fontSize: '.82rem', margin: '1rem 0 0' }}>
            {client.name} has no plan yet.{canManage ? ' Add one to start tracking due dates.' : ''}
          </p>
        ) : (
          <div style={{ display: 'grid', gap: '.75rem', marginTop: '1rem' }}>
            {sortedPlans.map(p => {
              const state = dueState(p, today)
              const hasPayments = payments.some(x => x.planId === p.id)
              return (
                <div key={p.id} style={{ border: '1px solid var(--border)', borderRadius: '.35rem', padding: '1rem', display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'flex-start', justifyContent: 'space-between' }}>
                  <div style={{ minWidth: 220, flex: '1 1 260px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '.5rem', flexWrap: 'wrap' }}>
                      <span style={{ color: 'var(--text)', fontWeight: 700, fontSize: '.82rem' }}>{p.planName}</span>
                      <StatePill state={state} />
                    </div>
                    <div style={{ color: 'var(--text-2)', fontSize: '.82rem', marginTop: '.25rem' }}>
                      {formatCents(p.amountCents)} / {CYCLE_UNITS[p.cycle]} · {CYCLE_LABELS[p.cycle]}
                    </div>
                    <div style={{ color: 'var(--text-3)', fontSize: '.7rem', marginTop: '.25rem', lineHeight: 1.6 }}>
                      Started {formatDay(p.startDate)}{p.endDate ? ` · Ends ${formatDay(p.endDate)}` : ''}
                      {p.coachId ? ` · ${nameOf.get(p.coachId) ?? 'Unknown coach'}` : ''}
                      {p.paymentMethod ? ` · Pays via ${p.paymentMethod}` : ''}
                    </div>
                    {p.notes && <div style={{ color: 'var(--text-3)', fontSize: '.7rem', marginTop: '.25rem', whiteSpace: 'pre-wrap' }}>{p.notes}</div>}
                  </div>
                  <div style={{ textAlign: 'right', minWidth: 160 }}>
                    <div style={labelSmall}>{p.cycle === 'one_time' && p.status === 'ended' ? 'Settled' : 'Next due'}</div>
                    {p.status === 'active' && p.nextDueDate && !(p.endDate && p.nextDueDate > p.endDate) ? (
                      <>
                        <div style={{ color: state === 'overdue' ? DANGER : 'var(--text)', fontWeight: 700, fontSize: '.82rem' }}>{formatDay(p.nextDueDate)}</div>
                        <div style={{ color: state === 'overdue' ? DANGER : 'var(--text-3)', fontSize: '.7rem' }}>
                          {relativeDue(p.nextDueDate, today)}{state === 'overdue' ? ` · ${formatCents(overdueCents(p, today))} owed` : ''}
                        </div>
                      </>
                    ) : (
                      <div style={{ color: 'var(--text-3)', fontSize: '.82rem' }}>
                        {p.status === 'active' && p.endDate && p.nextDueDate && p.nextDueDate > p.endDate ? 'Paid through the end date' : STATUS_LABELS[p.status]}
                      </div>
                    )}
                    {canManage && (
                      <div style={{ marginTop: '.5rem', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {p.status !== 'cancelled' && p.status !== 'ended' && <button onClick={() => openRecord(p)} style={linkBtn}>Record payment</button>}
                        <button onClick={() => openEditPlan(p)} style={linkBtn}>Edit</button>
                        {p.status === 'active' && <button onClick={() => setStatus(p, 'paused')} disabled={busy} style={linkBtn}>Pause</button>}
                        {(p.status === 'paused' || p.status === 'cancelled') && <button onClick={() => setStatus(p, 'active')} disabled={busy} style={linkBtn}>Resume</button>}
                        {(p.status === 'active' || p.status === 'paused') && <button onClick={() => setStatus(p, 'cancelled')} disabled={busy} style={{ ...linkBtn, color: DANGER }}>Cancel plan</button>}
                        {!hasPayments && <button onClick={() => removePlan(p)} disabled={busy} style={{ ...linkBtn, color: DANGER }}>Delete</button>}
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Payments */}
      <section style={{ marginTop: '2rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem' }}>
          <h3 style={{ ...sectionTitle, margin: 0 }}>Payment history</h3>
          {canManage && payEditId === null && <button onClick={() => openRecord(defaultPlan)} style={primaryBtn()}>Record a payment</button>}
        </div>

        {canManage && payEditId !== null && (
          <div style={{ marginTop: '1rem', padding: '1rem', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '.35rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '.75rem' }}>
              <Labeled label="Against plan">
                <select
                  ref={payPlanRef}
                  className="field"
                  value={payForm.planId}
                  disabled={payEditId !== 'new'}
                  onChange={(e) => {
                    const plan = planById.get(e.target.value) ?? null
                    setPayForm({ ...payForm, planId: e.target.value, amount: plan ? centsToInput(plan.amountCents) : payForm.amount, method: plan?.paymentMethod ?? payForm.method })
                  }}
                >
                  <option value="">No plan (one-off payment)</option>
                  {payablePlans.map(p => <option key={p.id} value={p.id}>{p.planName} · {formatCents(p.amountCents)} / {CYCLE_UNITS[p.cycle]}{p.status !== 'active' ? ` (${STATUS_LABELS[p.status]})` : ''}</option>)}
                </select>
              </Labeled>
              <Labeled label="Amount paid">
                <input ref={payAmountRef} className="field" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} placeholder="250.00" inputMode="decimal" />
              </Labeled>
              <Labeled label="Paid on">
                <input className="field" type="date" value={payForm.paidOn} max={today} onChange={(e) => setPayForm({ ...payForm, paidOn: e.target.value })} />
              </Labeled>
              <Labeled label="Method">
                <input className="field" value={payForm.method} onChange={(e) => setPayForm({ ...payForm, method: e.target.value })} placeholder="Zen Planner, Venmo, cash" maxLength={120} />
              </Labeled>
              <Labeled label="Reference (optional)">
                <input className="field" value={payForm.reference} onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })} placeholder="Receipt or transaction ID" maxLength={200} />
              </Labeled>
            </div>
            <Labeled label="Note (optional)" style={{ marginTop: '.75rem' }}>
              <input className="field" value={payForm.note} onChange={(e) => setPayForm({ ...payForm, note: e.target.value })} maxLength={2000} placeholder="Paid two weeks late, waived the fee" />
            </Labeled>
            {preview && <p style={{ color: 'var(--text-2)', fontSize: '.7rem', margin: '.5rem 0 0' }}>{preview}</p>}
            {payEditId === 'new' && sortedPlans.some(p => p.status === 'ended' || p.status === 'cancelled') && (
              <p style={{ color: 'var(--text-3)', fontSize: '.7rem', margin: '.5rem 0 0' }}>Ended and cancelled plans are not listed. A payment on a paused plan is recorded without moving its due date.</p>
            )}
            {payEditId !== 'new' && <p style={{ color: 'var(--text-3)', fontSize: '.7rem', margin: '.5rem 0 0' }}>Correcting a payment does not move any due date. To put it on a different plan, delete it and record it again.</p>}
            <div style={{ display: 'flex', gap: '.5rem', marginTop: '1rem' }}>
              <button onClick={savePayment} disabled={busy} style={primaryBtn(busy)}>{busy ? 'Saving…' : payEditId === 'new' ? 'Record payment' : 'Save correction'}</button>
              <button onClick={() => setPayEditId(null)} style={ghostBtn}>Cancel</button>
            </div>
          </div>
        )}

        {sortedPayments.length === 0 ? (
          <p style={{ color: 'var(--text-3)', fontSize: '.82rem', margin: '1rem 0 0' }}>No payments recorded for {client.name} yet.</p>
        ) : (
          <div style={{ overflowX: 'auto', marginTop: '1rem' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '.82rem' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)' }}>
                  <th style={th}>Paid on</th>
                  <th style={th}>Plan</th>
                  <th style={{ ...th, textAlign: 'right' }}>Amount</th>
                  <th style={th}>Method</th>
                  <th style={th}>Covered</th>
                  <th style={th}></th>
                </tr>
              </thead>
              <tbody>
                {sortedPayments.map(p => {
                  const plan = p.planId ? planById.get(p.planId) : null
                  return (
                    <tr key={p.id} style={{ borderBottom: '1px solid var(--surface-2)' }}>
                      <td style={{ ...td, whiteSpace: 'nowrap', color: 'var(--text)' }}>{formatDay(p.paidOn)}</td>
                      <td style={td}>{plan ? plan.planName : <span style={{ color: 'var(--text-4)' }}>One-off</span>}</td>
                      <td style={{ ...td, textAlign: 'right', color: 'var(--text)', fontWeight: 700, whiteSpace: 'nowrap' }}>{formatCents(p.amountCents)}</td>
                      <td style={td}>
                        {p.method ?? <span style={{ color: 'var(--text-4)' }}>Not noted</span>}
                        {p.reference && <div style={{ color: 'var(--text-3)', fontSize: '.7rem' }}>Ref {p.reference}</div>}
                        {p.note && <div style={{ color: 'var(--text-3)', fontSize: '.7rem' }}>{p.note}</div>}
                      </td>
                      <td style={{ ...td, whiteSpace: 'nowrap', fontSize: '.7rem', color: 'var(--text-3)' }}>
                        {p.advancedFrom ? `Due ${formatDay(p.advancedFrom)}` : p.endedPlan ? 'Settled the plan' : ''}
                      </td>
                      <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {canManage && (
                          <>
                            <button onClick={() => openEditPay(p)} style={linkBtn}>Correct</button>
                            <button onClick={() => removePayment(p)} disabled={busy} style={{ ...linkBtn, color: DANGER }}>Delete</button>
                          </>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

const labelSmall: React.CSSProperties = {
  color: 'var(--text-3)', fontSize: '.55rem', fontWeight: 700, letterSpacing: '.15em', textTransform: 'uppercase', marginBottom: '.25rem',
}

function Stat({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <div>
      <div style={labelSmall}>{label}</div>
      <div style={{ color: danger ? DANGER : 'var(--text)', fontSize: '1.1rem', fontWeight: 900 }}>{value}</div>
    </div>
  )
}
