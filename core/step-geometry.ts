/**
 * Static step geometry. One step is `stepUnitPct` percent of the entry price (default 0.1 %), so a take-profit of
 * step 3 is a 0.3 % move. Stop, trailing start and trailing base distance use the same unit. Nothing here is a
 * ratio of the take-profit. The modeled round-trip cost is added to every distance, so a
 * configured step is the move beyond costs.
 *
 * Range grids (integers, in steps):
 *   Micro    TP 1-6   SL 1-12     Minimal  TP 5-10  SL 3-16     Short  TP 8-14  SL 4-20
 * Trailing (every range): base distance 1-6, 8, 10, 12, start 1-6, 8, dynamic ratio 0.2-0.6 step 0.1 (default 0.5).
 *
 * Trailing keeps TP and SL in force ("bracket"). It arms once the peak move reaches the start distance:
 *   fixed    the stop follows every new peak at the constant base distance.
 *   dynamic  the stop moves in steps from an anchor (the peak at its last update). Its range is the larger of the base
 *            distance and ratio x the move from the open, and it moves only after price advanced past the anchor by
 *            ratio x that range (the ratio of the distance between peak and stop). One ratio drives both, as in the
 *            Signal dynamic trailing of CTS-K-N (positive market-move ratio and update ratio of stop range).
 * Variants that cannot behave differently from the plain bracket are not generated: a start at or above the TP, or a
 * base distance so far beyond the stop that the trailing stop cannot rise above the initial stop before the TP fills.
 */
import type { ExitMode, StrategyRange } from "./types"

export const STEP_UNIT_DEFAULT_PCT = 0.1
export const STEP_UNIT_MIN_PCT = STEP_UNIT_DEFAULT_PCT
export const STEP_UNIT_MAX_PCT = STEP_UNIT_DEFAULT_PCT

export const STEP_EXIT_MODES = ["fixed", "bracket-trail-fixed", "bracket-trail-dynamic"] as const satisfies readonly ExitMode[]
export type StepExitMode = typeof STEP_EXIT_MODES[number]
export const isBracketTrail = (mode: ExitMode | undefined): mode is "bracket-trail-fixed" | "bracket-trail-dynamic" =>
  mode === "bracket-trail-fixed" || mode === "bracket-trail-dynamic"

const grid = (from: number, to: number, by = 1): number[] => {
  const out: number[] = []
  for (let i = 0; from + i * by <= to + 1e-9; i++) out.push(Math.round((from + i * by) * 1e6) / 1e6)
  return out
}

export const STEP_RANGES = ["Micro", "Minimal", "Short", "Normal", "Long", "Wide", "Low-Range"] as const satisfies readonly StrategyRange[]
/** Complete selectable grids. Micro, Minimal and Short are the operator's ranges; the wider ranges use coarser stop ladders. */
export const STEP_DOMAIN: Record<StrategyRange, { tp: readonly number[]; sl: readonly number[] }> = {
  Micro: { tp: grid(1, 6), sl: grid(1, 12) },
  Minimal: { tp: grid(5, 10), sl: grid(3, 16) },
  Short: { tp: grid(8, 14), sl: grid(4, 20) },
  Normal: { tp: grid(12, 20), sl: grid(6, 30, 2) },
  Long: { tp: grid(20, 30), sl: grid(10, 40, 2) },
  Wide: { tp: grid(30, 40), sl: grid(15, 60, 5) },
  "Low-Range": { tp: grid(1, 6), sl: grid(1, 12) },
}
/**
 * Selection of a saved configuration that names no steps for a range (a new runtime also gets Micro TP 1, see
 * STEP_DEFAULT_TP_SETTING): a balanced subset so a runtime stays light. The focus ranges (Micro,
 * Minimal, Short) get three or four take-profits and stops each, the wider ranges two.
 */
