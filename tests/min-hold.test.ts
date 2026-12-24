import test from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine } from "../core/engine"
import { observedExit } from "../core/exits"
import { generateStrategyCatalog } from "../core/catalog"
import { checkHoldByTp, holdPolicies, maxHoldSteps, newMaxHold, noteOpen, settleMaxHold, MIN_HOLD_BATCH, MIN_HOLD_STEPS, newMinHold, noteTakeProfit, settleMinHold } from "../core/min-hold"
import { hydrate, validateConfiguration } from "../core/settings-schema"
import type { Candle } from "../core/types"

const minute = 60_000
const catalog = (extra: object = {}) => generateStrategyCatalog("hold", { strategyGeometry: "steps", strategyIndicationTypes: ["MA_Cross"], strategyEnabledRanges: ["Micro"],
  strategyExitModes: ["fixed"], strategyRangeTpSteps: { Micro: [1, 3] }, strategyRangeSlSteps: { Micro: [2] }, ...extra } as never)

test("a minimum hold delays only the take-profit", () => {
  const base = { direction: "long" as const, entryPrice: 100, peak: 100, takeProfitPct: .2, stopLossPct: .3, openedAt: 0, maxHoldMinutes: 60, minHoldMinutes: 10 }
  for (const exitMode of ["fixed", "bracket-trail-fixed"] as const) {
    const at = (price: number, minutes: number, extra = {}) => observedExit({ ...base, exitMode, trailDistancePct: .1, trailStartPct: 5, exitPolicyVersion: 5, ...extra, price, timestamp: minutes * minute } as never).reason
    assert.equal(at(100.5, 9), undefined)
    assert.equal(at(100.5, 10), "take_profit")
    assert.equal(at(99.6, 1), "stop_loss")
    assert.equal(at(100.1, 60), "max_hold")
    assert.equal(at(100.5, 1, { minHoldMinutes: undefined }), "take_profit")
  }
  const trail = observedExit({ ...base, exitMode: "bracket-trail-fixed", trailDistancePct: .1, trailStartPct: .1, exitPolicyVersion: 5, peak: 100.6, price: 100.3, timestamp: 2 * minute } as never)
  assert.equal(trail.reason, "trailing_stop")
})

test("each range and TP step resolves its own hold; invalid values are rejected", () => {
  const policy = holdPolicies({ Micro: { max: 60, min: "auto" }, "Micro:1": { min: 5 }, "Micro:2": { max: 15 } })
  assert.deepEqual(policy("Micro", 3, 15), { max: 60, min: 30, auto: true })
  assert.deepEqual(policy("Micro", 1, 15), { max: 60, min: 5 })
  assert.deepEqual(policy("Micro", 2, 15), { max: 15, min: 5, auto: true })
  assert.deepEqual(policy("Short", 8, 60), { max: 60 })
  for (const bad of [[], { Micro: {} }, { Tiny: { max: 5 } }, { Micro: { max: 0 } }, { Micro: { max: 1.5 } }, { Micro: { min: "yes" } }, { Micro: { min: -1 } }, { Micro: { hold: 3 } }]) assert.throws(() => checkHoldByTp(bad))
  assert.throws(() => catalog({ holdByTp: { Micro: { max: 10, min: 6 } } }), /half/)
})

test("configurations without a hold setting keep their identity; a changed one gets its own Set", () => {
  const before = catalog(), same = catalog({ holdByTp: {} }), changed = catalog({ holdByTp: { "Micro:1": { max: 60, min: "auto" } } })
  assert.deepEqual(same.map(c => c.id), before.map(c => c.id))
  for (let i = 0; i < before.length; i++) {
    if (before[i].tpStep === 1) { assert.notEqual(changed[i].id, before[i].id); assert.deepEqual([changed[i].maxHoldMinutes, changed[i].minHoldMinutes, changed[i].autoMinHold], [60, 30, true]) }
    else assert.equal(changed[i].id, before[i].id)
  }
})

test("a Set chooses the minimum hold from its own closes and retries the longest later", () => {
  const state = newMinHold(30)
  // Waiting 10 minutes returned 2 instead of 1; waiting longer gave it back.
  const batch = () => { for (let i = 0; i < MIN_HOLD_BATCH; i++) settleMinHold(state, 30, state.hold, i % 2 ? undefined : [1, 1, 2, .5, .5], i % 2 ? -1 : .5) }
  batch()
  assert.equal(state.hold, 10)
  settleMinHold(state, 30, 30, undefined, -100)
  assert.equal(state.count, 0, "a trade that ran with another hold is not mixed in")
  batch(); batch()
  assert.equal(state.hold, 10)
  batch()
  assert.equal(state.hold, 30, "every fourth decision observes the longest candidate again")
  const trial: (number | null)[] = []
  noteTakeProfit(trial, 30, 6, 1.5); noteTakeProfit(trial, 30, 21, .7)
  assert.deepEqual(trial.slice(0, 4), [1.5, 1.5, .7, .7])
  assert.equal(trial.length, 4)
  assert.equal(MIN_HOLD_STEPS.length, 5)
})

