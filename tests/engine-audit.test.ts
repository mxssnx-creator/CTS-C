import { StateStore } from "../core/store"
import assert from "node:assert/strict"
import test from "node:test"
import { ConfigStageWindows } from "../core/config-stage-windows"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine, validateEngineSettings } from "../core/engine"
import { EXEC_PROFILES } from "../core/exec-profile"
import { DEFAULTS, validateConfiguration } from "../core/settings-schema"
import { ParentBranches } from "../core/stage-branches"
import type { Candle, EngineEvent, LaneState, StrategyConfig } from "../core/types"

const symbols = ["AUDITA-USDT", "AUDITB-USDT", "AUDITC-USDT", "AUDITD-USDT"]
const settings = { symbols, stageGateMode: "exec-branches" as const, catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog,
  strategyTrendDcaEnabled: true, strategySarDcaEnabled: true, strategyEnabledRanges: ["Minimal"], strategyIndicationTypes: ["MA_Cross"],
  strategyTpSteps: [6], strategySlRatios: [1], strategyExitModes: ["fixed"] } }
const series = (sign: number): Candle[] => {
  let close = 100
  return Array.from({ length: 260 }, (_, i) => {
    close *= 1 + sign * (i % 7 === 5 ? -.0035 : .010)
    return { timestamp: 1790000040000 + i * 60_000, open: close, high: close, low: close, close, volume: 100 }
  })
}
const feeds = symbols.map((_, i) => series(i % 2 ? -1 : 1))
/** Replays every symbol in time order; `at` runs once between two candles and may replace the engine. */
function replay(at?: (engine: TradingEngine) => TradingEngine) {
  let engine = new TradingEngine(settings)
  const events: EngineEvent[] = []
  for (let bar = 0; bar < 260; bar += 10) {
    if (bar === 200 && at) engine = at(engine)
    symbols.forEach((symbol, i) => events.push(...engine.processCandles(symbol, feeds[i].slice(bar, bar + 10))))
  }
  return { engine, trail: events.map(e => [e.type, e.laneId, e.timestamp, "trade" in e ? e.trade?.netReturnPct : undefined]) }
}
const uninterrupted = replay()

test("every Base window of every Exec profile survives a restore", () => {
  const plan = new ParentBranches({}, true)
  for (const profile of EXEC_PROFILES) {
    const geometry = { id: `geometry-${profile.id}`, execProfile: profile.id } as StrategyConfig
    const windows = plan.baseWindows(geometry)
    assert.ok(windows.length > 0)
    for (const window of windows) {
      const config = plan.baseConfig(geometry, window, true)
      assert.equal(plan.restore(config, geometry, () => true), config, `${profile.id} ${window.suffix}`)
    }
  }
})

test("a restart keeps every current Set and continues exactly like an uninterrupted run", () => {
  let before = 0, after = 0
  const restarted = replay(engine => {
    const current = (e: TradingEngine) => e.snapshot({ laneLimit: 0, positionLimit: 0 }).stages.reduce((n, s) => n + s.currentLanes, 0)
    before = current(engine)
    const next = TradingEngine.fromSerialized(engine.serializeState())
    after = current(next)
    return next
  })
  assert.ok(before > 100, `only ${before} current Sets`)
  assert.equal(after, before)
  assert.deepEqual(restarted.trail, uninterrupted.trail)
})

test("following the wallet balance changes ticket sizes only", () => {
  const resized = replay(engine => { engine.updateSettings({ baseNotional: 250 }); return engine })
  assert.equal(resized.engine.settings.baseNotional, 250)
  assert.deepEqual(resized.trail.map(row => row.slice(0, 3)), uninterrupted.trail.map(row => row.slice(0, 3)))
  const opened = (engine: TradingEngine) => Object.values(engine.exportState().lanes)
    .filter(lane => lane.open && lane.open.openedAt >= feeds[0][200].timestamp && lane.open.addedSteps === 0)
    .map(lane => [lane.id, lane.open!.notional] as const)
  const base = new Map(opened(uninterrupted.engine)), sized = opened(resized.engine)
  assert.ok(sized.length > 0)
  for (const [id, notional] of sized) assert.ok(Math.abs(notional / base.get(id)! - 2.5) < 1e-9, id)
})

test("closed Live positions leave the active index, funded or not", () => {
  const live = Object.values(uninterrupted.engine.exportState().lanes).filter(lane => lane.stage === "live")
  assert.ok(live.reduce((n, lane) => n + lane.closedCount, 0) > live.reduce((n, lane) => n + (lane.executed?.closed ?? 0), 0), "needs unfunded closes")
  assert.deepEqual([...uninterrupted.engine.activeLivePositionIds()].sort(),
    live.filter(lane => lane.open && !lane.calculationOnly).map(lane => lane.open!.id).sort())
})

