// Prisma seed: conservative, verified defaults for Base and Arbitrum.
// DEX routers, factories, token addresses and vaults are LEFT BLANK on purpose.
// The whole point is that you paste them in the Dashboard (click Add → paste).
// Only chain IDs, explorers and official public RPCs are seeded.

import { PrismaClient } from '@prisma/client'
import crypto from 'crypto'

const prisma = new PrismaClient()

async function main() {
  // ---------------------------------------------------------------
  // Networks (Base + Arbitrum One)
  // ---------------------------------------------------------------
  const base = await prisma.network.upsert({
    where: { chainId: 8453 },
    update: {},
    create: {
      chainId: 8453,
      name: 'Base',
      nativeSymbol: 'ETH',
      explorerUrl: 'https://basescan.org',
      flashLoanKind: 'BALANCER_V2',
      isActive: true,
    },
  })

  const arb = await prisma.network.upsert({
    where: { chainId: 42161 },
    update: {},
    create: {
      chainId: 42161,
      name: 'Arbitrum One',
      nativeSymbol: 'ETH',
      explorerUrl: 'https://arbiscan.io',
      flashLoanKind: 'BALANCER_V2',
      isActive: false,
    },
  })

  // ---------------------------------------------------------------
  // Official public RPCs (free, no API key)
  // ---------------------------------------------------------------
  const publicRpcs: Array<{ networkId: string; label: string; url: string }> = [
    // Base
    { networkId: base.id, label: 'Base Public RPC', url: 'https://mainnet.base.org' },
    { networkId: base.id, label: 'Base Public RPC (alt)', url: 'https://base.llamarpc.com' },
    // Arbitrum
    { networkId: arb.id, label: 'Arbitrum Public RPC', url: 'https://arb1.arbitrum.io/rpc' },
    { networkId: arb.id, label: 'Arbitrum Public RPC (alt)', url: 'https://arbitrum.llamarpc.com' },
  ]

  for (const r of publicRpcs) {
    await prisma.rpcEndpoint.upsert({
      where: { networkId_url: { networkId: r.networkId, url: r.url } },
      create: {
        networkId: r.networkId,
        label: r.label,
        url: r.url,
        kind: 'HTTP',
        isPaid: false,
        isActive: true, // first one per network becomes active
      },
      update: {},
    })
  }

  // ---------------------------------------------------------------
  // BotConfig (defaults, user overrides via UI)
  // ---------------------------------------------------------------
  for (const n of [base, arb]) {
    await prisma.botConfig.upsert({
      where: { networkId: n.id },
      create: {
        networkId: n.id,
        dryRun: true,
        minProfitUsd: 0.5,
        maxGasPriceGwei: 50,
        maxSlippageBps: 100,
        maxHops: 3,
        tradeSizeWei: '10000000000000000', // 0.01 ETH
        simulationOnly: true,
        cooldownMs: 500,
      },
      update: {},
    })
  }

  // ---------------------------------------------------------------
  // Demo admin user (username: admin, password: changeme)
  // ---------------------------------------------------------------
  const adminPwd = 'changeme'
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(adminPwd, salt, 64).toString('hex')
  const passwordHash = `scrypt$${salt}$${hash}`

  await prisma.user.upsert({
    where: { username: 'admin' },
    create: {
      username: 'admin',
      passwordHash,
    },
    update: {},
  })

  console.log('✅ Seed complete:')
  console.log('  Networks: Base (8453), Arbitrum One (42161)')
  console.log('  Public RPCs added (Base + Arbitrum)')
  console.log('  BotConfig defaults applied (dryRun = true)')
  console.log('  Admin user created: admin / changeme')
}

main()
  .catch((e) => {
    console.error('Seed failed:', e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
