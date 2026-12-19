import {
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  type Account,
  type Address,
  type PublicClient,
} from 'viem'
import type { BotConfig, Dex, Network, Token, TradingPair } from '@prisma/client'
import { prisma } from '../db'
import { log } from '../lib/logger'
import { bus } from '../lib/events'
import { config } from '../config'
import { RpcPool } from './rpcManager'
import { QuoteFetcher, type Quote } from './quoteFetcher'
import { findCycles, type CyclePath } from './pathfinder'
import { Simulator, type SimStep } from './simulator'
import { sendRawTransaction } from './privateRelay'
import { getWalletAccount } from './wallet'
import { notifyOpportunity } from './notifier'
import { fetchNativePriceUsd } from './priceOracle'
import { Reconciler } from './reconciler'
import { DEX_TYPE, PROVIDER_KIND, executorAbi } from '../lib/executorAbi'

// ---------------------------------------------------------------------------
// The arbitrage engine: one instance per active network. It scans the graph on
// each tick, quotes every hop, keeps profitable cycles, simulates them against
// the executor, and (unless in dry-run) submits the best one.
// ---------------------------------------------------------------------------

interface NetworkContext {
  network: Network
  botConfig: BotConfig
  dexs: Dex[]
  tokens: Token[]
  pairs: TradingPair[]
}

function dexTypeValue(protocol: string): number {
  if (protocol === 'V2') return DEX_TYPE.UNISWAP_V2
  if (protocol === 'V3') return DEX_TYPE.UNISWAP_V3
  return DEX_TYPE.SOLIDLY
}

export class ArbitrageEngine {
  private pool = new RpcPool()
  private timer: NodeJS.Timeout | null = null
  private running = false
  private ctx: NetworkContext | null = null
  private busy = false
  private lastTradeAt = 0
  private reconciler: Reconciler | null = null

  constructor(
    private networkId: string,
    private onStatus: (ms: number) => void,
  ) {}

  async start() {
    if (this.running) return
    await this.reload()
    if (!this.ctx) throw new Error('Network not configured')
    this.running = true
    await this.pool.load(this.networkId)
    await this.pool.pingAll()
    this.onStatus(this.pool.primary?.latency ?? 0)
    this.pool.startBlockWatcher(() => void this.tick())
    this.reconciler = new Reconciler(this.networkId, () => this.pool.client(), this.ctx.network.executorAddress)
    this.reconciler.start()
    this.schedule()
    log.info(`Engine started for ${this.ctx.network.name}`)
    bus.publish({ type: 'status', networkId: this.networkId, message: 'Engine started' })
  }

  stop() {
    this.running = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.reconciler?.stop()
    this.reconciler = null
    this.pool.stopBlockWatcher()
    log.info('Engine stopped')
    bus.publish({ type: 'status', networkId: this.networkId, message: 'Engine stopped' })
  }

  isRunning() {
    return this.running
  }

  private schedule() {
    if (!this.running) return
    this.timer = setTimeout(async () => {
      await this.tick()
      this.schedule()
    }, this.ctx?.botConfig.cooldownMs ?? config.engineTickMs)
  }

  async reload() {
    const network = await prisma.network.findUnique({
      where: { id: this.networkId },
      include: { botConfig: true },
    })
    if (!network?.botConfig) {
      this.ctx = null
      return
    }
    const [dexs, tokens, pairs] = await Promise.all([
      prisma.dex.findMany({ where: { networkId: this.networkId, isActive: true } }),
      prisma.token.findMany({ where: { networkId: this.networkId, isActive: true } }),
      prisma.tradingPair.findMany({ where: { networkId: this.networkId, isActive: true } }),
    ])
    this.ctx = { network, botConfig: network.botConfig, dexs, tokens, pairs }
  }