export const STEP_DEFAULT_SELECTION: Record<StrategyRange, { tp: readonly number[]; sl: readonly number[] }> = {
  Micro: { tp: [2, 3, 4, 6], sl: [2, 4, 8] },
  Minimal: { tp: [5, 7, 10], sl: [3, 6, 10] },
  Short: { tp: [8, 11, 14], sl: [4, 8, 12] },
  Normal: { tp: [12, 16], sl: [6, 12] },
  Long: { tp: [20, 26], sl: [10, 20] },
  Wide: { tp: [30, 36], sl: [15, 30] },
  "Low-Range": { tp: [2, 3, 4, 6], sl: [2, 4, 8] },
}

export const TRAIL_BASE_DOMAIN = [1,2,3,4,5,6,8,10,12]
export const TRAIL_START_DOMAIN = [1,2,3,4,5,6,8]
export const TRAIL_RATIO_DOMAIN = grid(0.2, 0.6, 0.1)
export const TRAIL_RATIO_DEFAULT = 0.5
export const TRAIL_BASE_DEFAULT = [4]
export const TRAIL_START_DEFAULT = [2]

/**
 * Fitted trailing: a trailing Set starts at half of its own take-profit and keeps its own stop distance. One fixed start and
 * distance for every target cut the wide ranges short: PF .75 -> .91 and .88 -> 1.04 on two periods and 28 markets with the
 * same entries (`docs/trend-break-research.md`). Explicit start or distance lists keep the listed steps.
 */
export const fittedTrail = (tpStep: number, slStep: number) => ({ startStep: Math.max(1, Math.round(tpStep / 2)), baseStep: slStep })
export const usesFittedTrail = (settings: Record<string, unknown>): boolean =>
  (settings.strategyTrailFit ?? (settings.strategyTrailBaseSteps === undefined && settings.strategyTrailStartSteps === undefined)) === true

/**
 * Overall limit on how wide a stop may be next to its take-profit: SL distance <= ratio x TP distance, both measured in
 * percent of the price with the round-trip cost already added. With a ratio of 2.5 a 1 % take-profit never carries a stop
 * wider than 2.5 %. It applies to every geometry and every range; a pair above the limit is never generated.
 */
export const MAX_SL_TP_RATIO = { min: 0.5, max: 4, step: 0.1, default: 2.5 } as const
export function checkMaxSlTpRatio(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") return MAX_SL_TP_RATIO.default
  const ratio = Number(raw)
  if (!Number.isFinite(ratio) || ratio < MAX_SL_TP_RATIO.min - 1e-9 || ratio > MAX_SL_TP_RATIO.max + 1e-9 || Math.abs(ratio * 10 - Math.round(ratio * 10)) > 1e-9) {
    throw new Error(`strategyMaxSlTpRatio must be ${MAX_SL_TP_RATIO.min}-${MAX_SL_TP_RATIO.max} in steps of ${MAX_SL_TP_RATIO.step}`)
  }
  return Math.round(ratio * 10) / 10
}
/** True when a stop of `slPct` is allowed next to a take-profit of `tpPct` (same unit) under the overall ratio limit. */
export const slWithinCap = (tpPct: number, slPct: number, maxRatio: number): boolean => slPct <= tpPct * maxRatio * (1 + 1e-9)

export type RangeSteps = Partial<Record<StrategyRange, readonly number[]>>
export interface StepSettings {
  unitPct: number
  addsCosts: boolean
  tp: Record<StrategyRange, readonly number[]>
  sl: Record<StrategyRange, readonly number[]>
  trailBase: readonly number[]
  trailStart: readonly number[]
  trailRatios: readonly number[]
  /** Start and distance follow each take-profit and stop instead of the two lists. */
  trailFit: boolean
  /** Overall limit: SL distance <= maxSlTpRatio x TP distance (see `MAX_SL_TP_RATIO`). */
  maxSlTpRatio: number
}
export interface StepGeometry {
  range: StrategyRange
  tpStep: number
  slStep: number
  exitMode: StepExitMode
  trail?: { startStep: number; baseStep: number; ratio?: number }
}

