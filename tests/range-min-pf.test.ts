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
  assert.throws(() => checkRangeMinPF({Micro: 1}), /1\.01/)
  assert.throws(() => checkRangeMinPF({Tiny: 1.2}), /Unknown range/)
  assert.throws(() => checkRangeMinPF([1.2]), /map ranges/)
  const saved = validateConfiguration({...DEFAULTS, rangeMinPF: {Micro: 1.05}})
  assert.deepEqual(saved.rangeMinPF, {Micro: 1.05})
  assert.deepEqual(hydrate({rangeMinPF: JSON.stringify({Micro: 1.05})}).rangeMinPF, {Micro: 1.05})
  assert.deepEqual(hydrate({rangeMinPF: '{"Nope":3}'}).rangeMinPF, {}, 'an invalid saved map falls back to the stage minimum')
})

test('the engine gates each range with its own minimum PF and leaves the others on the stage minimum', () => {
  const settings = validateEngineSettings({
    ...DEFAULT_ENGINE_SETTINGS, symbols: ['BTC-USDT'], rangeMinPF: {Micro: 1.5},
    catalog: {...STEP_ENGINE_CATALOG, strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro', 'Short'], strategyExitModes: ['fixed'],
      strategyRangeTpSteps: {Micro: [2, 3], Short: [8]}, strategyRangeSlSteps: {Micro: [4], Short: [8]}, strategyStageCoordinations: {}},
    stageLastN: {base: 3, main: 3, real: 3},
  })
  assert.deepEqual(settings.rangeMinPF, {Micro: 1.5})
  const engine = new TradingEngine(settings)
  engine.processCandles('BTC-USDT', walk(900), {eventLimit: 0})
  const lanes = engine.snapshot({laneLimit: 100_000, positionLimit: 0}).lanes
  const floors = (range: string) => new Set(lanes.filter(lane => lane.configId.includes(`_${range}_`)).map(lane => lane.minPF))
  assert.ok(lanes.length > 0, 'the walk produced lanes')
  assert.deepEqual([...floors('Micro')], [1.5])
  assert.deepEqual([...floors('Short')], [DEFAULT_ENGINE_SETTINGS.stageMinPF.base])
})

test('a range floor below the Auto PF fallback becomes that range\'s fallback; a higher floor and other ranges keep the policy', () => {
  const catalog = {...STEP_ENGINE_CATALOG, strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro', 'Short'], strategyExitModes: ['fixed'],
    strategyRangeTpSteps: {Micro: [2, 3], Short: [8]}, strategyRangeSlSteps: {Micro: [4], Short: [8]}, strategyStageCoordinations: {}}
  const policies = (rangeMinPF?: Record<string, number>) => {
    const configs = generateEngineCatalog(validateEngineSettings({...DEFAULT_ENGINE_SETTINGS, symbols: ['BTC-USDT'], rangeMinPF, catalog}))
    const fallback = (range: string) => [...new Set(configs.filter(c => c.range === range).map(c => c.autoPfPolicy?.fallback))]
    return {micro: fallback('Micro'), short: fallback('Short'), count: configs.length}
  }
  const none = policies()
  assert.deepEqual([none.micro, none.short], [[1.1], [1.1]], 'without range floors every range keeps the Auto PF fallback')
  const lowered = policies({Micro: 1.05})
  assert.deepEqual([lowered.micro, lowered.short], [[1.05], [1.1]], 'Micro falls back to its own floor, Short is untouched')
  assert.equal(lowered.count, none.count, 'the catalog keeps its configurations')
  const raised = policies({Micro: 1.5})
  assert.deepEqual(raised.micro, [1.1], 'a floor above the fallback is applied by the stage gate instead and leaves the Auto PF policy unchanged')
})

test('engine lanes of a range with a lower floor qualify at that floor, other ranges at the Auto PF fallback', () => {
  const catalog = {...STEP_ENGINE_CATALOG, strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro', 'Short'], strategyExitModes: ['fixed'],
    strategyRangeTpSteps: {Micro: [2, 3], Short: [8]}, strategyRangeSlSteps: {Micro: [4], Short: [8]}, strategyStageCoordinations: {}}
  const run = (rangeMinPF?: Record<string, number>) => {
    const engine = new TradingEngine(validateEngineSettings({...DEFAULT_ENGINE_SETTINGS, symbols: ['BTC-USDT'], rangeMinPF, catalog, stageLastN: {base: 3, main: 3, real: 3}}))
    engine.processCandles('BTC-USDT', walk(900), {eventLimit: 0})
    const lanes = engine.snapshot({laneLimit: 100_000, positionLimit: 0}).lanes
    const lowest = (range: string) => Math.min(...lanes.filter(lane => lane.configId.includes(`_${range}_`)).map(lane => lane.minPF))
    return {micro: lowest('Micro'), short: lowest('Short')}
  }
  const none = run(), lowered = run({Micro: 1.05})
  assert.equal(none.micro, 1.1)
  assert.equal(lowered.micro, 1.05, 'Micro lanes now start at the range floor, not at the 1.1 fallback')
  assert.equal(lowered.short, none.short, 'Short is unaffected')
})

test('engine settings reject a floor for an unknown range or one that gates nothing in exec mode', () => {
  assert.throws(() => validateEngineSettings({symbols: ['BTC-USDT'], rangeMinPF: {Nope: 1.3} as never}), /Unknown range/)
  assert.throws(() => validateEngineSettings({symbols: ['BTC-USDT'], stageGateMode: 'exec-branches', rangeMinPF: {Micro: 1}}), /Micro PF/)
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