  // -------------------------------------------------------------------------
  // One scan tick
  // -------------------------------------------------------------------------
  private async tick() {
    if (this.busy || !this.running || !this.ctx) return
    this.busy = true
    try {
      const { botConfig, dexs, tokens, pairs, network } = this.ctx
      if (dexs.length < 2 || tokens.length < 2 || pairs.length < 2) return

      const client = this.pool.client()
      const quoter = new QuoteFetcher(client)

      const cycles = findCycles({
        dexs,
        tokens,
        pairs: pairs.map((p) => ({
          dexId: p.dexId,
          tokenInId: p.tokenInId,
          tokenOutId: p.tokenOutId,
          isStable: p.isStable,
          feeBps: p.feeBps,
          v3Fee: p.v3Fee,
        })),
        maxHops: botConfig.maxHops,
        maxCycles: 400,
      })

      const amountIn = BigInt(botConfig.tradeSizeWei || '0')
      const opportunities: Array<{ cycle: CyclePath; profit: bigint; quotes: Quote[] }> = []

      for (const cycle of cycles.slice(0, 50)) {
        const quotes: Quote[] = []
        let amount = amountIn
        let ok = true
        for (const hop of cycle.hops) {
          const q = await quoter.quote(hop.dex, hop.tokenIn, hop.tokenOut, amount, {
            feeBps: hop.feeBps,
            isStable: hop.isStable,
            v3Fee: hop.v3Fee,
          })
          if (!q || q.amountOut === 0n) {
            ok = false
            break
          }
          quotes.push(q)
          amount = q.amountOut
        }
        if (!ok) continue
        const profit = amount - amountIn
        if (profit <= 0n) continue
        opportunities.push({ cycle, profit, quotes })
      }

      opportunities.sort((a, b) => (b.profit > a.profit ? 1 : b.profit < a.profit ? -1 : 0))
      const best = opportunities[0]

      if (!best) return

      bus.publish({
        type: 'opportunity',
        networkId: this.networkId,
        network: network.name,
        message: `Found ${opportunities.length} opportunities, best +${best.profit}`,
        data: { hops: best.cycle.hops.length },
      })

      // Pre-execution simulation against the executor contract.
      if (!network.executorAddress) {
        bus.publish({
          type: 'skipped',
          networkId: this.networkId,
          network: network.name,
          message: 'No executor deployed; paste its address in the dashboard',
        })
        return
      }
      if (!network.flashLoanVault) {
        bus.publish({
          type: 'skipped',
          networkId: this.networkId,
          network: network.name,
          message: 'No flash-loan vault configured; paste it in the dashboard',
        })
        return
      }

      const account = await getWalletAccount()
      if (!account) {
        // executeArbitrage is onlyOwner; simulating from the executor address
        // would always revert NotOwner. Skip with a clear message instead.
        bus.publish({
          type: 'skipped',
          networkId: this.networkId,
          network: network.name,
          message: 'Wallet not configured; add the executor private key in Strategy settings',
        })
        return
      }
      const from = account.address as Address

      const providerKind =
        network.flashLoanKind === 'AAVE_V3' ? PROVIDER_KIND.AAVE_V3 : PROVIDER_KIND.BALANCER_V2

      const slippageBps = BigInt(Math.min(Math.max(botConfig.maxSlippageBps, 0), 5000))
      const steps: SimStep[] = best.cycle.hops.map((hop, i) => {
        const q = best.quotes[i]
        const outMin = q ? (q.amountOut * (10_000n - slippageBps)) / 10_000n : 0n
        // V3 routers expect the pool fee in hundredths of a bip, not bps.
        const isV3 = hop.dex.protocol === 'V3'
        const fee = isV3 ? (q?.feeBps ?? hop.feeBps) * 100 : q?.feeBps ?? hop.feeBps
        // SOLIDLY needs the factory address encoded in extraData (>=32 bytes).
        const extraData = hop.dex.protocol === 'SOLIDLY'
          ? encodeAbiParameters([{ type: 'address' }], [getAddress(hop.dex.factory)])
          : '0x'
        return {
          dexType: dexTypeValue(hop.dex.protocol),
          router: getAddress(hop.dex.router),
          tokenIn: getAddress(hop.tokenIn.address),
          tokenOut: getAddress(hop.tokenOut.address),
          fee,
          stable: q?.isStable ?? hop.isStable,
          extraData,
          amountOutMin: outMin,
        }
      })

      // Native price of the loan token so profit and gas share a unit.
      const nativeToken = tokens.find((t) => t.symbol.toUpperCase() === network.nativeSymbol.toUpperCase())
      if (!nativeToken) {
        bus.publish({
          type: 'skipped',
          networkId: this.networkId,
          network: network.name,
          message: `Native token ${network.nativeSymbol} not in token list; cannot price profit`,
        })
        return
      }
      const pricePairs = pairs
        .filter((p) => p.tokenInId === best.cycle.tokens[0].id || p.tokenOutId === best.cycle.tokens[0].id)
        .map((p) => ({ dex: dexs.find((d) => d.id === p.dexId)!, isStable: p.isStable, feeBps: p.feeBps }))
        .filter((p) => p.dex)
      const nativePerLoanToken = await quoter.poolQuoteEth(best.cycle.tokens[0], nativeToken, pricePairs)

      const sim = new Simulator(client)
      const result = await sim.simulate({
        executor: getAddress(network.executorAddress),
        from,
        providerKind,
        provider: getAddress(network.flashLoanVault),
        loanToken: getAddress(best.cycle.tokens[0].address),
        loanAmount: amountIn,
        minProfit: 0n,
        steps,
        l1FeeOracle: network.l1FeeOracle,
        chainId: network.chainId,
        account: account ?? undefined,
        nativePerLoanToken,
      })

      if (!result.ok) {
        bus.publish({
          type: 'skipped',
          networkId: this.networkId,
          network: network.name,
          message: `Simulation reverted: ${result.error?.slice(0, 120) ?? 'unknown'}`,
        })
        return
      }

      // Never send a live trade on an unreliable gas estimate.
      const isDryRun = botConfig.dryRun || botConfig.simulationOnly
      if (!isDryRun && !result.gasReliable) {
        bus.publish({
          type: 'skipped',
          networkId: this.networkId,
          network: network.name,
          message: 'Skipped: gas/L1 fee estimate unreliable',
        })
        return
      }

      // Gas-price circuit breaker: skip before anything else when too expensive.
      const gasGwei = result.gasPrice ? Number(result.gasPrice) / 1e9 : 0
      if (gasGwei > botConfig.maxGasPriceGwei) {
        bus.publish({
          type: 'skipped',
          networkId: this.networkId,
          network: network.name,
          message: `Gas ${gasGwei.toFixed(1)} gwei > max ${botConfig.maxGasPriceGwei}; skipped`,
        })
        return
      }

      bus.publish({
        type: 'simulated',
        networkId: this.networkId,
        network: network.name,
        message: `Simulated: gross ${result.profit} gas ${result.gasFee} net ${result.netProfitNative} (wei)`,
        data: { net: result.netProfitNative.toString(), gasFee: result.gasFee.toString() },
      })

      if (result.netProfitNative <= 0n) return

      // USD min-profit gate: convert native net profit to USD via the oracle.
      const nativePrice = await fetchNativePriceUsd(client, this.networkId, network.nativeSymbol, 10n ** 18n)
      if (!nativePrice) {
        bus.publish({
          type: 'skipped',
          networkId: this.networkId,
          network: network.name,
          message: 'Skipped: native USD price unavailable (add a stablecoin pool)',
        })
        return
      }
      {
        // netProfitNative and usdPerNative1e18 are both wei/1e18-scaled, so the
        // product is 1e36-scaled; divide by 1e36 to get whole USD.
        const usd = Number(result.netProfitNative) * Number(nativePrice.usdPerNative1e18) / 1e36
        if (usd < botConfig.minProfitUsd) {
          bus.publish({
            type: 'skipped',
            networkId: this.networkId,
            network: network.name,
            message: `Net $${usd.toFixed(4)} < min $${botConfig.minProfitUsd}; skipped`,
          })
          return
        }
      }

      // Notify (webhook) when a simulated opportunity clears the min-profit bar.
      if (network.executorAddress) {
        void notifyOpportunity({
          network: network.name,
          netProfitNative: result.netProfitNative.toString(),
          path: best.cycle.hops.map((h) => `${h.dex.name}:${h.tokenIn.symbol}->${h.tokenOut.symbol}`).join(' | '),
        })
      }

      if (botConfig.dryRun || botConfig.simulationOnly) {
        await prisma.tradeLog.create({
          data: {
            networkId: this.networkId,
            status: 'SIMULATED',
            path: JSON.stringify(best.cycle.hops.map((h) => `${h.dex.name}:${h.tokenIn.symbol}->${h.tokenOut.symbol}`)),
            expectedProfit: result.netProfitNative.toString(),
            gasPriceGwei: result.gasPrice ? Number(result.gasPrice) / 1e9 : null,
            dryRun: true,
          },
        })
        return
      }

      if (!account) {
        bus.publish({ type: 'error', networkId: this.networkId, message: 'Wallet not configured for live trading' })
        return
      }
      if (Date.now() - this.lastTradeAt < botConfig.cooldownMs) return
      // Enforce the on-chain profit gate: require at least the simulated net
      // profit (in loan-token units) so a bad fill reverts instead of losing.
      await this.execute(
        network, best, steps, amountIn, client, account, providerKind,
        result.profit, result.netProfitNative,
      )
      // Arm the cooldown only after a successful send.
      this.lastTradeAt = Date.now()
    } catch (err) {
      log.error('Engine tick failed', err)
      bus.publish({ type: 'error', networkId: this.networkId, message: (err as Error).message })
    } finally {
      this.busy = false
    }
  }

