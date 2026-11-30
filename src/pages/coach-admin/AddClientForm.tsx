import { useState } from 'react'
import { validateNewClient } from '../../lib/coachAddedClients'
import type { NewClientField, NewClientInput } from '../../lib/coachAddedClients'
import { addClient } from '../../lib/coachAddedClientsApi'
import type { AddClientResult } from '../../lib/coachAddedClientsApi'
import { ACCENT, DANGER, clientButton } from './clientUi'

/**
 * "Add client": name and email, optional phone and note. No email goes out.
 *
 * Used in two places. The coach portal's Clients tab passes no `coaches`, and
 * the client is the signed-in coach's (the server enforces that, whatever is
 * sent). The admin roster passes `coaches`, and a coach must be picked.
 */

const EMPTY: NewClientInput = { firstName: '', lastName: '', email: '', phone: '', note: '', coachId: null }

export default function AddClientForm({
  coaches,
  defaultCoachId = null,
  isDemo = false,
  onAdded,
  onCancel,
}: {
  /** Present on admin screens: who the client works with. */
  coaches?: { id: string; name: string }[]
  defaultCoachId?: string | null
  isDemo?: boolean
  onAdded: (result: Extract<AddClientResult, { ok: true }>) => void
  onCancel: () => void
}) {
  const pickCoach = !!coaches
  const [draft, setDraft] = useState<NewClientInput>({ ...EMPTY, coachId: defaultCoachId })
  const [errors, setErrors] = useState<Partial<Record<NewClientField, string>>>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const set = (field: keyof NewClientInput) => (value: string) =>
    setDraft(d => ({ ...d, [field]: value }))

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setServerError(null)
    const checked = validateNewClient(draft, pickCoach)
    if (!checked.ok) { setErrors(checked.errors); return }
    setErrors({})
    setSaving(true)
    const result = await addClient(checked.value, isDemo)
    setSaving(false)
    if (!result.ok) { setServerError(result.message); return }
    setDraft({ ...EMPTY, coachId: defaultCoachId })
    onAdded(result)
  }

  const fieldError = (field: NewClientField) =>
    errors[field] ? (
      <p id={`acf-${field}-err`} style={{ color: DANGER, fontSize: '.7rem', marginTop: '.35rem' }}>{errors[field]}</p>
    ) : null

  const describedBy = (field: NewClientField) => (errors[field] ? `acf-${field}-err` : undefined)

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label="Add a client"
      style={{
        background: 'var(--surface)', border: '1px solid var(--surface-2)', borderLeft: `3px solid ${ACCENT}`,
        borderRadius: '.25rem', padding: '1.1rem', display: 'flex', flexDirection: 'column', gap: '.9rem', maxWidth: 520,
      }}
    >
      <div>
        <p style={{ color: 'var(--text)', fontWeight: 900, fontSize: '.85rem', marginBottom: '.3rem' }}>Add a client</p>
        <p style={{ color: 'var(--text-3)', fontSize: '.75rem', lineHeight: 1.6 }}>
          Their account is ready for training blocks, forms and messages as soon as you save. Nothing is emailed.
          Send them an invite when you want them to sign in.
        </p>
      </div>

      {serverError && (
        <div role="alert" style={{ background: 'rgba(200,16,46,.08)', border: '1px solid rgba(200,16,46,.35)', borderRadius: '.25rem', padding: '.6rem .9rem' }}>
          <span style={{ color: DANGER, fontSize: '.78rem', lineHeight: 1.6 }}>{serverError}</span>
        </div>
      )}

      <div style={{ display: 'flex', gap: '.75rem', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 180px' }}>
          <label className="field-label" htmlFor="acf-first">First name *</label>
          <input id="acf-first" className="field" maxLength={80} autoComplete="off"
            aria-invalid={!!errors.firstName} aria-describedby={describedBy('firstName')}
            value={draft.firstName} onChange={e => set('firstName')(e.target.value)} />
          {fieldError('firstName')}
        </div>
        <div style={{ flex: '1 1 180px' }}>
          <label className="field-label" htmlFor="acf-last">Last name</label>
          <input id="acf-last" className="field" maxLength={80} autoComplete="off"
            aria-invalid={!!errors.lastName} aria-describedby={describedBy('lastName')}
            value={draft.lastName} onChange={e => set('lastName')(e.target.value)} />
          {fieldError('lastName')}
        </div>
      </div>

      <div>
        <label className="field-label" htmlFor="acf-email">Email *</label>
        <input id="acf-email" className="field" type="email" maxLength={254} autoComplete="off"
          aria-invalid={!!errors.email} aria-describedby={describedBy('email') ?? 'acf-email-hint'}
          value={draft.email} onChange={e => set('email')(e.target.value)} />
        {fieldError('email') ?? (
          <p id="acf-email-hint" style={{ color: 'var(--text-4)', fontSize: '.7rem', marginTop: '.35rem', lineHeight: 1.5 }}>
            The address they will sign in with. Use the one they actually read.
          </p>
        )}
      </div>

      <div style={{ display: 'flex', gap: '.75rem', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 180px' }}>
          <label className="field-label" htmlFor="acf-phone">Phone</label>
          <input id="acf-phone" className="field" type="tel" maxLength={32} autoComplete="off"
            aria-invalid={!!errors.phone} aria-describedby={describedBy('phone')}
            value={draft.phone} onChange={e => set('phone')(e.target.value)} />
          {fieldError('phone')}
        </div>
        {pickCoach && (
          <div style={{ flex: '1 1 180px' }}>
            <label className="field-label" htmlFor="acf-coach">Coach *</label>
            <select id="acf-coach" className="field"
              aria-invalid={!!errors.coachId} aria-describedby={describedBy('coachId')}
              value={draft.coachId ?? ''} onChange={e => set('coachId')(e.target.value)}>
              <option value="">Choose a coach</option>
              {coaches!.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            {fieldError('coachId')}
          </div>
        )}
      </div>

      <div>
        <label className="field-label" htmlFor="acf-note">Note for staff (optional)</label>
        <textarea id="acf-note" className="field" rows={2} maxLength={500}
          aria-invalid={!!errors.note} aria-describedby={describedBy('note')}
          placeholder="Met at the open house. Wants meet prep for March."
          value={draft.note} onChange={e => set('note')(e.target.value)} />
        {fieldError('note')}
      </div>

      <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
        <button type="submit" disabled={saving}
          style={{ ...clientButton(true), cursor: saving ? 'default' : 'pointer', opacity: saving ? 0.6 : 1 }}>
          {saving ? 'Adding…' : 'Add client'}
        </button>
        <button type="button" onClick={onCancel} disabled={saving} style={clientButton(false)}>
          Cancel
        </button>
      </div>
    </form>
  )
}
