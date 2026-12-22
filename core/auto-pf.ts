export const AUTO_PF_DEFAULTS = {
  autoPfEnabled: true,
  autoPfMode: "set-history",
  autoPfFallback: 1,
  autoPfMinSamples: 16,
  autoPfHistory: 40,
  /** How much weak older history raises the floor of the same Set. .5 (formerly .75): `docs/STAGE-FEED-AUTO-PF-20261222.md`. */
  autoPfAdjustment: .5,
  /** Closes of a Set between two Auto PF calculations: the calibration is made once the minimum exists, then kept for this many closes. 1 = every close. */
  autoPfRecalcEvery: 16,
  autoPfRatio: .2,
  autoPfMax: 2,
} as const

/** Settings saved without an adjustment keep the one they were running with. */
export const SAVED_AUTO_PF_ADJUSTMENT = .75

export interface AutoPfPolicy {
  readonly fallback: number
  readonly minSamples: number
  readonly history: number
  readonly adjustment: number
  readonly cap: number
  /** Pause between calculations, in closes of the Set. */
  readonly recalcEvery?: number
}

export type AutoPfEvidence =
  | { mode: "fallback"; samples: number }
  | { mode: "set-history"; samples: number; profit: number; loss: number }

export function autoPfPolicy(settings: Record<string, unknown>): AutoPfPolicy | undefined {
  const { autoPfEnabled, autoPfMode = "tp-distance" } = settings
  if (autoPfEnabled !== undefined && typeof autoPfEnabled !== "boolean") throw new Error("Invalid Auto PF enabled")
  if (autoPfMode !== "tp-distance" && autoPfMode !== "set-history") throw new Error("Invalid Auto PF mode")
  const number = (key: keyof typeof AUTO_PF_DEFAULTS, min: number, max: number, integer = false) => {
    const value = Number(settings[key] ?? (key === "autoPfAdjustment" ? SAVED_AUTO_PF_ADJUSTMENT : AUTO_PF_DEFAULTS[key]))
    if (!Number.isFinite(value) || value < min || value > max || integer && !Number.isInteger(value)) throw new Error(`Invalid Auto PF setting: ${key}`)
    return value
  }
  const cap = number("autoPfMax", 1, 10)
  number("autoPfRatio", 0, 2)
  if (autoPfMode === "tp-distance") return
  const fallback = number("autoPfFallback", 1, cap)
  const history = number("autoPfHistory", 3, 250, true)
  const minSamples = number("autoPfMinSamples", 3, history, true)
  const adjustment = number("autoPfAdjustment", 0, 4)
  const recalcEvery = number("autoPfRecalcEvery", 1, 250, true)
  if (autoPfEnabled) return Object.freeze({ fallback, minSamples, history, adjustment, cap, recalcEvery })
}

/** The Auto PF values one range or TP step may set for itself. Names match the policy; bounds are those of the global settings. */
export const AUTO_PF_STEP_FIELDS = {
  fallback: "autoPfFallback", minSamples: "autoPfMinSamples", history: "autoPfHistory",
  adjustment: "autoPfAdjustment", recalcEvery: "autoPfRecalcEvery", max: "autoPfMax",
} as const
export type AutoPfByTp = Record<string, Partial<Record<keyof typeof AUTO_PF_STEP_FIELDS, number>>>
const AUTO_PF_TP_KEY = /^(?:Micro|Minimal|Short|Normal|Long|Wide|Low-Range)(?::[1-9]\d{0,3})?$/

/** Auto PF by TP step: `Range:step` or `Range` keys, each with only the values that differ from the global ones. */
export function checkAutoPfByTp(raw: unknown): AutoPfByTp {
  const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  if (!plain(raw)) throw new Error("Invalid Auto PF by TP step")
  const result: AutoPfByTp = {}
  for (const key of Object.keys(raw).sort()) {
    const row = raw[key]
    if (!AUTO_PF_TP_KEY.test(key) || !plain(row) || !Object.keys(row).length) throw new Error(`Invalid Auto PF by TP step: ${key}`)
    const clean: AutoPfByTp[string] = {}
    for (const field of Object.keys(row)) if (!Object.hasOwn(AUTO_PF_STEP_FIELDS, field)) throw new Error(`Unknown Auto PF value ${field} for ${key}`)
    for (const field of Object.keys(AUTO_PF_STEP_FIELDS) as (keyof typeof AUTO_PF_STEP_FIELDS)[]) if (row[field] !== undefined) {
      if (typeof row[field] !== "number") throw new Error(`Invalid Auto PF value ${field} for ${key}`)
      clean[field] = row[field] as number
    }
    // A single row must also be valid beside the shipped values.
    autoPfPolicy({ ...AUTO_PF_DEFAULTS, ...stepValues(clean) })
    result[key] = clean
  }
  return result
}
const stepValues = (row: AutoPfByTp[string] | undefined) => Object.fromEntries(Object.entries(row ?? {})
  .map(([field, value]) => [AUTO_PF_STEP_FIELDS[field as keyof typeof AUTO_PF_STEP_FIELDS], value]))

