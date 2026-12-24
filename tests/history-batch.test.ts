import assert from 'node:assert/strict'
import {test} from 'node:test'
import {historyBatchSize, klineIntervalForSymbolCount} from '../core/runtime'

test('history batches default to the 64-candle cap and grow, shrink and cap with the pacing arguments', () => {
  assert.equal(historyBatchSize(4, 1), 8, 'a batch at most doubles')
  assert.equal(historyBatchSize(64, 1), 64, 'default cap is 64 candles per engine call')
  assert.equal(historyBatchSize(8, 800), 1, 'a slow call falls back to one candle')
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

test('kline pacing stays at one per second until the book cannot finish inside the minute', () => {
  assert.equal(klineIntervalForSymbolCount(50), 300, '50 symbols are read in 15 s, inside the 30 s life of an entry signal')
  assert.equal(klineIntervalForSymbolCount(5), 1050)
  assert.equal(klineIntervalForSymbolCount(100), 150)
  assert.equal(klineIntervalForSymbolCount(80) * 80 <= 15_000, true)
  assert.equal(klineIntervalForSymbolCount(500), 100, 'the queue never goes below the 100 ms floor')
  assert.equal(klineIntervalForSymbolCount(80, 400), 400, 'an explicit interval of at least 100 ms wins')
  assert.equal(klineIntervalForSymbolCount(80, 50), 187, 'a value under 100 ms is ignored')
})

test('the default batch grows although every engine call has a fixed cost', () => {
  // Measured with the live catalog: about 25 ms per call plus 0.5 ms per candle. A 10 ms target stayed at one or two candles.
  let size = 1
  for (let i = 0; i < 12; i++) size = historyBatchSize(size, 25 + size * .5)
  assert.equal(size, 64)
  size = 1
  for (let i = 0; i < 12; i++) size = historyBatchSize(size, 60 + size) // a machine twice as slow
  assert.ok(size >= 32, String(size))
})
