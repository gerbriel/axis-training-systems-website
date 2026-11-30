// Axis Training Systems : a coach adds a client, no email sent
// Deploy: supabase functions deploy client-create      (verify_jwt stays ON)
//
// Creates a ready-to-use athlete account: an auth user with no password, an
// ACTIVE athlete profile, and an `athlete_coaches` row for the chosen coach.
// Nothing is mailed. "Send invite" (client-invite) is a separate, later step.
//
// HOW THE ACCOUNT IS ADMITTED. Not by a new bypass. The sequence is:
//
//   1. staff_add_client_prepare (052) refuses every "this would take somebody"
//      case, then writes an ordinary athlete invitation attributed to the
//      CALLER. invitations_before_insert (012) is what decides the caller may
//      invite an athlete, exactly as it does for invite-send.
//   2. auth.admin.createUser({ email_confirm: true }) with no password. That
//      fires handle_new_user (017), which sees a confirmed address and runs
//      admit_confirmed_user: Gate 1 finds the invitation and the profile is an
//      active athlete.
//   3. staff_add_client_finish (052) assigns the coach, but only for an athlete
//      whose account this same request created (the invitation was issued by
//      the caller and accepted by the new account).
//
// Any failure after step 1 is unwound: the invitation is revoked (or deleted,
// once accepted) and the half-made auth user is deleted.
//
// The invitation's token is minted and hashed here and the plaintext is thrown
// away. That invitation has no link; it exists only to carry the gate.

import { createClient } from 'npm:@supabase/supabase-js@2'
import { corsHeaders } from '../_shared/cors.ts'
import { rateLimitOk, requestSubject } from '../_shared/ratelimit.ts'

const MAX_BODY_BYTES = 4_096

/** Per caller, per hour. Intake days are busy; a script is busier. */
const RATE_WINDOW_SECONDS = 3_600
const RATE_LIMIT          = 30

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const UUID_RE  = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PHONE_RE = /^[0-9+().\-\s]{7,32}$/

function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
  })
}

const fail = (req: Request, error: string, status: number) => json(req, { ok: false, error }, status)

/** Staff-facing sentences for each refusal code the database returns. */
const REFUSALS: Record<string, string> = {
  forbidden:         'You do not have permission to add clients for that coach.',
  coach_required:    'Pick the coach this client works with.',
  bad_coach:         'That coach account is not active.',
  invalid_email:     'That does not look like an email address.',
  cap_reached:       'You have added a lot of clients today. Try again tomorrow, or ask an admin.',
  exists:            'That email already has an Axis account. Ask an admin to assign them to you from the roster.',
  exists_pending:    'That email already signed up and is waiting for approval. Ask an admin to approve and assign them.',
  staff_address:     'That email belongs to a coach on the roster, so it cannot be added as a client.',
  invited_elsewhere: 'Someone else has an open invitation for that email. Ask an admin before adding them.',
  in_progress:       'That client is already being added. Give it a moment, then check the roster.',
  ask_admin:         'That email cannot be added from here. Ask an admin to add or assign them from the roster.',
}

/**
 * What a coach learns from a refusal. The detailed codes say whether an
 * address has an account, is pending, or holds somebody else's invitation,
 * which is an account oracle for anyone holding a coach session. Admins keep
 * the detail (they are the ones who act on it); a coach gets one sentence.
 */
const COACH_OPAQUE = new Set(['exists', 'exists_pending', 'staff_address', 'invited_elsewhere'])

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** A hash with no known preimage: the bridging invitation must have no usable link. */
async function unusableTokenHash(): Promise<string> {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return sha256Hex(String.fromCharCode(...bytes))
}

