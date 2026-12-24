import type { StrategyRange } from "./types"

/**
 * Hold times of one range or TP step. `min` delays only the take-profit: stop loss, trailing stop and maximum hold act from the first
 * bar. A fixed `min` is a number of minutes. With "auto" every Set chooses among 0, 5, 10, 20 and 30 minutes (up to half the maximum)
 * from its own closes. A `max` of "auto" lets every Set choose among one, two and four times the native maximum, also from its own closes.
 * Measurements: `docs/LOW-TP-MIN-HOLD-20261222.md`, `docs/trend-break-research.md`.
 */
export type HoldByTp = Record<string, { max?: number | "auto"; min?: number | "auto" }>
/** New runtimes: the ranges with a short native maximum choose their maximum per Set. Measured in `docs/LOW-TP-MIN-HOLD-20261222.md`. */
export const DEFAULT_HOLD_BY_TP: Readonly<HoldByTp> = { Micro: { max: "auto" }, Minimal: { max: "auto" }, Short: { max: "auto" }, "Low-Range": { max: "auto" } }
export interface HoldPolicy { max: number; min?: number; auto?: true; autoMax?: true }
/** Multiples of the native maximum an automatic maximum chooses from. */
export const MAX_HOLD_FACTORS = [1, 2, 4] as const
export const MIN_HOLD_STEPS = [0, 5, 10, 20, 30] as const
/** Closes between two decisions. */
export const MIN_HOLD_BATCH = 16
/** Every fourth batch waits for the longest candidate again, because a shorter hold cannot show what a longer one would have returned. */
const RETRY_EVERY = 4
const MAX_HOLD_LIMIT = 10_080
const KEY = /^(?:Micro|Minimal|Short|Normal|Long|Wide|Low-Range)(?::[1-9]\d{0,3})?$/

export function checkHoldByTp(raw: unknown): HoldByTp {
  const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  if (!plain(raw)) throw new Error("Invalid hold times by TP step")
  const result: HoldByTp = {}
  for (const key of Object.keys(raw).sort()) {
    const row = raw[key]
    if (!KEY.test(key) || !plain(row) || !Object.keys(row).length || Object.keys(row).some(field => field !== "max" && field !== "min"))
      throw new Error(`Invalid hold times for ${key}`)
    const { max, min } = row
    if (max !== undefined && max !== "auto" && !(typeof max === "number" && Number.isSafeInteger(max) && max >= 1 && max <= MAX_HOLD_LIMIT))
      throw new Error(`Maximum hold for ${key} must be "auto" or 1-${MAX_HOLD_LIMIT} whole minutes`)
    if (min !== undefined && min !== "auto" && !(typeof min === "number" && Number.isSafeInteger(min) && min >= 0 && min <= MAX_HOLD_LIMIT / 2))
      throw new Error(`Minimum hold for ${key} must be "auto" or whole minutes up to half the maximum`)
    result[key] = { ...(max === undefined ? {} : { max: max as number | "auto" }), ...(min === undefined ? {} : { min: min as number | "auto" }) }
  }
  return result
}

/** Step values first, then the range, then the native maximum without a minimum. */
export function holdPolicies(raw: unknown): (range: StrategyRange, step: number, native: number) => HoldPolicy {
  const rows = raw === undefined ? {} : checkHoldByTp(raw)
  return (range, step, native) => {
    const row = { ...rows[range], ...rows[`${range}:${step}`] }, autoMax = row.max === "auto"
    // The shortest maximum a Set may choose bounds the minimum, so a take-profit can always act.
    const max = autoMax ? Math.min(MAX_HOLD_LIMIT, native * MAX_HOLD_FACTORS.at(-1)!) : row.max as number | undefined ?? native
    const cap = Math.floor((autoMax ? native : max) / 2), limits = { max, ...(autoMax && { autoMax: true as const }) }
    if (row.min === "auto") {
      const min = MIN_HOLD_STEPS.filter(minutes => minutes <= cap).at(-1)!
      return min ? { ...limits, min, auto: true } : limits
    }
    if (row.min !== undefined && row.min > cap) throw new Error(`Minimum hold for ${range} TP ${step} must not exceed half of its maximum of ${cap * 2} minutes`)
    return row.min ? { ...limits, min: row.min } : limits
  }
}

