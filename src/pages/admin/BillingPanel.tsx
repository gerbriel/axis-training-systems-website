import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  buildClientRows, CLIENT_FILTERS, CYCLE_UNITS, FILTER_LABELS, formatCents, formatDay,
  matchesFilter, matchesSearch, relativeDue, sortClientRows, summarizeBilling, todayLocal,
} from '../../lib/billing'
import type { BillingPayment, BillingPlan, ClientFilter, DirectoryPerson } from '../../lib/billing'
import { fetchBillingDirectory, fetchBillingPayments, fetchBillingPlans } from '../../lib/billingApi'
import ClientBillingDetail from './ClientBillingDetail'
import {
  ACCENT, DANGER, Empty, ErrorBox, Labeled, StatePill, Tile, chip, ghostBtn, primaryBtn, td, th,
} from './billingUi'

/**
 * Sales > Clients. What each client pays, when it is due, and what has come in.
 *
 * RECORDS ONLY. Nobody is charged from here; the copy says so once, above the
 * list, because the first question a new sales hire asks is "does this bill
 * them". Payment happens in Zen Planner, Venmo or cash, and the person who
 * took it records it here.
 *
 * Gated by SalesPanel on view_billing / manage_billing. `canManage` hides the
 * write controls for a view-only holder; RLS (053) is what actually refuses.
 */
