import assert from "node:assert/strict"
import { test } from "node:test"
import { DEFAULT_ENGINE_SETTINGS, STAGES, TradingEngine } from "../core/engine"
import type { Candle, EngineSettings } from "../core/types"

const symbol = "BTC-USDT"
const bars: Candle[] = Array.from({ length: 220 }, (_, index) => {
  const close = 100 * 1.006 ** index
  return { timestamp: 1790000000000 + index * 60_000, open: close, high: close, low: close, close, volume: 1 }
})
const settings = (execEndWindow: number): Partial<EngineSettings> => ({
  symbols: [symbol], stageGateMode: "exec-branches", execEndWindow, baseNotional: 100, volumeFactor: 1,
  coordinations: {
    axis: { ...DEFAULT_ENGINE_SETTINGS.coordinations.axis, enabled: false },
    block: { ...DEFAULT_ENGINE_SETTINGS.coordinations.block, enabled: false },
    dca: { ...DEFAULT_ENGINE_SETTINGS.coordinations.dca, enabled: false },
  },
  catalog: {
    strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10],
    strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"],
    strategyExecWindows: {
      base: { long: [10, 20], short: [4], last: [1] }, main: { long: ["none", "inherit"], short: [4], last: [1] },
      real: { long: ["none"], short: [4], last: [1] }, exec: { long: ["none", "inherit"], short: [4], last: [1] },
    },
  },
})

for (const end of [0, 3, 20]) test(`every Live position descends from validated sets stage by stage (End gate ${end})`, () => {
  const engine = new TradingEngine(settings(end))
  const intents: string[] = []
  engine.processCandles(symbol, bars.slice(0, 40), { eventLimit: 0, allowExecution: true })
  engine.processCandles(symbol, bars.slice(40), { eventLimit: 0, allowExecution: true })
  for (const intent of engine.pendingIntents()) { if (intent.kind === "entry") intents.push(intent.positionId); assert.equal(intent.source, "exec-qualified"); assert.equal(intent.symbol, symbol); assert.ok(intent.requestedQuantity > 0) }
  const lanes = engine.exportState().lanes
  const byId = new Map(Object.values(lanes).map(lane => [lane.id, lane]))
  const live = Object.values(lanes).filter(lane => lane.stage === "live")
  for (const lane of live) {
    const chain = lane.parentProof!
    assert.equal(chain.length, STAGES.indexOf("live"), "one proof per earlier stage")
    chain.forEach((proof, index) => {
      const ancestor = byId.get(proof.laneId)
      assert.ok(ancestor, `ancestor lane ${proof.laneId} exists`)
      assert.equal(ancestor.stage, STAGES[index], "ancestors follow the stage order")
      assert.equal(ancestor.symbol, lane.symbol)
      assert.equal(ancestor.direction, lane.direction)
      assert.equal(ancestor.config.branch!.geometryId, lane.config.branch!.geometryId, "one geometry from Base to Live")
      assert.ok(proof.qualified && proof.profitFactor! >= proof.minPF, `${STAGES[index]} proof qualified at its own floor`)
    })
    if (end > 0) {
      const exec = byId.get(chain.at(-1)!.laneId)!
      assert.ok(exec.closedCount >= end, "the End gate saw its closes")
    }
  }
  assert.equal(new Set(intents).size, intents.length, "one entry order per Live position")
  if (end === 0) assert.ok(live.length > 0 && intents.length > 0, "the tape reaches Live and queues orders")
  const stages = engine.snapshot().stages
  for (const stage of stages) assert.ok(Number.isFinite(stage.closed) && stage.closed >= 0)
})

test("the stage totals only shrink along the chain of admissions", () => {
  const engine = new TradingEngine(settings(0))
  engine.processCandles(symbol, bars, { eventLimit: 0 })
  const rows = engine.snapshot().stages
  const lanesOf = (stage: string) => Object.values(engine.exportState().lanes).filter(lane => lane.stage === stage && !lane.baseObservation).length
  assert.ok(lanesOf("live") <= lanesOf("exec") && lanesOf("exec") > 0)
  assert.deepEqual(rows.map(row => row.stage), ["base", "main", "real", "exec", "live"])
})
