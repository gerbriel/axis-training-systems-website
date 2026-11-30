import { supabase, supabaseConfigured } from './supabase'
import { toClientAccessRow } from './coachAddedClients'
import type { CleanClient, ClientAccessRow } from './coachAddedClients'

/**
 * The network half of coach-added clients.
 *
 *   addClient        -> edge function `client-create` (verify_jwt on)
 *   sendClientInvite -> edge function `client-invite` (verify_jwt on)
 *   fetchClientAccess-> RPC `client_access_status` (052), staff only
 *   previewClientAccess -> RPC `client_access_preview` (052), anon, token-gated
 *
 * Nothing here throws. Failures come back as sentences, because every caller is
 * a form or a row that has to say something.
 */

export type AddClientResult =
  | { ok: true; athleteId: string; name: string; coachId: string }
  | { ok: false; message: string }

export type SendClientInviteResult =
  | { ok: true; link: string; emailed: boolean; sentAt: string; expiresAt: string }
  | { ok: false; message: string }

const PREVIEW_OFF = 'This is a preview. In the live portal this works for real.'

function codeMessage(code: string | undefined): string {
  switch (code) {
    case 'not_authenticated': return 'Your session expired. Sign in again.'
    case 'forbidden':         return 'You do not have permission to do that.'
    case 'invalid_email':     return 'That does not look like an email address.'
    case 'invalid_phone':     return 'That phone number has characters we cannot use.'
    case 'name_required':     return 'Enter a first name.'
    case 'rate_limited':      return 'That is a lot at once. Wait a few minutes and try again.'
    default:                  return 'Something went wrong on our side. Nothing was changed. Try again.'
  }
}

/** supabase-js does not parse a non-2xx body; the reason is on the attached Response. */
async function functionError(error: unknown): Promise<string> {
  const context = (error as { context?: Response }).context
  if (context && typeof context.json === 'function') {
    try {
      const payload = (await context.json()) as { error?: string; message?: string }
      if (payload?.error === 'refused' && payload.message) return payload.message.slice(0, 300)
      return codeMessage(payload?.error)
    } catch {
      // Non-JSON body.
    }
  }
  return codeMessage(undefined)
}

export async function addClient(input: CleanClient, isDemo = false): Promise<AddClientResult> {
  if (isDemo || !supabaseConfigured) return { ok: false, message: PREVIEW_OFF }

  const { data, error } = await supabase.functions.invoke('client-create', { body: input })
  if (error) return { ok: false, message: await functionError(error) }

  const payload = data as { athlete_id?: string; name?: string; coach_id?: string } | null
  if (!payload?.athlete_id) return { ok: false, message: codeMessage(undefined) }
  return {
    ok: true,
    athleteId: payload.athlete_id,
    name: payload.name ?? input.first_name,
    coachId: payload.coach_id ?? input.coach_id ?? '',
  }
}

export async function sendClientInvite(athleteId: string, isDemo = false): Promise<SendClientInviteResult> {
  if (isDemo || !supabaseConfigured) {
    const now = new Date()
    return {
      ok: true,
      link: `${window.location.origin}/welcome/preview-link-not-real`,
      emailed: false,
      sentAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 14 * 86_400_000).toISOString(),
    }
  }

  const { data, error } = await supabase.functions.invoke('client-invite', { body: { athlete_id: athleteId } })
  if (error) return { ok: false, message: await functionError(error) }

  const payload = data as { link?: string; emailed?: boolean; sent_at?: string; expires_at?: string } | null
  if (!payload?.link) return { ok: false, message: codeMessage(undefined) }
  return {
    ok: true,
    link: payload.link,
    emailed: payload.emailed === true,
    sentAt: payload.sent_at ?? new Date().toISOString(),
    expiresAt: payload.expires_at ?? '',
  }
}

/**
 * Status for the given athletes, keyed by id. Ids the caller may not see are
 * simply absent. `null` is an outage, so a screen can draw no badge at all
 * rather than a wrong one.
 */
export async function fetchClientAccess(athleteIds: string[], isDemo = false): Promise<Map<string, ClientAccessRow> | null> {
  const out = new Map<string, ClientAccessRow>()
  if (athleteIds.length === 0) return out

  if (isDemo || !supabaseConfigured) {
    // A believable spread: most demo athletes are in, one is waiting.
    athleteIds.forEach((id, i) => {
      out.set(id, {
        athleteId: id,
        addedByStaff: i === 1,
        addedAt: null,
        inviteSentAt: null,
        inviteEmailedAt: null,
        inviteExpiresAt: null,
        signedInAt: i === 1 ? null : new Date(Date.now() - (i + 1) * 86_400_000).toISOString(),
      })
    })
    return out
  }

  const { data, error } = await supabase.rpc('client_access_status', { p_athletes: athleteIds.slice(0, 1000) })
  if (error || !Array.isArray(data)) return null
  for (const raw of data as Record<string, unknown>[]) {
    const row = toClientAccessRow(raw)
    if (row) out.set(row.athleteId, row)
  }
  return out
}

export interface ClientAccessPreview {
  email: string
  firstName: string | null
  inviterName: string | null
  expiresAt: string
  status: 'pending' | 'revoked' | 'expired'
}

export async function previewClientAccess(token: string): Promise<ClientAccessPreview | null> {
  if (!supabaseConfigured) return null
  const { data, error } = await supabase.rpc('client_access_preview', { p_token: token })
  if (error || !Array.isArray(data) || data.length === 0) return null
  const row = data[0] as { email: string; first_name: string | null; inviter_name: string | null; expires_at: string; status: string }
  return {
    email: row.email,
    firstName: row.first_name,
    inviterName: row.inviter_name,
    expiresAt: row.expires_at,
    status: (['pending', 'revoked', 'expired'].includes(row.status) ? row.status : 'revoked') as ClientAccessPreview['status'],
  }
}
