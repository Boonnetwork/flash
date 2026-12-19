import { getAddress, parseAbi, type PublicClient } from 'viem'
import type { Dex, Token } from '@prisma/client'
import { prisma } from '../db'

// ---------------------------------------------------------------------------
// Pair auto-discovery: probe each DEX factory for every token combination and
// persist the pools that actually exist. No addresses are hardcoded; the pool
// existence check uses only the router/factory you configured in the UI.
// ---------------------------------------------------------------------------

const v2FactoryAbi = parseAbi(['function getPair(address,address) view returns (address)'])
const v3FactoryAbi = parseAbi(['function getPool(address,address,uint24) view returns (address)'])
const solidlyFactoryAbi = parseAbi(['function getPair(address,address,bool) view returns (address)'])

const ZERO = '0x0000000000000000000000000000000000000000'
// Standard Uniswap V3 fee tiers, in hundredths of a bip (0.05%, 0.3%, 1%).
const V3_TIERS = [500, 3000, 10000]

export interface DiscoverResult {
  probed: number
  created: number
  skipped: number
}

export async function discoverPairs(
  client: PublicClient,
  networkId: string,
  opts: { maxTokens?: number } = {},
): Promise<DiscoverResult> {
  const maxTokens = opts.maxTokens ?? 30
  const [dexs, tokens] = await Promise.all([
    prisma.dex.findMany({ where: { networkId, isActive: true } }),
    prisma.token.findMany({ where: { networkId, isActive: true }, take: maxTokens }),
  ])

  let probed = 0
  let created = 0
  let skipped = 0

  const persist = async (dex: Dex, a: Token, b: Token, isStable: boolean, feeBps: number, pool: string, v3Fee = 0) => {
    try {
      await prisma.tradingPair.create({
        data: {
          networkId,
          dexId: dex.id,
          tokenInId: a.id,
          tokenOutId: b.id,
          isStable,
          feeBps,
          v3Fee,
          poolAddress: pool.toLowerCase(),
        },
      })
      created++
    } catch (err) {
      // Only a unique-constraint hit means "already exists"; surface anything else.
      if ((err as { code?: string }).code === 'P2002') skipped++
      else throw err
    }
  }

  for (let i = 0; i < tokens.length; i++) {
    for (let j = i + 1; j < tokens.length; j++) {
      const a = tokens[i]
      const b = tokens[j]
      if (a.address.toLowerCase() === b.address.toLowerCase()) continue
      const addrA = getAddress(a.address)
      const addrB = getAddress(b.address)

      for (const dex of dexs) {
        const factory = getAddress(dex.factory)
        try {
          if (dex.protocol === 'V2') {
            probed++
            const pool = await client.readContract({ address: factory, abi: v2FactoryAbi, functionName: 'getPair', args: [addrA, addrB] })
            if (pool !== ZERO) await persist(dex, a, b, false, dex.feeBps, pool)
          } else if (dex.protocol === 'V3') {
            for (const tier of V3_TIERS) {
              probed++
              const pool = await client.readContract({ address: factory, abi: v3FactoryAbi, functionName: 'getPool', args: [addrA, addrB, tier] })
              if (pool !== ZERO) await persist(dex, a, b, false, tier / 100, pool, tier)
            }
          } else {
            for (const stable of [false, true]) {
              probed++
              const pool = await client.readContract({ address: factory, abi: solidlyFactoryAbi, functionName: 'getPair', args: [addrA, addrB, stable] })
              if (pool !== ZERO) await persist(dex, a, b, stable, dex.feeBps, pool)
            }
          }
        } catch {
          skipped++ // factory call failed for this dex/combination
        }
      }
    }
  }

  return { probed, created, skipped }
}
