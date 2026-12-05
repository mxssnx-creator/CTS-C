import assert from "node:assert/strict"
import { test } from "node:test"
import { parseDump, summarize, windows, type Trade } from "../scripts/pooled-window-check"

const trade = (symbol: string, opened: number, closed: number, ret: number, direction = "long"): Trade => ({ geometry: "g", symbol, direction, opened, closed, ret })

test("a window only holds closes that settled strictly before the trade opened", () => {
  const trades = [trade("A", 0, 10, 2), trade("A", 5, 20, -1), trade("A", 12, 30, 3), trade("A", 22, 40, -1), trade("A", 35, 50, 1), trade("A", 40, 60, -2)]
  const w = windows(trades, "config", 2)
  assert.deepEqual(w.slice(0, 3), [undefined, undefined, undefined], "fewer than two settled closes")
  assert.deepEqual(w[3], { profitFactor: 2, mean: 0.5 }, "closes of 10 and 20 only")
  assert.deepEqual(w[4], { profitFactor: 3, mean: 1 }, "closes of 20 and 30")
  assert.deepEqual(w[5], { profitFactor: 3, mean: 1 }, "the close at exactly 40 is not yet known to a trade opening at 40")
})

test("lane, side and config views group differently", () => {
  const trades = [
    trade("A", 0, 10, 1), trade("B", 0, 11, -1), trade("A", 1, 12, 1, "short"),
    trade("A", 20, 30, 5), trade("B", 20, 31, 5), trade("A", 21, 32, 5, "short"),
  ]
  assert.equal(windows(trades, "lane", 1)[3]!.mean, 1, "same symbol and side")
  assert.equal(windows(trades, "lane", 1)[4]!.mean, -1)
  assert.equal(windows(trades, "side", 1)[3]!.mean, -1, "all symbols of the side: the latest settled close is B's")
  assert.equal(windows(trades, "config", 1)[3]!.mean, 1, "both sides: the latest settled close is the short")
})

test("summaries and the dump format", () => {
  const trades = parseDump("g\tA\tlong\tnormal\t0\t10\t2.00000\ttake_profit\ng\tA\tlong\tnormal\t5\t20\t-1.00000\tstop_loss\n")
  assert.equal(trades.length, 2)
  assert.deepEqual(trades[0], { geometry: "g", symbol: "A", direction: "long", opened: 0, closed: 10, ret: 2 })
  const all = summarize(trades, () => true)
  assert.equal(all.n, 2)
  assert.equal(all.profitFactor, 2)
  assert.equal(all.meanReturnPct, 0.5)
  assert.equal(summarize(trades, i => i === 1).profitFactor, 0)
})
