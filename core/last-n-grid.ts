import type { BlockPolicy, Polarity } from "../shared/cts-lastn/blocks.ts"
import { EXPANDED_CATALOG_MAX } from "./protection-grid"

export const LAST_N_STAGES = ["base", "main", "real"] as const
export const EXEC_EVALUATION_STAGES = [...LAST_N_STAGES, "exec"] as const
export type LegacyEvaluationStage = typeof LAST_N_STAGES[number]
export type EvaluationStage = typeof EXEC_EVALUATION_STAGES[number]
export type LastNGrid = Partial<Record<LegacyEvaluationStage, readonly number[]>>
export type ConfigLastN = Partial<Record<LegacyEvaluationStage, number>>

export const EXEC_LONG_COUNTS = [10, 20, 30, 40, 50, 60] as const
/** Long of selected windows by stage. 0 leaves the range out; Main and Real also have a short Long of 5, Main one of 12. */
export function stageLongCounts(stage: EvaluationStage): readonly number[] {
  return stage === "main" ? [0, 5, 10, 12, 20, 30, 40, 50, 60] : stage === "real" ? [0, 5, ...EXEC_LONG_COUNTS] : [0, ...EXEC_LONG_COUNTS]
}
const DEFAULT_SHORT_COUNTS = [4, 8, 12, 16] as const
const BASE_SHORT_COUNTS = [4, 6, 8, 9, 12, 15] as const
const BASE_SHORT_MIGRATION: Record<number, number> = { 16: 15 }
const EXTENDED_SHORT_COUNTS = [...DEFAULT_SHORT_COUNTS, 20, 24, 28, 30] as const
export const EXEC_LAST_COUNTS = [0, 1, 2, 3, 4, 5] as const
const NONZERO_EXEC_LAST_COUNTS = [1, 2, 3, 4, 5] as const
/** `qualified`: a child Set collects only while its parent passes. `continuous`: it also observes every other entry of its own parent. */
export const STAGE_FEEDS = ["qualified", "direct", "continuous"] as const
export const EXEC_LONG_MODES = ["none", "inherit"] as const
/** Long choices of a child-stage grid: "none" is Long 0, a number is that Long, "inherit" is the Long of the originating Base Set. */
export type ExecLongChoice = typeof EXEC_LONG_MODES[number] | 5
export const childLongChoices = (stage: Exclude<EvaluationStage, "base">): readonly ExecLongChoice[] => stage === "exec" ? EXEC_LONG_MODES : ["none", 5, "inherit"]
export const childLong = (choice: ExecLongChoice, baseLong: number) => choice === "none" ? 0 : choice === "inherit" ? baseLong : choice
export const EXEC_OUTCOMES = ["positive", "negative"] as const
export const POSITIVE_EXEC_OUTCOME = ["positive"] as const
export const NEGATIVE_EXEC_OUTCOME = ["negative"] as const
export const DEFAULT_EXEC_MIN_PF = 1
/** Exec End defaults to Long counts 5, 10 and 20. Zero disables the gate. */
export const DEFAULT_EXEC_END_WINDOW = 20
export type SelectedWindow = { tpStep?: number; long: number; short: number; last: number; shortPolarity: Polarity; minimalPolarity: Polarity; pause?: number; next?: number }
type ShortLast = { short: readonly number[]; last: readonly number[]; shortOutcomes?: readonly Polarity[]; shortOutcomesByCount?: Partial<Record<number, readonly Polarity[]>>; lastOutcomes?: readonly Polarity[]; lastOutcomesByCount?: Partial<Record<number, readonly Polarity[]>>; selected?: readonly SelectedWindow[] }
export type ExecWindows = { base: ShortLast & { long: readonly number[]; preferTpWindows?: boolean } } &
  Record<Exclude<EvaluationStage, "base">, ShortLast & { long: readonly ExecLongChoice[] }>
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
/** Base windows whose own later book stayed at or above PF 1.1 on the five-symbol, five-day paper replay (at least 30 later closes). */
export const MEASURED_BASE_WINDOWS: readonly SelectedWindow[] = [
  {long:30,short:12,last:1,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:40,short:8,last:0,shortPolarity:"negative",minimalPolarity:"positive"},
  {long:30,short:8,last:1,shortPolarity:"negative",minimalPolarity:"positive"},
  {long:30,short:12,last:2,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:40,short:4,last:2,shortPolarity:"negative",minimalPolarity:"negative"},
  {long:40,short:8,last:1,shortPolarity:"negative",minimalPolarity:"positive"},
  {long:30,short:8,last:0,shortPolarity:"negative",minimalPolarity:"positive"},
  {long:30,short:4,last:2,shortPolarity:"negative",minimalPolarity:"negative"},
  {long:20,short:4,last:3,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:30,short:0,last:3,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:30,short:0,last:4,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:30,short:4,last:0,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:20,short:4,last:2,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:40,short:4,last:3,shortPolarity:"negative",minimalPolarity:"negative"},
  {long:20,short:4,last:4,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:40,short:4,last:3,shortPolarity:"negative",minimalPolarity:"positive"},
  {long:30,short:0,last:5,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:30,short:4,last:1,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:20,short:12,last:2,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:20,short:8,last:0,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:40,short:0,last:1,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:30,short:4,last:2,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:40,short:4,last:1,shortPolarity:"negative",minimalPolarity:"positive"},
  {long:30,short:12,last:3,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:10,short:4,last:4,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:20,short:8,last:1,shortPolarity:"negative",minimalPolarity:"positive"},
  {long:40,short:8,last:2,shortPolarity:"positive",minimalPolarity:"negative"},
  {long:20,short:0,last:5,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:30,short:8,last:2,shortPolarity:"negative",minimalPolarity:"positive"},
  {long:10,short:8,last:1,shortPolarity:"negative",minimalPolarity:"positive"},
  {long:10,short:4,last:3,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:40,short:0,last:2,shortPolarity:"positive",minimalPolarity:"positive"},
  {long:30,short:4,last:3,shortPolarity:"negative",minimalPolarity:"positive"},
  {long:10,short:8,last:2,shortPolarity:"negative",minimalPolarity:"positive"},
]
const specBase = { ...specLast, long: SPEC_LONG, short: DEFAULT_BASE_SHORTS, shortOutcomesByCount: DEFAULT_BASE_SHORT_OUTCOMES }
/** Base windows from the 10-day DCA book: later PF at least 1.10, at least 30 later closes, and at least 3 validated sets. */
export const BEST_PROCESS_WINDOWS: readonly SelectedWindow[] = [
  { long: 10, short: 8, last: 2, shortPolarity: "negative", minimalPolarity: "positive", pause: 1 },
  { long: 20, short: 8, last: 2, shortPolarity: "negative", minimalPolarity: "positive", pause: 1 },
  { long: 30, short: 4, last: 1, shortPolarity: "positive", minimalPolarity: "positive", pause: 2 },
  { long: 20, short: 12, last: 3, shortPolarity: "positive", minimalPolarity: "positive", pause: 4 },
  { long: 30, short: 4, last: 1, shortPolarity: "positive", minimalPolarity: "positive" },
  { long: 10, short: 8, last: 1, shortPolarity: "negative", minimalPolarity: "positive", pause: 2 },
  { long: 10, short: 4, last: 3, shortPolarity: "positive", minimalPolarity: "positive", pause: 1 },
  { long: 20, short: 12, last: 4, shortPolarity: "positive", minimalPolarity: "positive", pause: 3 },
  { long: 10, short: 8, last: 3, shortPolarity: "negative", minimalPolarity: "positive" },
  { long: 20, short: 12, last: 1, shortPolarity: "positive", minimalPolarity: "positive", pause: 1 },
  { long: 10, short: 4, last: 4, shortPolarity: "positive", minimalPolarity: "positive" },
]
/** Child stages process the same winning short/last/pause patterns, with long none, so each stage decides on its own last-N. */
export const BEST_CHILD_WINDOWS: readonly SelectedWindow[] = [
  { long: 0, short: 4, last: 3, shortPolarity: "positive", minimalPolarity: "positive", pause: 1 },
  { long: 0, short: 4, last: 4, shortPolarity: "positive", minimalPolarity: "positive" },
  { long: 0, short: 8, last: 1, shortPolarity: "negative", minimalPolarity: "positive", pause: 2 },
  { long: 0, short: 4, last: 1, shortPolarity: "positive", minimalPolarity: "positive", pause: 2 },
]
const selectedCounts = (windows: readonly SelectedWindow[], field: "long" | "short" | "last") => [...new Set(windows.map(window => window[field]))].sort((a, b) => a - b)
const bestBase = { long: selectedCounts(BEST_PROCESS_WINDOWS, "long"), short: selectedCounts(BEST_PROCESS_WINDOWS, "short"), last: selectedCounts(BEST_PROCESS_WINDOWS, "last"), lastOutcomes: POSITIVE_EXEC_OUTCOME, selected: BEST_PROCESS_WINDOWS }
const bestChild = { long: ["none"] as readonly typeof EXEC_LONG_MODES[number][], short: selectedCounts(BEST_CHILD_WINDOWS, "short"), last: selectedCounts(BEST_CHILD_WINDOWS, "last"), lastOutcomes: POSITIVE_EXEC_OUTCOME, selected: BEST_CHILD_WINDOWS }
export const SPEC_EXEC_WINDOWS: ExecWindows = {
  base: specBase, main: specChild, real: specChild,
  exec: { ...specChild },
}
/** Minimum winning closes for the separate Exec Short-10 qualification policy when selected. */
export const EXEC_SHORT_MIN_WINS = 2
const COMPACT_SHORT_COUNTS = [4, 8] as const
const COMPACT_LAST_COUNTS = [1, 2, 3] as const
const COMPACT_LONG_COUNTS = [10, 30] as const
export const LEGACY_MEASURED_WINDOWS: ExecWindows = { base: bestBase, main: bestChild, real: bestChild, exec: bestChild }

