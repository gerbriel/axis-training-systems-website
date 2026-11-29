/**
 * Google Identity Services: Google's own sign-in button, on our own origin.
 *
 * Why this exists: the redirect flow (`signInWithOAuth`) sends the browser to
 * Google with Supabase's callback as the return address, so Google's consent
 * screen says "to continue to <ref>.supabase.co". With this button, Google
 * hands the page an ID token directly and the page passes it to Supabase
 * (`signInWithIdToken`), so the popup names this site instead.
 *
 * It is switched on by `VITE_GOOGLE_CLIENT_ID`. Unset, every Google button
 * falls back to the redirect flow. Set it ONLY after the serving origin is an
 * Authorized JavaScript origin on that OAuth client in Google Cloud, or the
 * button renders and then refuses to sign anyone in.
 *
 * No Supabase import here, so the pure parts can be tested under node.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const env = (import.meta as any).env ?? {}

/** Public by design: a web OAuth client ID is printed into every login page. */
export const GOOGLE_CLIENT_ID: string = (env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() ?? ''

export const googleIdentityEnabled = (): boolean => GOOGLE_CLIENT_ID.endsWith('.apps.googleusercontent.com')

const GIS_SRC = 'https://accounts.google.com/gsi/client'

// ---------------------------------------------------------------------------
// Nonce
// ---------------------------------------------------------------------------

/**
 * Replay protection. Google embeds the HASHED nonce in the ID token, Supabase
 * is given the RAW one, hashes it, and refuses a token whose nonce does not
 * match. A token lifted from somewhere else therefore cannot be replayed here.
 */
export interface Nonce {
  raw: string
  hashed: string
}

export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let out = ''
  for (const b of view) out += b.toString(16).padStart(2, '0')
  return out
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
  return toHex(digest)
}

export async function makeNonce(): Promise<Nonce> {
  const raw = toHex(crypto.getRandomValues(new Uint8Array(32)))
  return { raw, hashed: await sha256Hex(raw) }
}

// ---------------------------------------------------------------------------
// Script loader
// ---------------------------------------------------------------------------

export interface GoogleCredentialResponse {
  credential?: string
}

export interface GoogleIdApi {
  initialize(config: {
    client_id: string
    callback: (response: GoogleCredentialResponse) => void
    nonce?: string
    login_hint?: string
    ux_mode?: 'popup' | 'redirect'
    auto_select?: boolean
    cancel_on_tap_outside?: boolean
    itp_support?: boolean
    use_fedcm_for_button?: boolean
  }): void
  renderButton(parent: HTMLElement, options: {
    type?: 'standard' | 'icon'
    theme?: 'outline' | 'filled_blue' | 'filled_black'
    size?: 'large' | 'medium' | 'small'
    text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin'
    shape?: 'rectangular' | 'pill' | 'circle' | 'square'
    logo_alignment?: 'left' | 'center'
    width?: number
  }): void
  cancel(): void
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleIdApi } }
  }
}

let loading: Promise<GoogleIdApi> | null = null

/**
 * Loads Google's script once per page. A failure (blocked by an extension, the
 * network, a CSP mistake) clears the cache so a later mount can try again, and
 * the caller falls back to the redirect button.
 */
export function loadGoogleIdentity(timeoutMs = 8_000): Promise<GoogleIdApi> {
  const ready = window.google?.accounts?.id
  if (ready) return Promise.resolve(ready)
  if (loading) return loading

  loading = new Promise<GoogleIdApi>((resolve, reject) => {
    const fail = (why: string) => {
      loading = null
      reject(new Error(why))
    }
    const timer = window.setTimeout(() => fail('Google sign-in took too long to load.'), timeoutMs)
    const done = () => {
      window.clearTimeout(timer)
      const api = window.google?.accounts?.id
      if (api) resolve(api)
      else fail('Google sign-in loaded without its API.')
    }

    const existing = document.querySelector<HTMLScriptElement>(`script[src="${GIS_SRC}"]`)
    if (existing) {
      existing.addEventListener('load', done, { once: true })
      existing.addEventListener('error', () => { window.clearTimeout(timer); fail('Google sign-in could not load.') }, { once: true })
      return
    }

    const script = document.createElement('script')
    script.src = GIS_SRC
    script.async = true
    script.defer = true
    script.onload = done
    script.onerror = () => {
      window.clearTimeout(timer)
      script.remove()
      fail('Google sign-in could not load.')
    }
    document.head.appendChild(script)
  })

  return loading
}
