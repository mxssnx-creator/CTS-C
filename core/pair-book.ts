import { LOW_RANGE_IDS } from "../shared/cts-indications/low-range-catalog"
import { SIGNALS_BY_ID } from "../shared/cts-indications/signals-catalog"
import { DEFAULT_WINNING_PAIRS } from "./default-selection"

/**
 * A pair book lists exact `source|range|tpStep|slStep` sets. A fifth field pins the signal timeframe in minutes;
 * without it the pair trades every selected timeframe. Used by the catalog and by the browser editor.
 */
export type Pair = { source: string; range: string; tp: number; sl: number; frame?: number }
const lowRangeIds: ReadonlySet<string> = new Set(LOW_RANGE_IDS)

export function parsePair(text: string): Pair {
  const [source, range, tp, sl, frame] = text.split("|")
  return { source, range, tp: Number(tp), sl: Number(sl), ...(frame !== undefined && { frame: Number(frame) }) }
}
export const pairKey = ({ source, range, tp, sl, frame }: Pair): string => `${source}|${range}|${tp}|${sl}${frame === undefined ? "" : `|${frame}`}`

/** Any of these keys is an explicit selection. Without one a step runtime trades the default book. */
export const SELECTION_KEYS = ["strategyEnabledRanges", "strategyIndicationTypes", "strategyRangeTpSteps", "strategyRangeSlSteps", "strategyIndicationSources", "strategySignalsSources", "strategyLowRangeSources", "strategyWinningPairs"] as const

/** The exact ranges, sources and steps of a book, so a selection made of nothing but pairs describes itself. */
export function pairSelection(pairs: readonly string[] = DEFAULT_WINNING_PAIRS): Record<string, unknown> {
  const parsed = pairs.map(parsePair), tp: Record<string, number[]> = {}, sl: Record<string, number[]> = {}
  const named = new Set<string>(), signals = new Set<string>(), lowRange = new Set<string>(), ranges = new Set<string>()
  for (const row of parsed) {
    const takeProfits = tp[row.range] ??= [], stops = sl[row.range] ??= []
    if (!takeProfits.includes(row.tp)) takeProfits.push(row.tp)
    if (!stops.includes(row.sl)) stops.push(row.sl)
    ranges.add(row.range)
    ;(lowRangeIds.has(row.source) ? lowRange : SIGNALS_BY_ID.has(row.source) ? signals : named).add(row.source)
  }
  const kinds = new Set<string>([...named].map(source => source.startsWith("relate-") ? "Relate" : source.startsWith("trend-reversal-") ? "Trend-Reversal" : source.startsWith("inverse-") ? "Inverse" : "Tactic"))
  return {
    strategyEnabledRanges: [...ranges],
    strategyIndicationTypes: [...["Tactic", "Inverse", "Trend-Reversal", "Relate"].filter(kind => kinds.has(kind)), ...(signals.size ? ["Signals"] : []), ...(lowRange.size ? ["Low-Range"] : [])],
    ...(named.size ? { strategyIndicationSources: [...named] } : {}),
    ...(signals.size ? { strategySignalsSources: [...signals] } : {}),
    ...(lowRange.size ? { strategyLowRangeSources: [...lowRange] } : {}),
    strategyRangeTpSteps: tp, strategyRangeSlSteps: sl, strategyWinningPairs: [...pairs],
  }
}

/** Selection of a step catalog that names no selection, or names only its pairs. Undefined when the caller chose a grid. */
export function impliedSelection(settings: Record<string, unknown>): Record<string, unknown> | undefined {
  if (SELECTION_KEYS.some(key => key !== "strategyWinningPairs" && settings[key] !== undefined)) return
  const pairs = settings.strategyWinningPairs
  if (pairs === undefined) return pairSelection()
  return Array.isArray(pairs) && pairs.length ? pairSelection(pairs.map(String)) : undefined
}

/** Timeframes a book trades and the exact membership test. */
export function pairFilter(pairs: readonly string[], frames: readonly number[]) {
  const set = new Set(pairs), selected = new Set(frames)
  return {
    frames: [...new Set([...frames, ...pairs.map(parsePair).flatMap(pair => pair.frame ?? [])])],
    has: (source: string | undefined, range: string, tp: number, sl: number, frame: number) =>
      set.has(`${source}|${range}|${tp}|${sl}|${frame}`) || selected.has(frame) && set.has(`${source}|${range}|${tp}|${sl}`),
  }
}

/** An input that names only pairs, such as a book from `research-data/`, brings the lists those pairs need. */
export function completeBook(input: Record<string, unknown>): Record<string, unknown> {
  const pairs = input.strategyWinningPairs
  return Array.isArray(pairs) && pairs.length && !SELECTION_KEYS.some(key => input[key] !== undefined) ? { ...pairSelection(pairs.map(String)), ...input } : input
}

/**
 * A draft after an edit. A pair book that is not itself edited survives an edit that only takes values away: it then trades the pairs that
 * are left. An edit that names something outside the book, or a preset that chooses several lists at once, asks for the grid
 * of those lists, which a remaining book would silently reduce to nothing.
 */
export function editSelection<T extends Record<string, unknown>>(before: T, after: T): T {
  const pairs = before.strategyWinningPairs
  if (after.strategyWinningPairs !== pairs || !Array.isArray(pairs) || !pairs.length) return after
  const changed = SELECTION_KEYS.filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
  if (!changed.length || changed.length === 1 && narrowed(before[changed[0]], after[changed[0]])) return after
  return { ...after, strategyWinningPairs: [] }
}
function narrowed(before: unknown, after: unknown): boolean {
  if (Array.isArray(before) && Array.isArray(after)) return after.every(value => before.includes(value))
  if (!before || !after || typeof before !== "object" || typeof after !== "object") return false
  return Object.entries(after).every(([key, value]) => narrowed((before as Record<string, unknown>)[key], value))
}
