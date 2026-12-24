import { checkHoldByTp, DEFAULT_HOLD_BY_TP, type HoldByTp } from "./min-hold"
import { checkCoordinationTuning } from "./coordination-tuning"
import { checkEnsembleSelections, ensembleSelectionIndex } from "./ensemble-selection"
import {DEFAULT_STEP_MULTIPLIER, NEW_TP_STEP_PF_SLOPE, checkTpStepPfMultipliers} from "./stage-pf"
import {checkExecEndCounts,DEFAULT_EXEC_END_COUNTS,EXEC_END_COUNT_OPTIONS,checkTpEndWindows,type TpEndWindows} from "./tp-end"
import { TREND_BREAKOUT_SOURCES } from "../shared/cts-trend-breakout/signals.mjs"
import { REVERSAL_SOURCES } from "../shared/cts-reversal/reversal.ts"
import { checkStageCoordinations } from "./stage-branches"
import {checkBlockPolicy,type BlockPolicy} from "../shared/cts-lastn/blocks.ts";
import {relationalVolumeSettings,DEFAULT_RELATIONAL_VOLUME} from "../shared/cts-volume/ratios.ts";
import { PORTED_CATALOG, DEFAULT_TACTIC_SOURCES, DEFAULT_INVERSE_SOURCES } from "../shared/cts-indications/catalog.ts"
import {SIGNALS_CATALOG,DEFAULT_SIGNALS_SOURCES} from '../shared/cts-indications/signals-catalog'
import { strategyProcessing, validateProcessingByRange } from "./strategy-processing"
import { INDICATIONS as ALL_INDICATIONS, CORE_INDICATIONS, CORE_SIGNAL_PERIODS, indicationPeriods } from "./indications"
import { DEFAULT_EXIT_MODES, EXIT_MODES, type EngineSettings, type ExitMode, type StrategyRange } from "./types"
import { EXPANDED_CATALOG_MAX, STOP_DISTANCE_PCTS, TRAIL_DISTANCE_PCTS, SELECTABLE_STOP_DISTANCE_PCTS, SELECTABLE_TRAIL_DISTANCE_PCTS, legacyStopLoss, protectionVariants } from "./protection-grid"
import { STAGE_FEEDS, LAST_N_STAGES, DEFAULT_EXEC_END_WINDOW, DEFAULT_EXEC_MIN_PF, DEFAULT_EXEC_WINDOWS, checkExecWindows, checkLastNGrid, lastNVariantCount, type LastNGrid } from "./last-n-grid"
import { DEFAULT_LOW_RANGE_SOURCES, LOW_RANGE_IDS, LOW_RANGE_STEPS, LOW_RANGE_TIMEFRAMES } from "../shared/cts-indications/low-range-catalog.ts"
import { DEFAULT_STEP_AUTO } from "./step-evidence"
import { impliedSelection, pairFilter, pairKey } from "./pair-book"
import { DEFAULT_RELATE, DEFAULT_RELATE_AUTO, RELATE_START_LOSSES } from "./relate"
import { AUTO_PF_DEFAULTS, SAVED_AUTO_PF_ADJUSTMENT, autoPfPolicies, checkAutoPfByTp, type AutoPfByTp } from "./auto-pf"
import { DEFAULT_INVERSE_PICK, DEFAULT_RANGES, DEFAULT_SIGNALS_PICK, DEFAULT_TACTIC_PICK, DEFAULT_TYPES } from "./default-selection"
import { RESEARCH_TACTIC_SOURCES, SIGNAL_TIMEFRAMES, supportsTacticTimeframe } from "../shared/cts-indications/research-sources"
import { DEFAULT_WARMUP_CANDLES, MIN_WARMUP_CANDLES, MAX_WARMUP_CANDLES } from "./history-policy.mjs"
import { DEFAULT_EXEC_SINGLE_ENTRY, EXEC_PROFILES } from "./exec-profile"
import { INVERSE_CONTINUATION_SOURCES } from "../shared/cts-indications/inverse-sources"
import { FAMILY_TACTIC_SOURCES, RELATE_SOURCES } from "../shared/cts-indications/family-catalog"
import { resolveTradingCostPct } from "./metrics"
import {
  MAX_SL_TP_RATIO, usesFittedTrail, STEP_DOMAIN, STEP_EXIT_MODES, STEP_RANGES, STEP_DEFAULT_TP_SETTING, SAVED_TP_SETTING, STEP_DEFAULT_SL_SETTING, STEP_UNIT_DEFAULT_PCT, STEP_UNIT_MAX_PCT, STEP_UNIT_MIN_PCT,
  TRAIL_BASE_DEFAULT, TRAIL_BASE_DOMAIN, TRAIL_RATIO_DEFAULT, TRAIL_RATIO_DOMAIN, TRAIL_START_DEFAULT, TRAIL_START_DOMAIN,
  checkMaxSlTpRatio, checkRangeSteps, checkStepExitModes, checkStepSettings, isBracketTrail, slWithinCap, stepGeometries, strategyGeometry,
} from "./step-geometry"
import { UNIVERSE_DEFAULTS, UNIVERSE_SELECTIONS } from "./universe"