export default function BillingPanel({ isDemo = false, canManage }: { isDemo?: boolean; canManage: boolean }) {
  const [people, setPeople]     = useState<DirectoryPerson[]>([])
  const [plans, setPlans]       = useState<BillingPlan[]>([])
  const [payments, setPayments] = useState<BillingPayment[]>([])
  const [loading, setLoading]   = useState(true)
  const [error, setError]       = useState<string | null>(null)
  const [filter, setFilter]     = useState<ClientFilter>('all')
  const [query, setQuery]       = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [startNewPlan, setStartNewPlan] = useState(false)
  const [picking, setPicking]   = useState(false)
  const [pickId, setPickId]     = useState('')

  const today = todayLocal()

  const refresh = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const [d, pl, pa] = await Promise.all([
        fetchBillingDirectory(isDemo), fetchBillingPlans(isDemo), fetchBillingPayments(isDemo),
      ])
      setPeople(d); setPlans(pl); setPayments(pa)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load billing.')
    } finally { setLoading(false) }
  }, [isDemo])

  useEffect(() => { refresh() }, [refresh])

  const clients = useMemo(() => people.filter(p => p.role === 'athlete'), [people])
  const nameOf = useMemo(() => new Map(people.map(p => [p.id, p.name])), [people])
  const summary = useMemo(() => summarizeBilling(plans, payments, today), [plans, payments, today])
  const rows = useMemo(() => sortClientRows(buildClientRows(clients, plans, payments, today)), [clients, plans, payments, today])
  const visible = rows.filter(r => matchesFilter(r, filter) && matchesSearch(r, query, r.coachId ? nameOf.get(r.coachId) : null))
  const counts = useMemo(() => {
    const out = {} as Record<ClientFilter, number>
    for (const f of CLIENT_FILTERS) out[f] = rows.filter(r => matchesFilter(r, f)).length
    return out
  }, [rows])

  // Clients with nothing on record yet, for the "Add a client" picker.
  const unbilled = useMemo(() => {
    const billed = new Set(rows.map(r => r.client.id))
    return clients.filter(c => !billed.has(c.id) && c.status !== 'suspended')
  }, [clients, rows])

  const selectedPerson = selected ? people.find(p => p.id === selected) ?? null : null

  // ── Detail ────────────────────────────────────────────────────────────────
  if (selectedPerson) {
    return (
      <ClientBillingDetail
        isDemo={isDemo}
        canManage={canManage}
        client={selectedPerson}
        people={people}
        plans={plans.filter(p => p.clientId === selectedPerson.id)}
        payments={payments.filter(p => p.clientId === selectedPerson.id)}
        startWithNewPlan={startNewPlan}
        onBack={() => { setSelected(null); setStartNewPlan(false) }}
        onPlanSaved={(plan) => setPlans(prev => prev.some(p => p.id === plan.id) ? prev.map(p => (p.id === plan.id ? plan : p)) : [plan, ...prev])}
        onPlanDeleted={(id) => setPlans(prev => prev.filter(p => p.id !== id))}
        onPaymentSaved={(payment, plan) => {
          setPayments(prev => prev.some(p => p.id === payment.id) ? prev.map(p => (p.id === payment.id ? payment : p)) : [payment, ...prev])
          if (plan) setPlans(prev => prev.map(p => (p.id === plan.id ? plan : p)))
        }}
        onPaymentDeleted={(id, plan) => {
          setPayments(prev => prev.filter(p => p.id !== id))
          if (plan) setPlans(prev => prev.map(p => (p.id === plan.id ? plan : p)))
        }}
      />
    )
  }

  // ── List ──────────────────────────────────────────────────────────────────
  return (
    <>
      {isDemo && (
        <div style={{ background: '#2d2500', borderBottom: '1px solid #5c4800', padding: '.625rem 2rem', display: 'flex', alignItems: 'center', gap: '.75rem' }}>
          <span style={{ color: 'var(--text)', fontSize: '.65rem', fontWeight: 900, letterSpacing: '.25em', textTransform: 'uppercase' }}>Demo Mode</span>
          <span style={{ color: '#7a6500', fontSize: '.75rem' }}>Sample clients and payments. Edits are in-memory.</span>
        </div>
      )}

      <div style={{ padding: '1.5rem 2rem 0' }}>
        <p style={{ color: 'var(--text-3)', fontSize: '.82rem', margin: 0, maxWidth: 640, lineHeight: 1.5 }}>
          A record of what each client pays and when. Axis does not charge anyone: take the payment in Zen Planner, Venmo or cash, then record it here and the next due date moves forward one cycle.
        </p>
      </div>

      {error && <div style={{ padding: '1.5rem 2rem 0' }}><ErrorBox>{error} <button onClick={refresh} style={{ ...ghostBtn, padding: '.25rem .5rem', marginLeft: '.5rem' }}>Try again</button></ErrorBox></div>}

      {loading ? (
        <Empty>Loading client billing…</Empty>
      ) : !error && (
        <>
          {/* KPI row. Every count is clients, never plans; the sub line carries the money. */}
          <div style={{ padding: '1.5rem 2rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '1rem' }}>
            <Tile label="Monthly recurring" value={formatCents(summary.mrrCents)} sub="Active plans, per month" />
            <Tile label="Active paying clients" value={String(summary.activeClients)} />
            <Tile
              label="Clients overdue"
              value={String(summary.overdueCount)}
              sub={summary.overdueCount ? `${formatCents(summary.overdueCents)} owed` : 'Nobody is behind'}
              tone={summary.overdueCount ? 'danger' : undefined}
            />
            <Tile label="Clients due in 7 days" value={String(summary.due7Count)} sub={`${formatCents(summary.due7Cents)} expected`} />
            <Tile label="Clients due in 30 days" value={String(summary.due30Count)} sub={`${formatCents(summary.due30Cents)} expected`} />
            <Tile label="Collected this month" value={formatCents(summary.collectedThisMonthCents)} />
          </div>

          {/* Filters + search + add */}
          <div style={{ padding: '0 2rem 1rem', display: 'flex', flexWrap: 'wrap', gap: '.75rem', alignItems: 'center', borderBottom: '1px solid var(--surface)' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.35rem' }} role="tablist" aria-label="Filter clients">
              {CLIENT_FILTERS.map(f => (
                <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} style={chip(filter === f)}>
                  {FILTER_LABELS[f]} <span style={{ color: filter === f ? 'rgba(255,255,255,.7)' : f === 'overdue' && counts[f] ? DANGER : 'var(--text-4)', marginLeft: '.25rem' }}>{counts[f]}</span>
                </button>
              ))}
            </div>
            <input
              className="field"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, email, plan or coach"
              aria-label="Search clients"
              style={{ flex: '1 1 220px', maxWidth: 320 }}
            />
            {canManage && (
              <button onClick={() => { setPicking(v => !v); setPickId('') }} style={{ ...primaryBtn(), marginLeft: 'auto' }}>
                {picking ? 'Close' : 'Add a client'}
              </button>
            )}
          </div>

          {canManage && picking && (
            <div style={{ padding: '1rem 2rem', borderBottom: '1px solid var(--surface)', display: 'flex', flexWrap: 'wrap', gap: '.75rem', alignItems: 'flex-end' }}>
              {unbilled.length === 0 ? (
                <p style={{ color: 'var(--text-3)', fontSize: '.82rem', margin: 0 }}>
                  Every client account already has billing on record. To bill someone new, add them as a client first, then come back here.
                </p>
              ) : (
                <>
                  <Labeled label="Client" style={{ flex: '1 1 260px', maxWidth: 420 }}>
                    <select className="field" value={pickId} onChange={(e) => setPickId(e.target.value)}>
                      <option value="">Choose a client</option>
                      {unbilled.map(c => <option key={c.id} value={c.id}>{c.name}{c.email && c.email !== c.name ? ` (${c.email})` : ''}</option>)}
                    </select>
                  </Labeled>
                  <button
                    disabled={!pickId}
                    onClick={() => { setSelected(pickId); setStartNewPlan(true); setPicking(false) }}
                    style={primaryBtn(!pickId)}
                  >
                    Set up a plan
                  </button>
                </>
              )}
            </div>
          )}

          {/* Client list */}
          {rows.length === 0 ? (
            <Empty>
              No client billing on record yet.{canManage ? ' Use Add a client to set up the first plan.' : ' Someone with billing access can set up the first plan.'}
            </Empty>
          ) : visible.length === 0 ? (
            <Empty>
              No clients match {query.trim() ? `"${query.trim()}"` : 'this filter'}{filter !== 'all' ? ` under ${FILTER_LABELS[filter]}` : ''}.
            </Empty>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '.82rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    <th style={{ ...th, paddingLeft: '2rem' }}>Client</th>
                    <th style={th}>Coach</th>
                    <th style={th}>Plan</th>
                    <th style={{ ...th, textAlign: 'right' }}>Amount</th>
                    <th style={th}>Next due</th>
                    <th style={th}>Status</th>
                    <th style={{ ...th, textAlign: 'right', paddingRight: '2rem' }}>Total paid</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map(r => (
                    // The whole row opens the client for a pointer; the name is the
                    // real button, so the keyboard and a screen reader get one focus
                    // stop per client with a sensible name.
                    <tr
                      key={r.client.id}
                      onClick={() => { setSelected(r.client.id); setStartNewPlan(false) }}
                      style={{ borderBottom: '1px solid var(--surface-2)', cursor: 'pointer' }}
                    >
                      <td style={{ ...td, paddingLeft: '2rem' }}>
                        <button
                          onClick={(e) => { e.stopPropagation(); setSelected(r.client.id); setStartNewPlan(false) }}
                          aria-label={`Open billing for ${r.client.name}`}
                          style={{ background: 'none', border: 'none', padding: 0, margin: 0, color: 'var(--text)', fontWeight: 600, fontSize: 'inherit', fontFamily: 'inherit', cursor: 'pointer', textAlign: 'left' }}
                        >
                          {r.client.name}
                        </button>
                        <div style={{ color: 'var(--text-3)', fontSize: '.7rem' }}>{r.client.email}</div>
                      </td>
                      <td style={td}>{r.coachId ? nameOf.get(r.coachId) ?? 'Unknown coach' : <span style={{ color: 'var(--text-4)' }}>None</span>}</td>
                      <td style={td}>
                        {r.plan ? r.plan.planName : <span style={{ color: 'var(--text-4)' }}>No plan</span>}
                        {r.planCount > 1 && <div style={{ color: 'var(--text-3)', fontSize: '.7rem' }}>{r.planCount} plans</div>}
                      </td>
                      <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap', color: 'var(--text)' }}>
                        {r.plan ? <>{formatCents(r.plan.amountCents)} <span style={{ color: 'var(--text-3)', fontSize: '.7rem' }}>/ {CYCLE_UNITS[r.plan.cycle]}</span></> : ''}
                      </td>
                      <td style={{ ...td, whiteSpace: 'nowrap' }}>
                        {r.nextDue ? (
                          <>
                            <div style={{ color: r.state === 'overdue' ? DANGER : 'var(--text)' }}>{formatDay(r.nextDue)}</div>
                            <div style={{ color: 'var(--text-3)', fontSize: '.7rem' }}>{relativeDue(r.nextDue, today)}</div>
                          </>
                        ) : <span style={{ color: 'var(--text-4)' }}>None</span>}
                      </td>
                      <td style={td}>
                        <StatePill state={r.state} />
                        {r.owedCents > 0 && <div style={{ color: DANGER, fontSize: '.7rem', marginTop: '.25rem' }}>{formatCents(r.owedCents)} owed</div>}
                      </td>
                      <td style={{ ...td, textAlign: 'right', paddingRight: '2rem', whiteSpace: 'nowrap' }}>
                        <div style={{ color: 'var(--text)', fontWeight: 700 }}>{formatCents(r.totalPaidCents)}</div>
                        {r.lastPaidOn && <div style={{ color: 'var(--text-3)', fontSize: '.7rem' }}>Last {formatDay(r.lastPaidOn)}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p style={{ padding: '.75rem 2rem', color: 'var(--text-3)', fontSize: '.7rem', margin: 0 }}>
                {visible.length} of {rows.length} clients · <span style={{ color: ACCENT }}>Select a client</span> to see plans and payments
              </p>
            </div>
          )}
        </>
      )}
    </>
  )
}
