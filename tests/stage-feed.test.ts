import assert from "node:assert/strict"
import { test } from "node:test"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine, validateEngineSettings } from "../core/engine"
import { applyFlatSettings } from "../core/flat-settings"
import { DEFAULTS, flatEngineSettings, hydrate, validateConfiguration } from "../core/settings-schema"
import type { Candle, ClosedTrade, EngineSettings } from "../core/types"

const symbol = "BTC-USDT", stages = ["base", "main", "real", "exec", "live"] as const
/** Seeded market with long good and bad phases, so every stage qualifies, fails and qualifies again. */
const market = (count: number): Candle[] => {
  let seed = 7, price = 100
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
  return Array.from({ length: count }, (_, i) => {
    price *= 1 + (Math.sin(i / 60) > -.2 ? .0022 : 0) + (random() - .5) * .006
    return { timestamp: 1790000040000 + i * 60_000, open: price, high: price, low: price, close: price, volume: 1 }
  })
}
const bars = market(1600)
const direct = { selected: [{ long: 0, short: 0, last: 0 }] }
const settings = (feed?: "qualified" | "continuous", coordinations = false): Partial<EngineSettings> => ({
  symbols: [symbol], stageGateMode: "exec-branches", stageMinSamples: 5, execEndCounts: [5], baseNotional: 100, volumeFactor: 1,
  coordinations: {
    axis: { ...DEFAULT_ENGINE_SETTINGS.coordinations.axis, enabled: coordinations },
    block: { ...DEFAULT_ENGINE_SETTINGS.coordinations.block, enabled: coordinations },
    dca: { ...DEFAULT_ENGINE_SETTINGS.coordinations.dca, enabled: coordinations },
  },
  catalog: {
    ...(feed ? { strategyStageFeed: feed } : {}), strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10],
    strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"],
    strategyExecWindows: { base: direct, main: direct, real: direct, exec: direct },
  },
})
const run = (engine: TradingEngine, candles = bars, observe?: (trade: Readonly<ClosedTrade>) => void) => {
  if (observe) engine.observeStageCloses(observe)
  for (let at = 0; at < candles.length; at += 50) engine.processCandles(symbol, candles.slice(at, at + 50), { allowExecution: true, eventLimit: 0 })
  return engine
}

test("continuous feed: every existing child Set takes each entry of its parent, and only qualified chains earn credit or funding", () => {
  for (const coordinations of [false, true]) {
    const closed: ClosedTrade[] = []
    const engine = run(new TradingEngine(settings("continuous", coordinations)), bars, trade => closed.push(trade))
    const lanes = engine.exportState().lanes, byId = new Map(closed.map(trade => [trade.id, trade]))
    const observed = closed.filter(trade => trade.observation), promoted = closed.filter(trade => trade.stage !== "base" && !trade.observation)
    for (const stage of stages.slice(1)) assert.ok(observed.some(trade => trade.stage === stage), `${stage} keeps collecting while its chain is not qualified`)
    assert.ok(closed.some(trade => trade.stage === "live" && trade.executed), "the direct 0/0/0 lane reaches funded Live entries")
    for (const trade of observed) {
      assert.equal(trade.admission, undefined); assert.equal(trade.progressionProof, undefined)
      assert.equal(trade.executionProof, undefined); assert.equal(trade.executed, undefined)
      const parent = byId.get(trade.parentPositionId!)
      if (parent) { assert.equal(parent.openedAt, trade.openedAt); assert.equal(parent.laneId, lanes[trade.laneId].parentProof!.at(-1)!.laneId) }
    }
    for (const trade of promoted) assert.ok(trade.admission!.length > 0 && trade.admission!.every(proof => proof.qualified && proof.checkedAt === trade.openedAt))
    const count = (rows: ClosedTrade[]) => { const out = new Map<string, number>(); for (const row of rows) out.set(row.laneId, (out.get(row.laneId) ?? 0) + 1); return out }
    const all = count(closed), later = count(closed.filter(trade => trade.progressionProof)), funded = count(closed.filter(trade => trade.executed))
    for (const lane of Object.values(lanes)) if (!lane.baseObservation && !lane.calculationOnly) {
      assert.equal(lane.closedCount, all.get(lane.id) ?? 0, "every Set counts its own closes only")
      assert.equal(lane.postStage?.closed ?? 0, later.get(lane.id) ?? 0, "later PF only holds validated entries")
      assert.equal(lane.executed?.closed ?? 0, funded.get(lane.id) ?? 0)
    }
  }
})