export const RANGES = ["Micro", "Minimal", "Short", "Normal", "Long", "Wide", "Low-Range"]
export const RANGE_BOUNDS = [5, 8, 12, 18, 24, 30]
export const STEPS = Array.from({ length: 29 }, (_, index) => index + 2)
export const RATIOS = Array.from({ length: 21 }, (_, index) => Number(((index + 2) * 0.1).toFixed(1)))
export const BALANCED_STEPS = [3, 5, 8, 12, 18, 24, 30]
export const BALANCED_RATIOS = [0.6, 1, 1.4]
export const MODES = [...EXIT_MODES]
export const INDICATIONS = [...ALL_INDICATIONS, "Relate"]
export const DEFAULTS: Record<string, unknown> = {
  relationalVolumeRatios: structuredClone(DEFAULT_RELATIONAL_VOLUME), strategyNormalEnabled: true, strategyTrailingEnabled: true, strategyProcessingByRange: {},
  stageGateMode: "exec-branches",
  strategyExecSingleEntry: DEFAULT_EXEC_SINGLE_ENTRY,
  ...Object.fromEntries(EXEC_PROFILES.map(profile=>[profile.setting,profile.enabledByDefault])),
  stageWindowScope: "shared", microStageWindowScope: "inherit",
  stageBlocks: {}, strategyLastNGrid: {}, strategyExecWindows: DEFAULT_EXEC_WINDOWS, strategyStageCoordinations: {},
  liveEntryMode: "independent",
  baseProfitFactor: 1, mainProfitFactor: 1, realProfitFactor: 1, execMinPF: DEFAULT_EXEC_MIN_PF, execEndWindow: DEFAULT_EXEC_END_WINDOW, execEndShort:0, execEndCounts: [...DEFAULT_EXEC_END_COUNTS], execEndMinPF: DEFAULT_EXEC_MIN_PF,
  tpStepMinPfMultiplier: NEW_TP_STEP_PF_SLOPE, stageMinPfGrowthFactor: 1, stageMinSamples:12, stageEdgeEnabled:false,
  /** Minimum PF per range; a listed range can only raise the TP-step and progressive stage floors. */
  tpEndWindows: {} as TpEndWindows,
  tpStepPfMultipliers: {} as Record<string,number>,
  /** Auto PF values of one range or TP step ("Short" or "Short:8"); unlisted steps use the global Auto PF values. */
  autoPfByTp: {} as AutoPfByTp,
  /** Maximum and minimum hold of one range or TP step ({"Micro":{"max":60,"min":"auto"}}); unlisted steps keep the range's native maximum and no minimum. */
  holdByTp: structuredClone(DEFAULT_HOLD_BY_TP) as HoldByTp,
  /** What an existing child Set collects: only entries its parent passes, or every entry of its parent (for the direct 0/0/0 Sets or for all). Extra entries are never funded or credited. */
  strategyStageFeed: "qualified" as (typeof STAGE_FEEDS)[number],
  rangeMinPF: {} as Record<string, number>,
  mainEvalPosCount: 8, realEvalPosCount: 8, prevPosWindow: 20,
  variantBlockEnabled: true, variantDcaEnabled: true, axisPrevEnabled: true,
  // Axis follows a reference lane with a good record (previous 8 closes at the stage PF) while it is still winning (last 3 sum positive):
  // in two independent 21-day walk-forwards (8 and 4 symbols) that scored PF 0.72 and 0.70 against the Normal lane's 0.56 and 0.64,
  // the "negative" half (buy the dip of a good lane) 0.38 and "any" 0.51. Small samples (650 and 736 Axis closes): `docs/step-geometry.md`.
  axisPrevious: 8, axisLast: 3, axisOutcome: "positive",axisReferenceStage:'same-stage',
  blockBehavior: "pyramid", blockSize: 3, blockPauseRounds: 1, blockMaxMultiplier: 3,
  ...AUTO_PF_DEFAULTS, microTradeStream: false,
  strategyPriceDistancesEnabled: false, strategyStopDistancePcts: STOP_DISTANCE_PCTS, strategyTrailDistancePcts: TRAIL_DISTANCE_PCTS,
  blockSteps: 3, blockMode: "shared", dcaSteps: 2, dcaDistancePct: 1, dcaMultiplier: 2,
  blockAutoEnabled: DEFAULT_STEP_AUTO.enabled, blockAutoLastN: DEFAULT_STEP_AUTO.lastN,
  blockAutoMinSamples: DEFAULT_STEP_AUTO.minSamples, blockAutoMinPF: DEFAULT_STEP_AUTO.minPF,
  dcaAutoEnabled: DEFAULT_STEP_AUTO.enabled, dcaAutoLastN: DEFAULT_STEP_AUTO.lastN,
  dcaAutoMinSamples: DEFAULT_STEP_AUTO.minSamples, dcaAutoMinPF: DEFAULT_STEP_AUTO.minPF,
  relateEnabled: DEFAULT_RELATE.enabled, relateSteps: DEFAULT_RELATE.steps, relateRatio: DEFAULT_RELATE.ratio,
  relateStepMode: DEFAULT_RELATE.stepMode, relateStartAfterLosses: [0],
  relateLastN: DEFAULT_RELATE.lastN, relateMinTrades: DEFAULT_RELATE.minTrades, relateMinPF: DEFAULT_RELATE.minPF,
  relateMaxMultiplier: DEFAULT_RELATE.maxMultiplier, relateMaxSlRatio: DEFAULT_RELATE.maxSlRatio,
  relateAutoEnabled: DEFAULT_RELATE_AUTO.enabled, relateAutoLastN: DEFAULT_RELATE_AUTO.lastN, relateAutoMinSamples: DEFAULT_RELATE_AUTO.minSamples,
  relateAutoMinPF: DEFAULT_RELATE_AUTO.minPF, relateAutoConfidence: DEFAULT_RELATE_AUTO.confidence, relateAutoInherit: DEFAULT_RELATE_AUTO.inherit,
  normalVolumeRatio: 1, axisVolumeRatio: 1, blockVolumeFactor: 1, dcaVolumeRatio: 1, relateVolumeRatio: 1,
  microTrailRatio: .5, microMinSlDistancePct: .1, microMinTrailDistancePct: .05, strategyTpFactor: 1, strategySlFactor: 1, strategyTrailRatio: 1, holdTimeFactor: 1, adaptiveSetTiming:false, cashPfGates:false,
  blockVolumeRatio: 0.2, makerFeePct: 0.02, takerFeePct: 0.05, slippagePctOfFees: 10,
  symbolCount: 100, historyCandles: DEFAULT_WARMUP_CANDLES, volumeFactor: 0.01, baseNotional: 100,
  symbolSelection: UNIVERSE_DEFAULTS.selection, symbolMinQuoteVolume: UNIVERSE_DEFAULTS.minQuoteVolume,
  strategyEnabledRanges: [...DEFAULT_RANGES], strategyTpSteps: BALANCED_STEPS, strategySlRatios: BALANCED_RATIOS,
  // Static step geometry (the default): one step is `stepUnitPct` percent of the market price, costs are added on top.
  strategyGeometry: "steps", stepUnitPct: STEP_UNIT_DEFAULT_PCT, stepAddsCosts: true, strategyMaxSlTpRatio: MAX_SL_TP_RATIO.default,
  strategyRangeTpSteps: structuredClone(STEP_DEFAULT_TP_SETTING), strategyRangeSlSteps: structuredClone(STEP_DEFAULT_SL_SETTING),
  strategyTrailBaseSteps: [...TRAIL_BASE_DEFAULT], strategyTrailStartSteps: [...TRAIL_START_DEFAULT], strategyTrailRatios: [TRAIL_RATIO_DEFAULT], strategyTrailFit: true,
  strategyExitModes: [...STEP_EXIT_MODES], strategyIndicationTypes: [...DEFAULT_TYPES],
  strategyIndicationSources:[...DEFAULT_TACTIC_PICK,...DEFAULT_INVERSE_PICK],strategyEnsembleSelections:[],strategyCoordinationTuning:[],
  strategyLowRangeSources:[...DEFAULT_LOW_RANGE_SOURCES],
  strategyWinningPairs:[],
  strategySignalPeriods:[20],strategyCoreSignalPeriods:[0],strategySignalTimeframes:[1],
  strategySignalsSources:[...DEFAULT_SIGNALS_PICK],signalsMaxWindowDrawdownPct:3,
}
export const NUMERIC_FIELDS = [
  { key: "baseProfitFactor", label: "Base minimum PF (1 = neutral; TP-step floor also applies)", min: 1, max: 999, step: 0.01 },
  { key: "mainProfitFactor", label: "Main minimum PF (at least the progressive floor)", min: 1, max: 999, step: 0.01 },
  { key: "realProfitFactor", label: "Real minimum PF (at least the progressive floor)", min: 1, max: 999, step: 0.01 },
  { key: "prevPosWindow", label: "Base completed samples", min: 1, max: 250, step: 1 },
  { key: "mainEvalPosCount", label: "Main completed samples", min: 1, max: 250, step: 1 },
  { key: "realEvalPosCount", label: "Real completed samples", min: 1, max: 250, step: 1 },
]
export const EXEC_PF_FIELD = { key: "execMinPF", label: "Exec → Live minimum PF", min: 1, max: 999, step: 0.01 }
export const EXEC_END_FIELDS = [
  { key: "execEndWindow", label: "Exec End gate switch (0 = off)", min: 0, max: 250, step: 1 },
  { key: "execEndShort", label: "Exec End Short (−8 to −1 negative, 0 off, 1 to 8 positive)", min: -8, max: 8, step: 1 },
  { key: "execEndMinPF", label: "Exec End minimum PF floor", min: 1, max: 999, step: 0.01 },
]
export const PF_POLICY_FIELDS = [
  { key: "stageMinPfGrowthFactor", label: "Stage PF growth factor (×10%; 1 = 10%)", min: 0, max: 10, step: 0.5 },
  { key: "stageMinSamples", label: "Minimum closed outcomes for each Set PF check", min: 1, max: 250, step: 1 },
]
export const COST_FIELDS = [
  { key: "makerFeePct", label: "Maker fee (%)", min: 0, max: 20, step: 0.001 },
  { key: "takerFeePct", label: "Taker fee (%)", min: 0, max: 20, step: 0.001 },
  { key: "slippagePctOfFees", label: "Slippage (% of fees)", min: 0, max: 100, step: 0.1 },
]
export const AUTO_PF_FIELDS = [
  {key:"autoPfFallback",label:"Sparse-history PF floor",min:1,max:10,step:.01},
  {key:"autoPfMinSamples",label:"Minimum prior closes per Set",min:3,max:250,step:1},
  {key:"autoPfHistory",label:"Maximum prior closes per Set",min:3,max:250,step:1},
  {key:"autoPfRecalcEvery",label:"Closes between Auto PF calculations per Set",min:1,max:250,step:1},
  {key:"autoPfAdjustment",label:"Adjustment for weak prior PF",min:0,max:4,step:.05},
  {key:"autoPfRatio",label:"Legacy PF slope per 1% TP",min:0,max:2,step:.05},
  {key:"autoPfMax",label:"Auto PF maximum",min:1,max:10,step:.01},
]
export const COORDINATION_FIELDS = [
  {key:"blockSize",label:"Positions per Block round",min:1,max:100,step:1},
  {key:"blockPauseRounds",label:"Pause rounds after net recovery",min:0,max:100,step:1},
  {key:"blockMaxMultiplier",label:"Maximum Block budget multiplier",min:1,max:10,step:.1},
  { key: "axisPrevious", label: "Axis previous samples", min: 1, max: 250, step: 1 },
  { key: "axisLast", label: "Axis recent samples", min: 1, max: 250, step: 1 },
  { key: "blockSteps", label: "Block maximum increase steps", min: 1, max: 20, step: 1 },
  { key: "blockVolumeRatio", label: "Block volume ratio", min: 0.01, max: 10, step: 0.01 },
  { key: "blockAutoLastN", label: "Block Auto recent observations", min: 3, max: 100, step: 1 },
  { key: "blockAutoMinSamples", label: "Block Auto minimum observations", min: 3, max: 100, step: 1 },
  { key: "blockAutoMinPF", label: "Block Auto minimum raise PF", min: 1.01, max: 10, step: .01 },
  { key: "dcaSteps", label: "DCA additions", min: 1, max: 20, step: 1 },
  { key: "dcaDistancePct", label: "DCA adverse distance (%)", min: 0.001, max: 100, step: 0.001 },
  { key: "dcaMultiplier", label: "DCA addition multiplier", min: 0.01, max: 10, step: 0.01 },
  { key: "dcaAutoLastN", label: "DCA Auto recent observations", min: 3, max: 100, step: 1 },
  { key: "dcaAutoMinSamples", label: "DCA Auto minimum observations", min: 3, max: 100, step: 1 },
  { key: "dcaAutoMinPF", label: "DCA Auto minimum add PF", min: 1.01, max: 10, step: .01 },
  { key: "relateSteps", label: "Relate steps N (most increases)", min: 2, max: 15, step: 1 },
  { key: "relateRatio", label: "Relate volume multiple per loss (2.5 = 2.5×, then 6.25×)", min: .2, max: 6, step: .1 },
  { key: "relateLastN", label: "Relate recent samples", min: 60, max: 250, step: 1 },
  { key: "relateMinTrades", label: "Relate minimum samples", min: 60, max: 250, step: 1 },
  { key: "relateMinPF", label: "Relate minimum PF", min: 1.01, max: 100, step: .01 },
  { key: "relateMaxMultiplier", label: "Relate maximum multiplier", min: 1, max: 8, step: .1 },
  { key: "relateMaxSlRatio", label: "Relate maximum SL-to-TP ratio", min: .01, max: .5, step: .01 },
  { key: "relateAutoLastN", label: "Relate Auto recent returns", min: 3, max: 100, step: 1 },
  { key: "relateAutoMinSamples", label: "Relate Auto minimum returns", min: 3, max: 100, step: 1 },
  { key: "relateAutoMinPF", label: "Relate Auto minimum PF", min: 1.01, max: 10, step: .01 },
  { key: "relateAutoConfidence", label: "Relate Auto confidence (standard errors)", min: 0, max: 3, step: .01 },
]
const WINDOW_SCOPES = ["context", "config", "both", "shared"] as const
const ENUM_FIELDS: Record<string, readonly string[]> = { strategyStageFeed:STAGE_FEEDS,strategyGeometry:["steps","cost-ratio"],autoPfMode:["set-history","tp-distance"],relateStepMode:["loss","wins"],blockBehavior:["pyramid","rounds"],liveEntryMode:['independent','real-mirror'],stageGateMode:['continuous-ancestors','processed-sets','parent-branches','exec-branches'],stageWindowScope:WINDOW_SCOPES,microStageWindowScope:["inherit",...WINDOW_SCOPES],axisReferenceStage:['base','same-stage','parent'],axisOutcome: ["any", "positive", "negative"], blockMode: ["shared", "additive"], symbolSelection: UNIVERSE_SELECTIONS }
export const EXECUTION_FIELDS = [
  { key: "symbolCount", label: "Symbols to scan", min: 1, max: 500, step: 1 },
  { key: "symbolMinQuoteVolume", label: "Minimum 24h traded value for the volatility ranking (USDT)", min: 0, max: 1_000_000_000_000, step: 1000 },
  { key: "historyCandles", label: "Warm-up candles per symbol", min: MIN_WARMUP_CANDLES, max: MAX_WARMUP_CANDLES, step: 1 },
  { key: "baseNotional", label: "Offline base notional; live sizing uses wallet balance (USDT)", min: 0.000001, max: 1_000_000_000, step: 0.000001 },
  { key: "volumeFactor", label: "Volume factor", min: 0.000001, max: 100, step: 0.000001 },
]
const ARRAY_FIELDS: Record<string, readonly (string | number)[]> = {
  execEndCounts: EXEC_END_COUNT_OPTIONS, relateStartAfterLosses: RELATE_START_LOSSES,
  strategyEnabledRanges: RANGES, strategyTpSteps: STEPS, strategySlRatios: RATIOS,
  strategyStopDistancePcts: SELECTABLE_STOP_DISTANCE_PCTS, strategyTrailDistancePcts: SELECTABLE_TRAIL_DISTANCE_PCTS,
  strategyExitModes: MODES, strategyIndicationTypes: INDICATIONS,
  strategyTrailBaseSteps: TRAIL_BASE_DOMAIN, strategyTrailStartSteps: TRAIL_START_DOMAIN, strategyTrailRatios: TRAIL_RATIO_DOMAIN,
  strategyIndicationSources:[...PORTED_CATALOG,...RESEARCH_TACTIC_SOURCES,...INVERSE_CONTINUATION_SOURCES,...REVERSAL_SOURCES,...TREND_BREAKOUT_SOURCES,...RELATE_SOURCES,...FAMILY_TACTIC_SOURCES].map(s=>s.id),
  strategyLowRangeSources:LOW_RANGE_IDS,
  strategySignalsSources:SIGNALS_CATALOG.map(s=>s.id),
  strategySignalPeriods:[10,14,20,40,60],strategyCoreSignalPeriods:CORE_SIGNAL_PERIODS,strategySignalTimeframes:SIGNAL_TIMEFRAMES,
}
export const FACTOR_FIELDS = [
  { key:"signalsMaxWindowDrawdownPct",label:"Signals gate return drawdown limit (pp; 0 = disabled)",min:0,max:50,step:.1 },
  { key:"microMinSlDistancePct", label:"Micro / Low-Range minimum SL (% of entry)",min:0,max:10,step:.01 },
  { key:"microMinTrailDistancePct", label:"Micro / Low-Range minimum trailing gap (% of entry)",min:0,max:10,step:.01 },
  { key:"microTrailRatio", label:"Micro / Low-Range trail width factor",min:.05,max:10,step:.05 },
  { key: "normalVolumeRatio", label: "Normal budget ratio", min: 0.001, max: 100, step: 0.001 },
  { key: "axisVolumeRatio", label: "Axis budget ratio", min: 0.001, max: 100, step: 0.001 },
  { key: "blockVolumeFactor", label: "Block budget ratio", min: 0.001, max: 100, step: 0.001 },
  { key: "dcaVolumeRatio", label: "DCA budget ratio", min: 0.001, max: 100, step: 0.001 },
  { key: "relateVolumeRatio", label: "Relate budget ratio", min: 0.001, max: 100, step: 0.001 },
  { key: "strategyTpFactor", label: "TP distance factor", min: 0.05, max: 10, step: 0.05 },
  { key: "strategySlFactor", label: "SL / TP ratio factor", min: 0.05, max: 10, step: 0.05 },
  { key: "strategyTrailRatio", label: "Trail / SL distance ratio", min: 0.05, max: 10, step: 0.05 },
  { key: "holdTimeFactor", label: "Maximum hold factor", min: 0.05, max: 10, step: 0.05 },
]
/** One step of every static TP, SL and trailing distance, in percent of the market price. */
export const STEP_FIELDS = [
  { key: "tpStepMinPfMultiplier", label: "TP-step PF slope (0–10; 0.5 = 5% of TP move)", min: 0, max: 10, step: 0.5 },
  { key: "stepUnitPct", label: "Step 1 = % of market price", min: STEP_UNIT_MIN_PCT, max: STEP_UNIT_MAX_PCT, step: 0.01 },
  { key: "strategyMaxSlTpRatio", label: "Max SL ÷ TP ratio (overall)", min: MAX_SL_TP_RATIO.min, max: MAX_SL_TP_RATIO.max, step: MAX_SL_TP_RATIO.step },
]
export const ALL_NUMERIC_FIELDS = [...AUTO_PF_FIELDS, ...NUMERIC_FIELDS, EXEC_PF_FIELD, ...EXEC_END_FIELDS, ...PF_POLICY_FIELDS, ...COST_FIELDS, ...EXECUTION_FIELDS, ...COORDINATION_FIELDS, ...FACTOR_FIELDS, ...STEP_FIELDS]

