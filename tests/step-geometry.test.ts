import assert from 'node:assert/strict'
import {test} from 'node:test'
import {generateStrategyCatalog, strategyGeometry} from '../core/catalog'
import {observedExit} from '../core/exits'
import {replayStrategy} from '../core/replay'
import {resolveTradingCostPct} from '../core/metrics'
import {STEP_DOMAIN, STEP_RANGES, TRAIL_BASE_DOMAIN, TRAIL_RATIO_DOMAIN, TRAIL_START_DOMAIN, checkStepSettings, stepDistances, stepGeometries, trailCanAct} from '../core/step-geometry'

const COST = resolveTradingCostPct()
const full = {
  strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro', 'Minimal', 'Short'],
  strategyRangeTpSteps: Object.fromEntries(STEP_RANGES.map(range => [range, STEP_DOMAIN[range].tp])),
  strategyRangeSlSteps: Object.fromEntries(STEP_RANGES.map(range => [range, STEP_DOMAIN[range].sl])),
  strategyTrailBaseSteps: TRAIL_BASE_DOMAIN, strategyTrailStartSteps: TRAIL_START_DOMAIN, strategyTrailRatios: TRAIL_RATIO_DOMAIN,
}
const range = (from: number, to: number) => Array.from({length: to - from + 1}, (_, i) => from + i)

test('the range grids are the static step ranges of the operator, one step = 0.1 % of price', () => {
  assert.deepEqual(STEP_DOMAIN.Micro, {tp: range(2, 6), sl: range(2, 12)})
  assert.deepEqual(STEP_DOMAIN.Minimal, {tp: range(5, 10), sl: range(3, 16)})
  assert.deepEqual(STEP_DOMAIN.Short, {tp: range(8, 14), sl: range(4, 20)})
  assert.deepEqual(TRAIL_BASE_DOMAIN, [2, 4, 6, 8, 10, 12])
  assert.deepEqual(TRAIL_START_DOMAIN, [2, 4, 6, 8])
  assert.deepEqual(TRAIL_RATIO_DOMAIN, [0.2, 0.3, 0.4, 0.5, 0.6])
  assert.equal(checkStepSettings({}).unitPct, 0.1)
})

test('the full grid counts every TP x SL pair plus the trailing variants that can act', () => {
  const configs = generateStrategyCatalog('bingx-x02', full)
  for (const name of ['Micro', 'Minimal', 'Short'] as const) {
    const {tp, sl} = STEP_DOMAIN[name]
    let expected = 0
    for (const tpStep of tp) for (const slStep of sl) {
      expected++
      for (const start of TRAIL_START_DOMAIN) {
        if (start >= tpStep) continue
        for (const base of TRAIL_BASE_DOMAIN) {
          // The trailing stop rises above the initial stop only after (base - stop) of favourable move; costs lie on the TP side.
          if (base - slStep >= tpStep + COST / 0.1 - 1e-9) continue
          expected += 1 + TRAIL_RATIO_DOMAIN.length
        }
      }
    }
    assert.equal(configs.filter(config => config.range === name).length, expected, name)
  }
  assert.equal(new Set(configs.map(config => config.id)).size, configs.length, 'every geometry has its own id')
  assert.ok(configs.every(config => config.catalogVersion === 5 && config.id.startsWith('v5_')))
})

test('trailing variants that can never act before the take-profit are not generated', () => {
  const steps = checkStepSettings({...full, strategyRangeTpSteps: {Micro: [3]}, strategyRangeSlSteps: {Micro: [2]}, strategyTrailStartSteps: [2]})
  const bases = stepGeometries('Micro', steps, ['bracket-trail-fixed'], COST).map(geometry => geometry.trail!.baseStep)
  // TP 3 steps + 1.1 steps of cost, stop 2: a base of 8 needs 6 steps of favourable move before the stop rises, 7 is the limit.
  assert.deepEqual(bases, [2, 4, 6])
  assert.deepEqual(stepGeometries('Micro', steps, ['bracket-trail-fixed'], 0).map(geometry => geometry.trail!.baseStep), [2, 4])
  assert.equal(trailCanAct(3, 2, 6, 0.1, COST), true)
  assert.equal(trailCanAct(3, 2, 8, 0.1, COST), false)
})

