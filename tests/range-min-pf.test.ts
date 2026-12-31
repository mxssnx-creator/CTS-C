import assert from 'node:assert/strict'
import {test} from 'node:test'
import {DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG, TradingEngine, validateEngineSettings} from '../core/engine'
import {generateEngineCatalog} from '../core/catalog'
import {applyFlatSettings} from '../core/flat-settings'
import {DEFAULTS, checkRangeMinPF, flatEngineSettings, hydrate, validateConfiguration} from '../core/settings-schema'
import type {Candle} from '../core/types'

const walk = (count: number, start = 1_800_000_000_000): Candle[] => {
  let seed = 7, price = 100
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  return Array.from({length: count}, (_, i) => {
    const open = price
    price *= 1 + (next() - 0.5) * 0.006 + Math.sin(i / 25) * 0.0008
    return {timestamp: start + (i + 1) * 60_000, open, high: Math.max(open, price) * 1.0004, low: Math.min(open, price) * 0.9996, close: price, volume: 10 + next() * 5}
  })
}

test('the minimum PF by range is optional, validated and round-trips through the settings form', () => {
  assert.deepEqual(DEFAULTS.rangeMinPF, {})
  assert.deepEqual(checkRangeMinPF({Micro: 1.05, Short: 1.15}), {Micro: 1.05, Short: 1.15})
  assert.equal(checkRangeMinPF({Micro: 1}).Micro, 1)
  assert.throws(() => checkRangeMinPF({Tiny: 1.2}), /Unknown range/)
  assert.throws(() => checkRangeMinPF([1.2]), /map ranges/)
  const saved = validateConfiguration({...DEFAULTS, rangeMinPF: {Micro: 1.05}})
  assert.deepEqual(saved.rangeMinPF, {Micro: 1.05})
  assert.deepEqual(hydrate({rangeMinPF: JSON.stringify({Micro: 1.05})}).rangeMinPF, {Micro: 1.05})
  assert.deepEqual(hydrate({rangeMinPF: '{"Nope":3}'}).rangeMinPF, {}, 'an invalid saved map falls back to the stage minimum')
})

test('the engine gates each range with its own minimum PF and leaves the others on the stage minimum', () => {
  const settings = validateEngineSettings({
    ...DEFAULT_ENGINE_SETTINGS, symbols: ['BTC-USDT'], stageMinSamples:3, rangeMinPF: {Micro: 1.5},
    catalog: {...STEP_ENGINE_CATALOG, tpStepMinPfMultiplier: 2, strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro', 'Short'], strategyExitModes: ['fixed'],
      strategyRangeTpSteps: {Micro: [2, 3], Short: [8]}, strategyRangeSlSteps: {Micro: [4], Short: [8]}, strategyStageCoordinations: {}},
    stageLastN: {base: 3, main: 3, real: 3},
  })
  assert.deepEqual(settings.rangeMinPF, {Micro: 1.5})
  const engine = new TradingEngine(settings)
  engine.processCandles('BTC-USDT', walk(900), {eventLimit: 0})
  const lanes = engine.snapshot({laneLimit: 100_000, positionLimit: 0}).lanes
  const floors = (range: string) => new Set(lanes.filter(lane => lane.configId.includes(`_${range}_`)).map(lane => lane.minPF))
  assert.ok(lanes.length > 0, 'the walk produced lanes')
  assert.deepEqual([...floors('Micro')].sort((a,b)=>a-b), [1.5, 1.55])
  assert.deepEqual([...floors('Short')].sort((a,b)=>a-b), [1.16, 1.176])
})

test('range floors compose with neutral Auto PF fallback and progressive TP-step thresholds', () => {
  const catalog = {...STEP_ENGINE_CATALOG, strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro', 'Short'], strategyExitModes: ['fixed'],
    strategyRangeTpSteps: {Micro: [2, 3], Short: [8]}, strategyRangeSlSteps: {Micro: [4], Short: [8]}, strategyStageCoordinations: {}}
  const policies = (rangeMinPF?: Record<string, number>) => {
    const configs = generateEngineCatalog(validateEngineSettings({...DEFAULT_ENGINE_SETTINGS, symbols: ['BTC-USDT'], rangeMinPF, catalog}))
    const fallback = (range: string) => [...new Set(configs.filter(c => c.range === range).map(c => c.autoPfPolicy?.fallback))]
    return {micro: fallback('Micro'), short: fallback('Short'), count: configs.length}
  }
  const none = policies()
  assert.deepEqual([none.micro, none.short], [[1], [1]], 'the sparse-history Auto PF fallback is neutral')
  const lowered = policies({Micro: 1.05})
  assert.deepEqual([lowered.micro, lowered.short], [[1], [1]], 'the TP-step floor, not the range floor, is higher for these configurations')
  assert.equal(lowered.count, none.count, 'the catalog keeps its configurations')
  const raised = policies({Micro: 1.5})
  assert.deepEqual(raised.micro, [1], 'the higher configured floor is enforced by the stage gate')
})