/**
 * One policy per range and TP step: the global values, then the range's own, then the step's own. Every configuration
 * carries the policy it was resolved to in its identity, so changing one step never touches the evidence of another.
 */
export function autoPfPolicies(settings: Record<string, unknown>): (range: string, step: number) => AutoPfPolicy | undefined {
  const global = autoPfPolicy(settings)
  const rows = settings.autoPfByTp === undefined ? {} : checkAutoPfByTp(settings.autoPfByTp)
  if (!global || !Object.keys(rows).length) return () => global
  const cache = new Map<string, AutoPfPolicy | undefined>()
  // Reject a combination of global, range and step values that is invalid together, whether or not a config uses it.
  const resolve = (range: string, step?: number) => {
    const key = step === undefined ? range : `${range}:${step}`
    if (cache.has(key)) return cache.get(key)
    const own = step === undefined ? undefined : rows[key]
    const policy = rows[range] || own ? autoPfPolicy({ ...settings, ...stepValues(rows[range]), ...stepValues(own) }) : global
    cache.set(key, policy)
    return policy
  }
  for (const key of Object.keys(rows)) { const [range, step] = key.split(":"); resolve(range, step === undefined ? undefined : Number(step)) }
  return (range, step) => resolve(range, step)
}

const evidenceCache = new WeakMap<object, { policy: AutoPfPolicy; skip: number; boundary: number; value: AutoPfEvidence | undefined }>()
/**
 * Index zero is newest. Calibration only sees dated closes older than the decision window.
 *
 * With an `owner` (a Set's evidence with its close counter) the calibration is made at the close count of the last multiple of
 * `policy.recalcEvery` and kept until the next one: the closes after that boundary are skipped, so the value depends on the count
 * alone (a restart or a rebuilt history gives the same number) and is computed once per pause, not at every close and every gate.
 */
export function autoPfEvidence(policy: AutoPfPolicy | undefined, returns: readonly number[], skip: number, timedCount: number, owner?: { closedCount: number }): AutoPfEvidence | undefined {
  if (!policy) return
  const closed = owner?.closedCount ?? 0
  const every = policy.recalcEvery ?? 1
  const late = owner && every > 1 ? closed % every : 0
  const boundary = closed - late
  const cached = owner ? evidenceCache.get(owner) : undefined
  if (cached && cached.policy === policy && cached.skip === skip && cached.boundary === boundary) return cached.value
  const value = calibrate(policy, returns, skip + late, timedCount)
  if (owner && every > 1) evidenceCache.set(owner, { policy, skip, boundary, value })
  return value
}
function calibrate(policy: AutoPfPolicy, returns: readonly number[], skip: number, timedCount: number): AutoPfEvidence {
  const end = Math.min(skip + policy.history, timedCount, returns.length)
  let samples = 0, profit = 0, loss = 0
  for (let i = skip; i < end; i++) {
    const value = returns[i]
    if (!Number.isFinite(value)) break
    samples++
    profit += Math.max(0, value)
    loss += Math.max(0, -value)
    if (!Number.isFinite(profit) || !Number.isFinite(loss)) return { mode: "fallback", samples: 0 }
  }
  return samples >= policy.minSamples ? { mode: "set-history", samples, profit, loss } : { mode: "fallback", samples }
}

/** The fallback is a floor. Weak older returns increase the burden of current evidence. */
export function autoPfMinimum(policy: AutoPfPolicy | undefined, evidence: AutoPfEvidence | undefined): number {
  if (!policy) return 0
  if (evidence?.mode !== "set-history") return policy.fallback
  const historicPf = evidence.loss > 0 ? evidence.profit / evidence.loss : evidence.profit > 0 ? policy.fallback : 1
  return Math.min(policy.cap, policy.fallback + policy.adjustment * Math.max(0, policy.fallback - historicPf))
}

export function validAutoPfEvidence(policy: AutoPfPolicy | undefined, evidence: AutoPfEvidence | undefined): boolean {
  if (!policy) return evidence === undefined
  if (!evidence || !Number.isSafeInteger(evidence.samples) || evidence.samples < 0 || evidence.samples > policy.history) return false
  if (evidence.mode === "fallback") return evidence.samples < policy.minSamples
  return evidence.mode === "set-history" && evidence.samples >= policy.minSamples &&
    Number.isFinite(evidence.profit) && evidence.profit >= 0 && Number.isFinite(evidence.loss) && evidence.loss >= 0
}
