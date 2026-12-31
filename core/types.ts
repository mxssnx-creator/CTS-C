import type {BlockPolicy} from "../shared/cts-lastn/blocks.ts";
import type { ConfigLastN, EvaluationStage } from "./last-n-grid"
import type { AutoPfEvidence, AutoPfPolicy } from "./auto-pf"
import type { ExecProfile } from "./exec-profile"
export type Direction = "long" | "short"
export type Stage = EvaluationStage | "live"
export type Coordination = "normal" | "axis" | "block" | "dca" | "relate"
export type StrategyRange = "Micro" | "Minimal" | "Short" | "Normal" | "Long" | "Wide" | "Low-Range"
export const DEFAULT_EXIT_MODES = ["fixed", "trailing", "trailing-only"] as const
/** Exit modes of the cost-ratio geometry. */
export const LEGACY_EXIT_MODES = [...DEFAULT_EXIT_MODES, "trailing-fixed", "trailing-only-fixed"] as const
/** Every exit mode the engine can run: the cost-ratio modes plus the two bracket-trailing modes of the step geometry. */
export const EXIT_MODES = [...LEGACY_EXIT_MODES, "bracket-trail-fixed", "bracket-trail-dynamic"] as const
export type ExitMode = typeof EXIT_MODES[number]
export type ProfitFactorState = "empty" | "flat" | "no-losses" | "finite" | "unknown"
export interface Candle { timestamp: number; open: number; high: number; low: number; close: number; volume: number }
export interface StrategyConfig {
  id: string; connectionId: string; createdAt: string; enabled: boolean; catalogVersion?: number
  type: string; position_cost_step: number; takeprofit: number; stoploss: number; trailing: boolean
  range?: StrategyRange; tpStep?: number; slRatio?: number; exitMode?: ExitMode
  /** Static step geometry (catalog version 5): one step is `stepUnitPct` percent of the entry price. */
  slStep?: number; stepUnitPct?: number; trailStartPct?: number; trailRatio?: number
  roundTripCostPct?: number; maxHoldMinutes?: number;
  /** The take-profit waits this long; with `autoMinHold` it is the longest wait a Set may choose. */
  minHoldMinutes?: number; autoMinHold?: true;
  /** `maxHoldMinutes` is the longest maximum hold; the Set chooses among it, half and a quarter of it from its own closes. */
  autoMaxHold?: true; trailDistancePct?:number
  indicationSourceId?:string
  autoPfFloor?:number
  cashPfGates?:boolean
  adaptiveTiming?: boolean
  autoPfPolicy?: AutoPfPolicy
  execProfile?: ExecProfile["id"]
  branch?: { geometryId: string; ancestors: readonly { configId: string; coordination: Coordination }[]; windows?: Partial<Record<EvaluationStage, BlockPolicy>>; relateStart?: RelateStart }
  stageLastN?: ConfigLastN
  /** Maximum peak-to-trough sum of net-return percentage points in this lane's gate window. Not account drawdown. */
  maxWindowDrawdownPct?:number
  signalTimeframeMinutes?:number
}
export interface PseudoPosition {
  entry_time: string; symbol: string; entry_price: number; take_profit: number; stop_loss: number
  status: "open" | "closed"; result?: number; exit_time?: string; exit_price?: number
  direction?: Direction; indication_type?: string
}
/**
 * Which closes a stage window reads. `context`: this symbol's own. `config`, `both`: its own and those of all symbols, both must
 * pass. `shared`: its own once it has enough of them, before that those of the same configuration, stage, coordination and
 * direction on all symbols. A shared proof moves a Set up to Exec in simulation; it never funds a real order.
 */
