import type { SeriesCache } from "./origin/indications/cache.ts"
import type { StreamMath } from "./origin/indications/stream-math.ts"

const variants = [
  ["pattern-engulf", "Pattern · engulfing reversal"],
  ["pattern-compression", "Pattern · inside bar breakout"],
  ["shape-double-turn", "Shape · double top or bottom"],
  ["shape-converging", "Shape · converging channel breakout"],
  ["fib-reclaim-382", "Fibonacci · 38.2% swing reclaim"],
  ["fib-reclaim-618", "Fibonacci · 61.8% swing reclaim"],
  ["range-reclaim-500", "Range · midpoint reclaim control"],
  ["forecast-log-trend", "Forecast · trend projection"],
  ["forecast-drift", "Forecast · drift projection"],
  ["trend-stack-pullback", "Trend · multi-period pullback reclaim"],
  ["trend-last-part", "Trend · recent momentum confirmation"],
  ["multi-trend-pattern", "Multi · trend and engulfing agreement"],
] as const

export const STRUCTURE_SOURCES = variants.map(([id, label]) => ({ id, label, kind: "tactic" as const, timeframes: [1, 5, 15] }))
export const STRUCTURE_IDS = new Set<string>(STRUCTURE_SOURCES.map(source => source.id))

export function structureState(id: string, cache: SeriesCache, stream?: StreamMath): Int8Array {
  const { c, o, h, l, t, n, tfMin } = cache.b
  const trend = id === "trend-stack-pullback" || id === "trend-last-part" || id === "multi-trend-pattern"
  const fast = trend ? cache.ema(9) : undefined
  const mid = trend ? cache.ema(21) : undefined
  const slow = trend ? cache.ema(40) : undefined
  const decide = (i: number) => {
    const span = 40
    if (i < span || t[i] - t[i - span] !== span * tfMin * 60_000) return 0
    const engulf = c[i - 1] < o[i - 1] && c[i] > o[i] && o[i] <= c[i - 1] && c[i] >= o[i - 1] ? 1 :
      c[i - 1] > o[i - 1] && c[i] < o[i] && o[i] >= c[i - 1] && c[i] <= o[i - 1] ? -1 : 0
    if (id === "pattern-engulf") return engulf
    if (id === "pattern-compression") {
      if (!(h[i - 1] < h[i - 2] && l[i - 1] > l[i - 2])) return 0
      return c[i] > h[i - 2] ? 1 : c[i] < l[i - 2] ? -1 : 0
    }
    if (fast && mid && slow) {
      const direction = fast[i] > mid[i] && mid[i] > slow[i] ? 1 : fast[i] < mid[i] && mid[i] < slow[i] ? -1 : 0
      if (id === "trend-last-part") {
        let confirming = 0
        for (let j = i - 4; j <= i; j++) confirming += Number((c[j] - c[j - 1]) * direction > 0)
        return confirming >= 4 && (c[i] - c[i - 1]) * direction > 0 ? direction : 0
      }
      if (id === "multi-trend-pattern") return engulf === direction ? direction : 0
      return direction === 1 && c[i - 1] <= fast[i - 1] && c[i] > fast[i] ? 1 :
        direction === -1 && c[i - 1] >= fast[i - 1] && c[i] < fast[i] ? -1 : 0
    }

    let upper = -Infinity, lower = Infinity, recentUpper = -Infinity, recentLower = Infinity
    let upperAt = 0, lowerAt = 0, sum = 0, covariance = 0, move = 0
    for (let j = 0; j < 32; j++) {
      const k = i - 32 + j
      if (j < 24) {
        if (h[k] >= upper) { upper = h[k]; upperAt = k }
        if (l[k] <= lower) { lower = l[k]; lowerAt = k }
      } else {
        recentUpper = Math.max(recentUpper, h[k])
        recentLower = Math.min(recentLower, l[k])
      }
      if (id.startsWith("forecast-")) {
        const log = Math.log(c[k])
        sum += log
        covariance += (j - 15.5) * log
        if (j > 0) move += Math.abs(log - Math.log(c[k - 1]))
      }
    }
    if (id.startsWith("forecast-")) {
      const start = Math.log(c[i - 32]), last = Math.log(c[i - 1])
      const slope = id === "forecast-drift" ? (last - start) / 31 : covariance / 2728
      const forecast = id === "forecast-drift" ? last + 5 * slope : sum / 32 + 20.5 * slope
      const edge = forecast - Math.log(c[i])
      const deadband = Math.max(.0011, 2 * move / 31)
      return edge > deadband && slope > 0 ? 1 : edge < -deadband && slope < 0 ? -1 : 0
    }
    const width = upper - lower
    if (!(width > c[i - 1] * .001)) return 0
    if (id === "shape-converging") {
      if (recentUpper >= upper || recentLower <= lower || recentUpper - recentLower > .65 * width) return 0
      return c[i] > recentUpper ? 1 : c[i] < recentLower ? -1 : 0
    }
    if (id === "shape-double-turn") {
      const tolerance = width * .18
      return Math.abs(recentLower - lower) <= tolerance && recentUpper >= lower + .35 * width &&
        c[i] > recentUpper && c[i - 1] <= recentUpper ? 1 :
        Math.abs(recentUpper - upper) <= tolerance && recentLower <= upper - .35 * width &&
        c[i] < recentLower && c[i - 1] >= recentLower ? -1 : 0
    }
    const ratio = id === "fib-reclaim-382" ? .382 : id === "fib-reclaim-618" ? .618 : .5
    const upwardLevel = upper - ratio * width, downwardLevel = lower + ratio * width
    if (upperAt > lowerAt && recentLower >= lower && recentLower <= upwardLevel &&
        c[i - 1] <= upwardLevel && c[i] > upwardLevel) return 1
    if (lowerAt > upperAt && recentUpper <= upper && recentUpper >= downwardLevel &&
        c[i - 1] >= downwardLevel && c[i] < downwardLevel) return -1
    return 0
  }
  if (stream) return stream.run<{ value: Int8Array }, null>(
    id, n, ["value"], () => null, (i, out) => { out.value[i] = decide(i) }, ["value"],
  ).value
  return Int8Array.from({ length: n }, (_, i) => decide(i))
}