test("continuous feed: a direct chain collects one close per parent close at every stage", () => {
  const entries = new Map<string, number[]>()
  const engine = run(new TradingEngine(settings("continuous")), bars, trade => {
    const list = entries.get(trade.laneId) ?? []; list.push(trade.openedAt); entries.set(trade.laneId, list)
  })
  const lanes = Object.values(engine.exportState().lanes).filter(lane => lane.stage !== "base")
  for (const stage of stages.slice(1)) assert.ok(lanes.some(lane => lane.stage === stage && lane.closedCount >= 12), `${stage} has a full sample`)
  for (const lane of lanes) {
    const own = entries.get(lane.id) ?? [], parent = entries.get(lane.parentProof!.at(-1)!.laneId)!
    if (!own.length) continue
    // Same geometry and entry: the Set mirrors every parent entry from its first one on.
    assert.deepEqual(own, parent.filter(openedAt => openedAt >= own[0]), `${lane.stage} ${lane.configId}`)
  }
  const reached = (feed: "qualified" | "continuous") => Object.values(run(new TradingEngine(settings(feed))).exportState().lanes)
    .filter(lane => lane.stage === "exec").reduce((sum, lane) => sum + lane.closedCount, 0)
  assert.ok(reached("continuous") > reached("qualified"))
})

test("continuous feed: a restart continues every stage exactly like an uninterrupted run", () => {
  const part = bars.slice(0, 1000)
  const whole = run(new TradingEngine(settings("continuous", true)), part)
  const first = run(new TradingEngine(settings("continuous", true)), part.slice(0, 530))
  const restored = run(TradingEngine.fromOwnedCheckpoint(JSON.parse(JSON.stringify(first.exportState()))), part.slice(530))
  const book = (engine: TradingEngine) => Object.fromEntries(Object.values(engine.exportState().lanes).sort((a, b) => a.id < b.id ? -1 : 1)
    .map(lane => [lane.id, [lane.stage, lane.closedCount, lane.netPnl, lane.samples, lane.postStage, lane.executed, lane.open?.id]]))
  assert.deepEqual(book(restored), book(whole))
  assert.equal(restored.exportState().equity, whole.exportState().equity)
})

test("the stage feed is part of the Set identity after Base and is off unless selected", () => {
  const ids = (feed?: "qualified" | "continuous") => {
    const lanes = Object.values(run(new TradingEngine(settings(feed))).exportState().lanes)
    return { base: lanes.filter(lane => lane.stage === "base").map(lane => lane.id).sort(), child: new Set(lanes.filter(lane => lane.stage !== "base").map(lane => lane.id)) }
  }
  const legacy = ids(), qualified = ids("qualified"), continuous = ids("continuous")
  assert.deepEqual(legacy, qualified)
  assert.deepEqual(continuous.base, qualified.base, "Base keeps its history")
  assert.ok([...continuous.child].every(id => !qualified.child.has(id)), "observed closes never enter a qualified-only Set")
  assert.throws(() => validateEngineSettings({ catalog: { strategyStageFeed: "all" } }), /Stage feed/)
})

test("stage feed and Auto PF by TP step survive form, import and engine round trips", () => {
  const control = { symbolCount: 1, historyCandles: 57600 }
  const autoPfByTp = { Short: { adjustment: .25 }, "Short:8": { fallback: 1.1, minSamples: 12 } }
  const applied = applyFlatSettings(validateEngineSettings({ symbols: [symbol], stageGateMode: "exec-branches" }), { strategyStageFeed: "continuous", autoPfByTp }, control).settings
  assert.equal(applied.catalog.strategyStageFeed, "continuous")
  assert.deepEqual(applied.catalog.autoPfByTp, autoPfByTp)
  const flat = flatEngineSettings(applied, control)
  const saved = Object.fromEntries(Object.entries(flat).map(([key, value]) => [key, typeof value === "object" ? JSON.stringify(value) : String(value)]))
  assert.equal(hydrate(saved).strategyStageFeed, "continuous")
  assert.deepEqual(hydrate(saved).autoPfByTp, autoPfByTp)
  assert.deepEqual(validateConfiguration({ ...DEFAULTS, autoPfByTp }).autoPfByTp, autoPfByTp)
  for (const bad of [{ strategyStageFeed: "x" }, { autoPfByTp: { Nope: { adjustment: 1 } } }, { autoPfByTp: { Short: { slope: 1 } } }, { autoPfByTp: { "Short:0": { adjustment: 1 } } },
    { autoPfByTp: { Short: {} } }, { autoPfByTp: { Short: { minSamples: 50 } } }]) assert.throws(() => validateConfiguration({ ...DEFAULTS, ...bad }), JSON.stringify(bad))
})
