import type { SeriesCache } from "./origin/indications/cache.ts"

export const MICRO_ADX_PULLBACK = {
  id: "micro-1-adx-pullback-selective",
  kind: "tactic",
  label: "Micro · ADX pullback · selective · 1m",
  timeframes: [1],
} as const

/** CTS-A-O's Wilder DMI(14) and EMA(9/26) reclaim, on closed one-minute bars. */
export function microAdxPullbackState(cache: SeriesCache): Int8Array {
  const { c: close, n, tfMin } = cache.b
  const state = new Int8Array(n)
  if (tfMin !== 1) return state

  const { adx, pdi, mdi } = cache.dmi(14)
  const fast = cache.ema(9)
  const slow = cache.ema(26)
  for (let i = 1; i < n; i++) {
    if (!(adx[i] >= 22)) continue
    if (pdi[i] > mdi[i] && fast[i] > slow[i] && close[i - 1] <= fast[i - 1] && close[i] > fast[i]) {
      state[i] = 1
    } else if (mdi[i] > pdi[i] && fast[i] < slow[i] && close[i - 1] >= fast[i - 1] && close[i] < fast[i]) {
      state[i] = -1
    }
  }
  return state
}
