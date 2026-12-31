import type { SeriesCache } from "./origin/indications/cache.ts"
import type { Bars } from "./origin/domain/types.ts"
import type { StreamMath } from "./origin/indications/stream-math.ts"

/**
 * Trend and breakout tactics for perpetuals. Hypotheses, not claims: a screen decides which pairs trade.
 * Every decision reads completed bars only, over a bounded and gap-free lookback, so a rebased live history
 * gives the same answer as a full one. `docs/trend-break-research.md` records the ideas and their evidence.
 *
 *   noise     close leaves the average move of the same minute of the last D eight-hour funding sessions
 *   momentum  returns over three horizons, each scaled by its own volatility, agree
 *   coil      three nested ranges contract, then a close leaves them on volume
 *   retest    a channel break returns to its level and closes away from it again
 *   accept    two closes beyond the channel after an efficient approach
 *   ignite    one wide bar on volume, closing at its extreme, along the slower trend
 *   slope     a regression line explains most of the move, and price is on its side of the line
 *   firm      the same line with a tighter fit
 *   channel   a fitted trend touches the far side of its own regression channel and turns back
 *   surge     a fitted trend closes beyond the near side of its regression channel
 *   btc-slope the line of this market and the preceding line of BTC point the same way
 *   dip       a strong regression trend pulls back, then takes out the previous bar
 *   trap      a break against the slower trend fails and closes back inside
 *   btc-break BTC left its own channel on the preceding bar while this correlated market is still inside
 *
 * `-wide` variants need an hourly volatility of eight round trips, because a smaller move cannot pay taker costs.
 */
type Mode = "noise" | "momentum" | "coil" | "retest" | "accept" | "ignite" | "slope" | "firm" | "channel" | "surge" | "dip" | "trap" | "btc-break" | "btc-slope"
type Spec = { id: string; label: string; mode: Mode; n: number; timeframes: readonly number[]; wide: boolean }

const FRAMES = [1, 5, 15, 30] as const
const plans: readonly [Mode, string, readonly number[], readonly number[]][] = [
  ["noise", "Noise-area break · sessions", [3], [1, 5, 15]],
  ["noise", "Noise-area break · sessions", [6], [5, 15]],
  ["momentum", "Volatility-scaled momentum · bars", [6, 12, 24], FRAMES],
  ["coil", "Contraction break · bars", [10, 20], FRAMES],
  ["retest", "Break and retest · channel", [20, 55], FRAMES],
  ["accept", "Accepted break · channel", [20, 55, 100], FRAMES],
  ["ignite", "Wide bar with trend · EMA", [30, 60], FRAMES],
  ["slope", "Regression trend · bars", [40, 60, 80, 120, 160], FRAMES],
  ["firm", "Tight regression trend · bars", [40, 80, 120], FRAMES],
  ["channel", "Regression channel pullback · bars", [40, 80, 120], FRAMES],
  ["surge", "Regression channel break · bars", [40, 80, 120], FRAMES],
  ["dip", "Regression trend pullback · bars", [40, 80], FRAMES],
  ["trap", "Failed counter-trend break · channel", [10, 20], FRAMES],
  ["btc-break", "BTC-led break · channel", [20, 60], [1, 5, 15]],
  ["btc-slope", "Regression trend with BTC · bars", [40, 80, 120], FRAMES],
]
const specs: readonly Spec[] = plans.flatMap(([mode, label, sizes, timeframes]) => sizes.flatMap(n => [false, true].map(wide => ({
  id: `flow-${mode.startsWith("btc-") ? `pair-${mode}` : mode}-${n}${wide ? "-wide" : ""}`,
  label: `Flow · ${label} ${n}${wide ? " · wide markets" : ""}`, mode, n, timeframes, wide,
}))))
const byId = new Map(specs.map(spec => [spec.id, spec]))
export const FLOW_SOURCES = specs.map(({ id, label, timeframes }) => ({ id, label, kind: "tactic" as const, timeframes }))
export const FLOW_IDS: ReadonlySet<string> = new Set(byId.keys())
export const flowUsesBtc = (id: string) => byId.get(id)?.mode.startsWith("btc-") === true

