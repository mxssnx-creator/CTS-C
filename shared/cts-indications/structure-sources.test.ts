import assert from "node:assert/strict"
import { test } from "node:test"
import { portedStates, StreamMath, type PortedBar } from "./index"
import { STRUCTURE_SOURCES } from "./structure-sources"

test("structure sources keep independent identities and use closed prefixes at each supported timeframe", () => {
  const ids = STRUCTURE_SOURCES.map(source => source.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const timeframe of [1, 5, 15]) {
    const bars: PortedBar[] = Array.from({ length: 180 }, (_, i) => {
      const open = 100 + 2 * Math.sin(i / 11) + i * .022
      const close = open + Math.sin(i * 3.2) * .3
      return { timestamp: (30_000_000 + i) * timeframe * 60_000, open, close,
        high: Math.max(open, close) + .1, low: Math.min(open, close) - .1, volume: 100 }
    })
    const full = portedStates("BTC-USDT", timeframe, bars, ids).states
    const stream = new StreamMath()
    for (let n = 36; n <= bars.length; n += 3) {
      const prefix = portedStates("BTC-USDT", timeframe, bars.slice(0, n), ids, [], stream).states
      for (const id of ids) assert.deepEqual(prefix[id], full[id].slice(0, n), id)
    }
    const mirrored = portedStates("BTC-USDT", timeframe, bars.map(bar => ({
      ...bar, open: 210 - bar.open, close: 210 - bar.close, low: 210 - bar.high, high: 210 - bar.low,
    })), ids).states
    for (const id of ids.filter(id => !id.startsWith("forecast-"))) {
      assert.deepEqual(mirrored[id], Int8Array.from(full[id], direction => -direction), id)
    }
    const gapped = bars.map((bar, i) => i >= 145 ? { ...bar, timestamp: bar.timestamp + timeframe * 60_000 } : bar)
    const gap = portedStates("BTC-USDT", timeframe, gapped, ids).states
    for (const id of ids) assert.ok(gap[id].slice(145).every(direction => direction === 0), id)
    for (const id of ids) assert.equal(portedStates("BTC-USDT", 30, bars, [id]).available[id], false)
  }
})
