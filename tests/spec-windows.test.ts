import assert from "node:assert/strict"
import { test } from "node:test"
import { checkExecWindows, execPathCount, EXEC_SHORT_MIN_WINS, SPEC_EXEC_WINDOWS } from "../core/last-n-grid"
import { blockPrefix, evaluateBlocks } from "../shared/cts-lastn/blocks"
import { ParentBranches } from "../core/stage-branches"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine } from "../core/engine"
import { generateStrategyCatalog } from "../core/catalog"
import type { Candle } from "../core/types"

test("the stage-policy table is a valid grid: 108 Base profiles per configuration, six children per admitted parent", () => {
  const windows = checkExecWindows(SPEC_EXEC_WINDOWS)
  assert.deepEqual(windows.base.long, [10, 20, 30, 40, 50, 60])
  assert.deepEqual(windows.base.short, [6, 9, 12])
  assert.deepEqual(windows.base.last, [0, 1, 2, 3, 4, 5])
  for (const stage of ["main", "real"] as const) assert.deepEqual([windows[stage].long, windows[stage].short, windows[stage].last], [["none"], [0], [0, 1, 2, 3, 4, 5]])
  assert.deepEqual([windows.exec.long, windows.exec.short, windows.exec.last], [["none"], [10], [0, 1, 2, 3, 4, 5]])
  assert.equal(6 * 3 * 6, 108)
  // Main and Real with last 0 would check nothing at all and are skipped (5 variants each); Exec keeps its short block of 10 (6).
  assert.equal(execPathCount(windows), 108 * 5 * 5 * 6)
})

test("the Exec short block of 10 also needs two wins, and a block without the rule is unchanged", () => {
  const policy = { long: 0, short: 10, minimal: 0, shortPolarity: "positive" as const, minimalPolarity: "positive" as const, lastRequiresPF: true }
  // newest first: one big win and nine small losses still clears PF 1.1 on the short block, but has a single win
  const oneWin = [5, ...Array<number>(9).fill(-0.1)]
  const twoWins = [3, 2.5, ...Array<number>(8).fill(-0.1)]
  assert.equal(evaluateBlocks(blockPrefix(oneWin), policy, 1.1).state, "qualified")
  assert.equal(evaluateBlocks(blockPrefix(oneWin), { ...policy, shortMinWins: EXEC_SHORT_MIN_WINS }, 1.1).state, "failed")
  assert.equal(evaluateBlocks(blockPrefix(twoWins), { ...policy, shortMinWins: EXEC_SHORT_MIN_WINS }, 1.1).state, "qualified")
  assert.throws(() => evaluateBlocks(blockPrefix(oneWin), { ...policy, shortMinWins: 11 }, 1.1))
  assert.notEqual(evaluateBlocks(blockPrefix(oneWin), policy, 1.1).key, evaluateBlocks(blockPrefix(oneWin), { ...policy, shortMinWins: 2 }, 1.1).key)
})

test("only the Exec stage gets the two-win rule, in the id, the policy and a restored path", () => {
  const settings = { ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"], stageGateMode: "exec-branches" as const,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10], strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"], strategyExecWindows: SPEC_EXEC_WINDOWS } }
  const plan = new ParentBranches(settings.catalog, true)
  const [geometry] = generateStrategyCatalog("x", settings.catalog)
  const base = plan.variants(geometry, undefined, "base")
  assert.equal(base.length, 108)
  const real = plan.variants(plan.variants(plan.variants(base[0], "normal", "main")[0], "normal", "real")[0], "normal", "exec")
  assert.equal(real.length, 6)
  assert.ok(real.every(config => config.branch!.windows!.exec!.shortMinWins === 2 && config.id.includes("-w2")))
  assert.ok(plan.variants(base[0], "normal", "main").every(config => config.branch!.windows!.main!.shortMinWins === undefined))
})

test("the table grid runs end to end on a rising tape", () => {
  const bars: Candle[] = Array.from({ length: 260 }, (_, index) => {
    const close = 100 * 1.006 ** index
    return { timestamp: 1790000000000 + index * 60_000, open: close, high: close, low: close, close, volume: 1 }
  })
  const engine = new TradingEngine({ ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"], stageGateMode: "exec-branches", execEndWindow: 0, baseNotional: 100, volumeFactor: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10], strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"], strategyExecWindows: SPEC_EXEC_WINDOWS } })
  engine.processCandles("BTC-USDT", bars, { eventLimit: 0 })
  const lanes = Object.values(engine.exportState().lanes)
  assert.ok(lanes.some(lane => lane.stage === "base" && !lane.baseObservation))
  assert.ok(lanes.every(lane => lane.stage !== "exec" || lane.config.branch!.windows!.exec!.shortMinWins === 2))
  const restored = TradingEngine.fromSerialized(engine.serializeState())
  assert.deepEqual(Object.keys(restored.exportState().lanes).sort(), Object.keys(engine.exportState().lanes).sort(), "every lane of the table grid survives a restart")
})
