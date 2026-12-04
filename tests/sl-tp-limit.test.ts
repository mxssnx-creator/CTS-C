import assert from 'node:assert/strict'
import {test} from 'node:test'
import {DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG, TradingEngine, validateEngineSettings} from '../core/engine'
import {generateEngineCatalog, generateStrategyCatalog} from '../core/catalog'
import {withDefaultExecProfile} from '../core/exec-profile'
import {applyFlatSettings} from '../core/flat-settings'
import {DEFAULTS, configurationCount, flatEngineSettings, hydrate, validateConfiguration} from '../core/settings-schema'
import type {Candle, LaneState} from '../core/types'

const walk = (count: number, start = 1_800_000_000_000): Candle[] => {
  let seed = 11, price = 100
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  return Array.from({length: count}, (_, i) => {
    const open = price
    price *= 1 + (next() - 0.5) * 0.008 + Math.sin(i / 20) * 0.001
    return {timestamp: start + (i + 1) * 60_000, open, high: Math.max(open, price) * 1.0006, low: Math.min(open, price) * 0.9994, close: price, volume: 10 + next() * 5}
  })
}
const flat = (extra: Record<string, unknown>) => ({...DEFAULTS, strategyIndicationTypes: ['MA_Cross'], strategySignalTimeframes: [1], strategySignalPeriods: [20], strategyCoreSignalPeriods: [0], stageGateMode: 'exec-branches', ...extra})

test('the SL / TP limit is a saved setting: 2.5 by default, 0.5 to 4 in tenths, read back unchanged', () => {
  assert.equal(DEFAULTS.strategyMaxSlTpRatio, 2.5)
  assert.equal(flatEngineSettings(validateEngineSettings({...DEFAULT_ENGINE_SETTINGS, catalog: structuredClone(STEP_ENGINE_CATALOG)}), {symbolCount: 3, historyCandles: 30240}).strategyMaxSlTpRatio, 2.5)
  assert.equal(validateConfiguration({...DEFAULTS, strategyMaxSlTpRatio: 3.3}).strategyMaxSlTpRatio, 3.3)
  assert.equal(validateConfiguration({...DEFAULTS, strategyMaxSlTpRatio: '1.8'}, {formNumbers: true}).strategyMaxSlTpRatio, 1.8)
  for (const bad of [0.4, 4.1, 2.55, -1, Number.NaN]) assert.throws(() => validateConfiguration({...DEFAULTS, strategyMaxSlTpRatio: bad}), /ratio|valid/i, String(bad))
  assert.equal(hydrate({strategyMaxSlTpRatio: '3.1'}).strategyMaxSlTpRatio, 3.1)
  assert.equal(hydrate({strategyMaxSlTpRatio: 'x'}).strategyMaxSlTpRatio, 2.5, 'an unreadable saved value shows the default')
  const control = {symbolCount: 3, historyCandles: 30240}
  const current = validateEngineSettings({...DEFAULT_ENGINE_SETTINGS, catalog: structuredClone(STEP_ENGINE_CATALOG)})
  const {settings} = applyFlatSettings(current, {strategyMaxSlTpRatio: 1.6}, control)
  assert.equal(settings.catalog.strategyMaxSlTpRatio, 1.6)
  assert.equal(flatEngineSettings(settings, control).strategyMaxSlTpRatio, 1.6)
  assert.throws(() => applyFlatSettings(current, {strategyMaxSlTpRatio: 4.5}, control))
  assert.throws(() => validateEngineSettings({...DEFAULT_ENGINE_SETTINGS, catalog: {...STEP_ENGINE_CATALOG, strategyMaxSlTpRatio: 9}}), /strategyMaxSlTpRatio/)
})

test('the configuration count follows the limit exactly, for step and cost-ratio geometries', () => {
  const rangesAll = ['Micro', 'Minimal', 'Short', 'Normal', 'Long', 'Wide']
  const steps = (cap: number) => flat({strategyGeometry: 'steps', strategyEnabledRanges: rangesAll, strategyMaxSlTpRatio: cap,
    strategyRangeTpSteps: {Micro: [2, 3, 6], Minimal: [5, 10], Short: [8, 14], Normal: [12, 20], Long: [20, 30], Wide: [30, 40]},
    strategyRangeSlSteps: {Micro: [2, 4, 8, 12], Minimal: [3, 6, 16], Short: [4, 12, 20], Normal: [6, 30], Long: [10, 40], Wide: [15, 60]},
    strategyExitModes: ['fixed', 'bracket-trail-fixed', 'bracket-trail-dynamic']})
  const sizes = [0.8, 1.2, 2.5, 4].map(cap => {
    const settings = steps(cap)
    const configs = generateStrategyCatalog('bingx-x02', settings)
    assert.equal(configurationCount(settings), configs.length, `steps at ${cap}`)
    return configs.length
  })
  assert.ok(sizes.every((size, i) => i === 0 || size >= sizes[i - 1]) && sizes[0] < sizes[3], `a wider limit never removes configurations: ${sizes}`)
  const legacy = (cap: number, factor: number) => flat({strategyGeometry: 'cost-ratio', strategyEnabledRanges: ['Micro', 'Minimal', 'Short', 'Low-Range'], strategyMaxSlTpRatio: cap, strategySlFactor: factor,
    strategyTpSteps: [2, 3, 5, 8, 12], strategySlRatios: [0.4, 1, 1.6, 2.2], strategyExitModes: ['fixed', 'trailing']})
  for (const [cap, factor] of [[2.5, 1], [2.5, 1.5], [1.2, 1], [3, 2], [0.8, 1]] as const) {
    const settings = legacy(cap, factor)
    const configs = generateStrategyCatalog('bingx-x02', settings)
    assert.equal(configurationCount(settings), configs.length, `cost-ratio at ${cap} x ${factor}`)
    assert.ok(configs.every(config => config.stoploss <= config.takeprofit * cap * (1 + 1e-9)))
  }
})

