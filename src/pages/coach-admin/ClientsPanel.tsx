import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { usePermissions } from '../../lib/usePermissions'
import { useMediaQuery, MOBILE_QUERY } from '../../lib/dashboard'
import DemoBanner from '../../components/dashboard/DemoBanner'
import { fetchPeople, personName } from '../../lib/userManagement'
import { fetchCoachAssignments } from '../../lib/messagingApi'
import { fetchClientAccess } from '../../lib/coachAddedClientsApi'
import { patchClientAccess } from '../../lib/coachAddedClients'
import type { ClientAccessRow } from '../../lib/coachAddedClients'
import type { Profile } from '../../lib/account'
import AddClientForm from './AddClientForm'
import ClientAccessControls from './ClientAccessControls'
import { GREEN, clientButton } from './clientUi'

/**
 * A coach's clients: everyone assigned to them in `athlete_coaches`, with
 * whether each one has been invited and has signed in, and "Add client".
 *
 * The coach is found by the portal's slug rather than by the viewer, because
 * an admin opening /admin/<slug> sees this same panel for that coach. The copy
 * says "you" only when the viewer IS that coach; otherwise it names them.
 */

export default function ClientsPanel({ slug, isDemo = false }: { slug: string; isDemo?: boolean }) {
  const isMobile = useMediaQuery(MOBILE_QUERY)
  const { profile, isAdmin } = useAuth()
  const { can } = usePermissions()

  const [people, setPeople] = useState<Profile[]>([])
  const [mine, setMine] = useState<string[]>([])
  const [access, setAccess] = useState<Map<string, ClientAccessRow> | null>(new Map())
  const [loading, setLoading] = useState(true)
  const [outage, setOutage] = useState(false)
  const [adding, setAdding] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  // The form replaces the Add client button while it is open, so when it closes
  // (saved or cancelled) focus is put back on the button it came from.
  const addRef = useRef<HTMLButtonElement>(null)
  const returnToAdd = useRef(false)
  useEffect(() => {
    if (!adding && returnToAdd.current) { returnToAdd.current = false; addRef.current?.focus() }
  }, [adding])
  const closeForm = () => { returnToAdd.current = true; setAdding(false) }

  const coach = useMemo(
    () => people.find(p => p.coach_slug === slug && p.status === 'active' && p.role !== 'athlete') ?? null,
    [people, slug],
  )

  const load = useCallback(async () => {
    setLoading(true)
    const [ppl, asg] = await Promise.all([fetchPeople(isDemo), fetchCoachAssignments(isDemo)])
    if (ppl === null || asg === null) {
      setOutage(true); setPeople([]); setMine([]); setLoading(false)
      return
    }
    const me = ppl.find(p => p.coach_slug === slug && p.status === 'active' && p.role !== 'athlete') ?? null
    const ids = me ? asg.filter(a => a.coach_id === me.id).map(a => a.athlete_id) : []
    setOutage(false)
    setPeople(ppl)
    setMine(ids)
    setAccess(await fetchClientAccess(ids, isDemo))
    setLoading(false)
  }, [isDemo, slug])

  useEffect(() => { void load() }, [load])

  const clients = useMemo(() => {
    const byId = new Map(people.map(p => [p.id, p]))
    return mine
      .map(id => byId.get(id))
      .filter((p): p is Profile => !!p && p.role === 'athlete')
      .sort((a, b) => personName(a).localeCompare(personName(b)))
  }, [people, mine])

  const viewerIsCoach = !!coach && (isDemo || profile?.id === coach.id)
  // Same gate as the roster board: the server's `client-create` wants manage_athletes.
  const mayAdd = !!coach && (isDemo || isAdmin || can('manage_athletes'))

  // "you" for the coach in their own portal; their first name for anyone else.
  const coachFirst = coach ? (coach.first_name || personName(coach)) : null
  const title = !coach ? 'Client roster' : viewerIsCoach ? 'Who you coach' : `Who ${coachFirst} coaches`
  const whose = viewerIsCoach ? 'your' : coachFirst ? `${coachFirst}’s` : 'the'

  return (
    <div className="dash-pad" style={{ paddingBottom: isMobile ? '1rem' : '1.25rem', maxWidth: 900 }}>
      {isDemo && <DemoBanner note="Sample clients. Adding a client is switched off in the preview; invite links are fake." />}

      <div style={{ display: 'flex', gap: '.75rem', alignItems: 'flex-start', flexWrap: 'wrap', marginBottom: '1.25rem' }}>
        <div style={{ flex: 1, minWidth: 240 }}>
          <p style={{ color: 'var(--text)', fontSize: '.6rem', fontWeight: 900, letterSpacing: '.3em', textTransform: 'uppercase', marginBottom: '.4rem' }}>Clients</p>
          <h2 style={{ color: 'var(--text)', fontWeight: 900, fontSize: '1.25rem', textTransform: 'uppercase', letterSpacing: '-.01em', marginBottom: '.4rem' }}>
            {title}
          </h2>
          <p style={{ color: 'var(--text-3)', fontSize: '.8rem', lineHeight: 1.6, maxWidth: 560 }}>
            Add a client and start their training right away. Send the invite whenever they are ready to sign in.
          </p>
        </div>
        {mayAdd && !adding && (
          <button ref={addRef} onClick={() => { setAdding(true); setNotice(null) }} style={clientButton(true)}>
            Add client
          </button>
        )}
      </div>

      {adding && coach && (
        <div style={{ marginBottom: '1.5rem' }}>
          <AddClientForm
            // An admin in a coach's portal adds for that coach; the coach adds for themselves.
            coaches={viewerIsCoach ? undefined : [{ id: coach.id, name: personName(coach) }]}
            defaultCoachId={viewerIsCoach ? null : coach.id}
            isDemo={isDemo}
            onCancel={closeForm}
            onAdded={res => {
              closeForm()
              setNotice(`${res.name} is on ${whose} roster. Their account is ready. Send the invite when you want them to sign in.`)
              void load()
            }}
          />
        </div>
      )}

      <p role="status" aria-live="polite" style={{ color: GREEN, fontSize: '.78rem', lineHeight: 1.6, marginBottom: notice ? '1rem' : 0 }}>
        {notice ?? ''}
      </p>

      {loading ? (
        <p style={{ color: 'var(--text-4)', fontSize: '.72rem', letterSpacing: '.15em', textTransform: 'uppercase' }}>Loading clients…</p>
      ) : outage ? (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--surface-2)', borderRadius: '.25rem', padding: '1.5rem', textAlign: 'center' }}>
          <p style={{ color: 'var(--text)', fontSize: '.875rem', fontWeight: 700, marginBottom: '.3rem' }}>Couldn&rsquo;t load the clients.</p>
          <p style={{ color: 'var(--text-3)', fontSize: '.82rem', marginBottom: '1rem' }}>That&rsquo;s on our side. Nothing has changed.</p>
          <button onClick={() => void load()} style={{ background: 'none', border: 'none', borderBottom: '1px solid var(--text)', color: 'var(--text)', fontSize: '.62rem', fontWeight: 900, letterSpacing: '.15em', textTransform: 'uppercase', padding: '0 0 .25rem', cursor: 'pointer', fontFamily: 'inherit' }}>
            Try again
          </button>
        </div>
      ) : !coach ? (
        <p style={{ color: 'var(--text-3)', fontSize: '.82rem', lineHeight: 1.6 }}>
          No active account holds this calendar yet, so there is nobody to add clients for.
        </p>
      ) : clients.length === 0 ? (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--surface-2)', borderRadius: '.25rem', padding: '1.5rem', textAlign: 'center' }}>
          <p style={{ color: 'var(--text)', fontSize: '.875rem', fontWeight: 700, marginBottom: '.3rem' }}>No clients yet.</p>
          <p style={{ color: 'var(--text-3)', fontSize: '.82rem' }}>Use Add client to put the first one on the roster.</p>
        </div>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '.5rem' }}>
          {clients.map(c => {
            const name = personName(c)
            // No row means the server did not show us this athlete's status
            // (not ours to invite), which is different from "not invited".
            const row = access?.get(c.id)
            return (
              <li
                key={c.id}
                style={{
                  background: 'var(--surface)', border: '1px solid var(--surface-2)', borderRadius: '.25rem',
                  padding: '.8rem .9rem', display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-start',
                }}
              >
                <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                  <p style={{ color: 'var(--text)', fontWeight: 700, fontSize: '.85rem', wordBreak: 'break-word' }}>{name}</p>
                  <p style={{ color: 'var(--text-3)', fontSize: '.74rem', marginTop: '.15rem', wordBreak: 'break-all' }}>{c.email}</p>
                  {c.phone && <p style={{ color: 'var(--text-4)', fontSize: '.72rem', marginTop: '.1rem' }}>{c.phone}</p>}
                </div>
                <div style={{ flex: '0 1 300px', minWidth: 0 }}>
                  {access === null ? (
                    <p style={{ color: 'var(--text-4)', fontSize: '.7rem' }}>Sign-in status unavailable right now.</p>
                  ) : row ? (
                    <ClientAccessControls
                      athleteId={c.id}
                      name={c.first_name || name}
                      email={c.email}
                      row={row}
                      isDemo={isDemo}
                      onSent={patch => setAccess(prev => patchClientAccess(prev, c.id, patch))}
                    />
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
