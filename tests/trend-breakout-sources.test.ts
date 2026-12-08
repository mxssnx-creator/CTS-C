import { test } from "node:test"
import assert from "node:assert/strict"
import { generateStrategyCatalog } from "../core/catalog.ts"
import { advancePortedSources, historicalPortedSignals, newSignalState } from "../core/replay.ts"

const id = "trend-breakout-v1/trend/10/5+15+30/efficiency-strict"

test("multi-frame tactic has one minute input route and its own catalog identity", () => {
  const ordinary = "trend-breakout-v1/trend/10/5+15+30/plain"
  const configs = generateStrategyCatalog("bingx-x01", {
    strategyIndicationTypes: ["Tactic"], strategyIndicationSources: [id, ordinary],
    strategyEnabledRanges: ["Short"], strategyExitModes: ["fixed"],
    strategyTpSteps: [12], strategySlRatios: [1], strategySignalTimeframes: [1, 5, 15, 30],
  })
  assert.equal(configs.length, 2)
  assert.equal(new Set(configs.map(config => config.id)).size, 2)
  assert.ok(configs.every(config => config.signalTimeframeMinutes === 1))
})

test("historical, streaming, and serialized strategy state agree", () => {
  const bars = Array.from({ length: 420 }, (_, i) => ({
    timestamp: (i + 1) * 60_000, open: i + 99, close: i + 100, high: i + 102, low: i + 98, volume: 100,
  }))
  const batch = historicalPortedSignals(newSignalState(), bars, 1, [id], "BTC-USDT")
  let state = newSignalState(), signals = 0
  for (const [i, bar] of bars.entries()) {
    if (i === 360) state = JSON.parse(JSON.stringify(state))
    const direction = advancePortedSources(state, bar, 1, [id]).get(id)
    assert.equal(direction, batch.get(bar.timestamp)?.get(id))
    if (direction === "long") signals++
    if (bar.timestamp < 360 * 60_000 || bar.timestamp % 300_000) assert.equal(direction, undefined)
  }
  assert.ok(signals > 0)
})