function selectedStage(...selected: SelectedWindow[]) {
  return { long: ["none"] as const, short: selectedCounts(selected,"short"), last: selectedCounts(selected,"last"),
    lastOutcomes: EXEC_OUTCOMES.filter(p=>selected.some(w=>w.minimalPolarity===p)), selected }
}

// Stage-specific paper shortlist. The selected Pause routes remain separate
// lanes; all lengths 1–5 stay valid without multiplying every stage combination.
const priorBase = selectedStage(signedWindow(0,0,0), signedWindow(50,-4,4,1), signedWindow(30,4,1), signedWindow(10,4,1,4))
/** The new-runtime windows until 22 Dec 2026, still selectable. Saved settings keep their own windows. */
export const PRIOR_DEFAULT_EXEC_WINDOWS: ExecWindows = {
  base: {...priorBase,long:selectedCounts(priorBase.selected,"long")},
  // Explicit step tags apply only to matching static TP geometries. The
  // untagged lane continues collecting independent samples for every step.
  main: selectedStage(signedWindow(0,0,0), signedWindow(0,0,1),
    {...signedWindow(20,-4,2,3),tpStep:1}, {...signedWindow(0,12,-2,5),tpStep:6},
    {...signedWindow(10,-8,3),tpStep:10}),
  real: selectedStage(signedWindow(0,0,0), signedWindow(0,0,1),
    {...signedWindow(20,-8,-1,2),tpStep:1}, {...signedWindow(20,0,-3,2),tpStep:10},
    {...signedWindow(0,8,4,4),tpStep:14}),
  exec: selectedStage(signedWindow(0,0,0), signedWindow(0,0,2),
    {...signedWindow(20,-4,-2,2),tpStep:1}, {...signedWindow(0,0,3,3),tpStep:10},
    // Preserve the existing TP 8 recovery route outside the measured cohort.
    {...signedWindow(0,12,2),tpStep:8}),
}
/**
 * A good longer record whose newest close lost. On 2.1 million closes in two periods these Base windows had the best later PF of
 * 462 signed windows (0.69-0.82, against 0.52-0.65 for the former positive-Last choices). Through the whole pipeline they raised the
 * later PF of Main and Real with more closes: `docs/STAGE-FEED-AUTO-PF-20261222.md`.
 */