function tape(bars: number): Candle[] {
  let seed = 7, price = 100
  const random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32)
  return Array.from({ length: bars }, (_, i) => {
    price *= 1 + (random() - .5) * .003 - (price - 100) / 100 * .02
    return { timestamp: 1_790_000_040_000 + i * minute, open: price, high: price, low: price, close: price, volume: 100 }
  })
}
function build(holdByTp: object = { Micro: { max: 60, min: "auto" } }) {
  const d = structuredClone(DEFAULT_ENGINE_SETTINGS)
  return new TradingEngine({ ...d, symbols: ["BTC-USDT"], stageGateMode: "exec-branches", catalog: { ...d.catalog, strategyGeometry: "steps", strategyIndicationTypes: ["MA_Cross", "RSI_Band", "MACD_Signal", "Bollinger_Bounce"], strategyIndicationSources: [], strategyEnabledRanges: ["Micro"],
    strategyExitModes: ["fixed"], strategyRangeTpSteps: { Micro: [1, 2] }, strategyRangeSlSteps: { Micro: [2] }, holdByTp } } as never)
}

test("the engine keeps one hold per Set, honours it on every take-profit and restores it exactly", () => {
  const bars = tape(3000), engine = build()
  let takeProfits = 0
  engine.observeStageCloses(trade => {
    if (trade.reason === "take_profit") takeProfits++
  })
  engine.processCandles("BTC-USDT", bars.slice(0, 2000))
  const resumed = TradingEngine.fromSerialized(engine.serializeState())
  for (const target of [engine, resumed]) target.processCandles("BTC-USDT", bars.slice(2000))
  const live = Object.values((engine as any).state.lanes) as any[], again = (resumed as any).state.lanes
  const learned = live.filter(lane => lane.minHold?.batches)
  assert.ok(takeProfits > 20, `${takeProfits}`)
  assert.ok(learned.length > 3)
  assert.ok(new Set(learned.map(lane => lane.minHold.hold)).size > 1, "Sets decide independently")
  for (const lane of live) {
    assert.deepEqual(again[lane.id]?.minHold, lane.minHold)
    assert.deepEqual(again[lane.id]?.samples, lane.samples)
    if (lane.open?.minHoldMinutes) assert.ok(lane.open.minHoldMinutes <= 30)
  }
})

test("the setting survives saving and old settings keep their native hold", () => {
  const value = { Micro: { max: 60, min: "auto" as const } }
  const saved = validateConfiguration({ holdByTp: value }, { partial: true })
  assert.deepEqual(saved.holdByTp, value)
  assert.deepEqual(hydrate({ holdByTp: JSON.stringify(value) }).holdByTp, value)
  assert.deepEqual(hydrate({ holdTimeFactor: "1" }).holdByTp, {})
  assert.throws(() => validateConfiguration({ holdByTp: { Micro: { min: "soon" } } }, { partial: true }))
})

test("an automatic maximum hold is chosen per Set among one, two and four times the native hold", () => {
  const policy = holdPolicies({ Micro: { max: "auto" }, "Micro:2": { max: "auto", min: "auto" } })
  assert.deepEqual(policy("Micro", 1, 15), { max: 60, autoMax: true })
  assert.deepEqual(policy("Micro", 2, 15), { max: 60, autoMax: true, min: 5, auto: true }, "the shortest maximum bounds the minimum")
  assert.deepEqual(maxHoldSteps(60), [15, 30, 60])
  const trial: (number | null)[] = []
  for (let age = 1; age < 40; age++) noteOpen(trial, maxHoldSteps(60), 60, age, age / 100)
  assert.deepEqual(trial, [.15, .3])
  const state = newMaxHold(60), batch = () => { for (let i = 0; i < MIN_HOLD_BATCH; i++) settleMaxHold(state, 60, state.hold, i % 2 ? undefined : [1, 2], i % 2 ? -1 : .5) }
  batch()
  assert.equal(state.hold, 30)
  batch(); batch(); batch()
  assert.equal(state.hold, 60, "the longest is observed again")
})

test("the engine closes at the maximum its Set chose, and a restart keeps the choice", () => {
  const bars = tape(6000), engine = build({ Micro: { max: "auto" } }), held = new Set<number>()
  engine.observeStageCloses(trade => { if (trade.reason === "max_hold") held.add((trade.closedAt - trade.openedAt) / minute) })
  engine.processCandles("BTC-USDT", bars.slice(0, 4000))
  const resumed = TradingEngine.fromSerialized(engine.serializeState())
  for (const target of [engine, resumed]) target.processCandles("BTC-USDT", bars.slice(4000))
  const live = Object.values((engine as any).state.lanes) as any[], again = (resumed as any).state.lanes
  assert.ok(live.filter(lane => lane.maxHold?.batches).length > 3)
  for (const minutes of held) assert.ok(maxHoldSteps(60).includes(minutes), `${minutes}`)
  assert.ok(held.size > 1, "Sets decide independently")
  for (const lane of live) {
    assert.deepEqual(again[lane.id]?.maxHold, lane.maxHold)
    assert.deepEqual(again[lane.id]?.samples, lane.samples)
  }
  const saved = { Micro: { max: "auto" as const } }
  assert.deepEqual(validateConfiguration({ holdByTp: saved }, { partial: true }).holdByTp, saved)
})