test('the engine only ever runs lanes and positions inside the limit', () => {
  const build = (cap: number) => {
    const settings = validateEngineSettings({
      ...DEFAULT_ENGINE_SETTINGS, symbols: ['BTC-USDT'], stageMinPF: {base: 1.01, main: 1.01, real: 1.01},
      catalog: {...STEP_ENGINE_CATALOG, strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro', 'Minimal'], strategyExitModes: ['fixed', 'bracket-trail-fixed'],
        strategyRangeTpSteps: {Micro: [2, 3, 5], Minimal: [5, 8]}, strategyRangeSlSteps: {Micro: [2, 4, 8, 12], Minimal: [3, 8, 16]}, strategyStageCoordinations: {}, strategyMaxSlTpRatio: cap},
      stageLastN: {base: 3, main: 3, real: 3},
    })
    const engine = new TradingEngine(settings)
    engine.processCandles('BTC-USDT', walk(1800), {eventLimit: 0})
    return Object.values((engine as unknown as {state: {lanes: Record<string, LaneState>}}).state.lanes)
  }
  const wide = build(4), narrow = build(1.5)
  assert.ok(wide.length > narrow.length && narrow.length > 0, `lanes ${wide.length} at 4, ${narrow.length} at 1.5`)
  assert.ok(wide.reduce((n, lane) => n + lane.closedCount, 0) > 0, 'the walk closes positions, so the check below covers real trades')
  for (const [lanes, cap] of [[wide, 4], [narrow, 1.5]] as const) {
    for (const lane of lanes) {
      assert.ok(lane.config.stoploss <= lane.config.takeprofit * cap * (1 + 1e-9), `${lane.configId} at ${cap}`)
      if (lane.open) assert.ok(lane.open.stopLossPct <= lane.open.takeProfitPct * cap * (1 + 1e-9), `${lane.configId} open position at ${cap}`)
    }
  }
})

test('the Exec reference profiles keep their research distances on static steps and obey the limit', () => {
  const base = {...DEFAULT_ENGINE_SETTINGS, symbols: ['BTC-USDT'], stageGateMode: 'exec-branches' as const, stageMinPF: {base: 1.1, main: 1.1, real: 1.1}}
  const narrow = {strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro'], strategyExitModes: ['fixed']}
  const profiles = (catalog: Record<string, unknown>) => generateEngineCatalog(withDefaultExecProfile(validateEngineSettings({...base, catalog: {...catalog, ...narrow}}))).filter(config => config.execProfile)
  const legacy = profiles(DEFAULT_ENGINE_SETTINGS.catalog), steps = profiles(STEP_ENGINE_CATALOG)
  assert.equal(legacy.length, 9)
  assert.equal(steps.length, legacy.length, 'every reference profile has a step twin')
  assert.ok(legacy.every(config => config.id.startsWith('v4_')) && steps.every(config => config.id.startsWith('v5_')))
  steps.forEach((config, i) => {
    assert.equal(config.execProfile, legacy[i].execProfile)
    assert.equal(config.type, legacy[i].type)
    assert.equal(config.range, legacy[i].range)
    // Research distances at the reference cost, within the grid's resolution (Normal moves in 0.2 % steps).
    assert.ok(Math.abs(config.takeprofit - legacy[i].takeprofit) * 100 < 0.08, `${config.execProfile} TP ${config.takeprofit} vs ${legacy[i].takeprofit}`)
    assert.ok(Math.abs(config.stoploss - legacy[i].stoploss) * 100 < 0.08, `${config.execProfile} SL ${config.stoploss} vs ${legacy[i].stoploss}`)
  })
  const limited = profiles({...STEP_ENGINE_CATALOG, strategyMaxSlTpRatio: 1})
  assert.ok(limited.length > 0 && limited.length < steps.length, 'a limit of 1 drops the profiles whose stop is wider than their target')
  assert.ok(limited.every(config => config.stoploss <= config.takeprofit * (1 + 1e-9)))
})