const defaultBase = selectedStage(signedWindow(0,0,0), signedWindow(50,0,-1), signedWindow(50,8,-1), signedWindow(40,12,-1), signedWindow(30,12,-1),
  // The strongest former Pause window keeps a separate Base Pause lane.
  signedWindow(50,-4,4,1))
/**
 * Every parent feeds its direct 0/0/0 Set, one pullback Set and the TP-specific routes of the former shortlist. A further shared
 * window (0/8/-1) reached the same PF at twice the memory, so it stays a choice in the Strategy Lab. Main and Real also have a Long 5
 * Set (5/0/0), requested by the owner: about 40 % more Main and 58 % more Real closes, equal PF at Main, lower PF at Real.
 */
const pullbackChild = (stage: "main" | "real" | "exec") => selectedStage(signedWindow(0,0,0), ...(stage === "exec" ? [] : [signedWindow(5,0,0)]), signedWindow(0,12,-1),
  ...PRIOR_DEFAULT_EXEC_WINDOWS[stage].selected!.filter(window => window.tpStep !== undefined))
export const DEFAULT_EXEC_WINDOWS: ExecWindows = {
  base: {...defaultBase,long:selectedCounts(defaultBase.selected,"long")},
  main: pullbackChild("main"), real: pullbackChild("real"), exec: pullbackChild("exec"),
}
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
  if (stage === "base") return [0, ...BASE_SHORT_COUNTS]
  const counts = stage === "main" ? [0, 5, ...DEFAULT_SHORT_COUNTS, 10, 15, 20, 25]
    : stage === "real" ? [0, 5, ...EXTENDED_SHORT_COUNTS, 10, 15, 25]
    : [0, 5, ...EXTENDED_SHORT_COUNTS, 10, 15, 25, 40]
  return [...new Set(counts)].sort((a,b)=>a-b)
}

