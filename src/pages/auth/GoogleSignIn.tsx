import { useEffect, useRef, useState } from 'react'
import { callbackUrl, signInWithGoogle, signInWithGoogleIdToken } from '../../lib/account'
import { googleIdentityEnabled, GOOGLE_CLIENT_ID, loadGoogleIdentity, makeNonce } from '../../lib/googleIdentity'
import { GoogleButton } from './AuthShell'

/** Google's large button is 40px tall; reserving it stops the form jumping. */
const BUTTON_HEIGHT = 40
/** renderButton refuses widths outside 200 to 400. */
const clampWidth = (w: number) => Math.round(Math.min(400, Math.max(200, w)))

type Phase = 'loading' | 'ready' | 'fallback'

/**
 * "Continue with Google", either way it can be done.
 *
 * With `VITE_GOOGLE_CLIENT_ID` set, this renders Google's own button. Google
 * returns an ID token to this page and Supabase turns it into a session here,
 * so the consent popup names this site rather than <ref>.supabase.co.
 *
 * Without it, or if Google's script cannot load, it is the original redirect
 * button. Either way the person ends at /auth/callback, which routes them by
 * role, so `next` (an invite path, say) behaves identically.
 */
export function GoogleSignIn({ next, signup = false, loginHint, disabled = false, onError }: {
  next?: string
  signup?: boolean
  /** Pre-selects this address in Google's account chooser (the invite page). */
  loginHint?: string
  disabled?: boolean
  onError: (message: string | null) => void
}) {
  const enabled = googleIdentityEnabled()
  const [phase, setPhase] = useState<Phase>(enabled ? 'loading' : 'fallback')
  // A nonce is single-use, so every failed attempt re-initialises with a new one.
  const [round, setRound] = useState(0)
  const [working, setWorking] = useState(false)
  const holder = useRef<HTMLDivElement>(null)

  // The latest callbacks without re-running the effect (which would re-render
  // Google's iframe) every time the parent re-renders.
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError

  useEffect(() => {
    if (!enabled) return
    let alive = true

    void (async () => {
      try {
        const [api, nonce] = await Promise.all([loadGoogleIdentity(), makeNonce()])
        const el = holder.current
        if (!alive || !el) return

        api.initialize({
          client_id: GOOGLE_CLIENT_ID,
          nonce: nonce.hashed,
          login_hint: loginHint,
          ux_mode: 'popup',
          auto_select: false,
          itp_support: true,
          callback: async ({ credential }) => {
            if (!alive) return
            if (!credential) {
              onErrorRef.current('Google did not return a sign-in. Please try again.')
              return
            }
            onErrorRef.current(null)
            setWorking(true)
            const res = await signInWithGoogleIdToken(credential, nonce.raw)
            if (!alive) return
            if (res.ok) {
              // The session already exists; the callback page decides where
              // this person belongs, exactly as after the redirect flow.
              window.location.assign(callbackUrl(next))
              return
            }
            setWorking(false)
            onErrorRef.current(res.message)
            setRound(r => r + 1)
          },
        })

        el.replaceChildren()
        api.renderButton(el, {
          type: 'standard',
          theme: document.documentElement.classList.contains('light') ? 'outline' : 'filled_black',
          size: 'large',
          text: signup ? 'signup_with' : 'continue_with',
          shape: 'rectangular',
          logo_alignment: 'center',
          width: clampWidth(el.parentElement?.clientWidth ?? el.clientWidth),
        })
        setPhase('ready')
      } catch {
        if (alive) setPhase('fallback')
      }
    })()

    return () => {
      alive = false
      try { window.google?.accounts?.id?.cancel() } catch { /* nothing to cancel */ }
    }
  }, [enabled, round, next, signup, loginHint])

  if (phase === 'fallback') {
    return (
      <GoogleButton
        disabled={disabled}
        label={signup ? 'Sign up with Google' : 'Continue with Google'}
        onClick={async () => {
          onError(null)
          const res = await signInWithGoogle(next)
          if (!res.ok) onError(res.message)
        }}
      />
    )
  }

  const blocked = disabled || working
  return (
    <div
      aria-busy={phase === 'loading' || working}
      style={{
        minHeight: BUTTON_HEIGHT, display: 'flex', justifyContent: 'center',
        opacity: blocked ? .6 : 1, pointerEvents: blocked ? 'none' : undefined,
      }}
    >
      {phase === 'loading' && (
        <div
          aria-hidden
          style={{ width: '100%', height: BUTTON_HEIGHT, borderRadius: '.25rem', background: 'var(--surface)', border: '1px solid var(--border-mid)' }}
        />
      )}
      {/* Google's iframe mounts here. Hidden, not absent, while loading, so the
          ref exists when renderButton needs it. */}
      <div ref={holder} style={{ display: phase === 'ready' ? 'flex' : 'none', justifyContent: 'center', width: '100%' }} />
    </div>
  )
}
