import assert from 'node:assert/strict'
import {test} from 'node:test'
import {UNIVERSE_DEFAULTS, dailyRangePct, rankByVolatility, type TickerStats} from '../core/universe'
import {applyFlatSettings} from '../core/flat-settings'
import {DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG, validateEngineSettings} from '../core/engine'
import {DEFAULTS, flatEngineSettings, hydrate, validateConfiguration} from '../core/settings-schema'

const ticker = (symbol: string, rangePct: number, quoteVolume: number, lastPrice = 100): TickerStats =>
  ({symbol, lastPrice, lowPrice: lastPrice, highPrice: lastPrice * (1 + rangePct / 100), quoteVolume})

test('the 24-hour range is the high-low spread over the last price, and a broken ticker has none', () => {
  assert.equal(dailyRangePct({symbol: 'A-USDT', lastPrice: 100, highPrice: 112, lowPrice: 100, quoteVolume: 1}), 12)
  assert.equal(dailyRangePct({symbol: 'A-USDT', lastPrice: 0, highPrice: 112, lowPrice: 100, quoteVolume: 1}), 0)
  assert.equal(dailyRangePct({symbol: 'A-USDT', lastPrice: 100, highPrice: 90, lowPrice: 100, quoteVolume: 1}), 0)
})

test('liquid symbols are ranked by range, the rest only fill a shortfall, in order of traded value', () => {
  const tickers = [
    ticker('BTC-USDT', 3, 9e9), ticker('WILD-USDT', 25, 5e6), ticker('MID-USDT', 12, 2e6), ticker('CALM-USDT', 1, 3e6),
    ticker('THIN-USDT', 40, 2e5), ticker('THINNER-USDT', 30, 1e5),
  ]
  const all = tickers.map(t => t.symbol)
  assert.deepEqual(rankByVolatility(tickers, all, {count: 3}), ['WILD-USDT', 'MID-USDT', 'BTC-USDT'])
  assert.deepEqual(rankByVolatility(tickers, all, {count: 6}), ['WILD-USDT', 'MID-USDT', 'BTC-USDT', 'CALM-USDT', 'THIN-USDT', 'THINNER-USDT'],
    'the illiquid symbols follow by traded value, never ahead of a liquid one')
  assert.deepEqual(rankByVolatility(tickers, all, {count: 2, minQuoteVolume: 0}), ['THIN-USDT', 'THINNER-USDT'], 'with no volume floor the range alone ranks')
})

test('squeezes, tokenized stocks, unlisted and unquoted symbols are handled explicitly', () => {
  const tickers = [ticker('SQUEEZE-USDT', 512, 1e8), ticker('NCSKNVDA2USD-USDT', 20, 3e7), ticker('NCCOGOLD2USD-USDT', 30, 2e7), ticker('NCFXEUR2HUF-USDT', 25, 4e7), ticker('OK-USDT', 8, 4e6), ticker('FLAT-USDT', 0, 4e6)]
  const tradable = ['SQUEEZE-USDT', 'NCSKNVDA2USD-USDT', 'NCCOGOLD2USD-USDT', 'NCFXEUR2HUF-USDT', 'OK-USDT', 'FLAT-USDT', 'NOTICKER-USDT', 'NCSKTSLA2USD-USDT']
  assert.deepEqual(rankByVolatility(tickers, tradable, {count: 10}), ['OK-USDT', 'NOTICKER-USDT'],
    'a 512 % range is not volatility, tokenized stocks never trade, a flat market ranks nowhere, and a contract without a ticker follows the ranked ones in exchange order')
  assert.deepEqual(rankByVolatility(tickers, tradable, {count: 10, maxRangePct: 600}).slice(0, 2), ['SQUEEZE-USDT', 'OK-USDT'], 'the squeeze limit is a setting of the call')
  assert.deepEqual(rankByVolatility(tickers, ['OK-USDT'], {count: 10}), ['OK-USDT'], 'only tradable contracts can be returned')
  assert.deepEqual(rankByVolatility([], ['B-USDT', 'A-USDT'], {count: 1}), ['B-USDT'], 'without tickers the exchange order is kept')
})

test('the selection and its liquidity floor are ordinary, validated settings of the runtime', () => {
  assert.equal(DEFAULTS.symbolSelection, 'volatility')
  assert.equal(DEFAULTS.symbolMinQuoteVolume, UNIVERSE_DEFAULTS.minQuoteVolume)
  assert.equal(validateConfiguration({...DEFAULTS, symbolSelection: 'exchange'}).symbolSelection, 'exchange')
  assert.throws(() => validateConfiguration({...DEFAULTS, symbolSelection: 'random'}), /symbolSelection/i)
  assert.throws(() => validateConfiguration({...DEFAULTS, symbolMinQuoteVolume: -1}), /minimum|symbolMinQuoteVolume|traded/i)
  assert.equal(hydrate({symbolSelection: 'exchange'}).symbolSelection, 'exchange')
  const current = validateEngineSettings({...DEFAULT_ENGINE_SETTINGS, catalog: structuredClone(STEP_ENGINE_CATALOG)})
  const control = {symbolCount: 5, historyCandles: 30240, symbolSelection: 'exchange', symbolMinQuoteVolume: 250_000}
  assert.equal(flatEngineSettings(current, control).symbolSelection, 'exchange')
  assert.equal(flatEngineSettings(current, control).symbolMinQuoteVolume, 250_000)
  assert.equal(flatEngineSettings(current, {symbolCount: 5, historyCandles: 30240}).symbolSelection, 'volatility', 'an older control record defaults to the ranking')
  const applied = applyFlatSettings(current, {symbolSelection: 'exchange', symbolMinQuoteVolume: 500_000}, control)
  assert.deepEqual(applied.settings.symbols, current.symbols, 'these are runtime control values, the engine settings keep their symbols')
})
