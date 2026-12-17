import type { BlockPolicy, Polarity } from "../shared/cts-lastn/blocks.ts"
import { EXPANDED_CATALOG_MAX } from "./protection-grid"

export const LAST_N_STAGES = ["base", "main", "real"] as const
export const EXEC_EVALUATION_STAGES = [...LAST_N_STAGES, "exec"] as const
export type LegacyEvaluationStage = typeof LAST_N_STAGES[number]
export type EvaluationStage = typeof EXEC_EVALUATION_STAGES[number]
export type LastNGrid = Partial<Record<LegacyEvaluationStage, readonly number[]>>
export type ConfigLastN = Partial<Record<LegacyEvaluationStage, number>>

export const EXEC_LONG_COUNTS = [10, 20, 30, 40, 50, 60] as const
const DEFAULT_SHORT_COUNTS = [4, 8, 12, 16] as const
const BASE_SHORT_COUNTS = [4, 6, 8, 9, 12, 15] as const
const BASE_SHORT_MIGRATION: Record<number, number> = { 16: 15 }
const EXTENDED_SHORT_COUNTS = [...DEFAULT_SHORT_COUNTS, 20, 24, 28, 30] as const
export const EXEC_LAST_COUNTS = [0, 1, 2, 3, 4, 5] as const
const NONZERO_EXEC_LAST_COUNTS = [1, 2, 3, 4, 5] as const
export const EXEC_LONG_MODES = ["none", "inherit"] as const
export const EXEC_OUTCOMES = ["positive", "negative"] as const
export const POSITIVE_EXEC_OUTCOME = ["positive"] as const
export const NEGATIVE_EXEC_OUTCOME = ["negative"] as const
export const DEFAULT_EXEC_MIN_PF = 1
/** Before Live, Exec must also pass an independent positive Short-only window of 20 closes. 0 switches it off. */
export const DEFAULT_EXEC_END_WINDOW = 20
type ShortLast = { short: readonly number[]; last: readonly number[]; shortOutcomes?: readonly Polarity[]; shortOutcomesByCount?: Partial<Record<number, readonly Polarity[]>>; lastOutcomes?: readonly Polarity[] }
export type ExecWindows = { base: ShortLast & { long: readonly number[] } } &
  Record<Exclude<EvaluationStage, "base">, ShortLast & { long: readonly typeof EXEC_LONG_MODES[number][] }>
/**
 * Windows of a new connection: a compact grid with a NEGATIVE last close at every stage. On the tight ranges a lane whose latest close
 * was a loss was the better entry in one walk-forward over 21 days of mainnet candles (8 symbols, 6 windows of 72 h prehistory and 72 h
 * trading): Real stage PF 0.69 after a negative last close against 0.51 after a positive one, Exec 0.69 against 0.30 (`docs/step-geometry.md`).
 * A saved configuration that names no outcome keeps the meaning it was written with (positive, `execLastOutcomes`), so lane ids and
 * restored checkpoints do not change under it.
 *
 * Historical compact-grid benchmarks below describe the earlier 12-Base-window configuration. This default is intentionally broader to
 * include every requested Long 10–60 and signed Short 4/8/12 policy. Base observation lanes remain shared; admitted child lanes are
 * materialized lazily and use their own retained evidence. The engine's memory telemetry must be checked on the current grid before a
 * large multi-symbol replay; historical compact-grid throughput is not a forecast for this configuration.
 */
