import assert from 'node:assert/strict'
import {test} from 'node:test'
import {generateStrategyCatalog, strategyGeometry} from '../core/catalog'
import {observedExit} from '../core/exits'
import {replayStrategy} from '../core/replay'
import {resolveTradingCostPct} from '../core/metrics'
import {hydrate} from '../core/settings-schema'
import {allTpBrackets, STEP_DEFAULT_TP_SETTING, STEP_DOMAIN, STEP_RANGES, TRAIL_BASE_DOMAIN, TRAIL_RATIO_DOMAIN, TRAIL_START_DOMAIN, checkMaxSlTpRatio, checkStepSettings, slWithinCap, stepDistances, stepGeometries, trailCanAct} from '../core/step-geometry'

const COST = resolveTradingCostPct()
const full = {
  strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro', 'Minimal', 'Short'],
  strategyRangeTpSteps: Object.fromEntries(STEP_RANGES.map(range => [range, STEP_DOMAIN[range].tp])),
  strategyRangeSlSteps: Object.fromEntries(STEP_RANGES.map(range => [range, STEP_DOMAIN[range].sl])),
  strategyTrailBaseSteps: TRAIL_BASE_DOMAIN, strategyTrailStartSteps: TRAIL_START_DOMAIN, strategyTrailRatios: TRAIL_RATIO_DOMAIN,
}
const range = (from: number, to: number) => Array.from({length: to - from + 1}, (_, i) => from + i)

test('the range grids are the static step ranges of the operator, one step = 0.1 % of price', () => {
  assert.deepEqual(STEP_DOMAIN.Micro, {tp: range(1, 6), sl: range(1, 12)})
  assert.deepEqual(STEP_DOMAIN.Minimal, {tp: range(5, 10), sl: range(3, 16)})
  assert.deepEqual(STEP_DOMAIN.Short, {tp: range(8, 14), sl: range(4, 20)})
  assert.deepEqual(STEP_DOMAIN.Normal.tp, range(12, 20))
  assert.deepEqual(STEP_DOMAIN.Long.tp, range(20, 30))
  assert.deepEqual(STEP_DOMAIN.Wide.tp, range(30, 40))
  assert.deepEqual(STEP_DOMAIN['Low-Range'].tp, range(1, 6))
  assert.deepEqual(TRAIL_BASE_DOMAIN, [1, 2, 3, 4, 5, 6, 8, 10, 12])
  assert.deepEqual(TRAIL_START_DOMAIN, [1, 2, 3, 4, 5, 6, 8])
  assert.deepEqual(TRAIL_RATIO_DOMAIN, [0.2, 0.3, 0.4, 0.5, 0.6])
  assert.equal(checkStepSettings({}).unitPct, 0.1)
})

test('all TP preset retains every range step as its own cost-valid fixed bracket',()=>{
  const preset=allTpBrackets()
  const settings=checkStepSettings(preset)
  assert.deepEqual(preset.strategyEnabledRanges,STEP_RANGES)
  assert.equal(preset.strategyPriceDistancesEnabled,false)
  assert.deepEqual(preset.strategyExitModes,['fixed'])
  for(const name of STEP_RANGES){
    const geometries=stepGeometries(name,settings,['fixed'],COST)
    assert.deepEqual(geometries.map(g=>g.tpStep),STEP_DOMAIN[name].tp)
    assert.deepEqual(geometries.map(g=>g.slStep),STEP_DOMAIN[name].tp.map(()=>STEP_DOMAIN[name].sl[0]))
    assert.ok(geometries.every(g=>{
      const distances=stepDistances(g,settings,COST)
      return slWithinCap(distances.takeProfitPct,distances.stopLossPct,settings.maxSlTpRatio)
    }))
  }
  const catalog=generateStrategyCatalog('all-tp',{
    ...preset,strategyIndicationTypes:['MA_Cross'],strategySignalPeriods:[20],strategySignalTimeframes:[1],
  })
  assert.equal(catalog.length,56)
  assert.equal(new Set(catalog.map(config=>config.id)).size,56)
  assert.deepEqual(new Set(catalog.map(config=>`${config.range}:${config.tpStep}`)),new Set(STEP_RANGES.flatMap(name=>STEP_DOMAIN[name].tp.map(step=>`${name}:${step}`))))
})

