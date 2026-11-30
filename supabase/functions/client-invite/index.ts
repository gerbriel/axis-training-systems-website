// Axis Training Systems : "Send invite" for a client who already has an account
// Deploy: supabase functions deploy client-invite      (verify_jwt stays ON)
//
// The sibling of invite-send, for clients that client-create made (or any
// active athlete a staff member looks after). invite-send refuses an address
// that already has an account, correctly, because an invitation SETS a role.
// This sets nothing. It issues a link to a page that says who added you and
// offers the ways in: Google with that address, an email sign-in link, or a
// password reset. Every one of those proves the mailbox; the link does not
// sign anybody in.
//
// Same token design as invite-send (docs/AUTH.md): 32 random bytes minted here,
// only the SHA-256 reaches Postgres, the plaintext exists in this response and
// the email. A new link revokes the previous one (issue_client_access_link,
// 052), so "Copy link" after "Send invite" always means the newest link.
//
// Who may send: an admin, a manage_staff holder, or a coach the athlete is
// assigned to. Decided in the database, not here.
//
// Email is sent only when RESEND_API_KEY is set. Without it the link comes back
// for staff to copy into a text, which is the production state today.

import { createClient } from 'npm:@supabase/supabase-js@2'
import { corsHeaders } from '../_shared/cors.ts'
import { rateLimitOk, requestSubject } from '../_shared/ratelimit.ts'

const MAX_BODY_BYTES = 1_024
const ACCENT = '#272C84'

const RATE_WINDOW_SECONDS = 3_600
const RATE_LIMIT          = 30

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
  })
}

const fail = (req: Request, error: string, status: number) => json(req, { ok: false, error }, status)

const REFUSALS: Record<string, string> = {
  forbidden: 'You can only send an invite to your own clients.',
  not_found: 'That client could not be found.',
  pending:   'That account is waiting for approval. Approve it first, or send a regular invitation.',
  suspended: 'That account is suspended, so no invite was sent.',
}

function siteUrl(): string {
  return (Deno.env.get('SITE_URL') ?? 'https://axistrainingsystems.com').replace(/\/$/, '')
}

function mintToken(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function welcomeEmail(opts: { link: string; firstName: string | null; inviterName: string; email: string; expiresAt: Date }): string {
  const greeting = opts.firstName ? `${escapeHtml(opts.firstName)},` : 'Hello,'
  const expires = opts.expiresAt.toLocaleDateString('en-US', {
    timeZone: 'America/Los_Angeles', weekday: 'long', month: 'long', day: 'numeric',
  })

  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#080808;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <p style="color:${ACCENT};font-size:10px;font-weight:900;letter-spacing:.35em;text-transform:uppercase;margin:0 0 10px">
      Axis Training Systems
    </p>
    <h1 style="color:#ffffff;font-size:28px;font-weight:900;line-height:1.05;letter-spacing:-.5px;
               text-transform:uppercase;margin:0 0 24px">Your account is ready</h1>
    <p style="color:#b4b4b4;font-size:15px;line-height:1.65;margin:0 0 16px">${greeting}</p>
    <p style="color:#b4b4b4;font-size:15px;line-height:1.65;margin:0 0 16px">
      ${escapeHtml(opts.inviterName)} added you to Axis. Your training, forms and messages live there.
    </p>
    <div style="margin:32px 0">
      <a href="${escapeHtml(opts.link)}" style="display:inline-block;padding:14px 30px;background:${ACCENT};
         color:#ffffff;border-radius:4px;text-decoration:none;font-size:12px;font-weight:900;
         letter-spacing:.12em;text-transform:uppercase">Sign in to Axis</a>
    </div>
    <p style="color:#8a8a8a;font-size:13px;line-height:1.65;margin:0 0 8px">
      Sign in with Google or with an email link, using
      <strong style="color:#b4b4b4">${escapeHtml(opts.email)}</strong>. You can set a password afterwards if you want one.
    </p>
    <p style="color:#8a8a8a;font-size:13px;line-height:1.65;margin:0">This link expires on ${escapeHtml(expires)}.</p>
    <p style="color:#3a3a3a;font-size:11px;line-height:1.6;margin:32px 0 0;border-top:1px solid #1a1a1a;padding-top:20px">
      If you were not expecting this, you can ignore it. Nobody can sign in to this account without access to this inbox.
      <br><span style="word-break:break-all">${escapeHtml(opts.link)}</span>
    </p>
  </div>
</body></html>`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) })
  if (req.method !== 'POST') return fail(req, 'method_not_allowed', 405)

  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return fail(req, 'not_authenticated', 401)

  const declared = Number(req.headers.get('content-length') ?? '0')
  if (declared > MAX_BODY_BYTES) return fail(req, 'payload_too_large', 413)

  let athleteId = ''
  try {
    const raw = await req.text()
    if (raw.length > MAX_BODY_BYTES) return fail(req, 'payload_too_large', 413)
    const parsed = JSON.parse(raw) as { athlete_id?: unknown }
    athleteId = typeof parsed?.athlete_id === 'string' ? parsed.athlete_id : ''
  } catch {
    return fail(req, 'invalid_request', 400)
  }
  if (!UUID_RE.test(athleteId)) return fail(req, 'invalid_request', 400)

  const db = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  )

  const { data: userData, error: userError } = await db.auth.getUser(authHeader.replace('Bearer ', ''))
  if (userError || !userData?.user) return fail(req, 'not_authenticated', 401)
  const actorId = userData.user.id

  const subject = await requestSubject(req)
  if (!(await rateLimitOk(db, 'client-invite', `${actorId}:${subject}`, RATE_WINDOW_SECONDS, RATE_LIMIT))) {
    return fail(req, 'rate_limited', 429)
  }

  const token = mintToken()
  const { data, error } = await db.rpc('issue_client_access_link', {
    p_actor:      actorId,
    p_athlete:    athleteId,
    p_token_hash: await sha256Hex(token),
  })
  if (error) {
    console.error('client-invite issue', error.code)
    return fail(req, 'server_error', 500)
  }

  const issued = data as {
    ok: boolean; code?: string; id?: number; email?: string; first_name?: string | null
    inviter_name?: string | null; created_at?: string; expires_at?: string
  }
  if (!issued?.ok || !issued.id || !issued.email || !issued.expires_at) {
    const code = issued?.code ?? 'forbidden'
    return json(req, { ok: false, error: 'refused', code, message: REFUSALS[code] ?? 'No invite was sent.' }, 409)
  }

  const link = `${siteUrl()}/welcome/${token}`

  let emailed = false
  const apiKey = Deno.env.get('RESEND_API_KEY')
  if (apiKey) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: Deno.env.get('BOOKING_FROM_EMAIL') ?? 'Axis Training Systems <noreply@axistrainingsystems.com>',
        to: [issued.email],
        subject: 'Your Axis account is ready',
        html: welcomeEmail({
          link,
          firstName: issued.first_name ?? null,
          inviterName: issued.inviter_name ?? 'Your coach',
          email: issued.email,
          expiresAt: new Date(issued.expires_at),
        }),
      }),
    })
    emailed = res.ok
    if (!res.ok) console.error('client-invite resend', res.status)
    if (emailed) {
      const { error: markError } = await db
        .from('client_access_links')
        .update({ emailed_at: new Date().toISOString() })
        .eq('id', issued.id)
      if (markError) console.error('client-invite mark_emailed', markError.code)
    }
  }

  return json(req, {
    ok: true,
    // Shown once. Not stored; sending again issues a new link and revokes this one.
    link,
    emailed,
    sent_at: issued.created_at,
    expires_at: issued.expires_at,
  }, 201)
})
