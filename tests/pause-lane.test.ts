import assert from "node:assert/strict"
import { test } from "node:test"
import { TradingEngine, DEFAULT_ENGINE_SETTINGS } from "../core/engine"
import { checkExecWindows } from "../core/last-n-grid"
import type { Candle } from "../core/types"

test("Pause skips the next 1–5 eligible opens on that lane and does not rearm inside the same streak", () => {
  const selected = [1, 2, 3, 4, 5].map(pause => ({ long: 10, short: 0, last: 1, shortPolarity: "positive" as const, minimalPolarity: "positive" as const, pause }))
  const child = { long: ["none"], short: [4], last: [1], lastOutcomes: ["positive"] }
  const windows = checkExecWindows({ base: { selected }, main: child, real: child, exec: child })
  const engine = new TradingEngine({
    ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"], stageGateMode: "exec-branches", execEndWindow: 0,
    coordinations: {
      axis: { ...DEFAULT_ENGINE_SETTINGS.coordinations.axis, enabled: false },
      block: { ...DEFAULT_ENGINE_SETTINGS.coordinations.block, enabled: false },
      dca: { ...DEFAULT_ENGINE_SETTINGS.coordinations.dca, enabled: false },
      relate: { ...DEFAULT_ENGINE_SETTINGS.coordinations.relate, enabled: false },
    },
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10], strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"], strategyExecWindows: windows },
  })
  const opens = new Map<number, number>()
  for (let i = 0; i < 80; i++) {
    const close = 100 * 1.004 ** i
    const bar: Candle = { timestamp: 1_790_000_000_000 + i * 60_000, open: close, high: close, low: close, close, volume: 1 }
    engine.processCandles("BTC-USDT", [bar], { eventLimit: 0 })
    if (engine.hasOpenPositions()) engine.processTick("BTC-USDT", close * 1.02, bar.timestamp + 1_000)
  }
  for (const lane of Object.values(engine.exportState().lanes)) {
    const pause = lane.config.branch?.windows?.base?.pause
    if (!pause || lane.baseObservation) continue
    opens.set(pause, (opens.get(pause) ?? 0) + lane.closedCount)
  }
  for (const pause of [1, 2, 3, 4, 5]) {
    const count = opens.get(pause) ?? 0
    assert.ok(count >= 2, `pause ${pause} opened ${count}`)
    const slower = opens.get(pause + 1)
    if (slower !== undefined) assert.ok(count >= slower, `pause ${pause} (${count}) should open at least as often as pause ${pause + 1} (${slower})`)
  }
  assert.ok((opens.get(1) ?? 0) > (opens.get(5) ?? 0))
  const pauses = engine.snapshot({ laneLimit: 0, positionLimit: 0, includeLastNPolicies: true, sharedReadOnly: true }).lastNPolicies!
    .filter(row => row.stage === "base" && row.pause).map(row => row.pause).sort((a, b) => a! - b!)
  assert.deepEqual(pauses, [1, 2, 3, 4, 5])
})
