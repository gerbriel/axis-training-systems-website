import { test } from 'node:test'
import assert from 'node:assert/strict'
import { googleIdentityEnabled, makeNonce, sha256Hex, toHex } from '../src/lib/googleIdentity.ts'

// The nonce is the replay protection on the ID-token sign-in: Google carries
// the hash, Supabase is handed the raw value and checks one against the other.
// If these two halves ever disagree, every Google sign-in fails.

test('toHex pads every byte to two characters', () => {
  assert.equal(toHex(new Uint8Array([0, 1, 15, 16, 255])), '00010f10ff')
})

test('sha256Hex matches the known digest', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('makeNonce: hashed is the SHA-256 of raw, and raw is 32 random bytes', async () => {
  const a = await makeNonce()
  const b = await makeNonce()
  assert.match(a.raw, /^[0-9a-f]{64}$/)
  assert.equal(a.hashed, await sha256Hex(a.raw))
  assert.notEqual(a.raw, b.raw)
})

test('stays on the redirect flow when no client ID is configured', () => {
  assert.equal(googleIdentityEnabled(), false)
})
