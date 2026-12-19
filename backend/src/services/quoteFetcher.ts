import {
  getAddress,
  parseAbi,
  toHex,
  type Address,
  type PublicClient,
} from 'viem'
import type { Dex, Token } from '@prisma/client'

// ---------------------------------------------------------------------------
// On-chain quoting per protocol. Only router + factory are required (both are
// pasted in the UI); everything else is derived on-chain.
// ---------------------------------------------------------------------------

const v2FactoryAbi = parseAbi([
  'function getPair(address,address) view returns (address)',
])
const v2PairAbi = parseAbi([
  'function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)',
  'function token0() view returns (address)',
])

const v3FactoryAbi = parseAbi([
  'function getPool(address,address,uint24) view returns (address)',
])
const v3PoolAbi = parseAbi([
  'function liquidity() view returns (uint128)',
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
])
const v3QuoterV2Abi = parseAbi([
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
])

// Standard Uniswap V3 fee tiers (hundredths of a bip).
const V3_TIERS = [100, 500, 3000, 10000]

const solidlyFactoryAbi = parseAbi([
  'function getPair(address,address,bool) view returns (address)',
])
const solidlyPairAbi = parseAbi([
  'function getReserves() view returns (uint256 reserve0, uint256 reserve1, uint256 blockTimestampLast)',
  'function token0() view returns (address)',
])

export interface Quote {
  dexId: string
  dexName: string
  tokenIn: string
  tokenOut: string
  amountIn: bigint
  amountOut: bigint
  feeBps: number
  isStable: boolean
  pool: string
}

const BPS = 10_000n

/** Uniswap V2 constant-product with fee taken from the input amount. */
export function quoteV2(reserveIn: bigint, reserveOut: bigint, amountIn: bigint, feeBps: number): bigint {
  if (reserveIn === 0n || reserveOut === 0n) return 0n
  const amountInAfterFee = amountIn * (BPS - BigInt(feeBps))
  const numerator = amountInAfterFee * reserveOut
  const denominator = reserveIn * BPS + amountInAfterFee
  return numerator / denominator
}

/** Uniswap V3 constant-product approximation from the active sqrt price.
 *  sqrtPriceX96 already encodes raw token units (decimals are baked in), so no
 *  decimal adjustment is applied here: amountOut_raw = amountIn_raw * price. */
export function quoteV3(sqrtPriceX96: bigint, amountIn: bigint, feeBps: number): bigint {
  if (sqrtPriceX96 === 0n) return 0n
  const Q96 = 1n << 96n
  const priceX192 = sqrtPriceX96 * sqrtPriceX96 // tokenOut/tokenIn * 2^192
  const amountInAfterFee = (amountIn * (BPS - BigInt(feeBps))) / BPS
  return (amountInAfterFee * priceX192) / (Q96 * Q96)
}

/** Solidly stable-pool approximation: near 1:1 with fee; volatile falls back to V2. */
export function quoteSolidlyStable(reserveIn: bigint, reserveOut: bigint, amountIn: bigint, feeBps: number): bigint {
  if (reserveIn === 0n || reserveOut === 0n) return 0n
  const amountInAfterFee = (amountIn * (BPS - BigInt(feeBps))) / BPS
  // x*y = k style approximation weighted by reserves.
  return (amountInAfterFee * reserveOut) / (reserveIn + amountInAfterFee)
}

export class QuoteFetcher {
  private cache = new Map<string, { value: Quote; expires: number }>()

  constructor(private client: PublicClient) {}

  private key(dexId: string, tokenIn: string, tokenOut: string, amountIn: bigint) {
    return `${dexId}:${tokenIn}:${tokenOut}:${amountIn}`
  }

  async quote(
    dex: Dex,
    tokenIn: Token,
    tokenOut: Token,
    amountIn: bigint,
    opts: { feeBps?: number; isStable?: boolean; v3Fee?: number } = {},
  ): Promise<Quote | null> {
    const feeBps = opts.feeBps ?? dex.feeBps
    const isStable = opts.isStable ?? false
    const v3Fee = opts.v3Fee ?? 0
    const k = this.key(dex.id, tokenIn.address, tokenOut.address, amountIn) + `:${feeBps}:${isStable}:${v3Fee}`
    const hit = this.cache.get(k)
    if (hit && hit.expires > Date.now()) return hit.value

    try {
      const q = await this.fetchQuote(dex, tokenIn, tokenOut, amountIn, feeBps, isStable, v3Fee)
      if (q) this.cache.set(k, { value: q, expires: Date.now() + 2000 })
      return q
    } catch {
      return null
    }
  }

