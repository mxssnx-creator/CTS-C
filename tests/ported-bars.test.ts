import assert from "node:assert/strict"
import { test } from "node:test"
import { portedBars, type PortedBar } from "../shared/cts-indications/index"

const bar = (i: number, over: Partial<PortedBar> = {}): PortedBar => ({ timestamp: 1_700_000_000_000 + i * 60_000, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 10, ...over })

test("closed bars become columns of the same length in order, and any invalid bar is refused", () => {
  const rows = Array.from({ length: 5 }, (_, i) => bar(i))
  const bars = portedBars("BTC-USDT", 1, rows)
  assert.equal(bars.n, 5)
  assert.deepEqual([...bars.c], rows.map(r => r.close))
  assert.deepEqual([...bars.t], rows.map(r => r.timestamp))
  assert.deepEqual([...bars.v], rows.map(r => r.volume))
  assert.equal(portedBars("BTC-USDT", 1, []).n, 0)
  const refused = (rows: PortedBar[]) => assert.throws(() => portedBars("BTC-USDT", 1, rows), /Invalid closed-bar/)
  refused([bar(0), bar(1, { close: NaN })])
  refused([bar(0), bar(0)])
  refused([bar(1), bar(0)])
  refused([bar(0, { low: 0 })])
  refused([bar(0, { high: 100 })])
  refused([bar(0, { low: 101 })])
  refused([bar(0, { volume: -1 })])
  refused([bar(0, { timestamp: Infinity })])
  assert.throws(() => portedBars("BTC-USDT", 7, rows), /timeframe/)
})
