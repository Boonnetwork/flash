import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findCycles, buildGraph } from '../src/services/pathfinder'
import type { Dex, Token } from '@prisma/client'

function token(id: string): Token {
  return { id, address: `0x${id}`, symbol: id.toUpperCase(), name: id, decimals: 18, networkId: 'n', isActive: true, createdAt: new Date(), updatedAt: new Date() }
}
function dex(id: string): Dex {
  return { id, name: id, protocol: 'V2', router: `0x${id}`, factory: `0x${id}`, quoter: null, feeBps: 30, networkId: 'n', isActive: true, createdAt: new Date(), updatedAt: new Date() }
}

test('buildGraph is bidirectional', () => {
  const a = token('a')
  const b = token('b')
  const g = buildGraph({
    dexs: [dex('d1')],
    tokens: [a, b],
    pairs: [{ dexId: 'd1', tokenInId: 'a', tokenOutId: 'b', isStable: false }],
    maxHops: 3,
  })
  assert.equal(g.get('a')!.length, 1)
  assert.equal(g.get('b')!.length, 1) // reverse edge exists
})

test('findCycles finds 2-hop cross-DEX cycles (both directions)', () => {
  const [a, b] = [token('a'), token('b')]
  const cycles = findCycles({
    dexs: [dex('d1'), dex('d2')],
    tokens: [a, b],
    pairs: [
      { dexId: 'd1', tokenInId: 'a', tokenOutId: 'b', isStable: false },
      { dexId: 'd2', tokenInId: 'a', tokenOutId: 'b', isStable: false },
    ],
    maxHops: 2,
  })
  // Two distinct trades: buy on d1/sell on d2 and the mirror buy on d2/sell on d1.
  assert.equal(cycles.length, 2)
  for (const c of cycles) assert.equal(c.hops.length, 2)
})

test('findCycles requires at least two distinct DEXs', () => {
  const [a, b] = [token('a'), token('b')]
  const cycles = findCycles({
    dexs: [dex('d1')],
    tokens: [a, b],
    // two pools on the SAME dex -> not a real arbitrage
    pairs: [{ dexId: 'd1', tokenInId: 'a', tokenOutId: 'b', isStable: false }],
    maxHops: 2,
  })
  assert.equal(cycles.length, 0)
})

test('findCycles finds a triangular cycle', () => {
  const [a, b, c] = [token('a'), token('b'), token('c')]
  const cycles = findCycles({
    dexs: [dex('d1'), dex('d2'), dex('d3')],
    tokens: [a, b, c],
    pairs: [
      { dexId: 'd1', tokenInId: 'a', tokenOutId: 'b', isStable: false },
      { dexId: 'd2', tokenInId: 'b', tokenOutId: 'c', isStable: false },
      { dexId: 'd3', tokenInId: 'c', tokenOutId: 'a', isStable: false },
    ],
    maxHops: 3,
  })
  assert.ok(cycles.some((cy) => cy.hops.length === 3))
})

test('findCycles respects maxCycles cap', () => {
  const tokens = Array.from({ length: 8 }, (_, i) => token(`t${i}`))
  const dexs = [dex('d1'), dex('d2')]
  const pairs: Array<{ dexId: string; tokenInId: string; tokenOutId: string; isStable: boolean }> = []
  for (const d of dexs) {
    for (let i = 0; i < tokens.length; i++) {
      for (let j = i + 1; j < tokens.length; j++) {
        pairs.push({ dexId: d.id, tokenInId: tokens[i].id, tokenOutId: tokens[j].id, isStable: false })
      }
    }
  }
  const cycles = findCycles({ dexs, tokens, pairs, maxHops: 3, maxCycles: 5 })
  assert.ok(cycles.length <= 5)
})
