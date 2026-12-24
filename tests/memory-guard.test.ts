import assert from "node:assert/strict"
import { test } from "node:test"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine } from "../core/engine"
import { TerminalRuntime } from "../core/runtime"
import { StateStore } from "../core/store"
import type { Candle, EngineSettings } from "../core/types"

// A steadily rising tape: every Trend entry qualifies its parents, so each window variant of each stage becomes a child lane.
const symbol = "BTC-USDT"
const bars: Candle[] = Array.from({ length: 202 }, (_, index) => {
  const close = 100 * 1.006 ** index
  return { timestamp: 1790000000000 + index * 60_000, open: close, high: close, low: close, close, volume: 1 }
})
const settings: Partial<EngineSettings> = {
  symbols: [symbol], stageGateMode: "exec-branches", execEndWindow: 0, baseNotional: 100, volumeFactor: 1,
  coordinations: {
    axis: { ...DEFAULT_ENGINE_SETTINGS.coordinations.axis, enabled: false },
    block: { ...DEFAULT_ENGINE_SETTINGS.coordinations.block, enabled: false },
    dca: { ...DEFAULT_ENGINE_SETTINGS.coordinations.dca, enabled: false },
  },
  catalog: {
    strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10],
    strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"],
    strategyExecWindows: {
      base: { long: [10, 20], short: [4, 8], last: [1, 2] },
      main: { long: ["none", "inherit"], short: [4, 8], last: [1, 2] },
      real: { long: ["none"], short: [4], last: [1] },
      exec: { long: ["none"], short: [4], last: [1] },
    },
  },
}
const run = (guard?: number) => {
  const engine = new TradingEngine(settings)
  if (guard !== undefined) engine.setMemoryGuard(guard)
  engine.processCandles(symbol, bars, { allowExecution: false, eventLimit: 0 })
  const lanes = Object.values(engine.exportState().lanes)
  return { engine, lanes, children: lanes.filter(lane => lane.stage !== "base").length, observations: lanes.filter(lane => lane.baseObservation).length }
}

test("without a guard the engine reports none and creates every window variant", () => {
  const open = run()
  assert.equal(open.engine.laneGuardStatus(), undefined)
  assert.ok(open.children > 20, `expected many child lanes, got ${open.children}`)
})

test("a guard far below the limit never refuses a lane and changes nothing", () => {
  const open = run(), guarded = run(process.memoryUsage().heapUsed * 1000)
  const status = guarded.engine.laneGuardStatus()!
  assert.equal(status.engaged, false)
  assert.equal(status.blockedSpawns, 0)
  assert.equal(guarded.lanes.length, open.lanes.length)
  assert.deepEqual(guarded.lanes.map(lane => lane.id).sort(), open.lanes.map(lane => lane.id).sort())
})

test("a guard at the limit refuses new child lanes, keeps the observation lanes and says so", () => {
  const open = run(), guarded = run(process.memoryUsage().heapUsed / 2)
  const status = guarded.engine.laneGuardStatus()!
  assert.equal(status.engaged, true)
  assert.ok(status.blockedSpawns > 0)
  assert.ok(status.engagedAt !== null && status.limitMB > 0 && status.heapMB > 0)
  assert.ok(guarded.children < open.children, `${guarded.children} child lanes with the guard, ${open.children} without`)
  assert.equal(guarded.observations, open.observations, "observation lanes are never refused")
  assert.equal(guarded.engine.snapshot({ laneLimit: 0, positionLimit: 0 }).laneGuard?.engaged, true)
})

test("an engaged guard continues fair-share grants after symbols reach equal counts", () => {
  const engine = new TradingEngine({ ...settings, symbols: [symbol, "ETH-USDT"] })
  engine.setMemoryGuard(process.memoryUsage().heapUsed / 0.8)
  assert.equal(engine.laneGuardStatus()!.engaged, true)
  const spawnBlocked = (engine as unknown as { spawnBlocked(symbol: string): boolean }).spawnBlocked.bind(engine)
  const granted = new Map<string, number>([[symbol, 0], ["ETH-USDT", 0]])
  for (let round = 0; round < 10; round++) {
    for (const candidate of [symbol, "ETH-USDT"]) {
      if (!spawnBlocked(candidate)) granted.set(candidate, granted.get(candidate)! + 1)
    }
  }
  assert.deepEqual([...granted.values()], [10, 10], "balanced symbols must continue receiving lanes until the heap hard stop")
  assert.equal(engine.laneGuardStatus()!.blockedSpawns, 0)
})

test("a Live lane is still created and opened while the guard is engaged: a real order is never dropped by it", () => {
  const engine = new TradingEngine({ ...settings, execEndWindow: 20 })
  let end = 0
  const step = () => engine.processCandles(symbol, [bars[end++]], { allowExecution: true, eventLimit: 0 })
  const hasExecSet = () => Object.values(engine.exportState().lanes).some(lane => lane.stage === "exec" && !lane.calculationOnly && !lane.stageProbe)
  const livePositions = () => engine.snapshot({ laneLimit: 0, positionLimit: 100, positionStage: "live" }).positions.length
  while (!hasExecSet() && end < bars.length) step()
  assert.ok(hasExecSet(), "the tape reaches an Exec set")
  assert.equal(livePositions(), 0, "End still holds Live, so nothing is live before the guard engages")
  engine.setMemoryGuard(process.memoryUsage().heapUsed / 2)
  assert.equal(engine.laneGuardStatus()!.engaged, true)
  while (livePositions() === 0 && end < bars.length) step()
  assert.ok(livePositions() > 0, "a Live position opens under an engaged guard")
  assert.equal(engine.laneGuardStatus()!.engaged, true)
  assert.ok(Object.values(engine.exportState().lanes).some(lane => lane.stage === "live"), "its Live lane exists")
})

test("the guard releases when the heap falls below 60 % of its limit and can be disarmed", () => {
  const engine = new TradingEngine(settings)
  engine.setMemoryGuard(process.memoryUsage().heapUsed / 2)
  assert.equal(engine.laneGuardStatus()!.engaged, true)
  engine.setMemoryGuard(process.memoryUsage().heapUsed * 1000)
  assert.equal(engine.laneGuardStatus()!.engaged, false, "released at once when the limit is raised")
  engine.setMemoryGuard(undefined)
  assert.equal(engine.laneGuardStatus(), undefined)
})

test("the runtime arms its engine with the heap limit of the process and says so in its readiness status when the guard engages", () => {
  const store = new StateStore(":memory:"), runtime = new TerminalRuntime("bingx-x02", store)
  try {
    const armed = runtime.engine.laneGuardStatus()
    assert.ok(armed && armed.limitMB > 0 && armed.engaged === false, "armed with the V8 heap limit, not engaged")
    assert.equal(runtime.snapshot().engine.laneGuard?.engaged, false)
    runtime.engine.setMemoryGuard(process.memoryUsage().heapUsed / 2)
    const shown = runtime.snapshot()
    assert.equal(shown.engine.laneGuard?.engaged, true)
    assert.match(String(shown.readiness.status), /^Memory guard engaged \(\d+ of \d+ MB heap\): no new lanes are created, \d+ refused$/)
  } finally { runtime.shutdown(); store.close() }
})