export function checkExecWindows(raw: unknown, maxSamples = Infinity): ExecWindows {
  // Omitted and explicit defaults must pass the same normalization and
  // retention checks; otherwise a small maxSamples silently skips validation.
  if (raw === undefined || raw && typeof raw === "object" && !Array.isArray(raw) && Object.keys(raw).length === 0) raw = DEFAULT_EXEC_WINDOWS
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
    const fields = { ...record(input[stage]) }
    if (Object.keys(fields).some(name => !["long","short","last","shortOutcomes","shortOutcomesByCount","lastOutcomes","lastOutcomesByCount","selected",...(stage==="base"?["preferTpWindows"]:[])].includes(name))) throw new Error("Invalid Exec window block")
    if(fields.preferTpWindows!==undefined&&(typeof fields.preferTpWindows!=="boolean"||!Array.isArray(fields.selected)))throw Error("TP-specific Base preference requires selected windows")
    let selected: SelectedWindow[] | undefined
    if (fields.selected !== undefined) {
      if (!Array.isArray(fields.selected) || !fields.selected.length) throw new Error("Select at least one measured window")
      const seen = new Set<string>()
      selected = []
      for (const rawPolicy of fields.selected) {
        const item = record(rawPolicy)
        const long = Number(item.long), short = Number(item.short), last = Number(item.last)
        const shortPolarity = (item.shortPolarity ?? "positive") as Polarity
        const requestedMinimal = (item.minimalPolarity ?? "positive") as Polarity
        const pause = item.pause === undefined ? undefined : Number(item.pause)
        const next = item.next
        const legalLong = stageLongCounts(stage).includes(long) && (long > 0 || stage !== "base" || short + last === 0)
        if (!legalLong || !stageShortCounts(stage).includes(short) || !(EXEC_LAST_COUNTS as readonly number[]).includes(last) ||
            !EXEC_OUTCOMES.includes(shortPolarity) || !EXEC_OUTCOMES.includes(requestedMinimal) || (short === 0 && shortPolarity !== "positive") ||
            (next !== undefined && (typeof next !== "number" || !Number.isSafeInteger(next) || next < 1 || next > 5 || last < 1 || pause !== undefined)) ||
            (pause !== undefined && (!Number.isInteger(pause) || pause < 1 || pause > 5 || last < 1))) {
          throw new Error(`Invalid ${stage} window ${long}/${short}/${last}`)
        }
        const minimalPolarity = last === 0 ? "positive" : requestedMinimal
        const tpStep = item.tpStep
        if (tpStep !== undefined && (typeof tpStep !== "number" || !Number.isSafeInteger(tpStep) || tpStep < 1))
          throw new Error("TP step selection requires a positive integer")
        const key = `${tpStep ?? "*"}/${long}/${short}/${last}/${shortPolarity}/${minimalPolarity}/${pause ?? 0}/${next ?? 0}`
        if (seen.has(key)) continue
        seen.add(key)
        selected.push({ ...(tpStep !== undefined ? {tpStep} : {}), long, short, last, shortPolarity, minimalPolarity, ...(pause ? { pause } : {}), ...(next ? {next:next as number} : {}) })
      }
      if(stage==="base" && !selected.some(item=>item.tpStep===undefined))
        throw new Error("Keep a shared Base window for every TP step")
      // A shared row already covers the same policy for every tagged step.
      if(!fields.preferTpWindows)selected = selected.filter(w => w.tpStep === undefined || !seen.has(
        `*/${w.long}/${w.short}/${w.last}/${w.shortPolarity}/${w.minimalPolarity}/${w.pause ?? 0}/${w.next ?? 0}`))
      fields.long = stage === "base" ? [...new Set(selected.map(item => item.long))].sort((a, b) => a - b) : ["none"]
      fields.short = [...new Set(selected.map(item => item.short))].sort((a, b) => a - b)
      fields.last = [...new Set(selected.map(item => item.last))].sort((a, b) => a - b)
      if (fields.lastOutcomes === undefined) fields.lastOutcomes = [...new Set(selected.map(item => item.minimalPolarity))]
    }
    const rawShort = stage === "base" && Array.isArray(fields.short)
      ? [...new Set(fields.short.map(value => BASE_SHORT_MIGRATION[Number(value)] ?? value))]
      : fields.short
    // Partial custom grids retain their historical fallback counts.
    const defaults = LEGACY_MEASURED_WINDOWS[stage]
    const short = rawShort === undefined ? defaults.short : choices(rawShort, stageShortCounts(stage))
    const last: readonly number[] = fields.last === undefined ? NONZERO_EXEC_LAST_COUNTS : choices(fields.last, EXEC_LAST_COUNTS)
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
    let lastOutcomesByCount: ShortLast["lastOutcomesByCount"]
    if (fields.lastOutcomesByCount !== undefined) {
      const byCount = record(fields.lastOutcomesByCount)
      lastOutcomesByCount = {}
      for (const [rawCount, outcomes] of Object.entries(byCount)) {
        const count = Number(rawCount)
        if (!Number.isSafeInteger(count) || !last.includes(count)) throw new Error("Last outcomes must name an enabled last window")
        ;(lastOutcomesByCount as Record<number, readonly Polarity[]>)[count] = choices(outcomes, EXEC_OUTCOMES)
      }
    }
    const windows: ShortLast = { short,last,
      ...(shortOutcomes&&{shortOutcomes}),
      ...(shortOutcomesByCount&&{shortOutcomesByCount}),
      lastOutcomes:fields.lastOutcomes!==undefined?choices(fields.lastOutcomes,EXEC_OUTCOMES):POSITIVE_EXEC_OUTCOME,
      ...(lastOutcomesByCount&&{lastOutcomesByCount}),
      ...(selected&&{selected}),
    }
    if (stage === "base") result.base = { ...windows, long: choices(fields.long===undefined?defaults.long:fields.long, [0,...EXEC_LONG_COUNTS]), ...(fields.preferTpWindows===true?{preferTpWindows:true}:{}) }
    else result[stage] = { ...windows, long: choices(fields.long===undefined?defaults.long:Array.isArray(fields.long)?fields.long.map(value => value === 0 ? "none" : value):fields.long, childLongChoices(stage)) }
    const baseLong = stage === "base" ? Math.max(...result.base.long) : Math.max(...result[stage].long.map(choice => childLong(choice, Math.max(...result.base.long))))
    const required = selected ? selected.reduce((n, item) => Math.max(n, item.long + item.short + item.last), 0)
      : baseLong + short.at(-1)! + Math.max(...last)
    if (required > maxSamples) throw new Error(`Exec ${stage} windows exceed retained samples`)
  }
  return result
}

