import { prisma } from '../db'
import { log } from '../lib/logger'

// ---------------------------------------------------------------------------
// Optional outbound notification when a profitable opportunity is simulated.
// The webhook URL lives in Setting "notify.webhookUrl" (set via the API), so
// nothing is hardcoded and it is silent when unconfigured.
// ---------------------------------------------------------------------------

export async function notifyOpportunity(payload: {
  network: string
  netProfitNative: string
  path: string
  txHash?: string
}) {
  const row = await prisma.setting.findUnique({ where: { key: 'notify.webhookUrl' } })
  if (!row?.value) return
  try {
    await fetch(row.value, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'opportunity', ts: Date.now(), ...payload }),
    })
  } catch (err) {
    log.warn(`Webhook notify failed: ${(err as Error).message}`)
  }
}