/**
 * Numeric settings can be much larger than their step (for example a wallet
 * balance is retained as the live base-notional hint). Checking the quotient
 * against a fixed tolerance loses low bits at that scale and rejects values
 * that are on the grid. Compare in value space with a small ULP-aware
 * tolerance, bounded well below half a step so genuinely off-grid input still
 * fails validation.
 */
function isOnNumericStep(value: number, field: { min: number; step: number }): boolean {
  const nearest = field.min + Math.round((value - field.min) / field.step) * field.step
  const floatingTolerance = Number.EPSILON * Math.max(1, Math.abs(value), Math.abs(nearest)) * 2
  const tolerance = Math.min(field.step * 0.25, floatingTolerance)
  return Math.abs(value - nearest) <= tolerance
}

const sourceKinds=new Map([...PORTED_CATALOG,...RESEARCH_TACTIC_SOURCES,...INVERSE_CONTINUATION_SOURCES,...REVERSAL_SOURCES,...TREND_BREAKOUT_SOURCES,...RELATE_SOURCES,...FAMILY_TACTIC_SOURCES].map(s=>[s.id,s.kind]))
const signalIds = new Set(SIGNALS_CATALOG.map(source => source.id))
function checkWinningPairs(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("Winning pairs must be a list of source|range|tp|sl.")
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== "string") throw new Error("Winning pairs must be source|range|tp|sl.")
    const [source, range, tpText, slText, frameText, extra] = item.split("|")
    const frame = frameText === undefined ? undefined : Number(frameText), tp = Number(tpText), sl = Number(slText)
    const domain = (STEP_RANGES as readonly string[]).includes(range) ? STEP_DOMAIN[range as StrategyRange] : undefined
    if (extra !== undefined || frame !== undefined && !SIGNAL_TIMEFRAMES.some(minutes => minutes === frame) || !source || !domain || !domain.tp.some(step => step === tp) || !domain.sl.some(step => step === sl)) {
      throw new Error(`Winning pair ${item} is not a known source on a legal step.`)
    }
    if (!sourceKinds.has(source) && !signalIds.has(source) && !LOW_RANGE_IDS.some(id => id === source)) throw new Error(`Unknown winning pair source ${source}.`)
    out.push(pairKey({ source, range, tp, sl, ...(frame !== undefined && { frame }) }))
  }
  if (new Set(out).size !== out.length) throw new Error("Winning pairs must be unique.")
  return out
}
/**
 * Size of the catalog restricted to exact pairs. The catalog itself needs `node:crypto` for its IDs, and this module is also part of the
 * browser editor, so the count follows the same filters here. `tests/winning-pair-count.test.ts` compares both.
 */
