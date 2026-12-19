import { privateKeyToAccount } from 'viem/accounts'
import type { Account } from 'viem'
import { prisma } from '../db'
import { decryptSecret } from '../lib/crypto'

// ---------------------------------------------------------------------------
// Wallet management. The private key is stored AES-256-GCM encrypted under the
// Setting key "wallet.privateKey" and only decrypted in-memory when needed.
// ---------------------------------------------------------------------------

const KEY = 'wallet.privateKey'

export async function setWalletPrivateKey(pk: string) {
  const { encryptSecret } = await import('../lib/crypto')
  await prisma.setting.upsert({
    where: { key: KEY },
    create: { key: KEY, value: encryptSecret(pk) },
    update: { value: encryptSecret(pk) },
  })
}

export async function hasWallet(): Promise<boolean> {
  const row = await prisma.setting.findUnique({ where: { key: KEY } })
  return Boolean(row)
}

export async function getWalletAccount(): Promise<Account | null> {
  const row = await prisma.setting.findUnique({ where: { key: KEY } })
  if (!row) return null
  const pk = decryptSecret(row.value)
  return privateKeyToAccount(pk as `0x${string}`)
}

export async function clearWallet() {
  await prisma.setting.deleteMany({ where: { key: KEY } })
}