/** Base keeps positive Short 6/9/12 and adds independent negative Short 4/8/12 Sets. */
const SPEC_LONG = [10, 20, 30, 40, 50, 60] as const
const specLast = { last: EXEC_LAST_COUNTS, lastOutcomes: NEGATIVE_EXEC_OUTCOME }
const specChild = { last: [1], lastOutcomes: NEGATIVE_EXEC_OUTCOME, short: [5, 10, 20], long: ["none"] as readonly typeof EXEC_LONG_MODES[number][] }
const DEFAULT_BASE_SHORTS = [4, 6, 8, 9, 12] as const
const DEFAULT_BASE_SHORT_OUTCOMES: Partial<Record<number, readonly Polarity[]>> = {
  4: NEGATIVE_EXEC_OUTCOME,
  8: NEGATIVE_EXEC_OUTCOME,
  12: EXEC_OUTCOMES,
}
const defaultBase = { ...specLast, long: SPEC_LONG, short: DEFAULT_BASE_SHORTS, shortOutcomesByCount: DEFAULT_BASE_SHORT_OUTCOMES }
export const SPEC_EXEC_WINDOWS: ExecWindows = {
  base: defaultBase, main: specChild, real: specChild,
  exec: { ...specChild },
}
/** Minimum winning closes for the separate Exec Short-10 qualification policy when selected. */
export const EXEC_SHORT_MIN_WINS = 2
const COMPACT_SHORT_COUNTS = [4, 8] as const
const COMPACT_LAST_COUNTS = [1, 2, 3] as const
const COMPACT_LONG_COUNTS = [10, 30] as const
const leanChild = { short: [5, 10, 20] as readonly number[], last: [1] as readonly number[], lastOutcomes: NEGATIVE_EXEC_OUTCOME, long: ["none"] as readonly typeof EXEC_LONG_MODES[number][] }
/** Base: six Long widths × six signed Short policies × six negative Last windows. Children keep their independent Short 5/10/20 × Last-1 grid. */
export const DEFAULT_EXEC_WINDOWS: ExecWindows = { base: defaultBase, main: leanChild, real: leanChild, exec: leanChild }
/** The 2,592-path research grid: Base Short 6 and 9, with Short 4 and 8 at later stages, and Last 1-3. */
const compactShortLast = { short: COMPACT_SHORT_COUNTS, last: COMPACT_LAST_COUNTS, lastOutcomes: NEGATIVE_EXEC_OUTCOME }
const compactInherited = { ...compactShortLast, long: ["none"] as readonly typeof EXEC_LONG_MODES[number][] }
export const WIDE_COMPACT_EXEC_WINDOWS: ExecWindows = { base: { ...compactShortLast, short: [6, 9], long: COMPACT_LONG_COUNTS }, main: compactInherited, real: compactInherited, exec: compactInherited }
/** Every count of every stage with a negative last close (the grid of earlier releases). Select it explicitly; mind the memory guard. */
const exhaustiveShortLast = { short: DEFAULT_SHORT_COUNTS, last: NONZERO_EXEC_LAST_COUNTS, lastOutcomes: NEGATIVE_EXEC_OUTCOME }
const exhaustiveInherited = { ...exhaustiveShortLast, long: EXEC_LONG_MODES }
const exhaustiveBaseShortLast = { ...exhaustiveShortLast, short: BASE_SHORT_COUNTS }
export const EXHAUSTIVE_EXEC_WINDOWS: ExecWindows = { base: { ...exhaustiveBaseShortLast, long: EXEC_LONG_COUNTS }, main: exhaustiveInherited, real: exhaustiveInherited, exec: exhaustiveInherited }

/** Expanded research grid requested for x01 stage qualification. Production defaults stay compact. */
const REQUESTED_SHORT_OUTCOMES: Partial<Record<number, readonly Polarity[]>> = {
  6: NEGATIVE_EXEC_OUTCOME,
  9: ["positive", "negative"],
}
const requestedLast = { short: [0], last: EXEC_LAST_COUNTS, lastOutcomes: NEGATIVE_EXEC_OUTCOME }
const requestedChild = { ...requestedLast, long: ["none"] as readonly typeof EXEC_LONG_MODES[number][] }
export const REQUESTED_EXEC_WINDOWS: ExecWindows = {
  base: { long: EXEC_LONG_COUNTS, short: BASE_SHORT_COUNTS, last: NONZERO_EXEC_LAST_COUNTS,
    shortOutcomesByCount: REQUESTED_SHORT_OUTCOMES, lastOutcomes: NEGATIVE_EXEC_OUTCOME },
  main: requestedChild, real: requestedChild, exec: requestedChild,
}

