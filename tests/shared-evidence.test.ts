import assert from "node:assert/strict"
import { test } from "node:test"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine } from "../core/engine"
import { flatEngineSettings, validateConfiguration } from "../core/settings-schema"
import type { Candle, ClosedTrade, EngineSettings, GateProof } from "../core/types"

const symbols = ["BTC-USDT", "ETH-USDT", "SOL-USDT", "XRP-USDT"]
const market = (seed: number, count: number): Candle[] => {
  let price = 100
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
  return Array.from({ length: count }, (_, i) => {
    price *= 1 + (Math.sin((i + seed % 7) / 60) > -.2 ? .0014 : 0) + (random() - .5) * .008
    return { timestamp: 1790000040000 + i * 60_000, open: price, high: price, low: price, close: price, volume: 1 }
  })
}
const tapes = symbols.map((_, i) => market(11 + i * 97, 1600))
const direct = { selected: [{ long: 0, short: 0, last: 0 }] }
const settings = (scope: EngineSettings["stageWindowScope"], base: object = direct): Partial<EngineSettings> => {
  const off = DEFAULT_ENGINE_SETTINGS.coordinations
  return {
    symbols, stageGateMode: "exec-branches", stageMinSamples: 12, execEndCounts: [5], baseNotional: 100, volumeFactor: 1, stageWindowScope: scope,
    coordinations: { axis: { ...off.axis, enabled: false }, block: { ...off.block, enabled: false }, dca: { ...off.dca, enabled: false }, relate: { ...off.relate!, enabled: false } },
    catalog: { strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10], strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"],
      strategyExecWindows: { base, main: direct, real: direct, exec: direct } },
  }
}
interface Close { key: string; symbol: string; at: number; value: number }
function run(engine: TradingEngine, from = 0, to = tapes[0].length, closes: Close[] = [], trades: ClosedTrade[] = []) {
  const lanes = (engine as unknown as { state: { lanes: Record<string, { config: { id: string } }> } }).state.lanes
  engine.observeStageCloses(trade => {
    trades.push(structuredClone(trade) as ClosedTrade)
    closes.push({ key: [trade.stage, lanes[trade.laneId].config.id, trade.direction].join("|"), symbol: trade.symbol, at: trade.closedAt, value: trade.netReturnPct })
  })
  for (let at = from; at < to; at++) for (let i = 0; i < symbols.length; i++) engine.processCandles(symbols[i], [tapes[i][at]], { allowExecution: true, eventLimit: 0 })
  return engine
}
const proofs = (engine: TradingEngine) => Object.values(engine.exportState().lanes).flatMap(lane => (lane.parentProof ?? []).map(proof => ({ lane, proof })))

test("shared evidence is exactly the newest earlier closes of the same Set on all symbols", () => {
  const closes: Close[] = [], engine = run(new TradingEngine(settings("shared")), 0, tapes[0].length, closes)
  const lanes = engine.exportState().lanes
  let checked = 0
  for (const { proof } of proofs(engine)) {
    const parent = lanes[proof.laneId], key = [proof.stage, parent.configId, parent.direction].join("|")
    const own = closes.filter(row => row.key === key && row.symbol === parent.symbol && row.at < proof.checkedAt)
    assert.equal(Boolean(proof.shared), own.length < 12, "own closes decide as soon as there are twelve")
    if (!proof.shared) continue
    const width = Math.max(12, proof.required)
    const pool = closes.filter(row => row.key === key && row.at < proof.checkedAt).sort((a, b) => b.at - a.at)
    assert.ok(pool.length >= 12)
    // Closes on the same minute have no order between symbols, so compare only windows with a clean edge.
    if (pool.length > width && pool[width].at === pool[width - 1].at) continue
    const rows = pool.slice(0, width), profit = rows.reduce((sum, row) => sum + Math.max(0, row.value), 0), loss = rows.reduce((sum, row) => sum - Math.min(0, row.value), 0)
    assert.ok(Math.abs(proof.profitFactor! - Math.min(999, profit / loss)) < 1e-9, `${proof.profitFactor} ${profit / loss}`)
    checked++
  }
  assert.ok(checked > 3, `${checked}`)
})

test("Sets reach Exec sooner on shared evidence, but no order is funded without its own closes", () => {
  const trades = new Map<string, ClosedTrade[]>()
  const engines = new Map((["context", "shared"] as const).map(scope => {
    const rows: ClosedTrade[] = []
    const engine = run(new TradingEngine(settings(scope)), 0, tapes[0].length, [], rows)
    trades.set(scope, rows)
    return [scope, engine] as const
  }))
  const exec = (scope: string) => trades.get(scope)!.filter(trade => trade.stage === "exec")
  const first = (scope: string) => Math.min(...exec(scope).map(trade => trade.openedAt))
  assert.ok(exec("shared").length > exec("context").length)
  assert.ok(first("shared") < first("context"))
  const usesShared = (proof: GateProof) => Boolean(proof.shared || proof.endGate?.shared)
  let blocked = 0, funded = 0
  for (const trade of trades.get("shared")!.filter(trade => trade.stage === "live")) {
    if (trade.executed) { funded++; assert.ok(!usesShared(trade.executionProof!)) } else blocked++
  }
  assert.ok(blocked > 0)
  assert.ok(funded > 0, "a Set with its own closes is still funded")
  const intents = engines.get("shared")!.exportState().intents.filter(intent => intent.kind === "entry").length
  assert.equal(intents, trades.get("shared")!.filter(trade => trade.executed && trade.stage === "live").length + Object.values(engines.get("shared")!.exportState().lanes).filter(lane => lane.stage === "live" && lane.open?.executed).length)
})

test("measured Base windows open from the shared observation stream and survive a restart", () => {
  const base = { selected: [{ long: 0, short: 0, last: 0 }, { long: 20, short: 0, last: 0 }] }
  const full = run(new TradingEngine(settings("shared", base))), half = run(new TradingEngine(settings("shared", base)), 0, 800)
  const resumed = run(TradingEngine.fromSerialized(half.serializeState()), 800)
  const book = (engine: TradingEngine) => Object.fromEntries(Object.entries(engine.exportState().lanes).map(([id, lane]) => [id, { samples: lane.samples, closed: lane.closedCount, open: lane.open?.openedAt, proof: lane.parentProof }]))
  assert.deepEqual(book(resumed), book(full))
  const context = run(new TradingEngine(settings("context", base)))
  const measured = (engine: TradingEngine) => Object.values(engine.exportState().lanes).filter(lane => lane.stage === "base" && lane.config.branch?.windows?.base?.long === 20)
  const start = (engine: TradingEngine) => Math.min(...measured(engine).map(lane => lane.admittedAt!))
  assert.ok(measured(full).length && start(full) <= start(context))
})

test("the scope is a saved setting", () => {
  assert.equal(validateConfiguration({ stageWindowScope: "shared" }, { partial: true }).stageWindowScope, "shared")
  assert.equal(flatEngineSettings(new TradingEngine(settings("shared")).exportState().settings, { symbolCount: 4, historyCandles: 100 }).stageWindowScope, "shared")
  assert.throws(() => validateConfiguration({ stageWindowScope: "pool" }, { partial: true }))
})
