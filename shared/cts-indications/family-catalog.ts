/** Relate, Break and the General-range families as catalog rows. No series math. */
import { RELATE_CONFIG_IDS } from "./origin/indications/relate-ids.ts"
import { BREAK_CONFIG_IDS } from "./origin/indications/break-config.ts"

/** Confluence, regime, session and market-relation ids from range-families.ts. */
export const RANGE_FAMILY_IDS = [
  "cfl-trend-20", "cfl-trend-50",
  "cfl-break-20", "cfl-break-55",
  "htfpb-4", "htfpb-8",
  "rgm-20", "rgm-50",
  "cmpx-100", "cmpx-250",
  "orb-asia", "orb-eu", "orb-us",
  "rel-str-12", "rel-str-48",
  "rel-div-12", "rel-div-48",
] as const

export const RELATE_SOURCES = RELATE_CONFIG_IDS.map((id) => ({ id, kind: "relate" as const }))
/** Break and the range families trade as Tactic sources once a screen keeps them. */
export const FAMILY_TACTIC_SOURCES = [
  ...BREAK_CONFIG_IDS.map((id) => ({ id, kind: "tactic" as const })),
  ...RANGE_FAMILY_IDS.map((id) => ({ id, kind: "tactic" as const })),
]