const SESSION = 480
/** Eight round trips at the 0.11 % reference cost, as a share of price. */
const WIDE_HOURLY_MOVE = .0088

/** Side of the BTC channel break on the bar before each target bar; a missing or stale BTC bar is no signal. */
function btcBreaks(target: Bars, btc: Bars, n: number): { side: Int8Array; log: Float64Array } {
  const side = new Int8Array(target.n), log = new Float64Array(target.n).fill(NaN), step = target.tfMin * 60_000
  for (let i = 0, j = 0; i < target.n; i++) {
    const before = target.t[i] - step
    while (j < btc.n && btc.t[j] < before) j++
    if (j >= btc.n || btc.t[j] !== before) continue
    log[i] = Math.log(btc.c[j])
    if (j <= n || btc.t[j] - btc.t[j - n - 1] !== (n + 1) * step) continue
    let high = -Infinity, low = Infinity
    for (let k = j - n; k < j; k++) { high = Math.max(high, btc.h[k]); low = Math.min(low, btc.l[k]) }
    // Only the first close outside: the previous BTC close was still inside the same channel.
    if (btc.c[j] > high && btc.c[j - 1] <= high) side[i] = 1
    else if (btc.c[j] < low && btc.c[j - 1] >= low) side[i] = -1
  }
  return { side, log }
}

/** Direction of the BTC regression line over the `n` bars that end before each target bar, 0 unless it explains half of the move. */
function btcSlopes(target: Bars, btc: Bars, n: number): Int8Array {
  const out = new Int8Array(target.n), step = target.tfMin * 60_000, middle = (n - 1) / 2, spread = n * (n * n - 1) / 12
  for (let i = 0, j = 0; i < target.n; i++) {
    const before = target.t[i] - step
    while (j < btc.n && btc.t[j] < before) j++
    if (j >= btc.n || btc.t[j] !== before || j < n - 1 || btc.t[j] - btc.t[j - n + 1] !== (n - 1) * step) continue
    let mean = 0, xy = 0, yy = 0
    for (let m = 0; m < n; m++) { const y = Math.log(btc.c[j - n + 1 + m] / btc.c[j]); mean += y; xy += (m - middle) * y; yy += y * y }
    const total = yy - mean * mean / n
    if (total > 1e-14 && xy * xy / spread >= .5 * total) out[i] = Math.sign(xy)
  }
  return out
}

