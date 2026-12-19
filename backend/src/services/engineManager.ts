import { ArbitrageEngine } from './engine'
import { prisma } from '../db'
import { log } from '../lib/logger'

// ---------------------------------------------------------------------------
// Holds the engine instance for the active network. Exactly one engine runs at
// a time: starting a new network stops the previous one. start() is serialized
// so overlapping calls cannot orphan an engine.
// ---------------------------------------------------------------------------

class EngineManager {
  private engine: ArbitrageEngine | null = null
  private _networkId: string | null = null
  private _latency = 0
  // Serializes start() calls: each waits for the previous to settle.
  private queue: Promise<unknown> = Promise.resolve()

  start(networkId: string): Promise<void> {
    const run = this.queue.then(() => this.doStart(networkId), () => this.doStart(networkId))
    this.queue = run.catch(() => undefined)
    return run
  }

  private async doStart(networkId: string) {
    // Stop (and drain) the previous engine before starting the new one.
    this.stop()

    const engine = new ArbitrageEngine(networkId, (ms) => {
      this._latency = ms
    })
    // Start fully first; only commit DB/state once it succeeds.
    await engine.start()

    await prisma.network.updateMany({ data: { isActive: false } })
    await prisma.network.update({ where: { id: networkId }, data: { isActive: true } })

    this.engine = engine
    this._networkId = networkId
    log.info(`EngineManager running ${networkId}`)
  }

  stop() {
    this.engine?.stop()
    this.engine = null
    this._networkId = null
  }

  /** Re-read DB config into the running engine (called after config PATCHes). */
  async reloadActive() {
    await this.engine?.reload()
  }

  isRunning() {
    return this.engine?.isRunning() ?? false
  }

  networkId() {
    return this._networkId
  }

  latency() {
    return this._latency
  }
}

export const engineManager = new EngineManager()