/** What one Set has learned. `gains` and `losses` hold, per candidate, the returns its trades would have had with that minimum. */
export interface MinHoldState { hold: number; count: number; batches: number; gains: number[]; losses: number[] }
const minSteps = (limit: number) => MIN_HOLD_STEPS.filter(minutes => minutes <= limit)
const maxSteps = new Map<number, readonly number[]>()
/** Called for every open position on every candle, so each limit is worked out once. */
export function maxHoldSteps(limit: number): readonly number[] {
  let steps = maxSteps.get(limit)
  if (!steps) maxSteps.set(limit, steps = MAX_HOLD_FACTORS.map(factor => Math.round(limit * factor / MAX_HOLD_FACTORS.at(-1)!)))
  return steps
}
const learner = (limit: number, steps: readonly number[]): MinHoldState => ({ hold: limit, count: 0, batches: 0, gains: steps.map(() => 0), losses: steps.map(() => 0) })
export const newMinHold = (limit: number): MinHoldState => learner(limit, minSteps(limit))
export const newMaxHold = (limit: number): MinHoldState => learner(limit, maxHoldSteps(limit))

/** The take-profit is reached at `age` minutes: note the return for every candidate that would already have closed here. */
export function noteTakeProfit(trial: (number | null)[], hold: number, age: number, netReturnPct: number): void {
  for (let i = 0; i < MIN_HOLD_STEPS.length && MIN_HOLD_STEPS[i] <= hold; i++) {
    if (MIN_HOLD_STEPS[i] <= age && trial[i] == null) trial[i] = netReturnPct
  }
}

/** The position is still open at `age` minutes: a Set with a shorter maximum would have closed it here. */
export function noteOpen(trial: (number | null)[], steps: readonly number[], hold: number, age: number, netReturnPct: number): void {
  for (let i = 0; i < steps.length && steps[i] < hold; i++) if (steps[i] <= age && trial[i] == null) trial[i] = netReturnPct
}

export const settleMinHold = (state: MinHoldState, limit: number, used: number, trial: readonly (number | null)[] | undefined, netReturnPct: number): void =>
  settleHold(state, limit, minSteps(limit), used, trial, netReturnPct)
export const settleMaxHold = (state: MinHoldState, limit: number, used: number, trial: readonly (number | null)[] | undefined, netReturnPct: number): void =>
  settleHold(state, limit, maxHoldSteps(limit), used, trial, netReturnPct)

/** Uses settled trades only. Candidates above the hold of the trade were not observed and stay out of its batch. */
function settleHold(state: MinHoldState, limit: number, steps: readonly number[], used: number, trial: readonly (number | null)[] | undefined, netReturnPct: number): void {
  if (used !== state.hold) return
  const seen = steps.filter(minutes => minutes <= state.hold).length
  for (let i = 0; i < seen; i++) {
    const value = trial?.[i] ?? netReturnPct
    if (value > 0) state.gains[i] += value
    else state.losses[i] -= value
  }
  if (++state.count < MIN_HOLD_BATCH) return
  let best = 0, score = -1
  for (let i = 0; i < seen; i++) {
    const pf = state.losses[i] > 0 ? state.gains[i] / state.losses[i] : state.gains[i] > 0 ? Infinity : 0
    if (pf > score) { score = pf; best = i }
  }
  state.batches++
  state.hold = state.batches % RETRY_EVERY === 0 ? limit : steps[best]
  state.count = 0
  state.gains.fill(0); state.losses.fill(0)
}
