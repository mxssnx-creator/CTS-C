import assert from "node:assert/strict"
import { test } from "node:test"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine, validateEngineSettings } from "../core/engine"
import { applyFlatSettings } from "../core/flat-settings"
import { checkRelateStarts, DEFAULT_RELATE, losingRun } from "../core/relate"
import { DEFAULTS, flatEngineSettings, hydrate, validateConfiguration } from "../core/settings-schema"
import { FAMILY_TACTIC_SOURCES, RELATE_SOURCES } from "../shared/cts-indications/family-catalog"
import type { Candle, ClosedTrade, EngineSettings } from "../core/types"

const symbol = "BTC-USDT"
const market = (count: number): Candle[] => {
  let seed = 11, price = 100
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
  return Array.from({ length: count }, (_, i) => {
    price *= 1 + (Math.sin(i / 60) > -.2 ? .0016 : 0) + (random() - .5) * .008
    return { timestamp: 1790000040000 + i * 60_000, open: price, high: price, low: price, close: price, volume: 1 }
  })
}
const bars = market(3000)
const direct = { selected: [{ long: 0, short: 0, last: 0 }] }
const settings = (startAfterLosses?: number[], feed = "qualified"): Partial<EngineSettings> => {
  const off = DEFAULT_ENGINE_SETTINGS.coordinations
  return {
    symbols: [symbol], stageGateMode: "exec-branches", stageMinSamples: 5, execEndCounts: [5], baseNotional: 100, volumeFactor: 1,
    coordinations: {
      axis: { ...off.axis, enabled: false }, block: { ...off.block, enabled: false }, dca: { ...off.dca, enabled: false },
      relate: { ...DEFAULT_RELATE, enabled: true, ...(startAfterLosses && { startAfterLosses }) },
    },
    catalog: {
      strategyStageFeed: feed, strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10],
      strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"],
      strategyExecWindows: { base: direct, main: direct, real: direct, exec: direct },
    },
  }
}
const run = (engine: TradingEngine, candles = bars, closed?: ClosedTrade[]) => {
  if (closed) engine.observeStageCloses(trade => closed.push(structuredClone(trade) as ClosedTrade))
  for (let at = 0; at < candles.length; at += 50) engine.processCandles(symbol, candles.slice(at, at + 50), { allowExecution: true, eventLimit: 0 })
  return engine
}
const book = (engine: TradingEngine) => JSON.stringify(Object.entries(engine.exportState().lanes).sort(([a], [b]) => a < b ? -1 : 1))

test("the losing run counts only the newest consecutive losses", () => {
  assert.equal(losingRun([], 5), 0)
  assert.equal(losingRun([-1, -1, 2, -1], 5), 2)
  assert.equal(losingRun([0, -1], 5), 0, "break-even ends a series")
  assert.equal(losingRun([NaN, -1], 5), 0)
  assert.equal(losingRun([-1, -1, -1], 2), 2)
  assert.deepEqual(checkRelateStarts([5, 0, 1]), [0, 1, 5])
  for (const bad of [[], [6], [-1], [1, 1], [1.5], "1", [null]]) assert.throws(() => checkRelateStarts(bad), /Relate start/)
})

for (const feed of ["qualified", "continuous"]) test(`${feed}: each Relate start count is its own Set and trades exactly its parent's entries after that many losses`, () => {
  const starts = [0, 1, 2, 3, 4, 5], closed: ClosedTrade[] = []
  const lanes = run(new TradingEngine(settings(starts, feed)), bars, closed).exportState().lanes
  const byLane = new Map<string, ClosedTrade[]>()
  for (const trade of closed) byLane.set(trade.laneId, [...byLane.get(trade.laneId) ?? [], trade])
  const seen = new Map<number, number>(), stages = new Set<string>()
  for (const lane of Object.values(lanes)) {
    const start = lane.config.branch?.relateStart
    if (lane.coordination !== "relate" || lane.stage === "base" || lane.stage === "live") continue
    const follows = start && start.stage !== lane.stage || lane.config.branch!.ancestors.some((step, i) => i > 0 && step.coordination === "relate")
    const parent = byLane.get(lane.parentProof!.at(-1)!.laneId) ?? []
    const trades = byLane.get(lane.id) ?? [], needed = follows ? 0 : start?.losses ?? 0
    // Every close the parent settled before the entry, newest first, including those this Set skipped.
    const before = (at: number) => parent.filter(trade => trade.closedAt < at).sort((a, b) => b.closedAt - a.closedAt).map(trade => trade.netReturnPct)
    for (const trade of trades) assert.ok(losingRun(before(trade.openedAt), 5) >= needed, `${lane.id} opened before ${needed} losses`)
    if (needed) {
      seen.set(needed, (seen.get(needed) ?? 0) + trades.length); stages.add(lane.stage)
      const mine = new Set(trades.map(trade => trade.openedAt)), first = Math.min(lane.open?.openedAt ?? Infinity, ...mine)
      const promoted = parent.filter(trade => trade.openedAt >= first && (feed === "continuous" || trade.progressionProof) && losingRun(before(trade.openedAt), 5) >= needed)
      for (const trade of promoted) assert.ok(mine.has(trade.openedAt) || lane.open?.openedAt === trade.openedAt, "no eligible entry after the losses is dropped")
    }
  }
  for (const n of [1, 2, 3]) assert.ok((seen.get(n) ?? 0) > 0, `start ${n} trades`)
  assert.ok(stages.has("main") && stages.has("real"))
})

