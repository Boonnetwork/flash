import crypto from 'crypto'
import { config } from '../config'

// ---------------------------------------------------------------------------
// Password hashing (scrypt) and session tokens
// ---------------------------------------------------------------------------

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, salt, 64).toString('hex')
  return `scrypt$${salt}$${hash}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split('$')
  if (scheme !== 'scrypt' || !salt || !hash) return false
  const derived = crypto.scryptSync(password, salt, 64)
  const expected = Buffer.from(hash, 'hex')
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected)
}

export function generateToken(): string {
  return crypto.randomBytes(32).toString('hex')
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

// ---------------------------------------------------------------------------
// AES-256-GCM for the executor wallet private key at rest
// ---------------------------------------------------------------------------

function encryptionKey(): Buffer {
  const raw = config.walletEncryptionKey
  if (!raw) throw new Error('WALLET_ENCRYPTION_KEY is not set')
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex')
  const b64 = Buffer.from(raw, 'base64')
  // Fail closed: accept only a well-formed 32-byte base64 key, never hash an
  // arbitrary passphrase (a weak key silently weakens AES-256-GCM).
  if (b64.length === 32 && b64.toString('base64').replace(/=+$/, '') === raw.replace(/=+$/, '')) return b64
  throw new Error('WALLET_ENCRYPTION_KEY must be a 32-byte hex or base64 key')
}

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv)
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1$${iv.toString('hex')}$${tag.toString('hex')}$${enc.toString('hex')}`
}

export function decryptSecret(payload: string): string {
  const [version, ivHex, tagHex, dataHex] = payload.split('$')
  if (version !== 'v1' || !ivHex || !tagHex || !dataHex) {
    throw new Error('Malformed encrypted secret')
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivHex, 'hex'))
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'))
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8')
}

export function maskAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`
}
