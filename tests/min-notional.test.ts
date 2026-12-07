import assert from "node:assert/strict"
import test from "node:test"
import { minimumOrder, normalizedEntryNotional, placeable } from "../scripts/min-notional"

test("the minimum order is the larger of the minimum notional and the minimum quantity at the last price", () => {
  assert.equal(minimumOrder({ minNotional: 2, minQuantity: 0.001 }, 1000), 2)
  assert.equal(minimumOrder({ minNotional: 2, minQuantity: 0.01 }, 1000), 10)
  assert.equal(minimumOrder({ minNotional: 0, minQuantity: 0 }, 1000), 0)
  assert.equal(minimumOrder({ minNotional: Number.NaN, minQuantity: Number.NaN }, 1000), 0, "unknown limits count as no minimum")
})

test("an order size is placeable for every symbol whose minimum it reaches", () => {
  const minimums = [2, 2, 3.5, 7.19, 12.71]
  assert.equal(placeable(minimums, 1.4), 0)
  assert.equal(placeable(minimums, 2), 2)
  assert.equal(placeable(minimums, 7), 3)
  assert.equal(placeable(minimums, 7.19), 4)
  assert.equal(placeable(minimums, 100), 5)
})

test("new entries are raised to venue minima while requested volume remains visible", () => {
  assert.equal(normalizedEntryNotional(2, 0.008), 2)
  assert.equal(normalizedEntryNotional(0, 7), 7)
  assert.equal(normalizedEntryNotional(3.5, 5), 5)
})