test("start counts are independent: a sibling count never changes another Set, and [0] is the previous Relate", () => {
  assert.equal(book(run(new TradingEngine(settings([0])))), book(run(new TradingEngine(settings()))).replaceAll('"startAfterLosses":[0],', ""))
  const alone = run(new TradingEngine(settings([2]))).exportState().lanes, together = run(new TradingEngine(settings([0, 1, 2, 3]))).exportState().lanes
  const waiting = Object.values(alone).filter(lane => lane.config.branch?.relateStart)
  assert.ok(waiting.length)
  for (const lane of waiting) assert.deepEqual(together[lane.id], { ...lane, ...(lane.open && { open: { ...lane.open, activationOrder: together[lane.id].open?.activationOrder } }) })
})

test("a restart resumes every waiting Set, and a removed count takes no new entries", () => {
  const input = settings([1, 2, 3]), half = 1400
  const whole = run(new TradingEngine(input))
  const restored = run(TradingEngine.fromSerialized(run(new TradingEngine(input), bars.slice(0, half)).serializeState()), bars.slice(half))
  assert.deepEqual(JSON.parse(book(restored)), JSON.parse(book(whole)))
  const fewer = TradingEngine.fromSerialized(run(new TradingEngine(input), bars.slice(0, half)).serializeState())
  const old = Object.values(fewer.exportState().lanes).filter(lane => lane.config.branch?.relateStart?.losses === 1)
  assert.ok(old.length)
  fewer.updateSettings({ coordinations: { ...fewer.settings.coordinations, relate: { ...fewer.settings.coordinations.relate!, startAfterLosses: [2, 3] } } })
  run(fewer, bars.slice(half))
  const after = fewer.exportState().lanes
  for (const lane of old) assert.ok(after[lane.id].closedCount <= lane.closedCount + (lane.open ? 1 : 0))
})

test("settings keep the start counts, and every Relate, Break and range-family source can be saved", () => {
  const control = { symbolCount: 1, historyCandles: 100 }
  const applied = applyFlatSettings(validateEngineSettings({ symbols: [symbol] }), { relateStartAfterLosses: [3, 1] }, control).settings
  assert.deepEqual(applied.coordinations.relate!.startAfterLosses, [1, 3])
  assert.deepEqual(flatEngineSettings(applied, control).relateStartAfterLosses, [1, 3])
  assert.deepEqual(hydrate({ relateStartAfterLosses: "[2,4]" }).relateStartAfterLosses, [2, 4])
  assert.deepEqual(DEFAULTS.relateStartAfterLosses, [0])
  assert.throws(() => validateConfiguration({ relateStartAfterLosses: [7] }, { partial: true }))
  for (const { id } of [...RELATE_SOURCES, ...FAMILY_TACTIC_SOURCES]) {
    assert.deepEqual(validateConfiguration({ strategyIndicationSources: [id] }, { partial: true }).strategyIndicationSources, [id])
  }
})

test("a lifetime edge limit stops promotion of a losing Set without stopping its trades", () => {
  const lanes = (edge: Partial<EngineSettings>) => Object.values(run(new TradingEngine({ ...settings(), ...edge })).exportState().lanes)
  const free = lanes({}), limited = lanes({ edgeMinSamples: 12, edgeMinPF: 10 }), off = lanes({ edgeMinSamples: 0, edgeMinPF: 10 })
  const exec = (rows: typeof free) => rows.filter(lane => lane.stage === "exec" || lane.stage === "live").reduce((sum, lane) => sum + lane.admissionCount, 0)
  const base = (rows: typeof free) => rows.filter(lane => lane.stage === "base").reduce((sum, lane) => sum + lane.closedCount, 0)
  assert.deepEqual(off, free)
  assert.ok(exec(free) > 0)
  assert.ok(exec(limited) < exec(free))
  assert.equal(base(limited), base(free))
  assert.throws(() => new TradingEngine({ ...settings(), edgeMinSamples: -1 }), /lifetime edge/)
})