function winningPairCount(values: Record<string, unknown>, winningPairs: readonly string[]): number {
  const steps = checkStepSettings(values), modes = checkStepExitModes(values.strategyExitModes), book = pairFilter(winningPairs, values.strategySignalTimeframes as number[])
  const cost = resolveTradingCostPct({ makerFeePct: Number(values.makerFeePct), takerFeePct: Number(values.takerFeePct), slippagePctOfFees: Number(values.slippagePctOfFees) })
  const exact = ensembleSelectionIndex(values.strategyEnsembleSelections), frames = book.frames
  const picked = values.strategyIndicationSources as string[], lowRangeIds = new Set<string>(LOW_RANGE_IDS)
  const lowRangePairRanges = new Set(winningPairs.map(pair => pair.split("|")).filter(([source]) => lowRangeIds.has(source)).map(([, range]) => range))
  const families = (values.strategyIndicationTypes as string[]).flatMap(type => {
    const sources = type === "Signals" ? (values.strategySignalsSources ?? DEFAULT_SIGNALS_SOURCES) as string[]
      : type === "Low-Range" ? (values.strategyLowRangeSources ?? DEFAULT_LOW_RANGE_SOURCES) as string[]
      : ["Tactic", "Inverse", "Trend-Reversal", "Relate"].includes(type) ? picked.filter(id => sourceKinds.get(id) === type.toLowerCase()) : undefined
    if (sources && !sources.length) throw new Error(`Choose at least one ${type} source`)
    // A type without named sources cannot match a pair.
    return sources ? [{ type, sources, periods: indicationPeriods(type, values.strategySignalPeriods as number[], (values.strategyCoreSignalPeriods ?? [0]) as number[]).length }] : []
  })
  const allowed = (type: string, source: string, frame: number) => (type !== "Inverse" || [1, 5, 15].includes(frame)) && (type !== "Relate" || frame === 1) &&
    (type !== "Tactic" || supportsTacticTimeframe(source, frame)) && (!source.includes("trend-reversal-") || [1, 5, 15, 30].includes(frame)) &&
    (type !== "Low-Range" || LOW_RANGE_TIMEFRAMES.some(minutes => minutes === frame))
  let count = 0
  for (const range of values.strategyEnabledRanges as StrategyRange[]) {
    const exits = modes.filter(mode => mode === "fixed" || strategyProcessing(values, { range }).trailing)
    for (const { tpStep, slStep, exitMode } of stepGeometries(range, steps, exits, cost)) for (const { type, sources, periods } of families) {
      if (type === "Low-Range" && !lowRangePairRanges.has(range) && !(range === "Low-Range" && LOW_RANGE_STEPS.some(step => step === tpStep))) continue
      for (const source of sources) {
        count += periods * frames.filter(frame => book.has(source, range, tpStep, slStep, frame) && allowed(type, source, frame) &&
          (!exact.restricted(source) || exact.allows(source, range, tpStep, slStep, frame, exitMode))).length
      }
    }
  }
  return count
}
export function configurationCount(values: Record<string, unknown>) {
  const winningPairs = values.strategyWinningPairs
  if (strategyGeometry(values) === "steps" && Array.isArray(winningPairs) && winningPairs.length) {
    try {
      const count = winningPairCount(values, winningPairs.map(String))
      return values.stageGateMode === "exec-branches" ? count : count * lastNVariantCount((values.strategyLastNGrid ?? {}) as LastNGrid)
    } catch { return 0 }
  }
  const ranges = values.strategyEnabledRanges as string[]
  const types=values.strategyIndicationTypes as string[]
  // A draft selection can be empty while the operator is editing. The saved settings schema rejects it.
  let cells=0,lowRangeCells=0,exactEnsembleCells=0
  const exact=ensembleSelectionIndex(values.strategyEnsembleSelections)
  if(exact.rows.length&&strategyGeometry(values)!=="steps")return 0
  if (strategyGeometry(values) === "steps") {
    try {
      const steps = checkStepSettings(values), modes = checkStepExitModes(values.strategyExitModes)
      const cost = resolveTradingCostPct({ makerFeePct: Number(values.makerFeePct), takerFeePct: Number(values.takerFeePct), slippagePctOfFees: Number(values.slippagePctOfFees) })
      for (const range of ranges as StrategyRange[]) {
        const allowed = modes.filter(mode => mode === "fixed" || strategyProcessing(values, { range }).trailing)
        for (const geometry of stepGeometries(range, steps, allowed, cost)) {
          cells++
          if(types.includes("Tactic")&&geometry.exitMode==="fixed"){
            for(const r of exact.rows)if(r.range===range&&r.tp===geometry.tpStep&&r.sl===geometry.slStep&&
                (values.strategyIndicationSources as string[]).includes(r.source)&&(values.strategySignalTimeframes as number[]).includes(r.frame))exactEnsembleCells++
          }
          if (range === "Low-Range" && LOW_RANGE_STEPS.some(candidate => candidate === geometry.tpStep)) lowRangeCells++
        }
      }
    } catch { return 0 }
  } else {
    const price = { enabled: values.strategyPriceDistancesEnabled === true,
      stops: (values.strategyStopDistancePcts ?? STOP_DISTANCE_PCTS) as number[],
      trails: (values.strategyTrailDistancePcts ?? TRAIL_DISTANCE_PCTS) as number[] }
    const variants = new Map(ranges.map(range => [range, protectionVariants(range as StrategyRange,
      (values.strategyExitModes as ExitMode[]).filter(mode => mode === "fixed" || strategyProcessing(values, { range: range as StrategyRange }).trailing),
      values.strategySlRatios as number[], price, Number(values.microMinSlDistancePct ?? .1), Number(values.microMinTrailDistancePct ?? .05))]))
    // The overall SL/TP limit sees the same stop the catalog builds: cost x step take-profit, ratio x factor stop, Micro floor.
    let maxSlTp: number, cost: number
    try { maxSlTp = checkMaxSlTpRatio(values.strategyMaxSlTpRatio) } catch { return 0 }
    cost = resolveTradingCostPct({ makerFeePct: Number(values.makerFeePct), takerFeePct: Number(values.takerFeePct), slippagePctOfFees: Number(values.slippagePctOfFees) })
    const tpFactor = Number(values.strategyTpFactor ?? 1), slFactor = Number(values.strategySlFactor ?? 1), microMinSl = Number(values.microMinSlDistancePct ?? .1) / 100
    for(const step of values.strategyTpSteps as number[])for(const range of [RANGES[RANGE_BOUNDS.findIndex(bound=>step<=bound)],...(step<=8?["Low-Range"]:[])]){
      if(!ranges.includes(range))continue
      const tp = cost / 100 * step * tpFactor, micro = range === "Micro" || range === "Low-Range"
      const count = (variants.get(range) ?? []).filter(variant => slWithinCap(tp, legacyStopLoss(variant, tp, slFactor, micro ? microMinSl : 0), maxSlTp)).length
      cells += count
      if (range === "Low-Range" && LOW_RANGE_STEPS.some(candidate => candidate === step)) lowRangeCells += count
    }
  }
  const portedTypes=types.filter(t=>["Tactic","Inverse","Trend-Reversal","Relate"].includes(t))
  const sourceIds=values.strategyIndicationSources as string[]
  const timeframes = values.strategySignalTimeframes as number[]
  const extra=portedTypes.reduce((n,t)=>n+sourceIds.filter(id=>(sourceKinds.get(id)===t.toLowerCase()||(t==="Relate"&&sourceKinds.get(id)==="relate"))&&!exact.restricted(id))
    .reduce((sum,id)=>sum+timeframes.filter(tf=>t==='Relate'?tf===1:t==='Inverse'?[1,5,15].includes(tf):t==='Trend-Reversal'?[1,5,15,30].includes(tf):supportsTacticTimeframe(id,tf)).length,0),0)
  const signalSources=(values.strategySignalsSources??DEFAULT_SIGNALS_SOURCES) as string[]
  const signals=types.includes("Signals") ? signalSources.reduce((n,id) =>
    n + timeframes.filter(tf => !id.startsWith("sig-trend-reversal-") || [1,5,15,30].includes(tf)).length, 0) : 0
  const hasLowRange = types.includes("Low-Range")
  const lowRangeSources = (values.strategyLowRangeSources ?? DEFAULT_LOW_RANGE_SOURCES) as string[]
  const lowRangeCount = hasLowRange
    ? lowRangeCells * lowRangeSources.length * timeframes.filter(tf => LOW_RANGE_TIMEFRAMES.some(minutes => tf === minutes)).length : 0
  const native = types.filter(type=>!["Tactic","Inverse","Trend-Reversal","Signals","Low-Range","Relate"].includes(type)).reduce((count,type)=>
    count+indicationPeriods(type,values.strategySignalPeriods as number[],(values.strategyCoreSignalPeriods??[0]) as number[]).length,0)
  const count = exactEnsembleCells + lowRangeCount + cells * (native*timeframes.length+signals+extra)
  return values.stageGateMode === "exec-branches" ? count : count * lastNVariantCount((values.strategyLastNGrid ?? {}) as LastNGrid)
}

