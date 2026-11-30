import { useEffect, useRef, useState } from 'react'
import { canOfferInvite, clientAccessBadge, inviteResultMessage } from '../../lib/coachAddedClients'
import type { ClientAccessRow } from '../../lib/coachAddedClients'
import { sendClientInvite } from '../../lib/coachAddedClientsApi'
import { DANGER, badgeStyle, clientButton, visuallyHidden } from './clientUi'

/**
 * The status badge and the "Send invite" / "Copy link" pair, for one client row.
 *
 * The link is shown once, right after it is made. It is not stored anywhere a
 * screen can read it back (only its hash is), so "Copy link" later means
 * "Send invite" again, which makes a new link and revokes the old one. The
 * button says so.
 *
 * A row is required: the parent only renders this for athletes the server
 * returned a status row for, because an absent row means "not yours", and the
 * server would refuse the invite anyway.
 */

export function ClientAccessBadge({ row }: { row: ClientAccessRow }) {
  const badge = clientAccessBadge(row)
  return (
    <span title={badge.detail} style={{ ...badgeStyle(badge.tone), alignSelf: 'flex-start' }}>
      {badge.label}
      <span style={visuallyHidden}>. {badge.detail}</span>
    </span>
  )
}

export default function ClientAccessControls({
  athleteId,
  name,
  email,
  row,
  isDemo = false,
  onSent,
}: {
  athleteId: string
  name: string
  email: string
  row: ClientAccessRow
  isDemo?: boolean
  /** Lets the parent update its status map without a reload. */
  onSent?: (patch: Pick<ClientAccessRow, 'inviteSentAt' | 'inviteEmailedAt' | 'inviteExpiresAt'>) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issued, setIssued] = useState<{ link: string; emailed: boolean } | null>(null)
  const [copied, setCopied] = useState(false)

  // "Send invite" unmounts itself once a link exists, so focus has to be
  // handed on: to Copy link when the link appears, back to Send when Done.
  const sendRef = useRef<HTMLButtonElement>(null)
  const copyRef = useRef<HTMLButtonElement>(null)
  const returnToSend = useRef(false)
  useEffect(() => {
    if (issued) { copyRef.current?.focus(); return }
    if (returnToSend.current) { returnToSend.current = false; sendRef.current?.focus() }
  }, [issued])

  const offer = canOfferInvite(row)
  const resend = !!row.inviteSentAt

  const send = async () => {
    setBusy(true)
    setError(null)
    setCopied(false)
    const res = await sendClientInvite(athleteId, isDemo)
    setBusy(false)
    if (!res.ok) { setError(res.message); return }
    setIssued({ link: res.link, emailed: res.emailed })
    onSent?.({ inviteSentAt: res.sentAt, inviteEmailedAt: res.emailed ? res.sentAt : null, inviteExpiresAt: res.expiresAt })
  }

  const copy = async () => {
    if (!issued) return
    try {
      await navigator.clipboard.writeText(issued.link)
      setCopied(true)
    } catch {
      setError('Your browser blocked copying. Select the link and copy it by hand.')
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '.4rem', minWidth: 0 }}>
      <ClientAccessBadge row={row} />

      {offer && !issued && (
        <button
          ref={sendRef}
          onClick={() => void send()}
          disabled={busy}
          aria-label={`${resend ? 'Send a new invite to' : 'Send an invite to'} ${name}`}
          title={resend ? 'Makes a new link. The old link stops working.' : undefined}
          style={{ ...clientButton(!resend, true), alignSelf: 'flex-start', opacity: busy ? 0.6 : 1 }}
        >
          {busy ? 'Making link…' : resend ? 'New invite link' : 'Send invite'}
        </button>
      )}

      {issued && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '.35rem', borderTop: '1px solid var(--surface-2)', paddingTop: '.45rem' }}>
          <p role="status" style={{ color: 'var(--text-3)', fontSize: '.7rem', lineHeight: 1.5 }}>
            {inviteResultMessage(name, email, issued.emailed)}
          </p>
          <code style={{ background: 'var(--bg)', border: '1px solid var(--surface-2)', borderRadius: '.2rem', padding: '.4rem .5rem', color: 'var(--text-2)', fontSize: '.66rem', wordBreak: 'break-all' }}>
            {issued.link}
          </code>
          <div style={{ display: 'flex', gap: '.35rem', flexWrap: 'wrap' }}>
            <button ref={copyRef} onClick={() => void copy()} aria-label={`Copy the invite link for ${name}`} style={clientButton(true, true)}>
              {copied ? 'Copied' : 'Copy link'}
            </button>
            <button
              onClick={() => { returnToSend.current = true; setIssued(null); setCopied(false) }}
              style={clientButton(false, true)}
            >
              Done
            </button>
          </div>
          <p style={{ color: 'var(--text-4)', fontSize: '.66rem', lineHeight: 1.5 }}>
            The link is shown once. It works for 14 days. Opening it does not sign anyone in: they still
            sign in with Google or an email link sent to {email}.
          </p>
        </div>
      )}

      {error && <p role="alert" style={{ color: DANGER, fontSize: '.7rem', lineHeight: 1.5 }}>{error}</p>}
    </div>
  )
}
