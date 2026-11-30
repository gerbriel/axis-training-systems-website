/**
 * Clients a coach adds without inviting them, as pure logic.
 *
 * No Supabase, no React, no runtime import: `node --test` loads this file
 * directly (tests/coachAddedClients.test.ts). The network half is
 * coachAddedClientsApi.ts.
 *
 * The server decides everything that matters (supabase/functions/client-create,
 * client-invite and migration 052). What lives here is what a form and a badge
 * need: checking input before it is sent, and turning the status row into one
 * of three words.
 */

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export interface NewClientInput {
  firstName: string
  lastName: string
  email: string
  phone: string
  note: string
  /** Required when an admin adds; a coach always adds for themselves. */
  coachId: string | null
}

export type NewClientField = 'firstName' | 'lastName' | 'email' | 'phone' | 'note' | 'coachId'

export interface CleanClient {
  first_name: string
  last_name: string | null
  email: string
  phone: string | null
  note: string | null
  coach_id: string | null
}

export type ValidationResult =
  | { ok: true; value: CleanClient }
  | { ok: false; errors: Partial<Record<NewClientField, string>> }

/** Same shape the edge function accepts. Kept loose on purpose: the mailbox is the real test. */
const CLIENT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const CLIENT_PHONE_RE = /^[0-9+().\-\s]{7,32}$/

const NAME_MAX = 80
const NOTE_MAX = 500

/**
 * Trim, normalise, and say what is wrong in words a coach can act on.
 * `requireCoach` is true on the admin screens, where a coach must be picked.
 */
