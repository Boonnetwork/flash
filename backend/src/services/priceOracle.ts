import { parseAbi, getAddress, type Address, type PublicClient } from 'viem'
import type { Dex, Token } from '@prisma/client'
import { prisma } from '../db'

// ---------------------------------------------------------------------------
// Price oracle: native-token price in USD, sourced from an active stablecoin
// pool (USDC/USDT) on any active DEX. No addresses are hardcoded: the caller
// picks the stable by symbol from the DB, and the pool is read via the factory.
// ---------------------------------------------------------------------------

const v2FactoryAbi = parseAbi(['function getPair(address,address) view returns (address)'])
const v2PairAbi = parseAbi([
  'function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32)',
  'function token0() view returns (address)',
])
const v3FactoryAbi = parseAbi(['function getPool(address,address,uint24) view returns (address)'])
const v3QuoterV2Abi = parseAbi([
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160, uint32, uint256)',
])

const ZERO = '0x0000000000000000000000000000000000000000'

/** Return native price in USD micro-units scaled 1e18, or null if unknown. */
export async function fetchNativePriceUsd(
  client: PublicClient,
  networkId: string,
  nativeSymbol: string,
  nativeAmountRaw: bigint,
): Promise<{ usdPerNative1e18: bigint; stableToken: Token; dex: Dex } | null> {
  // Prefer the canonical stable (USDC) over bridged variants (USDC.e).
  const stableSymbols = ['USDC', 'USDT', 'DAI', 'USDC.E']
  const [tokens, dexs] = await Promise.all([
    prisma.token.findMany({ where: { networkId, isActive: true } }),
    prisma.dex.findMany({ where: { networkId, isActive: true } }),
  ])
  const stable =
    tokens.find((t) => t.symbol.toUpperCase() === 'USDC') ??
    tokens.find((t) => stableSymbols.includes(t.symbol.toUpperCase()))
  const native = tokens.find((t) => t.symbol.toUpperCase() === nativeSymbol.toUpperCase())
  if (!stable || !native) return null
  // Stablecoin raw units per whole stable coin (USDC is usually 6, not 18).
  const stableScale = 10n ** BigInt(stable.decimals)

  for (const dex of dexs) {
    const factory = getAddress(dex.factory)
    const stableAddr = getAddress(stable.address) as Address
    const nativeAddr = getAddress(native.address) as Address
    try {
      if (dex.protocol === 'V2') {
        const pool = await client.readContract({ address: factory, abi: v2FactoryAbi, functionName: 'getPair', args: [nativeAddr, stableAddr] })
        if (pool === ZERO) continue
        const [reserves, token0] = await Promise.all([
          client.readContract({ address: pool, abi: v2PairAbi, functionName: 'getReserves' }),
          client.readContract({ address: pool, abi: v2PairAbi, functionName: 'token0' }),
        ])
        const nativeIs0 = getAddress(token0) === nativeAddr
        const reserveNative = nativeIs0 ? reserves[0] : reserves[1]
        const reserveStable = nativeIs0 ? reserves[1] : reserves[0]
        if (reserveNative === 0n) continue
        // USD per one whole native token, 1e18-scaled:
        //   (stableReserve / nativeReserve) * nativeScale * 1e18 / stableScale
        const nativeScale = 10n ** BigInt(native.decimals)
        const usdPerNative = (reserveStable * nativeScale * 10n ** 18n) / (reserveNative * stableScale)
        return { usdPerNative1e18: usdPerNative, stableToken: stable, dex }
      } else if (dex.protocol === 'V3' && dex.quoter) {
        // Use the V3 Quoter for exact math. Try every standard fee tier so the
        // real native/stable pool is found regardless of the DEX default.
        const quoter = getAddress(dex.quoter) as Address
        const zeroForOne = nativeAddr.toLowerCase() < stableAddr.toLowerCase()
        // QuoterV2 requires a nonzero price limit on the correct side of spot.
        const sqrtPriceLimitX96 = zeroForOne
          ? 4295128739n // MIN_SQRT_RATIO + 1
          : 1461446703485210103287273052203988822378723970342n // MAX_SQRT_RATIO - 1
        for (const fee of [100, 500, 3000, 10000]) {
          let amountOut = 0n
          try {
            const out = await client.readContract({
              address: quoter,
              abi: v3QuoterV2Abi,
              functionName: 'quoteExactInputSingle',
              args: [{ tokenIn: nativeAddr, tokenOut: stableAddr, amountIn: nativeAmountRaw, fee, sqrtPriceLimitX96 }],
            })
            amountOut = out[0]
          } catch {
            continue
          }
          if (amountOut === 0n) continue
          // amountOut is stable raw units for nativeAmountRaw native raw units.
          // Normalize both to whole tokens, then scale USD to 1e18.
          const nativeScale = 10n ** BigInt(native.decimals)
          const usdPerNative =
            (amountOut * nativeScale * 10n ** 18n) / (nativeAmountRaw * stableScale)
          return { usdPerNative1e18: usdPerNative, stableToken: stable, dex }
        }
      }
    } catch {
      continue
    }
  }
  return null
}
