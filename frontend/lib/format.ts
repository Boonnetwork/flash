export function shortAddr(addr?: string | null) {
  if (!addr) return '--'
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}

export function fmtWei(wei: string | bigint | null | undefined, decimals = 18, dp = 4) {
  if (wei === null || wei === undefined) return '--'
  try {
    const raw = BigInt(wei)
    const negative = raw < 0n
    const v = negative ? -raw : raw
    const base = 10n ** BigInt(decimals)
    const whole = v / base
    const frac = v % base
    const fracStr = frac.toString().padStart(decimals, '0').slice(0, dp)
    return `${negative ? '-' : ''}${whole.toString()}.${fracStr}`
  } catch {
    return '--'
  }
}

export function bpsToPct(bps: number) {
  return `${(bps / 100).toFixed(2)}%`
}

export function timeAgo(ts: number | string) {
  const t = typeof ts === 'string' ? new Date(ts).getTime() : ts
  const s = Math.floor((Date.now() - t) / 1000)
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  return `${Math.floor(s / 3600)}h ago`
}