test('distances are step x unit plus the round-trip cost, for TP, SL and the trailing distances', () => {
  const configs = generateStrategyCatalog('bingx-x02', {...full, strategyEnabledRanges: ['Micro']})
  const config = configs.find(item => item.exitMode === 'bracket-trail-dynamic' && item.tpStep === 6 && item.slStep === 12)!
  assert.ok(config)
  const unit = 0.1
  assert.ok(Math.abs(config.takeprofit * 100 - (6 * unit + COST)) < 1e-9)
  assert.ok(Math.abs(config.stoploss * 100 - (12 * unit + COST)) < 1e-9)
  const {trailStartPct, trailDistancePct} = config
  assert.ok([2, 4].some(step => Math.abs(trailStartPct! - (step * unit + COST)) < 1e-9))
  assert.ok(TRAIL_BASE_DOMAIN.some(step => Math.abs(trailDistancePct! - (step * unit + COST)) < 1e-9))
  assert.ok(TRAIL_RATIO_DOMAIN.includes(config.trailRatio!))
  assert.equal(config.slRatio, config.stoploss / config.takeprofit)
})

test('the step unit scales every distance and costs can be left out', () => {
  const only = {strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro'], strategyRangeTpSteps: {Micro: [3]}, strategyRangeSlSteps: {Micro: [5]}, strategyExitModes: ['fixed']}
  const wide = generateStrategyCatalog('bingx-x02', {...only, stepUnitPct: 0.25})[0]
  assert.ok(Math.abs(wide.takeprofit * 100 - (0.75 + COST)) < 1e-9)
  assert.ok(Math.abs(wide.stoploss * 100 - (1.25 + COST)) < 1e-9)
  const exact = generateStrategyCatalog('bingx-x02', {...only, stepAddsCosts: false})[0]
  assert.ok(Math.abs(exact.takeprofit - 0.003) < 1e-12 && Math.abs(exact.stoploss - 0.005) < 1e-12)
  assert.notEqual(wide.id, exact.id)
})

test('only grid values are accepted and legacy trailing modes need the cost-ratio geometry', () => {
  const base = {strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro']}
  assert.throws(() => generateStrategyCatalog('bingx-x02', {...base, strategyRangeTpSteps: {Micro: [7]}}), /accepts 2-6/)
  assert.throws(() => generateStrategyCatalog('bingx-x02', {...base, strategyRangeSlSteps: {Micro: [13]}}), /accepts 2-12/)
  assert.throws(() => generateStrategyCatalog('bingx-x02', {...base, strategyTrailStartSteps: [3]}), /strategyTrailStartSteps/)
  assert.throws(() => generateStrategyCatalog('bingx-x02', {...base, strategyTrailRatios: [0.7]}), /strategyTrailRatios/)
  assert.throws(() => generateStrategyCatalog('bingx-x02', {...base, strategyExitModes: ['trailing']}), /cost-ratio/)
  assert.throws(() => generateStrategyCatalog('bingx-x02', {...base, stepUnitPct: 0}), /stepUnitPct/)
  assert.throws(() => generateStrategyCatalog('bingx-x02', {...base, strategyRangeTpSteps: {Huge: [2]}}), /unknown range/)
})

test('legacy cost-ratio settings keep their geometry', () => {
  const legacy = {strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro'], strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ['fixed']}
  assert.equal(strategyGeometry(legacy), 'cost-ratio')
  assert.equal(strategyGeometry({}), 'steps')
  assert.equal(strategyGeometry({...legacy, strategyGeometry: 'steps'}), 'steps')
  const [config] = generateStrategyCatalog('bingx-x02', legacy)
  assert.equal(config.catalogVersion, 4)
  assert.ok(Math.abs(config.takeprofit - COST / 100 * 3) < 1e-12)
})

test('stepGeometries never builds a trailing variant that cannot arm before its target', () => {
  const steps = checkStepSettings(full)
  for (const geometry of stepGeometries('Micro', steps, ['fixed', 'bracket-trail-fixed', 'bracket-trail-dynamic'])) {
    if (geometry.trail) assert.ok(geometry.trail.startStep < geometry.tpStep)
  }
  const distances = stepDistances({range: 'Micro', tpStep: 4, slStep: 6, exitMode: 'fixed'}, {unitPct: 0.1, addsCosts: false}, COST)
  assert.deepEqual(distances, {takeProfitPct: 0.4, stopLossPct: 0.6})
})

const long = {direction: 'long' as const, entryPrice: 100, openedAt: 0, maxHoldMinutes: 0}
const walk = (input: Record<string, unknown>, prices: number[]) => {
  let state: any = {peak: input.entryPrice ?? 100, trailingActive: false, trailingStopPrice: undefined, trailingAnchor: undefined}
  const reasons: (string | undefined)[] = []
  for (const [i, price] of prices.entries()) {
    const out = observedExit({...long, ...input, ...state, price, timestamp: i + 1} as any)
    state = {peak: out.peak, trailingActive: out.trailingActive, trailingStopPrice: out.trailingActive ? out.stop : undefined, trailingAnchor: out.anchor || undefined}
    reasons.push(out.reason)
    if (out.reason) break
  }
  return {reasons, state}
}

test('bracket trailing with a fixed gap arms at the start and keeps a constant distance from the peak', () => {
  const input = {takeProfitPct: 3, stopLossPct: 1, exitMode: 'bracket-trail-fixed', trailStartPct: 0.5, trailDistancePct: 0.4}
  const armed = walk(input, [100.2, 100.6])
  assert.deepEqual(armed.reasons, [undefined, undefined])
  assert.equal(armed.state.trailingActive, true)
  assert.ok(Math.abs(armed.state.trailingStopPrice - 100.2) < 1e-9)
  const higher = walk(input, [100.6, 101.5])
  assert.ok(Math.abs(higher.state.trailingStopPrice - 101.1) < 1e-9)
  const hit = walk(input, [100.6, 101.5, 101.3, 101.1])
  assert.equal(hit.reasons.at(-1), 'trailing_stop')
  const dip = walk(input, [100.6, 101.5, 101.3, 101.12])
  assert.equal(dip.reasons.at(-1), undefined, 'a drop that stays above the stop keeps the position')
})

const dynamic = {takeProfitPct: 5, stopLossPct: 1, exitMode: 'bracket-trail-dynamic', trailStartPct: 0.5, trailDistancePct: 0.6, trailRatio: 0.5}

test('dynamic trailing arms from the peak and then moves its stop in steps of ratio x range', () => {
  const armed = walk(dynamic, [100.6])
  assert.equal(armed.state.trailingActive, true)
  assert.ok(Math.abs(armed.state.trailingStopPrice - 100) < 1e-9, 'peak 100.6 less the 0.6 base distance')
  assert.equal(armed.state.trailingAnchor, 100.6)
  const small = walk(dynamic, [100.6, 100.7])
  assert.ok(Math.abs(small.state.trailingStopPrice - 100) < 1e-9, 'an advance below ratio x range (0.3) leaves the stop where it is')
  assert.equal(small.state.trailingAnchor, 100.6)
  const step = walk(dynamic, [100.6, 101])
  assert.ok(Math.abs(step.state.trailingStopPrice - 100.4) < 1e-9, 'an advance past 0.3 moves the stop to the new peak less the range')
  assert.equal(step.state.trailingAnchor, 101)
})

test('the stepwise stop keeps a position that the continuous fixed stop would close', () => {
  const prices = [100.6, 100.7, 100.05]
  const fixed = walk({...dynamic, exitMode: 'bracket-trail-fixed'}, prices)
  assert.equal(fixed.reasons.at(-1), 'trailing_stop', 'fixed: stop at 100.7 less 0.6 = 100.1')
  assert.equal(walk(dynamic, prices).reasons.at(-1), undefined, 'dynamic: the stop still sits at 100.0')
  assert.equal(walk(dynamic, [100.6, 100.7, 99.95]).reasons.at(-1), 'trailing_stop')
})

test('the dynamic range grows with the move from the open and the ratio sets how much of it is given back', () => {
  const wide = walk(dynamic, [100.6, 102])
  assert.ok(Math.abs(wide.state.trailingStopPrice - 101) < 1e-9, 'range = 50 % of a 2 % move = 1 %')
  const tight = walk({...dynamic, trailRatio: 0.2}, [100.6, 102])
  assert.ok(Math.abs(tight.state.trailingStopPrice - 101.4) < 1e-9, 'range = max(0.6, 20 % of 2 %) = 0.6')
  assert.equal(walk(dynamic, [100.6, 102, 101]).reasons.at(-1), 'trailing_stop')
  assert.equal(walk(dynamic, [100.6, 102, 101.2]).reasons.at(-1), undefined)
})

test('dynamic trailing mirrors for shorts and resumes from the saved anchor', () => {
  const short = walk({...dynamic, direction: 'short'}, [99.4, 99])
  assert.ok(Math.abs(short.state.trailingStopPrice - 99.6) < 1e-9)
  assert.equal(short.state.trailingAnchor, 99)
  assert.equal(walk({...dynamic, direction: 'short'}, [99.4, 99, 99.65]).reasons.at(-1), 'trailing_stop')
  const first = walk(dynamic, [100.6, 100.7])
  const resumed = observedExit({...long, ...dynamic, ...first.state, price: 101, timestamp: 9} as any)
  assert.equal(resumed.anchor, 101)
  assert.ok(Math.abs(resumed.stop - 100.4) < 1e-9)
})

test('the stop never loosens, take-profit and stop-loss still fill, and shorts mirror longs', () => {
  const input = {takeProfitPct: 3, stopLossPct: 1, exitMode: 'bracket-trail-fixed', trailStartPct: 0.5, trailDistancePct: 0.4}
  const ratchet = walk(input, [101.5, 101.2, 101.15])
  assert.ok(Math.abs(ratchet.state.trailingStopPrice - 101.1) < 1e-9)
  assert.equal(walk(input, [103]).reasons.at(-1), 'take_profit')
  assert.equal(walk(input, [98.9]).reasons.at(-1), 'stop_loss')
  const short = walk({...input, direction: 'short'}, [99.4, 98.5, 98.7, 98.9])
  assert.equal(short.reasons.at(-1), 'trailing_stop')
  assert.equal(walk({...input, direction: 'short'}, [97]).reasons.at(-1), 'take_profit')
  assert.equal(walk({...input, direction: 'short'}, [101.1]).reasons.at(-1), 'stop_loss')
})

test('the replay applies bracket trailing end to end from catalog distances', () => {
  const [config] = generateStrategyCatalog('bingx-x02', {
    strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro'], strategyRangeTpSteps: {Micro: [6]}, strategyRangeSlSteps: {Micro: [12]},
    strategyExitModes: ['bracket-trail-fixed'], strategyTrailStartSteps: [2], strategyTrailBaseSteps: [2], stepAddsCosts: false,
  })
  assert.equal(config.exitMode, 'bracket-trail-fixed')
  const closes = [100, 100, 100.1, 100.3, 100.45, 100.6, 100.5, 100.35, 100.2, 100.2]
  const candles = closes.map((close, i) => ({timestamp: 1_700_000_000_000 + i * 60_000, open: close, high: close, low: close, close, volume: 1}))
  const trace = closes.map((_, i) => i === 1 ? 'long' as const : undefined)
  const positions = replayStrategy('BTC-USDT', candles, {...config, trailing: true}, 10, [], trace)
  assert.equal(positions.length, 1)
  assert.equal(positions[0].exit_reason, 'trailing_stop')
  assert.equal(positions[0].exit_price, 100.35, 'peak 100.60 less the 0.2 % gap puts the stop at 100.399; 100.35 is the first close below it')
})