const text = (v: unknown, max: number): string | null =>
  typeof v === 'string' ? v.trim().slice(0, max) || null : null

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) })
  if (req.method !== 'POST') return fail(req, 'method_not_allowed', 405)

  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return fail(req, 'not_authenticated', 401)

  const declared = Number(req.headers.get('content-length') ?? '0')
  if (declared > MAX_BODY_BYTES) return fail(req, 'payload_too_large', 413)

  let body: Record<string, unknown>
  try {
    const raw = await req.text()
    if (raw.length > MAX_BODY_BYTES) return fail(req, 'payload_too_large', 413)
    const parsed = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return fail(req, 'invalid_request', 400)
    body = parsed as Record<string, unknown>
  } catch {
    return fail(req, 'invalid_request', 400)
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!EMAIL_RE.test(email) || email.length > 254) return fail(req, 'invalid_email', 400)

  const firstName = text(body.first_name, 80)
  const lastName  = text(body.last_name, 80)
  if (!firstName) return fail(req, 'name_required', 400)

  const phone = text(body.phone, 32)
  if (phone && !PHONE_RE.test(phone)) return fail(req, 'invalid_phone', 400)
  const note = text(body.note, 500)

  const requestedCoach = typeof body.coach_id === 'string' && body.coach_id ? body.coach_id : null
  if (requestedCoach && !UUID_RE.test(requestedCoach)) return fail(req, 'invalid_request', 400)

  const db = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  )

  // ── Who is asking: the verified JWT and nothing else ──────────────────────
  const { data: userData, error: userError } = await db.auth.getUser(authHeader.replace('Bearer ', ''))
  if (userError || !userData?.user) return fail(req, 'not_authenticated', 401)

  const { data: profile, error: profileError } = await db
    .from('profiles')
    .select('id,role,status')
    .eq('id', userData.user.id)
    .maybeSingle()

  if (profileError) {
    console.error('client-create profile_read', profileError.code)
    return fail(req, 'server_error', 500)
  }
  if (!profile || profile.status !== 'active' || !['coach', 'admin'].includes(profile.role)) {
    return fail(req, 'forbidden', 403)
  }

  // A coach always adds for themselves. Only an admin picks somebody else, and
  // the database re-checks both (staff_add_client_refusal).
  const coachId = profile.role === 'admin' ? (requestedCoach ?? profile.id) : profile.id
  if (profile.role !== 'admin' && requestedCoach && requestedCoach !== profile.id) {
    return fail(req, 'forbidden', 403)
  }

  const subject = await requestSubject(req)
  if (!(await rateLimitOk(db, 'client-create', `${profile.id}:${subject}`, RATE_WINDOW_SECONDS, RATE_LIMIT))) {
    return fail(req, 'rate_limited', 429)
  }

  const refused = (rawCode: string, message?: string) => {
    const code = profile.role !== 'admin' && COACH_OPAQUE.has(rawCode) ? 'ask_admin' : rawCode
    const text = code === 'ask_admin' ? REFUSALS.ask_admin : (message ?? REFUSALS[code] ?? 'That client could not be added.')
    return json(req, { ok: false, error: 'refused', code, message: text }, 409)
  }

  // ── 1. Checks, and the bridging invitation ─────────────────────────────────
  const { data: prep, error: prepError } = await db.rpc('staff_add_client_prepare', {
    p_actor:      profile.id,
    p_email:      email,
    p_first_name: firstName,
    p_last_name:  lastName,
    p_coach:      coachId,
    p_token_hash: await unusableTokenHash(),
  })
  if (prepError) {
    console.error('client-create prepare', prepError.code)
    return fail(req, 'server_error', 500)
  }
  const prepared = prep as { ok: boolean; code?: string; message?: string; invitation_id?: number }
  if (!prepared?.ok || !prepared.invitation_id) {
    return refused(prepared?.code ?? 'refused', prepared?.message)
  }
  const invitationId = prepared.invitation_id

  const abort = () => db.rpc('staff_add_client_abort', { p_actor: profile.id, p_invitation_id: invitationId })

  // ── 2. The auth user. No password, no email sent ───────────────────────────
  const fullName = [firstName, lastName].filter(Boolean).join(' ')
  const { data: created, error: createError } = await db.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  })

  if (createError || !created?.user) {
    await abort()
    // An auth user with this address but no profile row: rare, and the same
    // answer as an existing account.
    const status = (createError as { status?: number } | null)?.status
    const code = (createError as { code?: string } | null)?.code
    if (status === 422 || code === 'email_exists' || code === 'user_already_exists') {
      return refused('exists')
    }
    console.error('client-create create_user', status ?? 'unknown', code ?? '')
    return fail(req, 'server_error', 500)
  }

  const athleteId = created.user.id

  // ── 3. Assign the coach, bound to this request ─────────────────────────────
  const { data: fin, error: finError } = await db.rpc('staff_add_client_finish', {
    p_actor:         profile.id,
    p_invitation_id: invitationId,
    p_athlete:       athleteId,
    p_coach:         coachId,
    p_phone:         phone,
    p_note:          note,
  })
  const finished = fin as { ok: boolean; code?: string } | null

  if (finError || !finished?.ok) {
    console.error('client-create finish', finError?.code ?? finished?.code ?? 'unknown')
    // Order matters: the invitation is accepted by now, and 054 lets the
    // account be deleted while that record stays (accepted_by goes null).
    // abort() then finds nothing to revoke, which is correct.
    const { error: delError } = await db.auth.admin.deleteUser(athleteId)
    if (delError) console.error('client-create rollback_delete', delError.status ?? 'unknown')
    await abort()
    return fail(req, 'server_error', 500)
  }

  return json(req, {
    ok: true,
    athlete_id: athleteId,
    email,
    name: fullName,
    coach_id: coachId,
  }, 201)
})
