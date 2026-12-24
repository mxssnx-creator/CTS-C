/** Stable Relate identities. Kept free of series math so Settings and the catalog can import them. */

export const RELATE_TIMEFRAMES = [1, 5, 15] as const
export const RELATE_SUBSETS = [
  [1],
  [5],
  [15],
  [1, 5],
  [1, 15],
  [5, 15],
  [1, 5, 15],
] as const

export const RELATE_MODES = [
  { id: "trend", label: "Trend", description: "Established EMA, ADX and directional-movement trend." },
  { id: "adaptive", label: "Adaptive", description: "Trend, pullback, range turn or confirmed breakout by regime." },
] as const
export type RelateMode = (typeof RELATE_MODES)[number]["id"]

export const RELATE_PROFILES = [
  {
    id: "guarded",
    label: "Guarded",
    priceDrawdownMax: 0.9,
    marketDrawdownMax: 0.9,
    lastActivityMin: 0.55,
    lastActivityMax: 2.25,
    activityPartMin: 0.65,
    activityChangeMin: 0.65,
    marketActivityMax: 3.0,
  },
  {
    id: "balanced",
    label: "Balanced",
    priceDrawdownMax: 1.7,
    marketDrawdownMax: 1.5,
    lastActivityMin: 0.8,
    lastActivityMax: 3.25,
    activityPartMin: 0.5,
    activityChangeMin: 0.5,
    marketActivityMax: 4.0,
  },
] as const
export type RelateProfile = (typeof RELATE_PROFILES)[number]["id"]

export const subsetCode = (tfs: readonly number[]) => tfs.join("x")
export const relateId = (tfs: readonly number[], mode: RelateMode, profile: RelateProfile, micro: boolean) =>
  `relate-${micro ? "mc-" : ""}${subsetCode(tfs)}-${mode}-${profile}`

/** Stable exact identities shared by Settings focus and the runtime registry. */
export const RELATE_CONFIG_IDS = RELATE_SUBSETS.flatMap((tfs) =>
  RELATE_MODES.flatMap((mode) =>
    RELATE_PROFILES.flatMap((profile) => [
      relateId(tfs, mode.id, profile.id, false),
      ...(Math.min(...tfs) >= 5 ? [relateId(tfs, mode.id, profile.id, true)] : []),
    ]),
  ),
)

export const isRelateInd = (base: string) => base.startsWith("relate-")
export const isRelateMicroInd = (base: string) => base.startsWith("relate-mc-")

/** The exact anchor lane for this relation: the smallest (fastest) timeframe in its subset. */
export function relateAnchorTf(base: string): number | null {
  if (!isRelateInd(base)) return null
  const match = /^relate-(?:mc-)?(1|5|15)(?:x(5|15))?(?:x(15))?-(?:trend|adaptive)-(?:guarded|balanced)$/.exec(base)
  if (!match) return null
  return Number(match[1])
}