/** A tagged TP may explicitly replace the shared Base fallback, which remains
 * mandatory for all unlisted geometries. Post-Base windows stay additive. */
export function selectedBaseWindows(base:ExecWindows['base'],tpStep?:number):readonly SelectedWindow[] {
  const rows=base.selected??[]
  return base.preferTpWindows&&tpStep!==undefined&&rows.some(r=>r.tpStep===tpStep)
    ? rows.filter(r=>r.tpStep===tpStep) : rows.filter(r=>r.tpStep===undefined||r.tpStep===tpStep)
}

/** Optional TP restricts the count to routes applicable to that geometry. */
export function execPathCount(windows: ExecWindows, tpStep?: number): number {
  if (tpStep === undefined) {
    const tags = new Set(EXEC_EVALUATION_STAGES.flatMap(stage =>
      windows[stage].selected?.flatMap(w => w.tpStep === undefined ? [] : [w.tpStep]) ?? []))
    if (tags.size) {
      // Shared routes occur in every step. Count them only once.
      const shared = execPathCount(windows, 0)
      let total = shared
      for (const tag of tags) total += execPathCount(windows, tag) -
        (windows.base.preferTpWindows&&windows.base.selected?.some(w=>w.tpStep===tag)?0:shared)
      return total
    }
  }
  // An inherited zero and "none" describe the same child under a direct root.
  let total=0
  for(const root of windows.base.long){
    let paths=1
    for(const stage of EXEC_EVALUATION_STAGES){
      const w=windows[stage]
      if(w.selected?.length){
        paths*=stage==="base"?selectedBaseWindows(windows.base,tpStep).filter(item=>item.long===root).length:
          w.selected.filter(item=>item.tpStep===undefined||item.tpStep===tpStep).length
        continue
      }
      if(stage==="base"&&root===0)continue
      const longs=stage==="base"?[root]:new Set(windows[stage].long.map(choice=>childLong(choice,root)))
      let variants=0
      for(const long of longs)for(const short of w.short)for(const last of w.last){
        variants+=long+short+last===0?1:execShortOutcomesForCount(w,short).length*execLastOutcomesForCount(w,last).length
      }
      paths*=variants
    }
    total+=paths
  }
  return total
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

/** Outcomes of one last-window width. A width named in `lastOutcomesByCount` uses that list; every other width uses the stage list. */
export function execLastOutcomesForCount(windows: ShortLast, last: number): readonly Polarity[] {
  const outcomes = windows.lastOutcomesByCount?.[last] ?? execLastOutcomes(windows)
  // Last 0 reads no close, so its outcome cannot differ: one Set, not two identical ones.
  return last === 0 && outcomes.length > 1 ? POSITIVE_EXEC_OUTCOME : outcomes
}

export function execBlockPolicy(long: number, short: number, last: number, shortPolarity:Polarity="positive",minimalPolarity:Polarity="positive",shortMinWins?:number,pause?:number,next?:number): BlockPolicy {
  return { long, short, minimal: last, shortPolarity, minimalPolarity, lastRequiresPF: true, ...(shortMinWins&&{shortMinWins}), ...(pause?{pause}:{}), ...(next?{next}:{}) }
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

/** Comparison only. Preserve the measured lanes and add the December 8 Base and Short-only path. */
export function comparisonWindows(): ExecWindows {
  const child = { selected: [...BEST_CHILD_WINDOWS,
    {long:0,short:4,last:0}, {long:0,short:5,last:1,minimalPolarity:"negative"}] }
  return checkExecWindows({
    base: {selected:[...BEST_PROCESS_WINDOWS, ...MEASURED_BASE_WINDOWS,
      {long:10,short:8,last:1,minimalPolarity:"negative"}]},
    main:child, real:child, exec:child,
  })
}

/** Signed counts encode polarity only while defining a grid. Zero has one identity. */
export function signedWindow(long:number, short:number, last:number, pause=0, next=0): SelectedWindow {
  return {long, short:Math.abs(short), last:Math.abs(last),
    shortPolarity:short<0?"negative":"positive",minimalPolarity:last<0?"negative":"positive",
    ...(pause?{pause}:{}), ...(next?{next}:{})}
}

/** Enumerate one stage at a time for research, without constructing its Cartesian descendants. */
export function researchWindows(stage:EvaluationStage, includePause=false, includeNext=false): SelectedWindow[] {
  const result:SelectedWindow[]=[signedWindow(0,0,0)]
  for(const long of stage==="base"?[10,20,30,40,50]:[0,10,20])
    for(const short of [0,4,8,12,-4,-8])for(const last of [0,1,2,3,4,5,-1,-2,-3,...(includeNext?[-4,-5]:[])]){
      if(!long&&!short&&!last)continue
      for(let pause=0;pause<=(includePause&&last?5:0);pause++)result.push(signedWindow(long,short,last,pause))
      if(includeNext && last)for(let next=1;next<=5;next++)result.push(signedWindow(long,short,last,0,next))
    }
  return result
}
