import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quoteV2, quoteV3, quoteSolidlyStable } from '../src/services/quoteFetcher'

const BPS = 10_000n

test('quoteV2 matches the constant-product formula with fee', () => {
  const reserveIn = 1_000_000n
  const reserveOut = 2_000_000n
  const amountIn = 1_000n
  const feeBps = 30

  const expected = (() => {
    const afterFee = amountIn * (BPS - BigInt(feeBps))
    return (afterFee * reserveOut) / (reserveIn * BPS + afterFee)
  })()

  assert.equal(quoteV2(reserveIn, reserveOut, amountIn, feeBps), expected)
})

test('quoteV2 returns 0 for an empty reserve', () => {
  assert.equal(quoteV2(0n, 1_000n, 100n, 30), 0n)
  assert.equal(quoteV2(1_000n, 0n, 100n, 30), 0n)
})

test('quoteV2 output is always below the reserve (never drains a pool)', () => {
  const reserveOut = 5_000n
  const out = quoteV2(1_000_000n, reserveOut, 10_000_000n, 30)
  assert.ok(out < reserveOut)
})

test('quoteV3 is linear in the input at spot price', () => {
  const sqrtPriceX96 = 1n << 96n // price = 1
  const a = quoteV3(sqrtPriceX96, 1_000n, 30)
  const b = quoteV3(sqrtPriceX96, 2_000n, 30)
  assert.equal(b, a * 2n) // doubling input doubles output at spot
})

test('quoteV3 applies the fee', () => {
  const sqrtPriceX96 = 1n << 96n
  const out = quoteV3(sqrtPriceX96, 10_000n, 30)
  assert.equal(out, 9_970n) // 10000 * (1 - 0.003)
})

test('quoteV3 returns 0 for zero price', () => {
  assert.equal(quoteV3(0n, 1_000n, 30), 0n)
})

test('quoteSolidlyStable stays near parity for balanced reserves', () => {
  const out = quoteSolidlyStable(1_000_000n, 1_000_000n, 1_000n, 30)
  // Balanced stable pool: output within a hair of input-after-fee.
  assert.ok(out <= 997n)
  assert.ok(out >= 990n)
})