export function stageShortCounts(stage: EvaluationStage): readonly number[] {
  if (stage === "base") return BASE_SHORT_COUNTS
  const counts = stage === "main" ? [0, 5, ...DEFAULT_SHORT_COUNTS, 10, 15, 20, 25]
    : stage === "real" ? [0, 5, ...EXTENDED_SHORT_COUNTS, 10, 15, 25]
    : [0, 5, ...EXTENDED_SHORT_COUNTS, 10, 15, 25, 40]
  return [...new Set(counts)].sort((a,b)=>a-b)
}

export function checkExecWindows(raw: unknown, maxSamples = Infinity): ExecWindows {
  if (raw === undefined || raw && typeof raw === "object" && !Array.isArray(raw) && Object.keys(raw).length === 0) return structuredClone(DEFAULT_EXEC_WINDOWS)
  function record(value: unknown): Record<string, unknown> {
    if (value === undefined) return {}
    if (!value || typeof value !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error("Exec windows must be a stage map")
    return value as Record<string, unknown>
  }
  function choices<T>(value: unknown, options: readonly T[]): readonly T[] {
    if (value === undefined) return options
    if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length || value.some(v => !options.includes(v))) {
      throw new Error("Select valid, distinct Exec window choices in every block")
    }
    return options.filter(v => value.includes(v))
  }
  const input = record(raw)
  if (Object.keys(input).some(stage => !EXEC_EVALUATION_STAGES.includes(stage as EvaluationStage))) throw new Error("Invalid Exec window stage")
  const result = {} as ExecWindows
  for (const stage of EXEC_EVALUATION_STAGES) {
    const fields = record(input[stage])
    if (Object.keys(fields).some(name => !["long","short","last","shortOutcomes","shortOutcomesByCount","lastOutcomes"].includes(name))) throw new Error("Invalid Exec window block")
    const rawShort = stage === "base" && Array.isArray(fields.short)
      ? [...new Set(fields.short.map(value => BASE_SHORT_MIGRATION[Number(value)] ?? value))]
      : fields.short
    const defaults = DEFAULT_EXEC_WINDOWS[stage]
    const short = rawShort === undefined ? defaults.short : choices(rawShort, stageShortCounts(stage))
    const last = fields.last === undefined ? NONZERO_EXEC_LAST_COUNTS : choices(fields.last, EXEC_LAST_COUNTS)
    let shortOutcomesByCount: ShortLast["shortOutcomesByCount"]
    if (fields.shortOutcomesByCount !== undefined) {
      const byCount = record(fields.shortOutcomesByCount)
      shortOutcomesByCount = {}
      for (const [rawCount, outcomes] of Object.entries(byCount)) {
        let count = Number(rawCount)
        if (stage === "base") count = BASE_SHORT_MIGRATION[count] ?? count
        if (!Number.isSafeInteger(count) || count === 0 || !short.includes(count)) throw new Error("Short outcomes must name an enabled nonzero short window")
        ;(shortOutcomesByCount as Record<number, readonly Polarity[]>)[count] = choices(outcomes, EXEC_OUTCOMES)
      }
    } else if (fields.short===undefined&&fields.shortOutcomes===undefined&&defaults.shortOutcomesByCount) {
      shortOutcomesByCount=Object.fromEntries(Object.entries(defaults.shortOutcomesByCount).filter(([count])=>short.includes(Number(count))))
    }
    const shortOutcomes=fields.shortOutcomes!==undefined?choices(fields.shortOutcomes,EXEC_OUTCOMES):fields.short!==undefined?undefined:defaults.shortOutcomes
    const windows: ShortLast = { short,last,
      ...(shortOutcomes&&{shortOutcomes}),
      ...(shortOutcomesByCount&&{shortOutcomesByCount}),
      lastOutcomes:fields.lastOutcomes!==undefined?choices(fields.lastOutcomes,EXEC_OUTCOMES):POSITIVE_EXEC_OUTCOME,
    }
    if (stage === "base") result.base = { ...windows, long: choices(fields.long===undefined?defaults.long:fields.long, EXEC_LONG_COUNTS) }
    else result[stage] = { ...windows, long: choices(fields.long===undefined?defaults.long:fields.long, EXEC_LONG_MODES) }
    const baseLong = stage === "base" || result[stage].long.includes("inherit") ? Math.max(...result.base.long) : 0
    if (baseLong + short.at(-1)! + Math.max(...last) > maxSamples) throw new Error(`Exec ${stage} windows exceed retained samples`)
  }
  return result
}