const STEP_KEYS = ["stepUnitPct", "stepAddsCosts", "strategyMaxSlTpRatio", "strategyRangeTpSteps", "strategyRangeSlSteps", "strategyTrailBaseSteps", "strategyTrailStartSteps", "strategyTrailRatios"]
/** Minimum PF per range: known ranges only, with 1.0 as the neutral floor. */
export function checkRangeMinPF(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Minimum PF by range must map ranges to numbers.")
  const out: Record<string, number> = {}
  for (const [range, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!(STEP_RANGES as readonly string[]).includes(range)) throw new Error(`Unknown range ${range} in the minimum PF by range.`)
    const pf = Number(raw)
    if (!Number.isFinite(pf) || pf < 1 || pf > 999) throw new Error(`The minimum PF of ${range} must be 1 to 999.`)
    out[range] = pf
  }
  return out
}
const rangeStepList = (value: unknown, key: string) => Object.fromEntries(Object.entries(checkRangeSteps(value, key, key === "strategyRangeTpSteps" ? "tp" : "sl")).map(([range, list]) => [range, [...list]]))

export function validateConfiguration(input: unknown, { partial = false, formNumbers = false } = {}): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw new Error("Configuration must be a plain JSON object containing editable settings.")
  const values = { ...(input as Record<string, unknown>) }
  // Migrate old price-step overrides before validating imports and partial edits.
  if (Object.hasOwn(values, "stepUnitPct")) values.stepUnitPct = STEP_UNIT_DEFAULT_PCT
  if (Object.hasOwn(values, "stepAddsCosts")) values.stepAddsCosts = true
  // Old presets stored stage growth as a percentage (for example 20). The
  // current slider stores a 1–10 factor where each unit means ten percent.
  if (Object.hasOwn(values, "stageMinPfGrowthPct")) {
    if (!Object.hasOwn(values, "stageMinPfGrowthFactor")) {
      const legacy = Number(values.stageMinPfGrowthPct)
      if (!Number.isFinite(legacy)) throw new Error("Invalid legacy stage PF growth percentage.")
      values.stageMinPfGrowthFactor = Math.max(1, Math.min(10, legacy / 10))
    }
    delete values.stageMinPfGrowthPct
  }
  const keys = Object.keys(values)
  if (!keys.length) throw new Error("Configuration does not contain any settings.")
  if (keys.some(key => !Object.prototype.hasOwnProperty.call(DEFAULTS, key))) throw new Error("Configuration contains unsupported fields. Only editable strategy settings are allowed; credentials and authentication fields cannot be imported.")
  const output: Record<string, unknown> = {}
  for (const key of Object.keys(DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(values, key)) {
      if (partial) continue
      if (key === "strategyStageCoordinations") { output[key] = {}; continue }
      if (key === "strategyEnsembleSelections" || key==="strategyCoordinationTuning") { output[key] = []; continue }
      if (key === "strategyTrailFit") { output[key] = usesFittedTrail(values); continue }
      if (key === "holdByTp") { output[key] = {}; continue }
      if (key === "strategyGeometry") { output[key] = strategyGeometry(values); continue }
      if (key==="tpStepPfMultipliers" || key==="autoPfByTp" || key==="strategyStageFeed" || key==="relateStartAfterLosses" || key==="stageEdgeEnabled" || key==="cashPfGates" || key==="adaptiveSetTiming" || STEP_KEYS.includes(key)) { output[key] = structuredClone(DEFAULTS[key]); continue }
      if (key === "strategyExecWindows" || key === "execMinPF" || key === "execEndWindow" || key === "execEndShort" || key === "execEndCounts" || key === "execEndMinPF" || key === "tpEndWindows" || key === "rangeMinPF" || key === "stageMinSamples" || key === "strategyExecSingleEntry" || key === "strategyCoreSignalPeriods" || key === "strategyWinningPairs" || EXEC_PROFILES.some(profile=>profile.setting===key)) { output[key] = structuredClone(DEFAULTS[key]); continue }
      if (Object.hasOwn(AUTO_PF_DEFAULTS,key)) {
        output[key] = key === "autoPfMode" && values.autoPfEnabled === true ? "tp-distance" : DEFAULTS[key]
        continue
      }
      throw new Error(`Configuration is missing ${key}.`)
    }
    const value = values[key]
    const arrayOptions = ARRAY_FIELDS[key]
    const enumOptions = ENUM_FIELDS[key]
    const field = ALL_NUMERIC_FIELDS.find(item => item.key === key)
    if(key==="stageBlocks"){
      if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>!["base","main","real"].includes(k)))throw new Error("Invalid stage blocks");
      for(const policy of Object.values(value))checkBlockPolicy(policy as BlockPolicy);output[key]=structuredClone(value);
    } else if (key === "strategyStageCoordinations") {
      output[key] = checkStageCoordinations(value)
    } else if (key === "strategyLastNGrid") {
      output[key] = structuredClone(checkLastNGrid(value))
    } else if (key === "strategyCoordinationTuning") {
      output[key]=checkCoordinationTuning(value)
    } else if (key === "strategyEnsembleSelections") {
      output[key]=checkEnsembleSelections(value)
    } else if (key === "strategyExecWindows") {
      output[key] = structuredClone(checkExecWindows(value))
    } else if (key === "relationalVolumeRatios") {
      output[key]=relationalVolumeSettings(value,true)
    } else if (key === "strategyProcessingByRange") {
      output[key] = validateProcessingByRange(value)
    } else if (key === "strategyRangeTpSteps" || key === "strategyRangeSlSteps") {
      output[key] = rangeStepList(value, key)
    } else if (key === "tpStepPfMultipliers") {
      output[key]=checkTpStepPfMultipliers(value)
    } else if (key === "autoPfByTp") {
      output[key]=checkAutoPfByTp(value)
    } else if (key === "holdByTp") {
      output[key]=checkHoldByTp(value)
    } else if (key === "tpEndWindows") {
      output[key]=checkTpEndWindows(value)
    } else if (key === "execEndCounts") {
      output[key]=checkExecEndCounts(value)
    } else if (key === "rangeMinPF") {
      output[key] = checkRangeMinPF(value)
    } else if (key === "strategyWinningPairs") {
      output[key] = checkWinningPairs(value)
    } else if (arrayOptions) {
      if (!Array.isArray(value) || !value.length || value.some(item => !arrayOptions.includes(item)) || new Set(value).size !== value.length) throw new Error(`Choose valid, unique values for ${key}.`)
      output[key] = [...value]
    } else if (enumOptions) {
      if (typeof value !== "string" || !enumOptions.includes(value)) throw new Error(`Choose a valid value for ${key}.`)
      output[key] = value
    } else if (field) {
      const number = formNumbers && typeof value === "string" && value.trim() !== "" ? Number(value) : value
      const onStep = typeof number === "number" && isOnNumericStep(number, field)
      if (typeof number !== "number" || !Number.isFinite(number) || number < field.min || number > field.max ||
          !onStep) throw new Error(`Enter a valid ${field.label.toLowerCase()}.`)
      if (key === "strategyMaxSlTpRatio") checkMaxSlTpRatio(number)
      output[key] = number
    } else {
      if (typeof value !== "boolean") throw new Error(`${key} must be true or false.`)
      output[key] = value
    }
  }
  // A partial import that only carries the earlier cost-ratio keys keeps the geometry it was written for.
  if (partial && output.strategyGeometry === undefined && strategyGeometry(output) === "cost-ratio") output.strategyGeometry = "cost-ratio"
  if (!partial) {
    if (output.strategyGeometry === "steps") { checkStepSettings(output); checkStepExitModes(output.strategyExitModes) }
    else if ((output.strategyExitModes as ExitMode[]).some(isBracketTrail)) throw new Error("Bracket trailing modes need the step geometry.")
    autoPfPolicies(output)
    if (output.axisPrevEnabled && Number(output.axisPrevious) + Number(output.axisLast) > 250) throw new Error("Axis previous and recent windows must total 250 samples or fewer.")
    if ((output.strategyIndicationTypes as string[]).includes("Trend-Reversal")) {
      if (!(output.strategyIndicationSources as string[]).some(id => sourceKinds.get(id) === "trend-reversal")) throw new Error("Choose at least one Trend-Reversal source.")
      if (!(output.strategySignalTimeframes as number[]).some(tf => [1, 5, 15, 30].includes(tf))) throw new Error("Trend-Reversal requires a 1, 5, 15 or 30 minute timeframe.")
    }
    if ((output.strategyIndicationTypes as string[]).includes("Relate")) {
      if (!(output.strategyIndicationSources as string[]).some(id => sourceKinds.get(id) === "relate")) throw new Error("Choose at least one Relate source.")
      if (!(output.strategySignalTimeframes as number[]).includes(1)) throw new Error("Relate requires the 1 minute timeframe.")
    }
    const count = configurationCount(output)
    if (count === 0) throw new Error("Choose at least one active configuration across your ranges, exit modes, sources and timeframes.")
    const windows = output.strategyLastNGrid as LastNGrid
    const exec = output.stageGateMode === "exec-branches"
    if (exec && ["baseProfitFactor","mainProfitFactor","realProfitFactor"].some(key => Number(output[key]) < 1)) {
      throw new Error("Base, Main and Real minimum PF must be at least 1.0 in Exec progression.")
    }
    if ((output.strategyPriceDistancesEnabled || LAST_N_STAGES.some(stage => windows[stage]?.length)) && (output.stageGateMode === "parent-branches" ? count / lastNVariantCount(windows) : count) > EXPANDED_CATALOG_MAX) {
      throw new Error(`Expanded catalog exceeds ${EXPANDED_CATALOG_MAX} configurations. Select fewer distances, sources, timeframes or windows.`)
    }
  }
  for (const [label, minimum, window] of [
    ["Block Auto", output.blockAutoMinSamples, output.blockAutoLastN],
    ["DCA Auto", output.dcaAutoMinSamples, output.dcaAutoLastN],
    ["Relate", output.relateMinTrades, output.relateLastN],
    ["Relate Auto", output.relateAutoMinSamples, output.relateAutoLastN],
  ]) {
    if (typeof minimum === "number" && typeof window === "number" && minimum > window) {
      throw new Error(`${label} minimum observations cannot exceed its recent observation window.`)
    }
  }
  return output
}

