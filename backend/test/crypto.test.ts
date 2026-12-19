import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hashPassword, verifyPassword, encryptSecret, decryptSecret } from '../src/lib/crypto'

test('password hash verifies and rejects wrong passwords', () => {
  const hash = hashPassword('s3cret!')
  assert.ok(verifyPassword('s3cret!', hash))
  assert.ok(!verifyPassword('wrong', hash))
})

test('password hashes are salted (different each time)', () => {
  assert.notEqual(hashPassword('x'), hashPassword('x'))
})

test('encrypt/decrypt round-trips', () => {
  const secret = '0x' + 'ab'.repeat(32)
  assert.equal(decryptSecret(encryptSecret(secret)), secret)
})

test('decrypt rejects tampered ciphertext (GCM auth)', () => {
  const enc = encryptSecret('hello')
  const tampered = enc.slice(0, -2) + (enc.endsWith('00') ? '11' : '00')
  assert.throws(() => decryptSecret(tampered))
})