  private async execute(
    network: Network,
    best: { cycle: CyclePath; profit: bigint },
    steps: SimStep[],
    loanAmount: bigint,
    client: PublicClient,
    account: Account,
    providerKind: number,
    minProfit: bigint,
    netProfitNative: bigint,
  ) {
    const data = encodeFunctionData({
      abi: executorAbi,
      functionName: 'executeArbitrage',
      args: [
        providerKind,
        getAddress(network.flashLoanVault!),
        getAddress(best.cycle.tokens[0].address),
        loanAmount,
        minProfit,
        steps.map((s) => ({
          dexType: s.dexType,
          router: s.router,
          tokenIn: s.tokenIn,
          tokenOut: s.tokenOut,
          fee: s.fee,
          stable: s.stable,
          extraData: s.extraData as `0x${string}`,
          amountOutMin: s.amountOutMin,
        })),
      ],
    })

    const { hash, viaRelay } = await sendRawTransaction(this.networkId, client, {
      account,
      chainId: network.chainId,
      to: getAddress(network.executorAddress!),
      data,
    })

    bus.publish({
      type: 'submitted',
      networkId: this.networkId,
      network: network.name,
      message: `Submitted ${hash}${viaRelay ? ' via private relay' : ''}`,
      data: { hash },
    })

    await prisma.tradeLog.create({
      data: {
        networkId: this.networkId,
        status: 'SUBMITTED',
        path: JSON.stringify(best.cycle.hops.map((h) => `${h.dex.name}:${h.tokenIn.symbol}->${h.tokenOut.symbol}`)),
        loanToken: best.cycle.tokens[0].address,
        // Same unit as SIMULATED rows: net native wei.
        expectedProfit: netProfitNative.toString(),
        txHash: hash,
        dryRun: false,
      },
    })
  }
}
