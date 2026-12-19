import { getAddress, parseAbi, type PublicClient } from 'viem'
import { prisma } from '../db'
import { log } from '../lib/logger'

const balanceAbi = parseAbi(['function balanceOf(address) view returns (uint256)'])

// ---------------------------------------------------------------------------
// Trade reconciliation: after submit, poll the receipt and finalize the log
// row with CONFIRMED/REVERTED, realized profit and gas used.
// ---------------------------------------------------------------------------

const EXECUTOR_TOPIC = '0x' // unused placeholder; profit read via balance delta instead

export class Reconciler {
  private timer: NodeJS.Timeout | null = null

  constructor(
    private networkId: string,
    private getClient: () => PublicClient,
    private executor: string | null,
  ) {}

  start(intervalMs = 10_000) {
    if (this.timer) return
    this.timer = setInterval(() => void this.reconcilePending(), intervalMs)
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async reconcilePending() {
    if (!this.executor) return
    let pending
    try {
      pending = await prisma.tradeLog.findMany({
        where: { networkId: this.networkId, status: 'SUBMITTED', txHash: { not: null } },
        take: 20,
      })
    } catch (err) {
      log.warn(`Reconcile query failed: ${(err as Error).message}`)
      return
    }
    for (const row of pending) {
      try {
        const receipt = await this
          .getClient()
          .getTransactionReceipt({ hash: row.txHash as `0x${string}` })
          .catch(() => null)
        if (!receipt) continue // not mined yet

        if (receipt.status === 'success') {
          // Measure realized profit as the executor's loan-token balance just
          // after the tx, minus its balance just before (post-repayment profit).
          let realized: string | null = null
          if (row.loanToken && this.executor) {
            try {
              const client = this.getClient()
              const [after, before] = await Promise.all([
                client.readContract({
                  address: getAddress(row.loanToken),
                  abi: balanceAbi,
                  functionName: 'balanceOf',
                  args: [getAddress(this.executor)],
                  blockNumber: receipt.blockNumber,
                }),
                client.readContract({
                  address: getAddress(row.loanToken),
                  abi: balanceAbi,
                  functionName: 'balanceOf',
                  args: [getAddress(this.executor)],
                  blockNumber: receipt.blockNumber - 1n,
                }),
              ])
              realized = (after - before).toString()
            } catch {
              realized = null
            }
          }
          await prisma.tradeLog.update({
            where: { id: row.id },
            data: {
              status: 'CONFIRMED',
              gasUsed: Number(receipt.gasUsed),
              blockNumber: Number(receipt.blockNumber),
              realizedProfit: realized,
            },
          })
          log.info(`Trade ${row.id} confirmed in block ${receipt.blockNumber}`)
        } else {
          await prisma.tradeLog.update({
            where: { id: row.id },
            data: {
              status: 'REVERTED',
              gasUsed: Number(receipt.gasUsed),
              blockNumber: Number(receipt.blockNumber),
              error: 'Transaction reverted on-chain',
            },
          })
          log.warn(`Trade ${row.id} reverted on-chain`)
        }
      } catch (err) {
        log.warn(`Reconcile failed for ${row.id}: ${(err as Error).message}`)
      }
    }
  }
}
