import assert from "node:assert/strict"
import { test } from "node:test"
import { generateStrategyCatalog } from "../core/catalog"
import { FLOW_IDS, FLOW_SOURCES, flowUsesBtc } from "../shared/cts-indications/flow-sources"
import { portedStates } from "../shared/cts-indications/index"
import { StreamMath } from "../shared/cts-indications/origin/indications/stream-math"
import { supportsTacticTimeframe } from "../shared/cts-indications/research-sources"

const minute = 60_000
function tape(count: number, frame: number, seed: number, lead?: number[]) {
  const start = 1_780_272_000_000
  let price = 100, trend = 0
  const random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32)
  return Array.from({ length: count }, (_, i) => {
    if (i % 90 === 0) trend = (random() - .5) * .004
    const open = price
    // A follower repeats part of the leader's previous move, so correlated-market sources have something to find.
    price *= 1 + trend + (random() - .5) * .006 + (lead && i ? lead[i - 1] * .6 : 0)
    const wide = random() < .05 ? .01 : .002
    return { timestamp: start + i * frame * minute, open, high: Math.max(open, price) * (1 + random() * wide), low: Math.min(open, price) * (1 - random() * wide), close: price, volume: 100 * (random() < .1 ? 4 : .5 + random()) }
  })
}
const moves = (bars: ReturnType<typeof tape>) => bars.map(bar => bar.close / bar.open - 1)
const ids = [...FLOW_IDS]

for (const frame of [1, 5, 15, 30]) test(`flow sources on ${frame}-minute bars read the past only, stream exactly and stop at a gap`, () => {
  const n = frame === 1 ? 4200 : 1700
  const btc = tape(n, frame, 11), bars = tape(n, frame, 7, moves(btc)), peers = [{ symbol: "BTC-USDT", bars: btc }]
  const full = portedStates("SOL-USDT", frame, bars, ids, peers)
  let active = 0
  for (const id of ids) {
    const runs = supportsTacticTimeframe(id, frame)
    assert.equal(full.available[id], runs, id)
    const count = full.states[id].reduce((sum, value) => sum + Math.abs(value), 0)
    if (!runs) assert.equal(count, 0, id)
    else if (count) active++
  }
  assert.ok(active > (frame === 30 ? 15 : 25), `${active} sources fired`)
  const cut = n - 137, short = portedStates("SOL-USDT", frame, bars.slice(0, cut), ids, [{ symbol: "BTC-USDT", bars: btc.slice(0, cut) }])
  for (const id of ids) assert.deepEqual(short.states[id], full.states[id].slice(0, cut), id)

  const math = new StreamMath(), own = ids.filter(id => !flowUsesBtc(id))
  portedStates("SOL-USDT", frame, bars.slice(0, cut), own, [], math)
  const streamed = portedStates("SOL-USDT", frame, bars, own, [], math)
  for (const id of own) assert.deepEqual(streamed.states[id], full.states[id], id)

  // The same tape with a missing bar gives no signal until its lookback is complete again.
  const gap = n - 40, broken = portedStates("SOL-USDT", frame, bars.filter((_, i) => i !== gap), ids, peers)
  for (const id of ids) assert.ok(broken.states[id].slice(gap).every(value => value === 0), id)
})

test("BTC-led sources need BTC and never trade BTC itself", () => {
  const btc = tape(1500, 5, 11), bars = tape(1500, 5, 7, moves(btc)), led = ids.filter(flowUsesBtc)
  assert.equal(led.length, 10)
  assert.ok(led.every(id => !portedStates("SOL-USDT", 5, bars, led).available[id]))
  assert.ok(led.every(id => !portedStates("BTC-USDT", 5, btc, led).available[id]))
})

test("every flow source is a selectable tactic", () => {
  assert.equal(new Set(ids).size, FLOW_SOURCES.length)
  const catalog = generateStrategyCatalog("flow", { strategyIndicationTypes: ["Tactic"], strategyIndicationSources: ids, strategySignalTimeframes: [1, 5, 15, 30], strategyEnabledRanges: ["Wide"], strategyExitModes: ["fixed"] })
  assert.deepEqual(new Set(catalog.map(config => config.indicationSourceId)), new Set(ids))
})
