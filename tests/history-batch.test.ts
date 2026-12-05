import assert from 'node:assert/strict'
import {test} from 'node:test'
import {historyBatchSize} from '../core/runtime'

test('history batches default to the 8-candle cap and grow, shrink and cap with the pacing arguments', () => {
  assert.equal(historyBatchSize(4, 1), 8, 'default cap is eight candles per engine call')
  assert.equal(historyBatchSize(8, 100), 1, 'a slow call falls back to one candle')
  assert.equal(historyBatchSize(1, 1000), 1, 'never below one candle')
  // A warm-only run can raise the cap and the per-call time target.
  assert.equal(historyBatchSize(8, 4, 64, 40), 16, 'a fast call doubles the batch')
  assert.equal(historyBatchSize(32, 10, 64, 40), 64, 'growth stops at the raised cap')
  assert.equal(historyBatchSize(64, 5, 64, 40), 64)
  for (const [processed, ms] of [[1, 1], [8, 40], [16, 20], [64, 64], [64, 1]] as const) {
    const size = historyBatchSize(processed, ms, 64, 40)
    assert.ok(size >= 1 && size <= 64, `batch ${size} out of range for ${processed} candles in ${ms} ms`)
  }
})