export function validateNewClient(input: NewClientInput, requireCoach: boolean): ValidationResult {
  const errors: Partial<Record<NewClientField, string>> = {}

  const firstName = input.firstName.trim()
  const lastName = input.lastName.trim()
  const email = input.email.trim().toLowerCase()
  const phone = input.phone.trim()
  const note = input.note.trim()
  const coachId = input.coachId?.trim() || null

  if (!firstName) errors.firstName = 'Enter a first name.'
  else if (firstName.length > NAME_MAX) errors.firstName = `Keep the first name under ${NAME_MAX} characters.`

  if (lastName.length > NAME_MAX) errors.lastName = `Keep the last name under ${NAME_MAX} characters.`

  if (!email) errors.email = 'Enter an email address.'
  else if (email.length > 254 || !CLIENT_EMAIL_RE.test(email)) errors.email = 'That does not look like an email address.'

  if (phone && !CLIENT_PHONE_RE.test(phone)) errors.phone = 'Use digits, spaces, dashes or brackets.'

  if (note.length > NOTE_MAX) errors.note = `Keep the note under ${NOTE_MAX} characters.`

  if (requireCoach && !coachId) errors.coachId = 'Pick the coach this client works with.'

  if (Object.keys(errors).length > 0) return { ok: false, errors }

  return {
    ok: true,
    value: {
      first_name: firstName,
      last_name: lastName || null,
      email,
      phone: phone || null,
      note: note || null,
      coach_id: coachId,
    },
  }
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

/** One row of `client_access_status` (052), camel-cased. */
export interface ClientAccessRow {
  athleteId: string
  addedByStaff: boolean
  addedAt: string | null
  inviteSentAt: string | null
  inviteEmailedAt: string | null
  inviteExpiresAt: string | null
  signedInAt: string | null
}

export type ClientAccessState = 'not_invited' | 'invite_sent' | 'invite_expired' | 'signed_in'

/**
 * Signed in beats everything: once they are in, the invite is history. An
 * invite that has expired without a sign-in is called out, because "Invite
 * sent" on a dead link is the one badge that would mislead.
 *
 * A row is required on purpose. `client_access_status` returns rows only for
 * athletes the caller may see, so "no row" means "not yours", not "not
 * invited"; a screen with no row for somebody draws nothing for them.
 */
export function clientAccessState(row: ClientAccessRow, now = Date.now()): ClientAccessState {
  if (row.signedInAt) return 'signed_in'
  if (row.inviteSentAt) {
    if (row.inviteExpiresAt && new Date(row.inviteExpiresAt).getTime() <= now) return 'invite_expired'
    return 'invite_sent'
  }
  return 'not_invited'
}

/** "Nov 4" this year, "Nov 4, 2025" otherwise. Fixed locale so tests are stable. */
export function shortDate(iso: string, now = Date.now()): string {
  const d = new Date(iso)
  const sameYear = d.getFullYear() === new Date(now).getFullYear()
  return d.toLocaleDateString('en-US', sameYear
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' })
}

export interface ClientAccessBadge {
  state: ClientAccessState
  label: string
  /** Longer sentence for a title attribute or a screen reader. */
  detail: string
  tone: 'muted' | 'info' | 'warn' | 'ok'
}

export function clientAccessBadge(row: ClientAccessRow, now = Date.now()): ClientAccessBadge {
  const state = clientAccessState(row, now)
  switch (state) {
    case 'signed_in':
      return {
        state, tone: 'ok', label: 'Signed in',
        detail: `Signed in${row.signedInAt ? ` last on ${shortDate(row.signedInAt, now)}` : ''}.`,
      }
    case 'invite_sent': {
      const when = row.inviteSentAt ? shortDate(row.inviteSentAt, now) : ''
      return {
        state, tone: 'info', label: `Invite sent ${when}`.trim(),
        detail: row.inviteEmailedAt
          ? `Invite emailed on ${when}. They have not signed in yet.`
          : `Invite link made on ${when}. They have not signed in yet.`,
      }
    }
    case 'invite_expired':
      return {
        state, tone: 'warn', label: 'Invite expired',
        detail: 'The last invite link expired before they signed in. Send a new one.',
      }
    default:
      return {
        state: 'not_invited', tone: 'muted', label: 'Not invited yet',
        detail: 'Their account works for you already. They cannot sign in until you send an invite.',
      }
  }
}

/** Whether to offer "Send invite" at all. Not for somebody who is already in. */
export function canOfferInvite(row: ClientAccessRow, now = Date.now()): boolean {
  return clientAccessState(row, now) !== 'signed_in'
}

/**
 * The status map after "Send invite" succeeded for one athlete, so a screen can
 * update its badge without a reload. `null` (an outage) is treated as empty:
 * the one row we now know about is better than none.
 */
export function patchClientAccess(
  access: Map<string, ClientAccessRow> | null,
  athleteId: string,
  patch: Partial<ClientAccessRow>,
): Map<string, ClientAccessRow> {
  const next = new Map(access ?? [])
  const base: ClientAccessRow = next.get(athleteId) ?? {
    athleteId, addedByStaff: false, addedAt: null, inviteSentAt: null,
    inviteEmailedAt: null, inviteExpiresAt: null, signedInAt: null,
  }
  next.set(athleteId, { ...base, ...patch })
  return next
}

/** The raw RPC row into the camel-cased shape. Tolerates missing fields. */
export function toClientAccessRow(raw: Record<string, unknown>): ClientAccessRow | null {
  const id = typeof raw.athlete_id === 'string' ? raw.athlete_id : null
  if (!id) return null
  const s = (k: string) => (typeof raw[k] === 'string' ? (raw[k] as string) : null)
  return {
    athleteId: id,
    addedByStaff: raw.added_by_staff === true,
    addedAt: s('added_at'),
    inviteSentAt: s('invite_sent_at'),
    inviteEmailedAt: s('invite_emailed_at'),
    inviteExpiresAt: s('invite_expires_at'),
    signedInAt: s('signed_in_at'),
  }
}

/** What staff read after "Send invite", depending on whether mail went out. */
export function inviteResultMessage(name: string, email: string, emailed: boolean): string {
  return emailed
    ? `Invite emailed to ${email}. You can also copy the link below and text it to ${name}.`
    : `Email is not set up, so nothing was sent. Copy the link below and send it to ${name} yourself.`
}