export function execPathCount(windows: ExecWindows): number {
  return EXEC_EVALUATION_STAGES.reduce((count, stage) => {
    const w = windows[stage]
    const longs = stage === "base" ? w.long : w.long
    let variants = 0
    for (const long of longs) for (const short of w.short) for (const last of w.last) {
      const longCount = typeof long === "number" ? long : long === "inherit" ? 1 : 0
      if (longCount + short + last === 0) continue
      variants += execShortOutcomesForCount(w, short).length * execLastOutcomes(w).length
    }
    return count * variants
  }, 1)
}

export function execShortOutcomes(windows: ShortLast): readonly Polarity[] {
  return windows.shortOutcomes ?? POSITIVE_EXEC_OUTCOME
}

export function execShortOutcomesForCount(windows: ShortLast, short: number): readonly Polarity[] {
  if (short === 0) return POSITIVE_EXEC_OUTCOME
  return windows.shortOutcomesByCount?.[short] ?? execShortOutcomes(windows)
}

/** Outcomes of the last window; a stage that names none keeps the original meaning, a positive last close. */
export function execLastOutcomes(windows: ShortLast): readonly Polarity[] {
  return windows.lastOutcomes ?? POSITIVE_EXEC_OUTCOME
}

export function execBlockPolicy(long: number, short: number, last: number, shortPolarity:Polarity="positive",minimalPolarity:Polarity="positive",shortMinWins?:number): BlockPolicy {
  return { long, short, minimal: last, shortPolarity, minimalPolarity, lastRequiresPF: true, ...(shortMinWins&&{shortMinWins}) }
}

export function checkLastNGrid(input: unknown, max = 250): LastNGrid {
  if (input === undefined) return {}
  if (!input || typeof input !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw new Error("Last-N grid must be a stage map")
  for (const [stage, values] of Object.entries(input)) {
    if (!LAST_N_STAGES.includes(stage as LegacyEvaluationStage) || !Array.isArray(values) ||
        new Set(values).size !== values.length || values.some(n => !Number.isInteger(n) || n < 1 || n > max)) {
      throw new Error(`Invalid ${stage} Last-N grid. Use distinct sample counts between 1 and ${max}.`)
    }
  }
  return input as LastNGrid
}

export function lastNVariantCount(grid: LastNGrid): number {
  return LAST_N_STAGES.reduce((count, stage) => count * (grid[stage]?.length || 1), 1)
}

export function lastNVariants(grid: LastNGrid): (ConfigLastN | undefined)[] {
  if (lastNVariantCount(grid) > EXPANDED_CATALOG_MAX) throw new Error("Last-N grid is too large. Select fewer stage windows.")
  const sizes = (stage: LegacyEvaluationStage) => grid[stage]?.length ? grid[stage]! : [undefined]
  return sizes("base").flatMap(base => sizes("main").flatMap(main => sizes("real").map(real =>
    base === undefined && main === undefined && real === undefined ? undefined : { base, main, real })))
}