test("a legacy growth percentage always loads as a valid slider factor", () => {
  for (const [percent, factor] of [[5, 1], [12, 1], [13, 1.5], [20, 2], [25, 2.5], [150, 10]]) {
    const catalog: Record<string, unknown> = { ...DEFAULT_ENGINE_SETTINGS.catalog, stageMinPfGrowthPct: percent }
    delete catalog.stageMinPfGrowthFactor
    assert.equal(validateEngineSettings({ catalog }).catalog.stageMinPfGrowthFactor, factor)
    const saved: Record<string, unknown> = { ...DEFAULTS, stageMinPfGrowthPct: percent }
    delete saved.stageMinPfGrowthFactor
    assert.equal(validateConfiguration(saved).stageMinPfGrowthFactor, factor)
  }
})

test("pooled evidence equals a full sort of every lane's closes", () => {
  let seed = 7
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647
  for (let round = 0; round < 60; round++) {
    const book = new ConfigStageWindows(), lanes = Array.from({ length: 1 + Math.floor(random() * 9) }, (_, i) => {
      const sampleTimes = [...new Set(Array.from({ length: Math.floor(random() * 25) }, () => 1 + Math.floor(random() * 40)))].sort((a, b) => b - a)
      return { id: `lane-${(i * 7) % 10}`, config: {}, sampleTimes, samples: sampleTimes.map(() => random() - .5), closedCount: sampleTimes.length + i } as unknown as LaneState
    })
    for (const lane of lanes) book.add(lane, "group")
    for (const before of [Infinity, 41, 25, 10, 1]) for (const limit of [1, 7, 500]) {
      const rows = lanes.flatMap(lane => lane.samples.map((value, i) => ({ value, at: lane.sampleTimes![i], id: lane.id })))
      const kept = rows.filter(row => row.at < before).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1))
      const evidence = book.evidence(lanes[0], before, limit)!
      assert.deepEqual(evidence.samples, kept.slice(0, limit).map(row => row.value))
      assert.equal(evidence.closedCount, lanes.reduce((n, lane) => n + lane.closedCount, 0) - (rows.length - kept.length))
    }
  }
})

test("the status report built in slices equals the synchronous one and lets other work run", async () => {
  const { engine } = replay(), view = { laneLimit: 500, positionLimit: 1000, includeCoordinationStats: true } as const
  const cold = engine as unknown as { stageSnapshot?: object }
  const expected = engine.snapshot(view)
  cold.stageSnapshot = undefined
  let turns = 0, running = true
  const beat = () => { turns++; if (running) setImmediate(beat) }
  setImmediate(beat)
  const actual = await engine.snapshotInSlices(view, 0)
  running = false
  assert.deepEqual(actual, expected)
  assert.ok(turns >= 3, `only ${turns} turns for other work`)
  assert.ok(cold.stageSnapshot, "an undisturbed report is kept for the next request")
})

test("a status report disturbed between two slices is not kept, and new settings start it again", async () => {
  const { engine } = replay(), view = { laneLimit: 500, positionLimit: 1000, includeCoordinationStats: true } as const
  const cold = engine as unknown as { stageSnapshot?: object }
  cold.stageSnapshot = undefined
  const disturbed = engine.snapshotInSlices(view, 0)
  engine.processCandles(symbols[0], [{ timestamp: 1790000040000 + 260 * 60_000, open: 1, high: 1, low: 1, close: 1, volume: 100 }])
  await disturbed
  assert.equal(cold.stageSnapshot, undefined)
  const outdated = engine.snapshotInSlices(view, 0)
  engine.updateSettings({ symbols: symbols.slice(0, 2) })
  assert.deepEqual(await outdated, engine.snapshot(view))
})

test("a checkpoint stores short Sets plain and long ones compressed, and restores both", t => {
  const { engine } = replay(), store = new StateStore(":memory:"); t.after(() => store.close())
  store.migrateLaneCheckpoint(engine.checkpointPayload(), engine.checkpointLanes(true), [], engine.settings, () => {})
  const kinds = store.database.prepare("SELECT typeof(data) kind, MAX(length(data)) longest FROM engine_lanes GROUP BY kind ORDER BY kind").all() as { kind: string; longest: number }[]
  assert.deepEqual(kinds.map(row => row.kind), ["blob", "text"])
  assert.ok(kinds[1].longest <= 512)
  assert.deepEqual(JSON.parse(TradingEngine.fromOwnedCheckpoint(store.loadEngineState()!).serializeState()).lanes, JSON.parse(engine.serializeState()).lanes)
})
