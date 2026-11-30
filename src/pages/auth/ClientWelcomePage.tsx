import { useEffect, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { sendMagicLink, signOut } from '../../lib/account'
import { sendPasswordReset } from '../../lib/auth'
import { previewClientAccess } from '../../lib/coachAddedClientsApi'
import type { ClientAccessPreview } from '../../lib/coachAddedClientsApi'
import { homeFor } from '../../lib/authRoute'
import { href } from '../../utils/nav'
import { AuthShell, Notice, Divider, primaryButton, linkButton, ACCENT } from './AuthShell'
import { GoogleSignIn } from './GoogleSignIn'

/**
 * /welcome/<token>: the "Send invite" landing page for a client a coach added.
 *
 * Their account ALREADY EXISTS (client-create made it), with a confirmed
 * address and no password. That changes which doors work, and this page only
 * shows the ones that do:
 *
 *   * Google with that address. Supabase links the Google identity to the
 *     existing account because both say the address is verified.
 *   * An email sign-in link. Sent to the address on the account.
 *   * Set a password, which is a password RESET: the reset email proves the
 *     mailbox and the reset page sets the first password.
 *
 * What it deliberately does not offer is "sign up with a password". Supabase
 * answers a sign-up for an existing confirmed address with a look-alike success
 * and sends nothing, so that button would leave them waiting for a mail that
 * never comes. docs/AUTH.md has the long version.
 *
 * This link is not a credential. Opening it signs nobody in; every door above
 * goes through the mailbox or Google.
 */
export default function ClientWelcomePage({ token }: { token: string }) {
  const { session, profile, loading: authLoading } = useAuth()

  const [preview, setPreview] = useState<ClientAccessPreview | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<'link' | 'reset' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    previewClientAccess(token).then(res => {
      if (!live) return
      setPreview(res)
      setLoading(false)
    })
    return () => { live = false }
  }, [token])

  if (loading || authLoading) {
    return (
      <AuthShell title="One moment">
        <p style={{ color: 'var(--text-3)', fontSize: '.85rem' }}>Checking your link…</p>
      </AuthShell>
    )
  }

  // Signed in already, checked BEFORE the link's state: a client who already
  // used the link and comes back through an old, expired one is in, and must
  // not be told to ask for a new link. Only a session for a different address
  // is turned away. With no preview at all there is nothing to compare, and a
  // signed-in person's home is still the right place to send them.
  if (session && profile) {
    if (!preview || profile.email.toLowerCase() === preview.email.toLowerCase()) {
      return (
        <AuthShell eyebrow="Welcome" title="You’re in">
          <Notice tone="ok">You are signed in as {profile.email}.</Notice>
          <a href={homeFor(profile)} style={{ ...primaryButton(), display: 'block', textAlign: 'center', textDecoration: 'none' }}>
            Continue
          </a>
        </AuthShell>
      )
    }
    return (
      <AuthShell eyebrow="Welcome" title="Wrong account">
        <Notice tone="error">
          This link is for {preview.email}, and you are signed in as {profile.email}.
        </Notice>
        <button
          style={primaryButton(busy)}
          disabled={busy}
          onClick={async () => { setBusy(true); await signOut(); window.location.reload() }}
        >
          Sign out and try again
        </button>
      </AuthShell>
    )
  }

  if (!preview || preview.status !== 'pending') {
    const copy = !preview
      ? 'We could not find this link. Your coach may have sent a newer one, which replaces the old link.'
      : preview.status === 'expired'
        ? 'This link has expired. Ask your coach to send a new one.'
        : 'This link is no longer active. Ask your coach to send a new one.'
    return (
      <AuthShell eyebrow="Welcome" title="This link isn’t active">
        <Notice tone="error">{copy}</Notice>
        <p style={{ color: 'var(--text-3)', fontSize: '.85rem', lineHeight: 1.7, marginBottom: '1.25rem' }}>
          If your coach already added you, you can still sign in with Google or an email link using the
          address they have for you.
        </p>
        <a href={href('/signin')} style={{ ...primaryButton(), display: 'block', textAlign: 'center', textDecoration: 'none' }}>
          Go to sign in
        </a>
      </AuthShell>
    )
  }

  const who = preview.inviterName ?? 'Your coach'

  return (
    <AuthShell eyebrow="Welcome to Axis" title={preview.firstName ? `Hi, ${preview.firstName}` : 'Your account is ready'}>
      <div style={{ background: 'var(--surface)', border: '1px solid var(--surface-2)', borderLeft: `3px solid ${ACCENT}`, borderRadius: '.25rem', padding: '1.25rem', marginBottom: '1.75rem' }}>
        <p style={{ color: 'var(--text)', fontSize: '.9rem', lineHeight: 1.7 }}>
          <strong>{who}</strong> added you to Axis. Your account is already set up; you just need to sign in.
        </p>
        <p style={{ color: 'var(--text-4)', fontSize: '.75rem', marginTop: '.9rem' }}>
          Your account email: {preview.email}
        </p>
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {sent === 'link' && (
        <Notice tone="ok">Sign-in link sent to {preview.email}. Open it on this device to sign straight in.</Notice>
      )}
      {sent === 'reset' && (
        <Notice tone="ok">
          We sent a link to {preview.email}. Open it to choose your password, then sign in with it any time.
        </Notice>
      )}

      <GoogleSignIn loginHint={preview.email} disabled={busy} onError={setError} />

      <Divider>or</Divider>

      <button
        style={primaryButton(busy || sent !== null)}
        disabled={busy || sent !== null}
        onClick={async () => {
          setBusy(true)
          setError(null)
          const res = await sendMagicLink(preview.email)
          setBusy(false)
          if (res.ok) setSent('link')
          else setError(res.message)
        }}
      >
        {sent === 'link' ? 'Link sent' : `Email a sign-in link to ${preview.email}`}
      </button>

      <div style={{ marginTop: '1.25rem' }}>
        <button
          style={{ ...linkButton(), background: 'none', border: 'none', padding: 0, cursor: busy || sent ? 'default' : 'pointer', fontFamily: 'inherit' }}
          disabled={busy || sent !== null}
          onClick={async () => {
            setBusy(true)
            setError(null)
            const res = await sendPasswordReset(preview.email)
            setBusy(false)
            if (res.ok) setSent('reset')
            else setError(res.message)
          }}
        >
          I’d rather set a password
        </button>
      </div>

      <p style={{ color: 'var(--text-4)', fontSize: '.72rem', lineHeight: 1.65, marginTop: '1.5rem' }}>
        Use <strong style={{ color: 'var(--text-3)' }}>{preview.email}</strong> whichever way you choose. Please
        don’t create a new account: yours already exists, and a second sign-up with this address will not work.
      </p>
    </AuthShell>
  )
}