export function flowState(id: string, k: SeriesCache, btc?: Bars, stream?: StreamMath): Int8Array {
  const spec = byId.get(id)
  if (!spec) throw new Error(`Unknown flow source ${id}`)
  const { o, h, l, c, v, t, n: count, tfMin, sym } = k.b, { mode, n } = spec, step = tfMin * 60_000
  if (!spec.timeframes.includes(tfMin) || mode.startsWith("btc-") && (!btc || btc.sym === sym)) return new Int8Array(count)
  const session = SESSION / tfMin
  const lookback = Math.max(60, mode === "noise" ? (n + 1) * session : mode === "momentum" ? n * 9 + 1
    : mode === "coil" ? n * 9 : mode === "retest" ? n + 12 : mode === "accept" ? n + 2 : mode === "trap" ? n + 5 : n + 6)
  const atr = k.atr(14)
  const activity = mode === "coil" || mode === "accept" || mode === "ignite" ? k.volSma(20) : undefined
  const slow = mode === "ignite" ? k.ema(n) : mode === "trap" ? k.ema(100) : undefined
  const btcTrend = mode === "btc-slope" ? k.memo(`flow:btc-slope${n}`, () => btcSlopes(k.b, btc!, n)) : undefined
  const lead = mode === "btc-break" ? k.memo(`flow:btc${n}`, () => btcBreaks(k.b, btc!, n)) : undefined

  const channel = (i: number, bars: number) => {
    let high = -Infinity, low = Infinity
    for (let j = i - bars; j < i; j++) { if (h[j] > high) high = h[j]; if (l[j] < low) low = l[j] }
    return { high, low }
  }
  /** Least-squares line of log closes over the `bars` bars ending at `end`, inclusive. */
  const line = (end: number, bars: number) => {
    const middle = (bars - 1) / 2, spread = bars * (bars * bars - 1) / 12
    let mean = 0, xy = 0, yy = 0
    const base = Math.log(c[end])
    for (let j = 0; j < bars; j++) {
      const y = Math.log(c[end - bars + 1 + j]) - base
      mean += y; xy += (j - middle) * y; yy += y * y
    }
    mean /= bars
    const total = yy - bars * mean * mean, slope = xy / spread
    const explained = slope * slope * spread
    return { slope, fit: total > 1e-14 ? explained / total : 0, spread: Math.sqrt(Math.max(0, total - explained) / bars), value: Math.exp(base + mean + slope * middle) }
  }

  const decide = (i: number): number => {
    if (i < lookback || t[i] - t[i - lookback] !== lookback * step) return 0
    const a = atr[i - 1]
    if (!(a > 0)) return 0
    if (spec.wide && a / c[i - 1] * Math.sqrt(60 / tfMin) < WIDE_HOURLY_MOVE) return 0
    if (mode === "noise") {
      const minute = Math.floor(t[i] / 60_000) % SESSION / tfMin
      if (!minute) return 0
      const open = i - minute, move = c[i] / o[open] - 1, before = c[i - 1] / o[open] - 1
      let noise = 0, last = 0, price = 0, volume = 0
      for (let d = 1; d <= n; d++) {
        const start = open - d * session
        noise += Math.abs(c[start + minute] / o[start] - 1); last += Math.abs(c[start + minute - 1] / o[start] - 1)
      }
      noise /= n; last /= n
      const side = move > noise && before <= last ? 1 : move < -noise && before >= -last ? -1 : 0
      if (!side) return 0
      for (let j = open; j <= i; j++) { price += (h[j] + l[j] + c[j]) / 3 * v[j]; volume += v[j] }
      return volume > 0 && (c[i] - price / volume) * side > 0 ? side : 0
    }
    if (mode === "momentum") {
      let side = 0
      for (const width of [n, n * 3, n * 9]) {
        const total = Math.log(c[i] / c[i - width])
        let squares = 0
        for (let j = i - width + 1; j <= i; j++) squares += Math.log(c[j] / c[j - 1]) ** 2
        const score = squares > 0 ? total / Math.sqrt(squares) : 0
        const direction = score >= 1 ? 1 : score <= -1 ? -1 : 0
        if (!direction || side && direction !== side) return 0
        side = direction
      }
      return side
    }
    if (mode === "coil") {
      const inner = channel(i, n), middle = channel(i - n, n * 2), outer = channel(i - 3 * n, n * 4)
      const width = inner.high - inner.low, mid = middle.high - middle.low
      if (width > .6 * mid || mid > .9 * (outer.high - outer.low) || !(activity![i - 1] > 0) || v[i] < 1.5 * activity![i - 1]) return 0
      return c[i] > inner.high ? 1 : c[i] < inner.low ? -1 : 0
    }
    if (mode === "retest") {
      const side = c[i] > c[i - 1] && c[i] > o[i] ? 1 : c[i] < c[i - 1] && c[i] < o[i] ? -1 : 0
      if (!side) return 0
      for (let j = i - 2; j >= i - 10; j--) {
        const { high, low } = channel(j, n), level = side > 0 ? high : low
        if ((c[j] - level) * side <= 0 || (c[j - 1] - level) * side > 0) continue
        let touched = false
        for (let m = j + 1; m <= i; m++) {
          if ((c[m] - level) * side < -.25 * a) return 0
          const reach = side > 0 ? l[m] - level : level - h[m]
          if (m < i && reach <= .25 * a) { if (touched) return 0; touched = true }
        }
        return touched && (c[i] - level) * side > .25 * a ? side : 0
      }
      return 0
    }
    if (mode === "accept") {
      const { high, low } = channel(i - 1, n)
      const side = c[i - 1] > high && c[i] > c[i - 1] ? 1 : c[i - 1] < low && c[i] < c[i - 1] ? -1 : 0
      if (!side || (c[i - 2] - (side > 0 ? high : low)) * side > 0) return 0
      let path = 0
      for (let j = i - 9; j <= i; j++) path += Math.abs(c[j] - c[j - 1])
      return path > 0 && Math.abs(c[i] - c[i - 10]) / path >= .5 && v[i - 1] >= 1.2 * activity![i - 2] ? side : 0
    }
    if (mode === "ignite") {
      const range = Math.max(h[i], c[i - 1]) - Math.min(l[i], c[i - 1])
      if (range < 2 * a || v[i] < 2 * activity![i - 1] || !(activity![i - 1] > 0)) return 0
      const place = (c[i] - l[i]) / Math.max(h[i] - l[i], 1e-12)
      const side = place >= .8 && c[i] > o[i] ? 1 : place <= .2 && c[i] < o[i] ? -1 : 0
      return side && (slow![i - 1] - slow![i - 6]) * side > 0 && (c[i] - slow![i]) * side > 0 ? side : 0
    }
    if (mode === "channel" || mode === "surge") {
      const turn = Math.sign(c[i] - c[i - 1])
      if (!turn) return 0
      const { slope, fit, value, spread } = line(i - 1, n)
      if (slope * turn <= 0 || fit < .7 || Math.abs(slope) * n * c[i] < 3 * a) return 0
      // Distance of the last two closes from the line, in channel widths along the trend.
      const now = (Math.log(c[i] / value) - slope) * turn / spread, before = Math.log(c[i - 1] / value) * turn / spread
      return (mode === "channel" ? before <= -1 && now > before && now < 0 : before <= 1.5 && now > 1.5) ? turn : 0
    }
    if (mode === "slope" || mode === "firm" || mode === "btc-slope") {
      const { slope, fit, value } = line(i, n)
      if (btcTrend && btcTrend[i] * slope <= 0) return 0
      return fit >= (mode === "firm" ? .9 : .8) && Math.abs(slope) * n * c[i] >= 3 * a && (c[i] - value) * slope > 0 ? Math.sign(slope) : 0
    }
    if (mode === "dip") {
      const side = c[i] > h[i - 1] ? 1 : c[i] < l[i - 1] ? -1 : 0
      if (!side) return 0
      const { slope, fit, value } = line(i - 4, n)
      if (slope * side <= 0 || fit < .7 || Math.abs(slope) * n * c[i] < 3 * a) return 0
      let deepest = Infinity
      for (let j = i - 3; j < i; j++) deepest = Math.min(deepest, side > 0 ? l[j] : -h[j])
      const line3 = value * Math.exp(slope * 3)
      return deepest <= (line3 - .5 * a * side) * side && (c[i] - line3) * side > -a ? side : 0
    }
    if (mode === "trap") {
      const trend = Math.sign(slow![i - 1] - slow![i - 5])
      if (!trend) return 0
      // The break went against the slower trend within the last three bars; this is the first close back inside.
      const { high, low } = channel(i - 3, n), level = trend > 0 ? low : high
      let outside = false
      for (let j = i - 3; j < i; j++) outside ||= (c[j] - level) * trend < 0
      return outside && (c[i - 1] - level) * trend < 0 && (c[i] - level) * trend > .1 * a ? trend : 0
    }
    const side = lead!.side[i]
    if (!side) return 0
    const { high, low } = channel(i, n)
    if ((side > 0 ? c[i] >= high : c[i] <= low) || (c[i] - o[i]) * side < 0) return 0
    // Correlation over the 40 bars before the BTC break, BTC one bar earlier than this market.
    let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0
    for (let j = i - 40; j < i; j++) {
      const x = lead!.log[j] - lead!.log[j - 1], y = Math.log(c[j - 1] / c[j - 2])
      if (!Number.isFinite(x)) return 0
      sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y
    }
    const spread = Math.sqrt((sxx - sx * sx / 40) * (syy - sy * sy / 40))
    return spread > 0 && (sxy - sx * sy / 40) / spread >= .4 ? side : 0
  }
  if (stream) return stream.run<{ value: Int8Array }, null>(id, count, ["value"], () => null, (i, out) => { out.value[i] = decide(i) }, ["value"]).value
  const out = new Int8Array(count)
  for (let i = 0; i < count; i++) out[i] = decide(i)
  return out
}
