import type { Dex, Token } from '@prisma/client'

// ---------------------------------------------------------------------------
// Graph-based cycle finding over active DEXs, tokens and pairs.
// A "hop" is a pair traded on one DEX; a cycle returns to the start token.
// ---------------------------------------------------------------------------

export interface HopCandidate {
  dex: Dex
  tokenIn: Token
  tokenOut: Token
  isStable: boolean
  feeBps: number
  v3Fee: number
}

export interface CyclePath {
  tokens: Token[] // start token first, repeated at the end
  hops: HopCandidate[]
}

export interface GraphInput {
  dexs: Dex[]
  tokens: Token[]
  pairs: Array<{ dexId: string; tokenInId: string; tokenOutId: string; isStable: boolean; feeBps?: number; v3Fee?: number }>
  maxHops: number
  minHops?: number
  /** cap on the number of (start, path) explored before stopping, to bound work */
  maxCycles?: number
  maxLeafTraversals?: number
}

export function buildGraph(input: GraphInput): Map<string, HopCandidate[]> {
  const dexById = new Map(input.dexs.map((d) => [d.id, d]))
  const tokenById = new Map(input.tokens.map((t) => [t.id, t]))
  const adj = new Map<string, HopCandidate[]>()

  for (const p of input.pairs) {
    const dex = dexById.get(p.dexId)
    const tin = tokenById.get(p.tokenInId)
    const tout = tokenById.get(p.tokenOutId)
    if (!dex || !tin || !tout) continue
    const hop = {
      dex,
      tokenIn: tin,
      tokenOut: tout,
      isStable: p.isStable,
      feeBps: p.feeBps ?? dex.feeBps,
      v3Fee: p.v3Fee ?? 0,
    }
    push(adj, tin.id, hop)
    push(adj, tout.id, { ...hop, tokenIn: tout, tokenOut: tin }) // pools are bidirectional
  }
  return adj
}

function push(map: Map<string, HopCandidate[]>, key: string, hop: HopCandidate) {
  const arr = map.get(key) ?? []
  arr.push(hop)
  map.set(key, arr)
}

/**
 * Enumerate cycles starting and ending at each token, up to maxHops.
 * Each cycle must use at least two distinct DEXs (otherwise it is a pure
 * round-trip through the same pool and only loses fees).
 */
export function findCycles(input: GraphInput): CyclePath[] {
  const adj = buildGraph(input)
  const minHops = input.minHops ?? 2
  const cycles: CyclePath[] = []
  const seen = new Set<string>()
  const maxCycles = input.maxCycles ?? 2000
  const maxTraversals = input.maxLeafTraversals ?? 200_000
  let traversals = 0
  let exhausted = false

  for (const startId of adj.keys()) {
    if (exhausted) break
    const startToken = adj.get(startId)![0].tokenIn
    const stack: HopCandidate[] = []

    const dfs = (currentTokenId: string) => {
      if (exhausted) return
      if (++traversals > maxTraversals) {
        exhausted = true
        return
      }
      if (stack.length >= input.maxHops) return
      for (const hop of adj.get(currentTokenId) ?? []) {
        if (exhausted) return
        if (hop.tokenOut.id === startId) {
          // Cycle closes back to the start token.
          stack.push(hop)
          const closes = stack.length >= minHops &&
            new Set(stack.map((h) => h.dex.id)).size >= 2
          if (closes) {
            const key = canonicalKey(startId, stack)
            if (!seen.has(key)) {
              // Emit once per rotation: only when startId is the smallest id.
              const minId = stack.reduce((m, h) => (h.tokenOut.id < m ? h.tokenOut.id : m), startId)
              if (minId === startId) {
                seen.add(key)
                cycles.push({ tokens: [startToken, ...stack.map((h) => h.tokenOut)], hops: [...stack] })
                if (cycles.length >= maxCycles) {
                  exhausted = true
                }
              }
            }
          }
          stack.pop()
          if (exhausted) return
          // Never recurse through a cycle-closing hop.
          continue
        }
        // Revisit guard: the hop's own tokenOut must not already be on the
        // path (checked BEFORE pushing the hop).
        if (stack.some((h) => h.tokenOut.id === hop.tokenOut.id)) continue
        stack.push(hop)
        dfs(hop.tokenOut.id)
        stack.pop()
        if (exhausted) return
      }
    }
    dfs(startId)
  }
  return cycles
}

function canonicalKey(startId: string, hops: HopCandidate[]): string {
  return `${startId}:${hops.map((h) => `${h.dex.id}>${h.tokenOut.id}`).join('|')}`
}