export function hydrate(settings: Record<string, string>): Record<string, unknown> {
  const result: Record<string, unknown> = structuredClone(DEFAULTS)
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    if (settings[key] === undefined || key === "stepUnitPct" || key === "stepAddsCosts") continue
    if(key==="stageBlocks"){try{result[key]=validateConfiguration({stageBlocks:JSON.parse(settings[key])},{partial:true}).stageBlocks}catch{}} else if (key === "strategyStageCoordinations") {
      try { result[key] = checkStageCoordinations(JSON.parse(settings[key])) } catch { /* Keep legacy defaults. */ }
    } else if (key === "strategyLastNGrid") {
      try { result[key] = checkLastNGrid(JSON.parse(settings[key])) } catch { /* Preserve defaults on invalid legacy data. */ }
    } else if (key === "strategyCoordinationTuning") {
      try { result[key]=checkCoordinationTuning(JSON.parse(settings[key])) } catch {}
    } else if (key === "strategyEnsembleSelections") {
      try { result[key]=checkEnsembleSelections(JSON.parse(settings[key])) } catch {}
    } else if (key === "strategyExecWindows") {
      try { result[key] = checkExecWindows(JSON.parse(settings[key])) } catch { /* Preserve defaults on invalid data. */ }
    } else if (key === "relationalVolumeRatios") {
      try{result[key]=relationalVolumeSettings(JSON.parse(settings[key]),true)}catch{}
    } else if (key === "strategyProcessingByRange") {
      try { result[key] = validateProcessingByRange(JSON.parse(settings[key])) } catch { /* Preserve defaults on invalid legacy data. */ }
    } else if (key === "strategyRangeTpSteps" || key === "strategyRangeSlSteps") {
      try { result[key] = rangeStepList(JSON.parse(settings[key]), key) } catch { /* Keep the default selection. */ }
    } else if (key === "tpStepPfMultipliers") {
      try { result[key]=checkTpStepPfMultipliers(JSON.parse(settings[key])) } catch { /* use global setting */ }
    } else if (key === "holdByTp") {
      try { result[key]=checkHoldByTp(JSON.parse(settings[key])) } catch { /* use the native hold times */ }
    } else if (key === "autoPfByTp") {
      try { result[key]=checkAutoPfByTp(JSON.parse(settings[key])) } catch { /* use the global Auto PF */ }
    } else if (key === "tpEndWindows") {
      try { result[key]=checkTpEndWindows(JSON.parse(settings[key])) } catch { /* use global count */ }
    } else if (key === "rangeMinPF") {
      try { result[key] = checkRangeMinPF(JSON.parse(settings[key])) } catch { /* Keep the stage minimum for every range. */ }
    } else if (Array.isArray(fallback)) {
      try { const parsed: unknown = JSON.parse(settings[key]); if (Array.isArray(parsed) && parsed.length) result[key] = parsed } catch { /* Keep a visible default for an invalid saved value. */ }
    } else if (typeof fallback === "boolean") result[key] = settings[key] === "true" || settings[key] === "1"
    else if (typeof fallback === "string") { if (ENUM_FIELDS[key]?.includes(settings[key])) result[key] = settings[key] }
    else { const number = Number(settings[key]); if (Number.isFinite(number)) result[key] = number }
  }
  if (settings.stageMinPfGrowthFactor === undefined && settings.stageMinPfGrowthPct !== undefined) {
    const legacy = Number(settings.stageMinPfGrowthPct)
    if (Number.isFinite(legacy)) result.stageMinPfGrowthFactor = Math.max(1, Math.min(10, legacy / 10))
  }
  // Saved settings from before the lower slope keep the floors they were running with.
  if (settings.tpStepMinPfMultiplier === undefined && Object.keys(settings).length) result.tpStepMinPfMultiplier = DEFAULT_STEP_MULTIPLIER
  if (settings.strategyRangeTpSteps === undefined && Object.keys(settings).length) result.strategyRangeTpSteps = structuredClone(SAVED_TP_SETTING)
  // Saved settings without these entries ran with the native hold times and the per-symbol window.
  if (settings.holdByTp === undefined && Object.keys(settings).length) result.holdByTp = {}
  if (settings.stageWindowScope === undefined && Object.keys(settings).length) result.stageWindowScope = "context"
  if (settings.strategyTrailFit === undefined) result.strategyTrailFit = usesFittedTrail(settings)
  if (settings.autoPfAdjustment === undefined && Object.keys(settings).length) result.autoPfAdjustment = SAVED_AUTO_PF_ADJUSTMENT
  if (settings.autoPfMode === undefined && (settings.autoPfEnabled === "true" || settings.autoPfEnabled === "1")) result.autoPfMode = "tp-distance"
  // Settings saved before the step geometry existed keep the cost-ratio model they were validated with.
  if (settings.strategyGeometry === undefined && strategyGeometry(settings) === "cost-ratio") {
    result.strategyGeometry = "cost-ratio"
    if (settings.strategyExitModes === undefined) result.strategyExitModes = [...DEFAULT_EXIT_MODES]
  }
  return result
}

