/** Normalize older replay-plan keys into the engine catalog before constructing a replay. */
import { isDeepStrictEqual } from "node:util"
const CATALOG_SETTING_KEYS = [
  "strategySignalsSources", "strategyLowRangeSources", "signalsMaxWindowDrawdownPct",
  "microMinSlDistancePct", "microMinTrailDistancePct", "microTrailRatio",
  "autoPfEnabled", "autoPfMode", "autoPfFallback", "autoPfMinSamples", "autoPfHistory",
  "autoPfRecalcEvery", "autoPfAdjustment", "autoPfRatio", "autoPfMax", "autoPfConfidence",
  "microTradeStream", "relationalVolumeRatios", "strategyIndicationSources",
  "strategyEnsembleSelections", "strategyCoordinationTuning", "strategyNormalEnabled",
  "strategyTrailingEnabled", "strategyProcessingByRange", "strategyEnabledRanges",
  "strategyTpSteps", "strategySlRatios", "strategyPriceDistancesEnabled",
  "strategyStopDistancePcts", "strategyTrailDistancePcts", "strategyLastNGrid",
  "strategyExecWindows", "strategyStageCoordinations", "strategyExitModes",
  "strategyGeometry", "strategyExecSingleEntry", "stepUnitPct", "tpStepMinPfMultiplier",
  "tpStepPfMultipliers", "tpStepMaxWindowDrawdownPct", "tpStepStagePfFloors",
  "stageMinPfGrowthFactor", "stepAddsCosts", "strategyMaxSlTpRatio",
  "strategyRangeTpSteps", "strategyRangeSlSteps", "strategyTrailBaseSteps",
  "strategyTrailStartSteps", "strategyTrailRatios", "strategyIndicationTypes",
  "strategyWinningPairs", "strategySignalPeriods", "strategyCoreSignalPeriods",
  "strategySignalTimeframes", "strategyTpFactor", "strategySlFactor",
  "strategyTrailRatio", "holdTimeFactor", "timingByTp", "adaptiveSetTiming",
  "cashPfGates", "makerFeePct", "takerFeePct", "slippagePctOfFees",
  "strategyTrendDcaEnabled", "strategySarDcaEnabled", "strategyRsiContinuationDcaEnabled",
  "strategyBreakoutContinuationDcaEnabled", "strategyTrendRecoveryDcaEnabled",
  "strategyBreakoutRecoveryDcaEnabled", "strategySar04DcaEnabled",
  "strategyInverseRecoveryDcaEnabled", "strategyActivityMomentumDcaEnabled",
]

export function normalizeReplaySettings(input: Record<string, unknown> = {}): Record<string, unknown> {
  const settings = structuredClone(input)
  const nested = settings.catalog
  if (nested !== undefined && (!nested || typeof nested !== "object" || Array.isArray(nested))) {
    throw new Error("Replay settings catalog must be an object")
  }
  const catalog: Record<string, unknown> = { ...(nested as Record<string, unknown> | undefined) }
  for (const key of CATALOG_SETTING_KEYS) {
    if (!Object.hasOwn(settings, key)) continue
    const legacyValue = settings[key]
    if (Object.hasOwn(catalog, key) && !isDeepStrictEqual(catalog[key], legacyValue)) {
      throw new Error(`Conflicting replay catalog setting: ${key}`)
    }
    catalog[key] = legacyValue
    delete settings[key]
  }
  settings.catalog = catalog
  return settings
}
