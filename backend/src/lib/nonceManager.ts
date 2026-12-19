// Per-address nonce cache. A retried or stuck tx is the most common live-trading
// failure; reserving the next nonce locally avoids "nonce too low" reverts.
const nextNonce = new Map<string, number>()
const reserved = new Map<string, Set<number>>()

export async function reserveNonce(address: string, chainNonce: () => Promise<number>): Promise<number> {
  const key = address.toLowerCase()
  const used = reserved.get(key) ?? new Set<number>()
  let nonce = nextNonce.get(key)
  if (nonce === undefined) nonce = await chainNonce()
  while (used.has(nonce)) nonce++
  used.add(nonce)
  reserved.set(key, used)
  nextNonce.set(key, nonce + 1)
  return nonce
}

/** Call after a tx is confirmed so the cache follows the chain. */
export function commitNonce(address: string, nonce: number) {
  const key = address.toLowerCase()
  const used = reserved.get(key)
  used?.delete(nonce)
  const cur = nextNonce.get(key)
  if (cur === undefined || nonce + 1 > cur) nextNonce.set(key, nonce + 1)
}

/** Call after a tx fails before broadcast so the nonce can be reused. */
export function releaseNonce(address: string, nonce: number) {
  const key = address.toLowerCase()
  reserved.get(key)?.delete(nonce)
  // Roll the pointer back so the released nonce is handed out again.
  const cur = nextNonce.get(key)
  if (cur === undefined || nonce < cur) nextNonce.set(key, nonce)
}

/** Drop all cached nonce state (e.g. on engine stop/reload) to bound memory. */
export function resetNonceState() {
  nextNonce.clear()
  reserved.clear()
}
