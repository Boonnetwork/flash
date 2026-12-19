import {
  createPublicClient,
  http,
  webSocket,
  type PublicClient,
  type Transport,
} from 'viem'
import { mainnet } from 'viem/chains'
import { prisma } from '../db'
import { log } from '../lib/logger'
import { bus } from '../lib/events'

export interface RpcEntry {
  id: string
  label: string
  url: string
  kind: 'HTTP' | 'WEBSOCKET'
  isPaid: boolean
  latency: number | null
}

// viem's chain object is only used for `name`/`id` metadata here; all RPC
// calls go to the configured endpoint, so a placeholder chain is fine and
// keeps the runtime free of hardcoded per-network definitions.
const placeholderChain = mainnet

function makeClient(url: string, kind: 'HTTP' | 'WEBSOCKET'): PublicClient {
  const transport: Transport = kind === 'WEBSOCKET' ? webSocket(url) : http(url)
  return createPublicClient({ chain: placeholderChain, transport })
}

export class RpcPool {
  private clients = new Map<string, PublicClient>()
  private order: RpcEntry[] = []
  private chainId: number | null = null
  private unwatch: (() => void) | null = null
  private onBlock: ((blockNumber: bigint) => void) | null = null

  get primary(): RpcEntry | undefined {
    return this.order[0]
  }

  client(entryId?: string): PublicClient {
    const id = entryId ?? this.order[0]?.id
    const c = id ? this.clients.get(id) : undefined
    if (!c) throw new Error('No RPC endpoint available')
    return c
  }

  async load(networkId: string) {
    const network = await prisma.network.findUnique({ where: { id: networkId } })
    if (!network) throw new Error('Network not found')
    this.chainId = network.chainId

    const endpoints = await prisma.rpcEndpoint.findMany({ where: { networkId } })
    this.clients.clear()
    this.order = endpoints
      .map((e) => ({
        id: e.id,
        label: e.label,
        url: e.url,
        kind: e.kind as 'HTTP' | 'WEBSOCKET',
        isPaid: e.isPaid,
        latency: e.lastLatency,
      }))
      .sort((a, b) => {
        // Paid first, then lowest latency, then configured order.
        if (a.isPaid !== b.isPaid) return a.isPaid ? -1 : 1
        return (a.latency ?? 99999) - (b.latency ?? 99999)
      })

    for (const e of this.order) this.clients.set(e.id, makeClient(e.url, e.kind))
    log.info(`RPC pool loaded for ${network.name}: ${this.order.length} endpoints`)
  }

  async pingAll(): Promise<RpcEntry[]> {
    const results = await Promise.all(
      this.order.map(async (e) => {
        const started = Date.now()
        try {
          await this.clients.get(e.id)!.getBlockNumber()
          e.latency = Date.now() - started
        } catch {
          e.latency = null
        }
        await prisma.rpcEndpoint.update({
          where: { id: e.id },
          data: { lastLatency: e.latency },
        })
        return e
      }),
    )
    this.order.sort((a, b) => {
      if (a.isPaid !== b.isPaid) return a.isPaid ? -1 : 1
      return (a.latency ?? 99999) - (b.latency ?? 99999)
    })
    return results
  }

  /** Run `fn` against endpoints in order, failing over on error. */
  async withFailover<T>(fn: (client: PublicClient) => Promise<T>): Promise<T> {
    let lastErr: unknown
    for (const e of this.order) {
      try {
        return await fn(this.clients.get(e.id)!)
      } catch (err) {
        lastErr = err
        log.warn(`RPC ${e.label} failed, trying next endpoint`)
      }
    }
    throw lastErr ?? new Error('All RPC endpoints failed')
  }

  startBlockWatcher(handler: (blockNumber: bigint) => void) {
    this.stopBlockWatcher()
    this.onBlock = handler
    const ws = this.order.find((e) => e.kind === 'WEBSOCKET')
    const client = this.clients.get((ws ?? this.order[0])?.id ?? '')
    if (!client) return
    const watchArgs = {
      onBlock: async (block: { number: bigint }) => {
        this.onBlock?.(block.number)
      },
      pollInterval: 1000,
    } as const
    // viem's poll flag is typed per transport; cast through unknown to allow
    // choosing between websocket push and HTTP polling at runtime.
    this.unwatch = client.watchBlocks({
      ...(watchArgs as object),
      poll: Boolean(ws === undefined),
    } as Parameters<typeof client.watchBlocks>[0])
  }

  stopBlockWatcher() {
    this.unwatch?.()
    this.unwatch = null
    // Notify listeners that the watcher stopped.
    bus.publish({ type: 'status', message: 'Block watcher stopped' })
  }

  getChainId() {
    return this.chainId
  }
}