test('engine lanes of a range with a lower floor qualify at that floor, other ranges at the Auto PF fallback', () => {
  const catalog = {...STEP_ENGINE_CATALOG, tpStepMinPfMultiplier: 2, strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro', 'Short'], strategyExitModes: ['fixed'],
    strategyRangeTpSteps: {Micro: [2, 3], Short: [8]}, strategyRangeSlSteps: {Micro: [4], Short: [8]}, strategyStageCoordinations: {}}
  const run = (rangeMinPF?: Record<string, number>) => {
    const engine = new TradingEngine(validateEngineSettings({...DEFAULT_ENGINE_SETTINGS, symbols: ['BTC-USDT'], stageMinSamples:3, rangeMinPF, catalog, stageLastN: {base: 3, main: 3, real: 3}}))
    engine.processCandles('BTC-USDT', walk(900), {eventLimit: 0})
    const lanes = engine.snapshot({laneLimit: 100_000, positionLimit: 0}).lanes
    const lowest = (range: string) => Math.min(...lanes.filter(lane => lane.configId.includes(`_${range}_`)).map(lane => lane.minPF))
    return {micro: lowest('Micro'), short: lowest('Short')}
  }
  const none = run(), lowered = run({Micro: 1.05})
  assert.equal(none.micro, 1.04, 'Micro TP step 2 has a 1.04 Base floor at the 20% default')
  assert.equal(lowered.micro, 1.05, 'the configured range floor takes precedence when it exceeds the TP-step minimum')
  assert.equal(lowered.short, none.short, 'Short uses its own TP-step floor')
})

test('engine settings reject a floor for an unknown range or one that gates nothing in exec mode', () => {
  assert.throws(() => validateEngineSettings({symbols: ['BTC-USDT'], rangeMinPF: {Nope: 1.3} as never}), /Unknown range/)
  assert.equal(validateEngineSettings({symbols: ['BTC-USDT'], stageGateMode: 'exec-branches', rangeMinPF: {Micro: 1}}).rangeMinPF?.Micro, 1)
  assert.throws(() => validateEngineSettings({symbols: ['BTC-USDT'], rangeMinPF: [1.2] as never}), /map ranges/)
})

test('saved flat settings apply the range floors to the engine and read back unchanged', () => {
  const control = {symbolCount: 3, historyCandles: 30240}
  const current = validateEngineSettings({...DEFAULT_ENGINE_SETTINGS, catalog: structuredClone(STEP_ENGINE_CATALOG)})
  const {settings} = applyFlatSettings(current, {rangeMinPF: {Micro: 1.05, Minimal: 1.1}}, control)
  assert.deepEqual(settings.rangeMinPF, {Micro: 1.05, Minimal: 1.1})
  assert.deepEqual(flatEngineSettings(settings, control).rangeMinPF, {Micro: 1.05, Minimal: 1.1})
  const cleared = applyFlatSettings(settings, {rangeMinPF: {}}, control).settings
  assert.equal(cleared.rangeMinPF, undefined, 'an empty map removes every override')
  assert.deepEqual(flatEngineSettings(cleared, control).rangeMinPF, {})
})

test('lower range floors never weaken Auto PF and profiles inherit the saved calibration',()=>{
  const catalog={...STEP_ENGINE_CATALOG,strategyTrendDcaEnabled:true,autoPfFallback:1.35,autoPfHistory:32,autoPfRecalcEvery:7}
  const configs=generateEngineCatalog(validateEngineSettings({stageGateMode:"exec-branches",rangeMinPF:{Micro:1.01,Short:1.02},catalog}))
  assert.ok(configs.some(c=>c.execProfile))
  assert.ok(configs.some(c=>!c.execProfile))
  for(const c of configs){
    assert.equal(c.autoPfPolicy?.fallback,1.35)
    assert.equal(c.autoPfPolicy?.history,32)
    assert.equal(c.autoPfPolicy?.recalcEvery,7)
  }
})