/** The same editable schema is used by forms, JSON imports and server writes. */
export function flatEngineSettings(s:EngineSettings,control:{symbolCount:number;historyCandles:number;symbolSelection?:string;symbolMinQuoteVolume?:number}):Record<string,unknown>{
  const values:Record<string,unknown>={...structuredClone(DEFAULTS)}
  const blockAuto = s.coordinations.block.auto ?? DEFAULT_STEP_AUTO
  const dcaAuto = s.coordinations.dca.auto ?? DEFAULT_STEP_AUTO
  const relate = s.coordinations.relate ?? DEFAULT_RELATE
  const relateAuto = relate.auto ?? DEFAULT_RELATE_AUTO
  for(const [key,value] of Object.entries(s.catalog))if(Object.hasOwn(DEFAULTS,key))values[key]=value
  // Show the pairs the runtime really trades, so saving the form keeps them.
  const implied = strategyGeometry(s.catalog) === "steps" ? impliedSelection(s.catalog) : undefined
  if (implied) Object.assign(values, implied)
  if (s.catalog.strategyGeometry === undefined && strategyGeometry(s.catalog) === "cost-ratio") {
    values.strategyGeometry = "cost-ratio"
    if (s.catalog.strategyExitModes === undefined) values.strategyExitModes = [...DEFAULT_EXIT_MODES]
  }
  if (s.catalog.strategyRangeTpSteps === undefined && !implied) values.strategyRangeTpSteps = structuredClone(SAVED_TP_SETTING)
  values.strategyTrailFit = usesFittedTrail(s.catalog)
  values.holdByTp = structuredClone(s.catalog.holdByTp ?? {})
  values.tpStepMinPfMultiplier = s.catalog.tpStepMinPfMultiplier ?? DEFAULT_STEP_MULTIPLIER
  values.autoPfEnabled = s.catalog.autoPfEnabled === true
  if (values.autoPfEnabled && s.catalog.autoPfMode === undefined) values.autoPfMode = "tp-distance"
  return {...values,stageBlocks:s.stageBlocks??{},liveEntryMode:s.liveEntryMode??'independent',stageGateMode:s.stageGateMode??'continuous-ancestors',symbolCount:control.symbolCount,symbolSelection:control.symbolSelection??UNIVERSE_DEFAULTS.selection,symbolMinQuoteVolume:control.symbolMinQuoteVolume??UNIVERSE_DEFAULTS.minQuoteVolume,historyCandles:control.historyCandles,volumeFactor:s.volumeFactor,baseNotional:s.baseNotional,
    stageWindowScope:s.stageWindowScope??"context",microStageWindowScope:s.microStageWindowScope??"inherit",
    normalVolumeRatio:s.volumeRatios?.normal??1,axisVolumeRatio:s.volumeRatios?.axis??1,blockVolumeFactor:s.volumeRatios?.block??1,dcaVolumeRatio:s.volumeRatios?.dca??1,relateVolumeRatio:s.volumeRatios?.relate??1,
    prevPosWindow:s.stageLastN.base,mainEvalPosCount:s.stageLastN.main,realEvalPosCount:s.stageLastN.real,
    tpEndWindows:structuredClone(s.tpEndWindows??{}),
    tpStepPfMultipliers:structuredClone(s.catalog.tpStepPfMultipliers??{}),
    baseProfitFactor:s.stageMinPF.base,mainProfitFactor:s.stageMinPF.main,realProfitFactor:s.stageMinPF.real,stageMinSamples:s.stageMinSamples??12,stageEdgeEnabled:s.stageEdgeEnabled??false,execMinPF:s.execMinPF??DEFAULT_EXEC_MIN_PF,execEndWindow:s.execEndWindow??DEFAULT_EXEC_END_WINDOW,execEndShort:s.execEndShort??0,execEndCounts:[...(s.execEndCounts??DEFAULT_EXEC_END_COUNTS)],execEndMinPF:s.execEndMinPF??s.execMinPF??DEFAULT_EXEC_MIN_PF,rangeMinPF:{...(s.rangeMinPF??{})},
    variantBlockEnabled:s.coordinations.block.enabled,variantDcaEnabled:s.coordinations.dca.enabled,axisPrevEnabled:s.coordinations.axis.enabled,
    blockVolumeRatio:s.coordinations.block.ratio,axisPrevious:s.coordinations.axis.previous,axisLast:s.coordinations.axis.last,axisOutcome:s.coordinations.axis.outcome,axisReferenceStage:s.coordinations.axis.reference??'same-stage',
    blockBehavior:s.coordinations.block.behavior??"pyramid",blockSize:s.coordinations.block.size??3,blockPauseRounds:s.coordinations.block.pauseRounds??1,blockMaxMultiplier:s.coordinations.block.maxMultiplier??3,
    blockAutoEnabled:blockAuto.enabled,blockAutoLastN:blockAuto.lastN,blockAutoMinSamples:blockAuto.minSamples,blockAutoMinPF:blockAuto.minPF,
    blockSteps:s.coordinations.block.steps,blockMode:s.coordinations.block.mode,dcaSteps:s.coordinations.dca.steps,dcaDistancePct:s.coordinations.dca.distancePct,dcaMultiplier:s.coordinations.dca.multiplier,
    dcaAutoEnabled:dcaAuto.enabled,dcaAutoLastN:dcaAuto.lastN,dcaAutoMinSamples:dcaAuto.minSamples,dcaAutoMinPF:dcaAuto.minPF,
    relateEnabled:relate.enabled,relateSteps:relate.steps,relateRatio:relate.ratio,relateStepMode:relate.stepMode??"wins",relateStartAfterLosses:[...relate.startAfterLosses??[0]],relateLastN:relate.lastN,relateMinTrades:relate.minTrades,
    relateMinPF:relate.minPF,relateMaxMultiplier:relate.maxMultiplier,relateMaxSlRatio:relate.maxSlRatio,
    relateAutoEnabled:relateAuto.enabled,relateAutoLastN:relateAuto.lastN,relateAutoMinSamples:relateAuto.minSamples,
    relateAutoMinPF:relateAuto.minPF,relateAutoConfidence:relateAuto.confidence,relateAutoInherit:relateAuto.inherit}
}

