import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  canOfferInvite,
  clientAccessBadge,
  clientAccessState,
  inviteResultMessage,
  patchClientAccess,
  shortDate,
  toClientAccessRow,
  validateNewClient,
} from '../src/lib/coachAddedClients.ts'
import type { ClientAccessRow, NewClientInput } from '../src/lib/coachAddedClients.ts'

const NOW = Date.parse('2026-11-29T18:00:00Z')
const DAY = 86_400_000
const iso = (offsetDays: number) => new Date(NOW + offsetDays * DAY).toISOString()

const blank: NewClientInput = { firstName: '', lastName: '', email: '', phone: '', note: '', coachId: null }

const row = (patch: Partial<ClientAccessRow> = {}): ClientAccessRow => ({
  athleteId: 'a1', addedByStaff: true, addedAt: iso(-3), inviteSentAt: null,
  inviteEmailedAt: null, inviteExpiresAt: null, signedInAt: null, ...patch,
})

// ── validation ───────────────────────────────────────────────────────────────

test('a name and an email are enough, and the email is normalised', () => {
  const res = validateNewClient({ ...blank, firstName: '  Dana ', email: '  Dana.Lee@Example.COM ' }, false)
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.deepEqual(res.value, {
    first_name: 'Dana', last_name: null, email: 'dana.lee@example.com', phone: null, note: null, coach_id: null,
  })
})

test('missing first name and bad email are both reported', () => {
  const res = validateNewClient({ ...blank, email: 'not-an-email' }, false)
  assert.equal(res.ok, false)
  if (res.ok) return
  assert.ok(res.errors.firstName)
  assert.ok(res.errors.email)
})

test('an admin must pick a coach; a coach does not', () => {
  const input = { ...blank, firstName: 'Dana', email: 'dana@example.com' }
  const admin = validateNewClient(input, true)
  assert.equal(admin.ok, false)
  if (!admin.ok) assert.ok(admin.errors.coachId)
  assert.equal(validateNewClient(input, false).ok, true)
  const picked = validateNewClient({ ...input, coachId: 'c1' }, true)
  assert.equal(picked.ok, true)
  if (picked.ok) assert.equal(picked.value.coach_id, 'c1')
})

test('phone is optional but must look like a phone number', () => {
  const base = { ...blank, firstName: 'Dana', email: 'dana@example.com' }
  assert.equal(validateNewClient({ ...base, phone: '(559) 555-0101' }, false).ok, true)
  const bad = validateNewClient({ ...base, phone: 'call me' }, false)
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.ok(bad.errors.phone)
})

test('over-long fields are refused rather than silently cut', () => {
  const base = { ...blank, firstName: 'Dana', email: 'dana@example.com' }
  const res = validateNewClient({ ...base, lastName: 'x'.repeat(81), note: 'y'.repeat(501) }, false)
  assert.equal(res.ok, false)
  if (!res.ok) {
    assert.ok(res.errors.lastName)
    assert.ok(res.errors.note)
  }
})

// ── status ───────────────────────────────────────────────────────────────────

test('added but never sent is not invited', () => {
  assert.equal(clientAccessState(row(), NOW), 'not_invited')
  assert.equal(clientAccessBadge(row(), NOW).label, 'Not invited yet')
})

// shortDate formats in the machine's own zone, so the tests check the shape
// rather than pin a day that would flip between CI and a laptop.
test('shortDate drops the year for this year and keeps it otherwise', () => {
  assert.match(shortDate(iso(-1), NOW), /^[A-Z][a-z]{2} \d{1,2}$/)
  assert.match(shortDate('2025-06-15T12:00:00Z', NOW), /^[A-Z][a-z]{2} \d{1,2}, 2025$/)
})

test('a live link reads as invite sent, with the day it went out', () => {
  const r = row({ inviteSentAt: iso(-1), inviteExpiresAt: iso(13) })
  assert.equal(clientAccessState(r, NOW), 'invite_sent')
  const badge = clientAccessBadge(r, NOW)
  assert.equal(badge.tone, 'info')
  assert.equal(badge.label, `Invite sent ${shortDate(iso(-1), NOW)}`)
  assert.match(badge.detail, /link made/)
})