export type StageWindowScope = "context" | "config" | "both" | "shared"
export interface EngineSettings {
  stageBlocks?: Partial<Record<"base"|"main"|"real",BlockPolicy>>;
  liveEntryMode?:'independent'|'real-mirror'
  stageGateMode?:'continuous-ancestors'|'processed-sets'|'parent-branches'|'exec-branches'
  execMinPF?:number
  /** End gate before Live: all selected Long-only windows are independently checked (default 5, 10 and 20). */
  tpEndWindows?:import("./tp-end").TpEndWindows
  execEndWindow?:number
  execEndShort?:number
  execEndCounts?:number[]
  execEndMinPF?:number
  /** Minimum own closed outcomes required for each stage and Exec End PF check. */
  stageMinSamples?:number
  stageEdgeEnabled?:boolean
  /** Lifetime edge, as in CTS-K-N. After this many closes, a lane keeps sampling but stops promoting (and so stops executing) while its lifetime return PF is below `edgeMinPF`. 0 or absent disables. */
  edgeMinSamples?: number
  /** Lifetime PF required once `edgeMinSamples` is reached. Default 1: a net-losing lane takes no further promotion. */
  edgeMinPF?: number
  /** Minimum PF per strategy range. A listed value can only raise the TP-step and progressive stage floors; Auto PF floors also apply. */
  rangeMinPF?: Partial<Record<StrategyRange, number>>
  stageWindowScope?: StageWindowScope
  microStageWindowScope?: StageWindowScope | "inherit"
  connectionId: string; symbols: string[]; initialEquity: number; baseNotional: number; volumeFactor: number
  volumeRatios?:Partial<Record<Coordination,number>>
  symbolFees?:Record<string,{makerFeePct:number;takerFeePct:number}>
  stageLastN: { base: number; main: number; real: number }
  stageMinPF: { base: number; main: number; real: number }
  catalog: Record<string, unknown>
  coordinations: {
    axis: { enabled: boolean; previous: number; last: number; outcome: "positive" | "negative" | "any";reference?:'base'|'same-stage'|'parent' }
    block: { enabled: boolean; steps: number; ratio: number; mode: "shared" | "additive"; behavior?: "pyramid" | "rounds"; size?:number; pauseRounds?:number; maxMultiplier?:number; triggerTpRatio?:number; pyramidBudgetCap?:number; addBasis?:"notional"|"quantity"; auto?: StepAutoPolicy }
    dca: { enabled: boolean; steps: number; distancePct: number; multiplier: number; distanceSlRatio?:number; budgetMode?:"shared"|"additive"; addBasis?:"notional"|"quantity"; auto?: DcaAutoPolicy }
    relate?: RelateSettings
  }
  /** Retention ceiling; each lane keeps only the samples its stage/Axis windows need. Lifetime metrics are retained separately. */
  maxSamples: number
}
export type RelateStepMode = "loss" | "wins"
/** The stage where a path entered Relate, and the parent losses it waits for. Later stages follow their own parent. */
export type RelateStart = Readonly<{ stage: EvaluationStage; losses: number }>
export interface RelateSettings {
  enabled: boolean
  /** N: most increases a relation can accumulate. */
  steps: number
  /** X: volume multiplier per losing close when X ≥ 1 (minimum × X, × X², …). Below 1, the fraction of base added per step. */
  ratio: number
  /** "loss": every losing order raises the next one by X until a win, at most N rounds; a series that loses all N rounds restarts at base. "wins": the same ladder climbed by consecutive wins. Absent means "wins" (checkpoints from before this setting). */
  stepMode?: RelateStepMode
  /**
   * Independent Relate Sets, one per listed count: skip entries until the parent Set has lost this many closes in a row,
   * then open every entry until the parent closes a trade that is not a loss. 0 never waits. Exec branches only.
   */
  startAfterLosses?: number[]
  /** Evaluate only historical outcomes following the exact same ladder level. */
  evidenceMode?: "overall" | "level"
  lastN: number
  minTrades: number
  minPF: number
  maxMultiplier: number
  maxSlRatio: number
  /** Evidence-adaptive sizing for short tapes; replaces the 60-sample manual gate when enabled. */
  auto?: RelateAutoSettings
}
export interface StepAutoPolicy { enabled: boolean; lastN: number; minSamples: number; minPF: number }
export interface RelateAutoSettings extends StepAutoPolicy {
  /** One-sided z-score the mean return must clear over its standard error; 0 disables the check. */
  confidence: number
  /** Extend a short own tape with older, non-overlapping returns of the same trade stream in ancestor Sets. */
  inherit: boolean
}
export type DcaAutoPolicy = StepAutoPolicy
export interface StepVerdict {
  step: number; samples: number; required: number; profitFactor: number | null; state: "warming" | "unknown" | "held" | "qualified"
}
export interface EntryFill { price: number; quantity: number; timestamp: number; kind: "entry" | "block" | "dca" }
export interface EndGateCheck {count:number;required:number;pfSampleCount?:number;minPF:number;profitFactor:number|null;pfState:ProfitFactorState;qualified:boolean;blockPolicyKey?:string;windowScope?:StageWindowScope;shared?:true;configWindow?:GateProof["configWindow"];autoPf?:AutoPfEvidence;drawdownPct?:number;maxDrawdownPct?:number}
export interface EndGateProof extends EndGateCheck {checkedAt:number;checks?:EndGateCheck[]}
export type EdgeEvidence = Readonly<{count:number; profit:number; loss:number}>
export interface GateProof {edge?:EdgeEvidence;directAdmission?:true;stage:Stage;laneId:string;count:number;required:number;pfSampleCount?:number;minPF:number;profitFactor:number|null;pfState:ProfitFactorState;qualified:boolean;checkedAt:number;blockPolicyKey?:string;drawdownPct?:number;maxDrawdownPct?:number;windowScope?:StageWindowScope;/** Passed on closes of all symbols because this Set has too few of its own. */shared?:true;configWindow?:{count:number;pfSampleCount?:number;profitFactor:number|null;pfState?:ProfitFactorState;qualified:boolean;minPF?:number;profit?:number|null;loss?:number|null;autoPf?:AutoPfEvidence;drawdownPct?:number;maxDrawdownPct?:number};autoPf?:AutoPfEvidence;endGate?:EndGateProof;continuation?:EndGateProof}
interface SettledCohort {
  closed:number;profit:number;loss:number;netPnl:number
  /** Optional because earlier checkpoints only kept net cash, not gross cash gains and losses. */
  cashClosed?:number;cashProfit?:number;cashLoss?:number
  wins?:number;fees?:number
}
type ForwardMetrics = Pick<SettledCohort,"closed"|"netPnl"> & {
  open:number;profitFactor:number;pfState:ProfitFactorState
  cashPF?:{samples:number;profitFactor:number|null;pfState:ProfitFactorState}
  /** Known subset only when older checkpoint cash evidence is missing. */
  observedCashPF?:{samples:number;profitFactor:number|null;pfState:ProfitFactorState}
}
export interface PaperPosition {
  id: string; openedAt: number; direction: Direction; fills: EntryFill[]; quantity: number; entryPrice: number
  activationOrder?:number
  executionEligible?: boolean
  /** This Exec entry passed its own completed-position gate at the entry clock. */
  executed?: boolean
  executionProof?: GateProof
  /** Base, Main or Real entry that actually opened at least one qualifying child. */
  progressionProof?: GateProof
  parentPositionId?:string
  /** Entry taken from a parent that was not promoting at that moment: evidence for this Set only, never validated or funded. */
  observation?:true
  admission?:GateProof[]
  sizing?: { baseBudget: number; block: EngineSettings["coordinations"]["block"]; dca: EngineSettings["coordinations"]["dca"] }
  /** Prices at the successive causal shadow triggers, indexed by step. */
  dcaProbePrices?: number[]
  blockProbePrices?: number[]
  blockRoundLevel?: number
  peak: number; lastAddPrice: number; addedSteps: number; costPct: number; takeProfitPct: number; stopLossPct: number
  exitMode: ExitMode; maxHoldMinutes: number; notional: number
  minHoldMinutes?: number
  /** Net return at the take-profit for every shorter minimum hold (automatic minimum hold only). */
  holdTrial?: (number | null)[]
  /** Net return when every shorter maximum hold would have ended (automatic maximum hold only). */
  maxHoldTrial?: (number | null)[]
  trailingBasis?: "peak" | "entry"
  trailingReferencePrice?: number
  trailDistancePct?:number;trailingActive?:boolean;trailingStopPrice?:number;/** Price of the last dynamic bracket-trailing stop update. */trailingAnchor?:number;exitPolicyVersion?:number
  /** Bracket trailing: the peak move that arms the trail, and the dynamic give-back ratio. */
  trailStartPct?:number;trailRatio?:number
}
export interface ClosedTrade {
  id: string; laneId: string; configId: string; symbol: string; direction: Direction; stage: Stage; coordination: Coordination
  openedAt: number; closedAt: number; entryPrice: number; exitPrice: number; quantity: number; notional: number
  grossPnl: number; cost: number; netPnl: number; netReturnPct: number; reason: string; fills: EntryFill[]
  source: "paper"
  executed?: boolean
  executionProof?: GateProof
  progressionProof?: GateProof
  admission?:GateProof[]
  parentPositionId?:string
  /** Entry taken from a parent that was not promoting at that moment: evidence for this Set only, never validated or funded. */
  observation?:true
}
export interface LaneState {
  cashPfBudget?:number
  timing?: import("./set-timing").SetTiming
  minHold?: import("./min-hold").MinHoldState
  maxHold?: import("./min-hold").MinHoldState
  /** One observation stream for Base policies that do not affect entries or exits. */
  baseObservation?:true
  /** Internal Normal reference, never funded or counted as active Live execution. */
  calculationOnly?: boolean;
  blockRound?: { closed:number; sum:number; net:number; level:number; pauseRemaining:number; rounds:number };
  /** Recent returns on each add probe at the modeled parent's exit, newest first. */
  dcaStepReturns?: Array<Array<number | null>>
  blockStepReturns?: Array<Array<number | null>>
  id: string; symbol: string; configId: string; direction: Direction; stage: Stage; coordination: Coordination
  config: StrategyConfig; samples: number[]; closedCount: number; wins: number; netPnl: number; grossProfit: number; grossLoss: number
  /** Timestamped prefix of samples. Older checkpoints may have exact-lane returns only. */
  sampleTimes?: number[]
  /** Upper bound for the untimed suffix of samples restored from an older checkpoint. */
  untimedSamplesThrough?: number
  open?: PaperPosition; admittedAt?: number; lastTimestamp: number; admissionCount: number
  /** Eligible opens still skipped by this lane's Pause run, and the streak that armed it. */
  pauseLeft?: number
  pauseRun?: number
  /** Absent while ready. Zero locks the current Last signal until it clears. */
  nextLeft?: number
  costTotal?: number
  admittedClosed?:number;admittedProfit?:number;admittedLoss?:number;admittedNetPnl?:number
  executed?: SettledCohort
  /** Cash coverage of actual admitted Live closes, independently of funding. */
  liveContinuationCash?: {closed:number;profit:number;loss:number}
  postStage?: SettledCohort
  edge?:EdgeEvidence
  parentProof?:GateProof[]
}
export interface SignalState {
  portedBars?: Candle[];
  lastSourceTimestamp?:number;
  count: number; prices: number[]; gains: number[]; losses: number[]; previousPrice?: number
  emaFast: number; emaSlow: number; emaSignal: number; avgGain: number; avgLoss: number
  previousSmaDiff?: number; previousHistogram?: number; previousRsi?: number; bandExcursion?: "below" | "above"
  technical?:TechnicalState
  trendBreakout?: Record<string, unknown>
  frame?:{bucket:number;candle:Candle;count:number;lastTimestamp:number;complete:boolean}
}
export interface TechnicalState {
  count:number;bars:Candle[];fast:number;slow:number;trSum:number;plusSum:number;minusSum:number;dxSum:number;dxCount:number
  atr?:number;plus?:number;minus?:number;adx?:number
  retest?:{direction:Direction;level:number;expires:number}
}
export interface ExecutionIntent {
  id: string; connectionId: string; laneId: string; configId: string; symbol: string; direction: Direction
  kind: "entry" | "add" | "close"; positionId: string; requestedQuantity: number
  timestamp: number; price: number; notional: number; takeProfitPct: number; stopLossPct: number; exitMode: ExitMode
  /** A minimum hold is set: no resting take-profit order, the engine closes it. */
  engineTakeProfit?: true
  source: "real-qualified" | "exec-qualified"; status: "pending" | "acknowledged" | "rejected"
  exchangeOrderId?: string; error?: string
  qualificationId?:string
  minimumAddRatio?:number
  entryAllocationRatio?:number
  realPositionId?:string
  execPositionId?:string
  leverage?:number
}
export interface EngineEvent { type: "opened" | "added" | "closed" | "qualified" | "execution"; status?:string; reason?:string; laneId: string; timestamp: number; stage: Stage; trade?: ClosedTrade }
export interface EngineState {
  version: 1; settings: EngineSettings; lanes: Record<string, LaneState>; signals: Record<string, SignalState>
  lastMicroTimestamp?: Record<string, number>;
  lastTimestamp: Record<string, number>; recentTrades: ClosedTrade[]; intents: ExecutionIntent[]
  recentLiveTrades?: ClosedTrade[]
  nextActivationOrder?:number
  processedCandles: number; startedAt: number; updatedAt: number; equity: number; peakEquity: number; maxDrawdownPct: number
  equityHistory: { timestamp: number; equity: number; drawdownPct: number }[]
}
export interface TpPfSummary {
  tpStep: number | null
  sets: number
  samples: number
  historySets: number
  defaultMean: number | null
  effectiveMean: number | null
  lossWeightedFloor: number | null
  profitFactor: number
  pfState: ProfitFactorState
  later: ForwardMetrics
  executed: ForwardMetrics
}
/** Current Exec Sets with complete, own End evidence and confirmed Live history. */
export interface ExecEndValidation {
  stageQualified:number; enoughSamples:number; qualified:number; liveReady:number
  samples:number; profitFactor:number; pfState:ProfitFactorState; minPF:number|null; maxPF:number|null
}
export interface StageMetrics { endValidation?:ExecEndValidation & {byTp:{tpStep:number|null;end:ExecEndValidation}[]}; tpPf?: TpPfSummary[]; stage: Stage; lanes: number; open: number; closed: number; enoughSamples: number; enoughSamplesPct: number; qualified: number; profitFactor: number; pfState: ProfitFactorState; netPnl: number; wins:number; fees:number|null; longOpen:number; shortOpen:number; currentLanes:number; currentEnoughSamples:number; currentQualified:number; admissionReady:number; blockedByParent:number; currentProfitFactor:number|null; currentPfState:ProfitFactorState
  baseCandidates?:{observed:number;enoughSamples:number}
  autoPf?:{historySets:number;fallbackSets:number;minThreshold:number;maxThreshold:number}
  validatedWindow?:{samples:number;sets:number;profitFactor:number;pfState:ProfitFactorState;profit?:number;loss?:number;minPF:number|null;maxPF:number|null;minSetPF:number|null;maxSetPF:number|null;meetsMinPF:boolean|null;configWindow?:{samples:number;sets:number;profitFactor:number;pfState:ProfitFactorState;minPF:number|null;maxPF:number|null;minSetPF:number|null;maxSetPF:number|null;meetsMinPF:boolean|null}}
  admittedForward?:{closes:number;profitFactor:number;pfState:ProfitFactorState;netPnl:number;unprovenCloses:number}
  currentPostStage?: ForwardMetrics
  currentLaterByRange?: {range: string; tpStep:number|null; later:ForwardMetrics}[]
  postStage?: ForwardMetrics
  continuation?: ForwardMetrics
  fundedLive?: ForwardMetrics & {wins:number|null;fees:number|null;longOpen:number;shortOpen:number}
  executed?: ForwardMetrics
  execProfiles?: Partial<Record<ExecProfile["id"],ForwardMetrics>>
}
export interface LaneGuardStatus { engaged: boolean; blockedSpawns: number; heapMB: number; limitMB: number; engagedAt: number | null }
export interface LastNPolicyMetrics {
  stage: EvaluationStage; long: number; short: number; minimal: number
  shortPolarity: "positive" | "negative"; minimalPolarity: "positive" | "negative"; shortMinWins?: number
  pause?: number; next?: number; coordination?: Coordination
  lanes: number; closed: number; wins: number; profit: number; loss: number; netPnl: number
  qualifiedLanes: number; validSets: number; gateSamples: number; gateProfit: number; gateLoss: number; gateUnknownLanes: number
  minPF: number | null; maxPF: number | null; minSetPF: number | null; maxSetPF: number | null; meetsMinPF: boolean | null
  configGateSamples: number; configGateProfit: number; configGateLoss: number; configGateUnknownLanes: number
  configMinPF: number | null; configMaxPF: number | null; configMinSetPF: number | null; configMaxSetPF: number | null; configMeetsMinPF: boolean | null
  postClosed: number; postProfit: number; postLoss: number; postNetPnl: number
  postCashClosed: number; postCashProfit: number; postCashLoss: number
}
export interface EngineSnapshot {
  settings: EngineSettings; catalogCount: number; symbolCount: number; processedCandles: number; updatedAt: number
  equity: number; peakEquity: number; maxDrawdownPct: number; stages: StageMetrics[]
  positions: (PaperPosition & { laneId: string; symbol: string; configId: string; stage: Stage; coordination: Coordination })[]
  trades: ClosedTrade[]; intents: ExecutionIntent[]; equityHistory: EngineState["equityHistory"]
  liveTrades: ClosedTrade[]
  /** Present when the memory guard is armed: whether new child lanes are currently refused because the heap is nearly full. */
  laneGuard?: LaneGuardStatus
  /** Compact per-window totals, available to simulation/report callers without materializing every lane view. */
  lastNPolicies?: LastNPolicyMetrics[]
  lanes: ({ id: string; symbol: string; configId: string; stage: Stage; direction: Direction; coordination: Coordination; count: number; pfSampleCount?:number; required: number; enoughSamples: boolean; profitFactor: number|null; pfState: ProfitFactorState; qualified: boolean; netPnl: number;profit?:number|null;loss?:number|null;current?:boolean;admissionReady?:boolean;validated?:boolean;stageQualified?:boolean;endQualified?:boolean;continuationQualified?:boolean;isOpen?:boolean } & Pick<GateProof,"minPF"|"windowScope"|"configWindow"|"autoPf">)[]
}
