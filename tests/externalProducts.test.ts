import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EXTERNAL_LABEL_MAX,
  EXTERNAL_URL_MAX,
  externalHref,
  externalLabelError,
  externalPriceError,
  externalStoreName,
  externalUrlError,
  isExternalProduct,
  sellableCart,
} from '../src/lib/externalProducts.ts'

// Drop-ship products (migration 051). The URL rules here mirror the CHECK
// constraint in 051, so every case below is one the database also decides the
// same way; the cart rules are the browser half of "an external item can never
// be charged through Axis" (store-checkout is the server half).

test('externalUrlError accepts plain https store links', () => {
  for (const url of [
    'https://store.example.com/p/axis-belt',
    'https://shop.example.co.uk:8443/x?ref=axis#top',
    'https://example.com',
    '  https://example.com/trimmed  ',
  ]) {
    assert.equal(externalUrlError(url), null, url)
  }
})

test('externalUrlError refuses anything that is not a plain https link', () => {
  for (const url of [
    '',
    '   ',
    'http://store.example.com/p',
    'javascript:alert(1)',
    'https://user:pw@store.example.com/p',
    'https://store.example.com/a b',
    'https://store.example.com/a\\b',
    'https://localhost/x',
    '//store.example.com/p',
    'store.example.com/p',
    'https://' + 'a'.repeat(EXTERNAL_URL_MAX) + '.com',
  ]) {
    assert.notEqual(externalUrlError(url), null, url)
  }
})

test('externalLabelError requires a short store name', () => {
  assert.equal(externalLabelError('Partner Store'), null)
  assert.notEqual(externalLabelError(''), null)
  assert.notEqual(externalLabelError('   '), null)
  assert.notEqual(externalLabelError('x'.repeat(EXTERNAL_LABEL_MAX + 1)), null)
  assert.equal(externalLabelError('x'.repeat(EXTERNAL_LABEL_MAX)), null)
})

test('externalPriceError refuses a blank or zero price so the card never says $0.00', () => {
  assert.equal(externalPriceError(2500), null)
  assert.equal(externalPriceError(1), null)
  assert.notEqual(externalPriceError(0), null)
  assert.notEqual(externalPriceError(-100), null)
  assert.notEqual(externalPriceError(NaN), null)
})

test('isExternalProduct treats any non-empty link as external, even a bad one', () => {
  assert.equal(isExternalProduct({ externalUrl: null }), false)
  assert.equal(isExternalProduct({ externalUrl: '' }), false)
  assert.equal(isExternalProduct({ externalUrl: '  ' }), false)
  assert.equal(isExternalProduct({}), false)
  assert.equal(isExternalProduct({ externalUrl: 'https://example.com/x' }), true)
  // A malformed link must not drop the item back into the Axis cart.
  assert.equal(isExternalProduct({ externalUrl: 'javascript:alert(1)' }), true)
})

test('externalHref only renders a link that passes validation', () => {
  assert.equal(externalHref({ externalUrl: 'https://example.com/x' }), 'https://example.com/x')
  assert.equal(externalHref({ externalUrl: 'javascript:alert(1)' }), null)
  assert.equal(externalHref({ externalUrl: null }), null)
})

test('externalStoreName falls back to plain copy when the label is missing', () => {
  assert.equal(externalStoreName({ externalLabel: ' Partner Store ' }), 'Partner Store')
  assert.equal(externalStoreName({ externalLabel: null }), 'the partner store')
  assert.equal(externalStoreName({}), 'the partner store')
})

test('sellableCart drops external and unknown lines and keeps the rest', () => {
  const products = [
    { externalUrl: null, variants: [{ id: 'tee-m' }, { id: 'tee-l' }] },
    { externalUrl: 'https://example.com/belt', variants: [{ id: 'belt' }] },
  ]
  const cart = [
    { variantId: 'tee-m', qty: 2 },
    { variantId: 'belt', qty: 1 },
    { variantId: 'gone', qty: 1 },
    { variantId: 'tee-l', qty: 1 },
  ]
  assert.deepEqual(sellableCart(cart, products), [
    { variantId: 'tee-m', qty: 2 },
    { variantId: 'tee-l', qty: 1 },
  ])
  assert.deepEqual(sellableCart(cart, []), [])
})
