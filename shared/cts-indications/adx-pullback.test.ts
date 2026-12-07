import assert from "node:assert/strict"
import { test } from "node:test"
import { MICRO_ADX_PULLBACK } from "./adx-pullback"
import { portedStates, StreamMath, type PortedBar } from "./index"

test("the imported ADX pullback triggers on the reclaim close in either direction", () => {
  const { id } = MICRO_ADX_PULLBACK
  for (const sign of [1, -1]) {
    const bars: PortedBar[] = Array.from({ length: 92 }, (_, i) => {
      const close = 100 + sign * (i === 90 ? 84 : i) * .3
      return { timestamp: 1_794_000_000_000 + i * 60_000, open: close, close, high: close + .08, low: close - .08, volume: 10 }
    })
    const full = portedStates("BTC-USDT", 1, bars, [id]).states[id]
    assert.deepEqual(full, Int8Array.from(bars, (_, i) => i === 91 ? sign : 0))
    const stream = new StreamMath()
    for (let n = 1; n <= bars.length; n++) {
      assert.deepEqual(portedStates("BTC-USDT", 1, bars.slice(0, n), [id], [], stream).states[id], full.slice(0, n))
    }
    assert.equal(portedStates("BTC-USDT", 5, bars, [id]).available[id], false)
  }
})