const asArray = (raw: unknown, name: string): unknown[] => {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw
  if (!Array.isArray(parsed)) throw new Error(`${name} must be an array`)
  return parsed
}
const asObject = (raw: unknown, name: string): Record<string, unknown> => {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${name} must be an object keyed by range`)
  return parsed as Record<string, unknown>
}
function pick(raw: unknown, name: string, domain: readonly number[], fallback: readonly number[]): number[] {
  if (raw === undefined || raw === null || raw === "") return [...fallback]
  const values = asArray(raw, name).map(Number)
  if (new Set(values).size !== values.length) throw new Error(`${name} must not repeat a step`)
  for (const value of values) {
    if (!domain.some(candidate => Math.abs(candidate - value) < 1e-9)) throw new Error(`${name} accepts ${domain[0]}-${domain.at(-1)} only`)
  }
  return [...values].sort((a, b) => a - b)
}
export function checkRangeSteps(raw: unknown, name: string, key: "tp" | "sl"): Record<StrategyRange, readonly number[]> {
  const given = raw === undefined || raw === null || raw === "" ? {} : asObject(raw, name)
  for (const range of Object.keys(given)) if (!(STEP_RANGES as readonly string[]).includes(range)) throw new Error(`${name} has an unknown range`)
  return Object.fromEntries(STEP_RANGES.map(range => [range, pick(given[range], `${name}.${range}`, STEP_DOMAIN[range][key], STEP_DEFAULT_SELECTION[range][key])])) as unknown as Record<StrategyRange, readonly number[]>
}

/** Reads and validates the step settings. Never reads the legacy cost-ratio keys. */
export function checkStepSettings(settings: Record<string, unknown>): StepSettings {
  const unitPct = STEP_UNIT_DEFAULT_PCT
  if (settings.stepAddsCosts !== undefined && typeof settings.stepAddsCosts !== "boolean") throw new Error("stepAddsCosts must be boolean")
  if (settings.strategyTrailFit !== undefined && typeof settings.strategyTrailFit !== "boolean") throw new Error("strategyTrailFit must be boolean")
  const ratios = pick(settings.strategyTrailRatios, "strategyTrailRatios", TRAIL_RATIO_DOMAIN, [TRAIL_RATIO_DEFAULT])
  return {
    unitPct, addsCosts: true,
    tp: checkRangeSteps(settings.strategyRangeTpSteps, "strategyRangeTpSteps", "tp"),
    sl: checkRangeSteps(settings.strategyRangeSlSteps, "strategyRangeSlSteps", "sl"),
    trailBase: pick(settings.strategyTrailBaseSteps, "strategyTrailBaseSteps", TRAIL_BASE_DOMAIN, TRAIL_BASE_DEFAULT),
    trailStart: pick(settings.strategyTrailStartSteps, "strategyTrailStartSteps", TRAIL_START_DOMAIN, TRAIL_START_DEFAULT),
    trailRatios: ratios,
    trailFit: usesFittedTrail(settings),
    maxSlTpRatio: checkMaxSlTpRatio(settings.strategyMaxSlTpRatio),
  }
}

/**
 * A trailing stop starts at the initial stop and rises only once the peak move exceeds (base - stop). When that
 * threshold is at or beyond the take-profit, the trail can never act: the geometry would repeat the plain bracket.
 * Costs add the same amount to base and stop, so they cancel; only the take-profit carries them.
 */
export function trailCanAct(tpStep: number, slStep: number, baseStep: number, unitPct: number, extraPct: number): boolean {
  return baseStep - slStep < tpStep + extraPct / unitPct - 1e-9
}

/**
 * Every geometry of one range, in a stable order. A trailing variant is generated only when its start lies below
 * the take-profit (a start at or above the target can never act before the target fills) and its base distance can
 * act before the target (see `trailCanAct`). A stop wider than `maxSlTpRatio` x its take-profit is never generated.
 * `costPct` is the modeled round-trip cost in percent.
 */
export function stepGeometries(range: StrategyRange, steps: StepSettings, modes: readonly StepExitMode[], costPct = 0): StepGeometry[] {
  const out: StepGeometry[] = []
  const extra = costPct
  const distance = (step: number) => step * STEP_UNIT_DEFAULT_PCT + extra
  for (const tpStep of steps.tp[range]) for (const slStep of steps.sl[range]) {
    if (!slWithinCap(distance(tpStep), distance(slStep), steps.maxSlTpRatio)) continue
    if (modes.includes("fixed")) out.push({ range, tpStep, slStep, exitMode: "fixed" })
    const fitted = steps.trailFit ? fittedTrail(tpStep, slStep) : undefined
    for (const startStep of fitted ? [fitted.startStep] : steps.trailStart) {
      if (!(startStep < tpStep)) continue
      for (const baseStep of fitted ? [fitted.baseStep] : steps.trailBase) {
        if (!trailCanAct(tpStep, slStep, baseStep, STEP_UNIT_DEFAULT_PCT, extra)) continue
        if (modes.includes("bracket-trail-fixed")) out.push({ range, tpStep, slStep, exitMode: "bracket-trail-fixed", trail: { startStep, baseStep } })
        if (modes.includes("bracket-trail-dynamic")) for (const ratio of steps.trailRatios) {
          out.push({ range, tpStep, slStep, exitMode: "bracket-trail-dynamic", trail: { startStep, baseStep, ratio } })
        }
      }
    }
  }
  return out
}

export function checkStepExitModes(raw: unknown): StepExitMode[] {
  const modes = raw === undefined || raw === null || raw === "" ? [...STEP_EXIT_MODES] : asArray(raw, "strategyExitModes")
  const bad = modes.filter(mode => !(STEP_EXIT_MODES as readonly unknown[]).includes(mode))
  if (bad.length) throw new Error(`Step geometry supports ${STEP_EXIT_MODES.join(", ")}; ${String(bad[0])} needs the cost-ratio geometry`)
  return [...new Set(modes)] as StepExitMode[]
}

/** Distances in percent of the entry price for one geometry. `costPct` is the modeled round-trip cost in percent. */
export function stepDistances(geometry: StepGeometry, steps: Pick<StepSettings, "unitPct" | "addsCosts">, costPct: number) {
  const extra = costPct
  const pct = (step: number) => Math.round((step * STEP_UNIT_DEFAULT_PCT + extra) * 1e9) / 1e9
  return {
    takeProfitPct: pct(geometry.tpStep), stopLossPct: pct(geometry.slStep),
    ...(geometry.trail ? { trailStartPct: pct(geometry.trail.startStep), trailBasePct: pct(geometry.trail.baseStep), ...(geometry.trail.ratio !== undefined ? { trailRatio: geometry.trail.ratio } : {}) } : {}),
  }
}

/** Short, stable identity fragment used in configuration ids. */
export function stepModeCode(geometry: StepGeometry): string {
  if (!geometry.trail) return "fx"
  const { startStep, baseStep, ratio } = geometry.trail
  return geometry.exitMode === "bracket-trail-fixed" ? `tf-s${startStep}b${baseStep}` : `td-s${startStep}b${baseStep}r${Math.round((ratio ?? TRAIL_RATIO_DEFAULT) * 10)}`
}

export function stepGeometryCount(range: StrategyRange, steps: StepSettings, modes: readonly StepExitMode[], costPct = 0): number {
  return stepGeometries(range, steps, modes, costPct).length
}

/**
 * `steps`: static TP/SL/trailing distances in step units, the default.
 * `cost-ratio`: the earlier model (TP = cost x step, SL = TP x ratio), kept for saved research settings and fixtures
 * that pass `strategyTpSteps`, `strategySlRatios` or price distances without naming a geometry.
 */
export function strategyGeometry(settings: Record<string, unknown>): "steps" | "cost-ratio" {
  const named = settings.strategyGeometry
  if (named !== undefined) {
    if (named !== "steps" && named !== "cost-ratio") throw new Error("strategyGeometry must be steps or cost-ratio")
    return named
  }
  return settings.strategyTpSteps !== undefined || settings.strategySlRatios !== undefined || settings.strategyPriceDistancesEnabled === true || settings.strategyPriceDistancesEnabled === "true" ? "cost-ratio" : "steps"
}

/** Default selections as the settings objects the editor shows. */
export const SAVED_TP_SETTING: Record<string, number[]> = Object.fromEntries(STEP_RANGES.map(range => [range, [...STEP_DEFAULT_SELECTION[range].tp]]))
/** New runtimes evaluate Micro from TP 1. */
export const STEP_DEFAULT_TP_SETTING: Record<string, number[]> = { ...SAVED_TP_SETTING, Micro: [1, ...SAVED_TP_SETTING.Micro] }
export const STEP_DEFAULT_SL_SETTING: Record<string, number[]> = Object.fromEntries(STEP_RANGES.map(range => [range, [...STEP_DEFAULT_SELECTION[range].sl]]))

/**
 * Editor presets. `micro` is the high-frequency selection: the lowest take-profits and stops of Micro, Minimal and the
 * Low-Range coordination. `balanced` is the default selection. `full` is every step of every range and trailing value.
 */
export const STEP_PRESETS: Record<"micro" | "balanced" | "full", Record<string, unknown>> = {
  micro: {
    strategyRangeTpSteps: { ...STEP_DEFAULT_TP_SETTING, Micro: [1, 2, 3, 4, 5, 6], Minimal: [5, 6, 7], "Low-Range": [1, 2, 3, 4, 5, 6] },
    strategyRangeSlSteps: { ...STEP_DEFAULT_SL_SETTING, Micro: [1, 2, 3, 4, 6, 8, 12], Minimal: [3, 4, 6, 8], "Low-Range": [2, 3, 4, 6, 8, 12] },
    strategyTrailBaseSteps: [1, 2, 4, 6], strategyTrailStartSteps: [1, 2, 4], strategyTrailRatios: [0.5],
  },
  balanced: {
    strategyRangeTpSteps: structuredClone(STEP_DEFAULT_TP_SETTING), strategyRangeSlSteps: structuredClone(STEP_DEFAULT_SL_SETTING),
    strategyTrailBaseSteps: [...TRAIL_BASE_DEFAULT], strategyTrailStartSteps: [...TRAIL_START_DEFAULT], strategyTrailRatios: [TRAIL_RATIO_DEFAULT],
  },
  full: {
    strategyRangeTpSteps: Object.fromEntries(STEP_RANGES.map(range => [range, [...STEP_DOMAIN[range].tp]])),
    strategyRangeSlSteps: Object.fromEntries(STEP_RANGES.map(range => [range, [...STEP_DOMAIN[range].sl]])),
    strategyTrailBaseSteps: [...TRAIL_BASE_DOMAIN], strategyTrailStartSteps: [...TRAIL_START_DOMAIN], strategyTrailRatios: [...TRAIL_RATIO_DOMAIN],
  },
}

/** One fixed bracket per range and TP. Keep overlapping steps in separate ranges. */
export function allTpBrackets() {
  return {
    strategyGeometry: "steps",
    strategyPriceDistancesEnabled: false,
    strategyEnabledRanges: [...STEP_RANGES],
    strategyRangeTpSteps: Object.fromEntries(STEP_RANGES.map(range => [range, [...STEP_DOMAIN[range].tp]])),
    strategyRangeSlSteps: Object.fromEntries(STEP_RANGES.map(range => [range, [STEP_DOMAIN[range].sl[0]]])),
    strategyExitModes: ["fixed"],
  }
}