test('an emailed link says emailed', () => {
  const r = row({ inviteSentAt: iso(-1), inviteEmailedAt: iso(-1), inviteExpiresAt: iso(13) })
  assert.match(clientAccessBadge(r, NOW).detail, /emailed/)
})

test('a dead link is called out instead of claiming invite sent', () => {
  const r = row({ inviteSentAt: iso(-20), inviteExpiresAt: iso(-6) })
  assert.equal(clientAccessState(r, NOW), 'invite_expired')
  assert.equal(clientAccessBadge(r, NOW).tone, 'warn')
  assert.equal(canOfferInvite(r, NOW), true)
})

test('signed in wins over any invite state, and hides Send invite', () => {
  const r = row({ inviteSentAt: iso(-20), inviteExpiresAt: iso(-6), signedInAt: iso(-2) })
  assert.equal(clientAccessState(r, NOW), 'signed_in')
  assert.equal(clientAccessBadge(r, NOW).label, 'Signed in')
  assert.equal(canOfferInvite(r, NOW), false)
})

test('a self-signed-up athlete (not staff-added) who has signed in reads as signed in', () => {
  assert.equal(clientAccessState(row({ addedByStaff: false, addedAt: null, signedInAt: iso(-40) }), NOW), 'signed_in')
})

test('RPC rows are mapped and junk is dropped', () => {
  assert.equal(toClientAccessRow({}), null)
  const mapped = toClientAccessRow({
    athlete_id: 'a9', added_by_staff: true, added_at: iso(-1), invite_sent_at: null,
    invite_emailed_at: null, invite_expires_at: null, signed_in_at: iso(0),
  })
  assert.equal(mapped?.athleteId, 'a9')
  assert.equal(mapped?.addedByStaff, true)
  assert.equal(mapped?.signedInAt, iso(0))
})

test('patchClientAccess updates one row and leaves the rest, even from an outage', () => {
  const sent = { inviteSentAt: iso(0), inviteEmailedAt: null, inviteExpiresAt: iso(14) }
  const before = new Map([['a1', row()], ['a2', row({ athleteId: 'a2', signedInAt: iso(-1) })]])
  const after = patchClientAccess(before, 'a1', sent)
  assert.notEqual(after, before)
  assert.equal(after.get('a1')?.inviteSentAt, iso(0))
  assert.equal(after.get('a1')?.addedByStaff, true)
  assert.equal(after.get('a2')?.signedInAt, iso(-1))
  assert.equal(before.get('a1')?.inviteSentAt, null)
  // No map at all (an outage) still yields the one row we now know about.
  const fromNull = patchClientAccess(null, 'a3', sent)
  assert.equal(fromNull.size, 1)
  assert.equal(clientAccessState(fromNull.get('a3')!, NOW), 'invite_sent')
})

test('the result sentence tells staff to copy the link when mail is off', () => {
  assert.match(inviteResultMessage('Dana', 'dana@example.com', false), /Email is not set up.*Copy the link/)
  assert.match(inviteResultMessage('Dana', 'dana@example.com', true), /emailed to dana@example.com/)
})

test('no user-facing copy uses an em dash', () => {
  const strings = [
    clientAccessBadge(row(), NOW).detail,
    clientAccessBadge(row({ inviteSentAt: iso(-1), inviteExpiresAt: iso(10) }), NOW).detail,
    clientAccessBadge(row({ inviteSentAt: iso(-20), inviteExpiresAt: iso(-6) }), NOW).detail,
    clientAccessBadge(row({ signedInAt: iso(-1) }), NOW).detail,
    inviteResultMessage('Dana', 'd@example.com', true),
    inviteResultMessage('Dana', 'd@example.com', false),
  ]
  for (const s of strings) assert.equal(s.includes('—'), false, s)
})