/** Independent count of the full grid: every TP x SL pair under the SL / TP limit plus the trailing variants that can act. */
function expectedCount(name: 'Micro' | 'Minimal' | 'Short', cap: number) {
  const {tp, sl} = STEP_DOMAIN[name]
  let expected = 0
  for (const tpStep of tp) for (const slStep of sl) {
    if ((slStep * 0.1 + COST) > (tpStep * 0.1 + COST) * cap * (1 + 1e-9)) continue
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
  return expected
}

test('the full grid counts every TP x SL pair under the SL / TP limit plus the trailing variants that can act', () => {
  for (const cap of [undefined, 4, 1.5]) {
    const configs = generateStrategyCatalog('bingx-x02', cap === undefined ? full : {...full, strategyMaxSlTpRatio: cap})
    for (const name of ['Micro', 'Minimal', 'Short'] as const) {
      assert.equal(configs.filter(config => config.range === name).length, expectedCount(name, cap ?? 2.5), `${name} at a limit of ${cap ?? 'the default 2.5'}`)
    }
    assert.equal(new Set(configs.map(config => config.id)).size, configs.length, 'every geometry has its own id')
    assert.ok(configs.every(config => config.catalogVersion === 5 && config.id.startsWith('v5_')))
  }
  assert.equal(expectedCount('Micro', 2.5), 8046)
})

test('no generated stop is wider than the limit times its take-profit, in any range, mode or limit', () => {
  for (const cap of [0.5, 1, 1.9, 2.5, 3.3, 4]) {
    const configs = generateStrategyCatalog('bingx-x02', {...full, strategyEnabledRanges: ['Micro', 'Minimal', 'Short', 'Low-Range'], strategyMaxSlTpRatio: cap})
    assert.ok(configs.every(config => config.stoploss <= config.takeprofit * cap * (1 + 1e-9)), `limit ${cap}`)
    assert.ok(configs.every(config => Math.abs(config.slRatio! - config.stoploss / config.takeprofit) < 1e-9))
  }
})

test('the limit measures the distances with costs: a 0.31 % take-profit carries at most a 0.775 % stop at 2.5', () => {
  const steps = checkStepSettings({...full, strategyRangeTpSteps: {Micro: [2, 6]}, strategyEnabledRanges: ['Micro']})
  assert.equal(steps.maxSlTpRatio, 2.5)
  const pairs = stepGeometries('Micro', steps, ['fixed'], COST).map(geometry => `${geometry.tpStep}/${geometry.slStep}`)
  // TP 2 = 0.31 %: stops up to 0.775 % are step 1..6 (0.21..0.71 %), step 7 (0.81 %) is wider. TP 6 = 0.71 %: every stop up to 1.775 % passes.
  assert.deepEqual(pairs.filter(pair => pair.startsWith('2/')), ['2/1', '2/2', '2/3', '2/4', '2/5', '2/6'])
  assert.deepEqual(pairs.filter(pair => pair.startsWith('6/')), range(1, 12).map(sl => `6/${sl}`))
  // Legacy overrides cannot disable costs.
  const exact = checkStepSettings({...full, strategyRangeTpSteps: {Micro: [2]}, stepAddsCosts: false})
  assert.deepEqual(stepGeometries('Micro', exact, ['fixed'], COST).map(geometry => geometry.slStep), [1, 2, 3, 4, 5, 6])
})

test('trailing variants exist only for the TP and SL pairs under the limit', () => {
  const steps = checkStepSettings({...full, strategyRangeTpSteps: {Micro: [3]}, strategyRangeSlSteps: {Micro: [2, 4, 8]}, strategyTrailStartSteps: [2], strategyTrailBaseSteps: [2, 4], strategyMaxSlTpRatio: 1.5})
  // TP 3 = 0.41 %, limit 1.5 => stop up to 0.615 %: step 2 (0.31 %) and step 4 (0.51 %) pass, step 8 (0.91 %) does not.
  const all = stepGeometries('Micro', steps, ['fixed', 'bracket-trail-fixed', 'bracket-trail-dynamic'], COST)
  assert.deepEqual([...new Set(all.map(geometry => geometry.slStep))], [2, 4])
  assert.ok(all.some(geometry => geometry.exitMode === 'bracket-trail-dynamic'))
})

test('take-profit step 1 is a real Micro set, with its own hold and a floor above 1', () => {
  const configs = generateStrategyCatalog('bingx-x02', {
    strategyGeometry: 'steps', strategyEnabledRanges: ['Micro'], strategyIndicationTypes: ['MA_Cross'],
    strategyRangeTpSteps: {Micro: [1]}, strategyRangeSlSteps: {Micro: [2]}, strategyExitModes: ['fixed'], autoPfEnabled: true, autoPfMode: 'set-history',
  })
  assert.equal(configs.length, 1)
  assert.equal(configs[0].tpStep, 1)
  assert.equal(configs[0].maxHoldMinutes, 15)
  assert.ok(configs[0].autoPfPolicy, 'each set keeps its own Auto PF policy')
  assert.ok(configs[0].takeprofit > 0 && configs[0].stoploss <= configs[0].takeprofit * 2.5 * (1 + 1e-9))
})

test('the SL / TP limit is a 0.5 to 4 setting in steps of 0.1 that defaults to 2.5', () => {
  assert.equal(checkMaxSlTpRatio(undefined), 2.5)
  assert.equal(checkMaxSlTpRatio(''), 2.5)
  for (const ok of [0.5, 0.6, 1, 2.5, 3.9, 4, '1.7']) assert.equal(checkMaxSlTpRatio(ok), Number(ok))
  for (const bad of [0.4, 0, -1, 4.1, 5, 2.55, 1.05, Number.NaN, 'wide']) assert.throws(() => checkMaxSlTpRatio(bad), /strategyMaxSlTpRatio/, String(bad))
  assert.equal(slWithinCap(1, 2.5, 2.5), true, 'a stop exactly at the limit is allowed')
  assert.equal(slWithinCap(1, 2.51, 2.5), false)
  assert.equal(slWithinCap(0.31, 0.775, 2.5), true)
  assert.throws(() => generateStrategyCatalog('bingx-x02', {...full, strategyMaxSlTpRatio: 4.5}), /strategyMaxSlTpRatio/)
})

test('the limit only removes pairs: every surviving configuration keeps its id', () => {
  const wide = new Map(generateStrategyCatalog('bingx-x02', {...full, strategyMaxSlTpRatio: 4}).map(config => [config.id, config]))
  const narrow = generateStrategyCatalog('bingx-x02', {...full, strategyMaxSlTpRatio: 2})
  assert.ok(narrow.length > 0 && narrow.length < wide.size)
  assert.ok(narrow.every(config => wide.get(config.id)?.stoploss === config.stoploss), 'ids and distances are the same under any limit')
})

test('the legacy cost-ratio geometry obeys the same limit, including the SL factor and price-distance stops', () => {
  const legacy = {strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Minimal'], strategyTpSteps: [8], strategySlRatios: [0.8, 1.2, 1.5], strategyExitModes: ['fixed']}
  const effective = (settings: Record<string, unknown>) => generateStrategyCatalog('bingx-x02', settings).map(config => (config.stoploss / config.takeprofit).toFixed(1))
  assert.deepEqual(effective(legacy), ['0.8', '1.2', '1.5'])
  // SL factor 2 doubles every stop: 1.5 x 2 = 3 x TP is above the default 2.5, 1.2 x 2 = 2.4 x TP is not.
  assert.deepEqual(effective({...legacy, strategySlFactor: 2}), ['1.6', '2.4'])
  assert.deepEqual(effective({...legacy, strategySlFactor: 2, strategyMaxSlTpRatio: 3}), ['1.6', '2.4', '3.0'])
  assert.deepEqual(effective({...legacy, strategyMaxSlTpRatio: 1}), ['0.8'])
  // An absolute 2 % stop next to a 0.88 % target (x2.27) passes, next to the 0.55 % target of step 5 (x3.6) it does not.
  const price = {...legacy, strategyTpSteps: [5, 8], strategySlRatios: [1], strategyPriceDistancesEnabled: true, strategyStopDistancePcts: [2], strategyTrailDistancePcts: [0.5]}
  assert.deepEqual([...new Set(generateStrategyCatalog('bingx-x02', price).map(config => /_tp(\d+)_/.exec(config.id)![1]))], ['8'])
})

test('stepGeometries never builds a trailing variant that cannot arm before its target', () => {
  const steps = checkStepSettings(full)
  for (const geometry of stepGeometries('Micro', steps, ['fixed', 'bracket-trail-fixed', 'bracket-trail-dynamic'])) {
    if (geometry.trail) assert.ok(geometry.trail.startStep < geometry.tpStep)
  }
  const distances = stepDistances({range: 'Micro', tpStep: 4, slStep: 6, exitMode: 'fixed'}, {unitPct: 0.1, addsCosts: false}, COST)
  assert.deepEqual(distances, {takeProfitPct: 0.51, stopLossPct: 0.71})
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

test('dynamic trailing arms from the peak and then recalculates after price moved half the range further', () => {
  const armed = walk(dynamic, [100.6])
  assert.equal(armed.state.trailingActive, true)
  assert.ok(Math.abs(armed.state.trailingStopPrice - 100) < 1e-9, 'peak 100.6 less the 0.6 base distance')
  assert.equal(armed.state.trailingAnchor, 100.6)
  const small = walk(dynamic, [100.6, 100.7])
  assert.ok(Math.abs(small.state.trailingStopPrice - 100) < 1e-9, 'an advance below 50 % of the range (0.3) leaves the stop where it is')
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

test('the recalculation step is 50 % of the peak-to-stop distance whatever the distance ratio is', () => {
  const narrow = {...dynamic, trailRatio: 0.2}
  const held = walk(narrow, [101, 101.25])
  assert.ok(Math.abs(held.state.trailingStopPrice - 100.4) < 1e-9, '0.25 is less than half of the 0.6 range: no recalculation')
  assert.equal(held.state.trailingAnchor, 101)
  const moved = walk(narrow, [101, 101.35])
  assert.ok(Math.abs(moved.state.trailingStopPrice - 100.75) < 1e-9)
  assert.equal(moved.state.trailingAnchor, 101.35)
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
  assert.equal(positions[0].exit_price, 100.2, 'peak 100.60 less a 0.31% gap first triggers at 100.20')
})

test('cost-inclusive one-step boundaries arm and settle on both sides',()=>{
  for(const direction of ['long','short'] as const){
    const sign=direction==='long'?1:-1
    const input={...long,direction,peak:100,timestamp:60000,takeProfitPct:.51,stopLossPct:.21,trailStartPct:.21,trailDistancePct:.21}
    for(const exitMode of ['bracket-trail-fixed','bracket-trail-dynamic'] as const){
      assert.equal(observedExit({...input,exitMode,price:100+sign*.21}).trailingActive,true)
      assert.equal(observedExit({...input,exitMode,price:100+sign*.209999}).trailingActive,false)
      assert.equal(observedExit({...input,exitMode,price:100+sign*.51}).reason,'take_profit')
      assert.equal(observedExit({...input,exitMode,price:100-sign*.21}).reason,'stop_loss')
    }
  }
})

test('a new runtime evaluates Micro from TP 1; saved settings without a step list keep the steps they had', () => {
  assert.deepEqual(STEP_DEFAULT_TP_SETTING.Micro, [1, 2, 3, 4, 6])
  assert.deepEqual((hydrate({}).strategyRangeTpSteps as Record<string, number[]>).Micro, [1, 2, 3, 4, 6])
  assert.deepEqual((hydrate({ strategyGeometry: 'steps' }).strategyRangeTpSteps as Record<string, number[]>).Micro, [2, 3, 4, 6])
  const saved = { strategyGeometry: 'steps', strategyRangeTpSteps: JSON.stringify({ Micro: [3] }) }
  assert.deepEqual((hydrate(saved).strategyRangeTpSteps as Record<string, number[]>).Micro, [3])
  const lowest = generateStrategyCatalog('bingx-x02', { strategyGeometry: 'steps', strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ['Micro', 'Low-Range'], strategyRangeTpSteps: { Micro: [1], 'Low-Range': [1] }, strategyExitModes: ['fixed'] })
  for (const range of ['Micro', 'Low-Range']) assert.ok(lowest.some(c => c.range === range && c.tpStep === 1), range)
})

test('trailing fits each take-profit and stop by default; listed steps stay as listed', () => {
  const range = {strategyRangeTpSteps: {Micro: [1, 2, 6], Wide: [40]}, strategyRangeSlSteps: {Micro: [4], Wide: [30]}, strategyMaxSlTpRatio: 4}
  const trails = (settings: Record<string, unknown>) => (['Micro', 'Wide'] as const).flatMap(name =>
    stepGeometries(name, checkStepSettings({...range, ...settings}), ['bracket-trail-fixed'], .11).map(g => [g.tpStep, g.trail!.startStep, g.trail!.baseStep]))
  assert.deepEqual(trails({}), [[2, 1, 4], [6, 3, 4], [40, 20, 30]])
  assert.deepEqual(trails({strategyTrailBaseSteps: [4], strategyTrailStartSteps: [2]}), [[6, 2, 4], [40, 2, 4]])
  assert.deepEqual(trails({strategyTrailBaseSteps: [4], strategyTrailStartSteps: [2], strategyTrailFit: true}), trails({}))
  assert.throws(() => checkStepSettings({strategyTrailFit: 'yes'}), /boolean/)
  // Settings saved before the option exists keep the steps they list; a new runtime is fitted.
  assert.equal(hydrate({}).strategyTrailFit, true)
  assert.equal(hydrate({strategyTrailBaseSteps: '[4]'}).strategyTrailFit, false)
})
