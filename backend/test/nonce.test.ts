import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reserveNonce, commitNonce, releaseNonce, resetNonceState } from '../src/lib/nonceManager'

test('reserveNonce hands out sequential nonces', async () => {
  resetNonceState()
  const n1 = await reserveNonce('0xabc', async () => 10)
  const n2 = await reserveNonce('0xabc', async () => 10)
  assert.equal(n1, 10)
  assert.equal(n2, 11)
})

test('reserveNonce is case-insensitive on the address', async () => {
  resetNonceState()
  const n1 = await reserveNonce('0xAbC', async () => 5)
  const n2 = await reserveNonce('0xabc', async () => 5)
  assert.equal(n1, 5)
  assert.equal(n2, 6)
})

test('releaseNonce makes the nonce available again', async () => {
  resetNonceState()
  const n1 = await reserveNonce('0xdef', async () => 7)
  releaseNonce('0xdef', n1)
  const n2 = await reserveNonce('0xdef', async () => 7)
  assert.equal(n2, 7)
})

test('commitNonce advances past a confirmed nonce', async () => {
  resetNonceState()
  const n1 = await reserveNonce('0x1', async () => 3)
  commitNonce('0x1', n1)
  const n2 = await reserveNonce('0x1', async () => 3)
  assert.equal(n2, 4)
})