  private async fetchQuote(
    dex: Dex,
    tokenIn: Token,
    tokenOut: Token,
    amountIn: bigint,
    feeBps: number,
    isStable: boolean,
    v3Fee = 0,
  ): Promise<Quote | null> {
    const tin = getAddress(tokenIn.address)
    const tout = getAddress(tokenOut.address)
    const factory = getAddress(dex.factory)

    const base = {
      dexId: dex.id,
      dexName: dex.name,
      tokenIn: tin,
      tokenOut: tout,
      amountIn,
      feeBps,
    }

    if (dex.protocol === 'V2') {
      const pair = await this.client.readContract({
        address: factory, abi: v2FactoryAbi, functionName: 'getPair', args: [tin, tout],
      })
      if (pair === '0x0000000000000000000000000000000000000000') return null
      const [reserves, token0] = await Promise.all([
        this.client.readContract({ address: pair, abi: v2PairAbi, functionName: 'getReserves' }),
        this.client.readContract({ address: pair, abi: v2PairAbi, functionName: 'token0' }),
      ])
      const inIsToken0 = getAddress(token0) === tin
      const reserveIn = inIsToken0 ? reserves[0] : reserves[1]
      const reserveOut = inIsToken0 ? reserves[1] : reserves[0]
      const amountOut = quoteV2(reserveIn, reserveOut, amountIn, feeBps)
      return { ...base, amountOut, isStable: false, pool: pair }
    }

    if (dex.protocol === 'V3') {
      // Probe the standard fee tiers to find the real pool (feeBps alone cannot
      // identify the tier), then prefer the exact QuoterV2 output when available.
      let pool: Address | null = null
      let tier = v3Fee > 0 ? v3Fee : feeBps * 100
      // If a concrete tier is known from discovery, use it directly; otherwise probe.
      const tiersToProbe = v3Fee > 0 ? [v3Fee] : V3_TIERS
      for (const t of tiersToProbe) {
        const p = await this.client.readContract({
          address: factory, abi: v3FactoryAbi, functionName: 'getPool', args: [tin, tout, t],
        })
        if (p !== '0x0000000000000000000000000000000000000000') {
          pool = p
          tier = t
          break
        }
      }
      if (!pool) return null

      // QuoterV2 needs a nonzero price limit on the correct side of spot.
      const zeroForOne = tin.toLowerCase() < tout.toLowerCase()
      const sqrtPriceLimitX96 = zeroForOne
        ? 4295128739n // MIN_SQRT_RATIO + 1
        : 1461446703485210103287273052203988822378723970342n // MAX_SQRT_RATIO - 1

      if (dex.quoter) {
        try {
          const out = await this.client.readContract({
            address: getAddress(dex.quoter),
            abi: v3QuoterV2Abi,
            functionName: 'quoteExactInputSingle',
            args: [{ tokenIn: tin, tokenOut: tout, amountIn, fee: tier, sqrtPriceLimitX96 }],
          })
          const amountOut = out[0]
          return { ...base, amountOut, isStable: false, pool, feeBps: tier / 100 }
        } catch {
          // fall through to spot approximation
        }
      }

      const slot0 = await this.client.readContract({ address: pool, abi: v3PoolAbi, functionName: 'slot0' })
      if (slot0[0] === 0n) return null
      const sqrtPrice = zeroForOne ? slot0[0] : (1n << 96n) * (1n << 96n) / slot0[0]
      const amountOut = quoteV3(sqrtPrice, amountIn, tier / 100)
      return { ...base, amountOut, isStable: false, pool, feeBps: tier / 100 }
    }

    // SOLIDLY
    const pair = await this.client.readContract({
      address: factory, abi: solidlyFactoryAbi, functionName: 'getPair', args: [tin, tout, isStable],
    })
    if (pair === '0x0000000000000000000000000000000000000000') return null
    const [reserves, token0] = await Promise.all([
      this.client.readContract({ address: pair, abi: solidlyPairAbi, functionName: 'getReserves' }),
      this.client.readContract({ address: pair, abi: solidlyPairAbi, functionName: 'token0' }),
    ])
    const inIsToken0 = getAddress(token0) === tin
    const reserveIn = inIsToken0 ? reserves[0] : reserves[1]
    const reserveOut = inIsToken0 ? reserves[1] : reserves[0]
    const amountOut = isStable
      ? quoteSolidlyStable(reserveIn, reserveOut, amountIn, feeBps)
      : quoteV2(reserveIn, reserveOut, amountIn, feeBps)
    return { ...base, amountOut, isStable, pool: pair }
  }

  /** Price one raw unit of `token` in native-wei units via its first active pair
   *  against the native token. Returns a 1e18-scaled rate (native per token
   *  raw unit), or 0n when it cannot be determined. */
  async poolQuoteEth(token: Token, nativeToken: Token, pairs: Array<{ dex: Dex; isStable: boolean; feeBps: number }>): Promise<bigint> {
    if (token.id === nativeToken.id) return 10n ** 18n
    const one = 10n ** BigInt(token.decimals)
    for (const p of pairs) {
      const q = await this.quote(p.dex, token, nativeToken, one, { feeBps: p.feeBps, isStable: p.isStable })
      if (q && q.amountOut > 0n) {
        // amountOut is native raw units for `one` token raw units -> scale to 1e18.
        return (q.amountOut * 10n ** 18n) / one
      }
    }
    return 0n
  }

  /** Auto-fetch symbol/name/decimals for a pasted ERC-20 address. */
  async fetchTokenMetadata(address: Address) {
    const erc20 = parseAbi([
      'function symbol() view returns (string)',
      'function name() view returns (string)',
      'function decimals() view returns (uint8)',
    ])
    const [symbol, name, decimals] = await Promise.all([
      this.client.readContract({ address, abi: erc20, functionName: 'symbol' }),
      this.client.readContract({ address, abi: erc20, functionName: 'name' }).catch(() => ''),
      this.client.readContract({ address, abi: erc20, functionName: 'decimals' }),
    ])
    return { address: address.toLowerCase(), symbol, name, decimals: Number(decimals) }
  }
}

export const zeroAddressBytes = toHex(0n, { size: 32 })
