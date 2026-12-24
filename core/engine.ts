import { maxHoldSteps, newMaxHold, newMinHold, noteOpen, noteTakeProfit, settleMaxHold, settleMinHold, checkHoldByTp, DEFAULT_HOLD_BY_TP } from "./min-hold"
import { coolingDown, newTiming, settleTiming } from "./set-timing"
import {checkExecEndCounts,checkTpEndWindows,endCounts,endSamples,endShort,endEvidenceMinimum,tpEndFloor} from "./tp-end"
import {blockPrefix,blockRequired,blockPolicyKey,checkBlockPolicy,evaluateBlocks,evidenceRequired,isPullbackOnly,patternQualified,type BlockPolicy,type BlockPrefix} from "../shared/cts-lastn/blocks.ts";
import {blockRoundBudget,settleBlockRound,consumeBlockPause} from "./block-rounds"
import { checkBlockPyramidAdd, settleBlockSteps } from "./block-auto"
import { checkCoordinationTuning, mergeCoordinationTuning, validateCoordinationPolicies, tuningKey, type CoordinationTuning } from "./coordination-tuning"
import { DEFAULT_RELATE, losingRun, relateAllocation } from "./relate"
import { dcaStepVerdict, observeDcaStep, settleDcaSteps } from "./dca-auto"
import {normalizedVolumeFactor,relationalVolumeSettings,SYSTEM_VOLUME_DIVISOR,VOLUME_BUCKETS} from "../shared/cts-volume/ratios";
import { strategyProcessing, strategyTrailing } from "./strategy-processing"
import { createHash } from "node:crypto"
import { generateEngineCatalog, STRATEGY_RANGES } from "./catalog"
import { MAX_SL_TP_RATIO } from "./step-geometry"
import { DEFAULT_EXEC_SINGLE_ENTRY, EXEC_PROFILES, PROFILE_BASE_COORDINATIONS, PROFILE_DCA_SIZING, execProfileEnabled } from "./exec-profile"
import { BRANCH_COORDINATIONS as COORDINATIONS, ParentBranches, checkStageCoordinations } from "./stage-branches"
import { STAGE_FEEDS, checkExecWindows, checkLastNGrid, DEFAULT_EXEC_END_WINDOW, DEFAULT_EXEC_MIN_PF, DEFAULT_EXEC_WINDOWS, EXEC_EVALUATION_STAGES, LAST_N_STAGES, execBlockPolicy, lastNVariantCount, type EvaluationStage } from "./last-n-grid"
import { advanceConfiguredSignal, advancePortedSources, historicalPortedSignals, marketReferenceBars, newSignalState } from "./replay"
import { describeProfitFactor, POSITION_COST_PCT_DEFAULT } from "./metrics"
import { isFixedTrailing, observedExit, observedExitInto } from "./exits"
import { ConfigStageWindows, type WindowEvidence } from "./config-stage-windows"
import { compactLaneV4, encodeCheckpointConfigs, type LaneCheckpointPayload } from "./lane-checkpoint-codec"
import { AUTO_PF_DEFAULTS, checkAutoPfByTp, autoPfEvidence, autoPfMinimum, validAutoPfEvidence, type AutoPfPolicy } from "./auto-pf"
import { NEW_TP_STEP_PF_SLOPE, checkTpStepPfMultipliers, progressiveStagePfFloors } from "./stage-pf"
import type { Candle, ClosedTrade, Coordination, Direction, EndGateCheck, EndGateProof, EngineEvent, EngineSettings, EngineSnapshot, EngineState, ExecutionIntent, LaneState, LastNPolicyMetrics, PaperPosition, Stage, StageWindowScope, StrategyConfig,GateProof,LaneGuardStatus } from "./types"

export const STAGES: readonly Stage[] = [...EXEC_EVALUATION_STAGES, "live"]
const LEGACY_STAGES = [...LAST_N_STAGES, "live"] as const
const STAGE_INDEX:Record<Stage,number>={base:0,main:1,real:2,exec:3,live:4}
const COORDINATION_INDEX:Record<Coordination,number>={normal:0,axis:1,block:2,dca:3,relate:4}
type LaneContext=(LaneState|undefined)[]
const contextIndex=(direction:Direction,coordination:Coordination,stage:Stage)=>
  2*(COORDINATION_INDEX[coordination]*STAGES.length+STAGE_INDEX[stage])+(direction==="short"?1:0)
/** Hidden per-lane bookkeeping. Symbol keys are never serialized, cloned or enumerated. Tokens are unique across engines. */
const DIRTY_EPOCH=Symbol("dirtyEpoch"),LANE_CONTEXT=Symbol("laneContext"),CONTEXT_GENERATION=Symbol("contextGeneration")
type LaneBookkeeping=LaneState&{[DIRTY_EPOCH]?:number;[LANE_CONTEXT]?:LaneContext;[CONTEXT_GENERATION]?:number}
let tokenSequence=0
const exitScratch={peak:0,stop:0,trailingActive:false,anchor:0,reason:undefined as ReturnType<typeof observedExit>["reason"]}
type SignalRoute = {config: StrategyConfig; slot: number}
type PortedSignalGroup = {minutes: number; ids: string[]; routes: SignalRoute[]; usesReferences: boolean}
type SignalFrame = {routes: SignalRoute[]; ordinary: SignalRoute[]; ported: PortedSignalGroup[]}
type CatalogSignals = {configIds:Set<string>; minute:SignalFrame; micro:SignalFrame; keys:unknown[][]}
type SymbolSignals = {catalog:CatalogSignals; keys:string[]; portedKeys:Map<number,string>}
type CandleProcessing = {allowExecution?:boolean;eventLimit?:number;barSeconds?:10|60;eventObserver?:(event:EngineEvent)=>void}
type PortedHistory = Map<number,ReturnType<typeof historicalPortedSignals>>

/** Share geometry routing across symbols with the same catalog. Indicator state remains per symbol. */
function catalogSignals(configs: readonly StrategyConfig[]): CatalogSignals {
  const minute: SignalFrame = {routes:[],ordinary:[],ported:[]}
  const micro: SignalFrame = {routes:[],ordinary:[],ported:[]}
  const slots = new Map<string,number>(), groups = new Map<number,SignalRoute[]>()
  const configIds = new Set<string>(), keys:unknown[][] = []
  for (const config of configs) {
    configIds.add(config.id)
    const minutes = config.signalTimeframeMinutes ?? 1
    const frame = minutes < 1 ? micro : minute
    const parts = [config.type,config.position_cost_step,...(config.indicationSourceId?[config.indicationSourceId]:[]),...(minutes!==1?[minutes]:[])]
    const key = JSON.stringify(parts)
    let slot = slots.get(key)
    if (slot === undefined) {
      slot = slots.size
      slots.set(key,slot)
      if (config.indicationSourceId) {
        const group = groups.get(minutes) ?? []
        group.push({config,slot})
        groups.set(minutes,group)
      } else {
        frame.ordinary.push({config,slot})
        keys[slot] = parts
      }
    }
    frame.routes.push({config,slot})
  }
  for (const [minutes,routes] of groups) {
    const ids = [...new Set(routes.map(route=>route.config.indicationSourceId!))]
    const frame = minutes < 1 ? micro : minute
    frame.ported.push({minutes,ids,routes,usesReferences:ids.some(id=>/pair-|market-/.test(id))})
  }
  return {configIds,minute,micro,keys}
}

const portedStateKey = (symbol:string, minutes:number) => JSON.stringify([symbol,'ported-sources-v1',minutes])
const OWN_PARSED_STATE = Symbol("engine-owned JSON state")
export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  connectionId: "bingx-x02", symbols: ["BTC-USDT", "ETH-USDT", "SOL-USDT"], initialEquity: 10_000,
  baseNotional: 100, volumeFactor: .01, stageLastN: { base: 20, main: 8, real: 8 },
  volumeRatios:{normal:1,axis:1,block:1,dca:1,relate:1},
  stageGateMode:'continuous-ancestors',
  stageWindowScope:"context", microStageWindowScope:"inherit",
  liveEntryMode:'independent',
  stageMinPF: { base: 1, main: 1, real: 1 }, stageMinSamples:12, stageEdgeEnabled:false, execEndCounts:[5,10,20], maxSamples: 250,
  catalog: { ...AUTO_PF_DEFAULTS, tpStepMinPfMultiplier: NEW_TP_STEP_PF_SLOPE, stageMinPfGrowthFactor: 1, stepUnitPct: .1, strategyExecSingleEntry: DEFAULT_EXEC_SINGLE_ENTRY, strategyTpSteps: [3, 5, 8, 12, 18, 24, 30], strategySlRatios: [.6, 1, 1.4] },
  coordinations: { axis: { enabled: true, previous: 8, last: 3, outcome: "any",reference:'same-stage' },
    block: { enabled: true, steps: 3, ratio: .2, mode: "shared" },
    dca: { enabled: true, steps: 2, distancePct: 1, multiplier: 2 }, relate: DEFAULT_RELATE },
}
/**
 * Catalog of a new runtime: the static step geometry. `DEFAULT_ENGINE_SETTINGS` keeps the balanced cost-ratio catalog
 * that research fixtures and library callers rely on.
 */
export const STEP_ENGINE_CATALOG: Record<string, unknown> = { ...AUTO_PF_DEFAULTS, tpStepMinPfMultiplier: NEW_TP_STEP_PF_SLOPE, stageMinPfGrowthFactor: 1, strategyExecSingleEntry: DEFAULT_EXEC_SINGLE_ENTRY, strategyGeometry: "steps", strategyMaxSlTpRatio: MAX_SL_TP_RATIO.default, strategyExecWindows: structuredClone(DEFAULT_EXEC_WINDOWS), holdByTp: structuredClone(DEFAULT_HOLD_BY_TP) }
/** Stage settings of a new runtime. Saved runtimes without a scope keep the per-symbol window they ran with. */
export const NEW_RUNTIME_STAGES = { stageGateMode: "exec-branches", stageWindowScope: "shared" } as const satisfies Partial<EngineSettings>
export function normalizeSymbol(symbol: string): string {
  const value = symbol.trim().toUpperCase().replace("/", "-").replace("_", "-")
  return /^[A-Z0-9]+USDT$/.test(value) ? `${value.slice(0, -4)}-USDT` : value
}
const finite = (value: number, name: string, min: number, max: number, integer = false) => {
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) throw new Error(`Invalid ${name}`)
}
export function validateEngineSettings(input: Partial<EngineSettings> = {}): EngineSettings {
  const d = DEFAULT_ENGINE_SETTINGS
  const settings: EngineSettings = {
    ...structuredClone(d), ...input, symbols: (input.symbols ?? d.symbols).map(normalizeSymbol),
    volumeRatios:{...d.volumeRatios!,...input.volumeRatios},
    symbolFees:structuredClone(input.symbolFees??{}),
    catalog: { ...structuredClone(input.catalog ?? d.catalog), stepUnitPct: .1, stepAddsCosts: true }, stageLastN: { ...d.stageLastN, ...input.stageLastN }, stageMinPF: { ...d.stageMinPF, ...input.stageMinPF },
    coordinations: { axis: { ...d.coordinations.axis, ...input.coordinations?.axis }, block: { ...d.coordinations.block, ...input.coordinations?.block }, dca: { ...d.coordinations.dca, ...input.coordinations?.dca }, relate: { ...DEFAULT_RELATE, ...input.coordinations?.relate } },
  }
  if (settings.catalog.stageMinPfGrowthFactor === undefined) {
    const legacy = Number(settings.catalog.stageMinPfGrowthPct)
    settings.catalog.stageMinPfGrowthFactor = Number.isFinite(legacy) ? legacy / 10 : 1
  }
  delete settings.catalog.stageMinPfGrowthPct
  if(input.stageWindowScope===undefined)settings.stageWindowScope="context"
  if (!settings.connectionId || settings.symbols.length < 1 || settings.symbols.length > 500 || settings.symbols.some(s => !/^[A-Z0-9]{1,30}-USDT$/.test(s))) throw new Error("Invalid connection or symbols")
  if(!['continuous-ancestors','processed-sets','parent-branches','exec-branches'].includes(settings.stageGateMode??''))throw new Error('Invalid stage gate mode')
  settings.stageWindowScope??="context";settings.microStageWindowScope??="inherit"
  if(!["context","config","both","shared"].includes(settings.stageWindowScope)||!["inherit","context","config","both","shared"].includes(settings.microStageWindowScope))throw new Error("Invalid stage window scope")
  if(!['independent','real-mirror'].includes(settings.liveEntryMode??''))throw new Error('Invalid Live entry mode')
  settings.symbols = [...new Set(settings.symbols)]
  finite(settings.initialEquity, "initialEquity", .01, 1e12); finite(settings.baseNotional, "baseNotional", .000001, 1e9)
  finite(settings.volumeFactor, "volumeFactor", .000001, 100); finite(settings.maxSamples, "maxSamples", 1, 1000, true)
  if(typeof settings.stageEdgeEnabled!=="boolean")throw new Error("Invalid stage Edge setting")
  if(settings.edgeMinSamples!==undefined&&(!Number.isSafeInteger(settings.edgeMinSamples)||settings.edgeMinSamples<0||settings.edgeMinSamples>100_000))throw new Error("Invalid lifetime edge sample count")
  if(settings.edgeMinPF!==undefined&&(!Number.isFinite(settings.edgeMinPF)||settings.edgeMinPF<0||settings.edgeMinPF>10))throw new Error("Invalid lifetime edge PF")
  finite(settings.stageMinSamples??12,"Minimum stage PF samples",1,250,true)
  // Retention must never silently weaken an explicit validation minimum.
  if((settings.stageMinSamples??12)>settings.maxSamples)throw Error("Minimum stage PF samples exceed retained samples")
  if(settings.catalog.tpStepPfMultipliers!==undefined)
    settings.catalog.tpStepPfMultipliers=checkTpStepPfMultipliers(settings.catalog.tpStepPfMultipliers)
  if(settings.catalog.holdByTp!==undefined)settings.catalog.holdByTp=checkHoldByTp(settings.catalog.holdByTp)
  if(settings.catalog.autoPfByTp!==undefined)settings.catalog.autoPfByTp=checkAutoPfByTp(settings.catalog.autoPfByTp)
  finite(Number(settings.catalog.tpStepMinPfMultiplier ?? 2), "TP-step PF multiplier", 0, 10)
  finite(Number(settings.catalog.stageMinPfGrowthFactor ?? 1), "stage PF growth factor", 0, 10)
  for (const [name,value] of [["TP-step PF multiplier",Number(settings.catalog.tpStepMinPfMultiplier??2)],["stage PF growth factor",Number(settings.catalog.stageMinPfGrowthFactor??1)]] as const) {
    if (Math.abs((value - 1) * 2 - Math.round((value - 1) * 2)) > 1e-8) throw new Error(`Invalid ${name}; use 0.5 steps`)
  }
  checkStageCoordinations(settings.catalog.strategyStageCoordinations)
  if (settings.catalog.strategyStageFeed !== undefined && !(STAGE_FEEDS as readonly unknown[]).includes(settings.catalog.strategyStageFeed)) {
    throw new Error("Stage feed must be qualified, direct or continuous")
  }
  if (settings.catalog.strategyExecSingleEntry !== undefined && typeof settings.catalog.strategyExecSingleEntry !== "boolean") {
    throw new Error("Exec single entry must be enabled or disabled")
  }
  // The old single-sibling selector dropped every other qualified Exec Set
  // before Live could build its independent continuation history.
  settings.catalog.strategyExecSingleEntry = false
  for (const profile of EXEC_PROFILES) {
    const enabled = settings.catalog[profile.setting]
    if (enabled !== undefined && typeof enabled !== "boolean") throw new Error(`${profile.label} profile must be enabled or disabled`)
  }
  if(settings.tpEndWindows!==undefined)settings.tpEndWindows=checkTpEndWindows(settings.tpEndWindows,settings.maxSamples)
  checkLastNGrid(settings.catalog.strategyLastNGrid, Math.min(250, settings.maxSamples))
  if (settings.stageGateMode === "exec-branches") {
    checkExecWindows(settings.catalog.strategyExecWindows, settings.maxSamples)
    finite(settings.execMinPF ?? DEFAULT_EXEC_MIN_PF, "Exec PF", 1, 999)
    finite(settings.execEndWindow ?? DEFAULT_EXEC_END_WINDOW, "Exec End window", 0, Math.min(250, settings.maxSamples), true)
    settings.execEndCounts=checkExecEndCounts(input.execEndCounts??(input.execEndWindow!==undefined&&input.execEndWindow>0&&input.execEndWindow!==DEFAULT_EXEC_END_WINDOW?[input.execEndWindow]:d.execEndCounts),Math.min(250,settings.maxSamples))
    finite(settings.execEndShort??0,"Exec End Short",-8,8,true)
    if(settings.execEndWindow!==0 && (Math.max(...settings.execEndCounts)+Math.abs(settings.execEndShort??0)>settings.maxSamples ||
      Object.values(settings.tpEndWindows??{}).some(w=>w.exec+Math.abs(w.short??settings.execEndShort??0)>settings.maxSamples)))
      throw Error("Exec End Long plus Short exceeds retained history")
    finite(settings.execEndMinPF ?? settings.execMinPF ?? DEFAULT_EXEC_MIN_PF, "Exec End PF", 1, 999)
    for (const stage of LAST_N_STAGES) finite(settings.stageMinPF[stage], `${stage} PF for Exec progression`, 1, 999)
  }
  if (settings.rangeMinPF !== undefined) {
    const map = settings.rangeMinPF as unknown
    if (!map || typeof map !== "object" || Array.isArray(map)) throw new Error("Range PF must map ranges to numbers")
    for (const [range, value] of Object.entries(map)) {
      if (!(STRATEGY_RANGES as readonly string[]).includes(range)) throw new Error(`Unknown range ${range} for the range PF`)
      finite(value as number, `${range} PF`, settings.stageGateMode === "exec-branches" ? 1 : 0, 999)
    }
    settings.rangeMinPF = {...settings.rangeMinPF}
  }
  for(const coordination of COORDINATIONS)finite(settings.volumeRatios![coordination]!,`${coordination} volume ratio`,.001,100)
  for (const stage of ["base", "main", "real"] as const) { finite(settings.stageLastN[stage], `${stage} lastN`, 1, settings.maxSamples, true); finite(settings.stageMinPF[stage], `${stage} PF`, 0, 999) }
  if(settings.stageBlocks)for(const [stage,policy]of Object.entries(settings.stageBlocks)){
    if(!["base","main","real"].includes(stage))throw new Error("Invalid block stage");checkBlockPolicy(policy);
    if(policy.next!==undefined)throw new Error("Next requires an exact Exec branch window")
    if(blockRequired(policy)>settings.maxSamples)throw new Error("Disjoint blocks exceed retained samples");
    if(settings.stageMinPF[stage as "base"|"main"|"real"]<1)throw new Error("Disjoint block PF must be at least one");
  }
  validateCoordinationPolicies(settings.coordinations,settings.maxSamples)
  if(settings.coordinations.axis.reference==="parent"&&settings.stageGateMode!=="exec-branches")throw new Error("Parent Axis reference requires Exec branches")
  if(settings.catalog.strategyCoordinationTuning!==undefined){
    const tuning=checkCoordinationTuning(settings.catalog.strategyCoordinationTuning)
    for(const row of tuning){
      const effective=mergeCoordinationTuning(settings.coordinations,row)
      validateCoordinationPolicies(effective,settings.maxSamples)
      if(effective.axis.reference==="parent"&&settings.stageGateMode!=="exec-branches")throw new Error("Parent Axis reference requires Exec branches")
    }
    settings.catalog.strategyCoordinationTuning=tuning
  }
  generateEngineCatalog(settings)
  const checkedFees=new Set<string>()
  for(const [symbol,fees] of Object.entries(settings.symbolFees??{})){
    if(!/^[A-Z0-9]{1,30}-USDT$/.test(symbol))throw new Error('Invalid fee symbol')
    finite(fees.makerFeePct,'symbol maker fee',0,20);finite(fees.takerFeePct,'symbol taker fee',0,20)
    const identity=JSON.stringify(fees)
    if(!checkedFees.has(identity)){generateEngineCatalog(settings,fees);checkedFees.add(identity)}
  }
  return settings
}
function laneKey(connectionId: string, symbol: string, config: StrategyConfig, direction: Direction, coordination: Coordination, stage: Stage, identity: string): string {
  // JSON identities cannot collide when a user changes delimiters in a label.
  return JSON.stringify([connectionId, symbol, config.id, direction, coordination, stage, identity])
}
function edgePasses(edge:GateProof["edge"],minPF:number):boolean {
  return !!edge && Number.isSafeInteger(edge.count) && edge.count>=12 &&
    Number.isFinite(edge.profit) && Number.isFinite(edge.loss) && edge.loss>=0 &&
    edge.profit>edge.loss && edge.profit>=minPF*edge.loss
}
/** This step was passed on closes of other symbols. */
const isSharedProof=(proof:GateProof):boolean=>Boolean(proof.shared||proof.endGate?.shared)
type WindowResult={shared?:true;nextSignal?:boolean;nextEligible?:boolean;edge?:GateProof["edge"];pfSampleCount?:number;blockPolicyKey?:string;drawdownPct?:number;maxDrawdownPct?:number;count:number;required:number;minPF:number;profit:number|null;loss:number|null;enoughSamples:boolean;profitFactor:number|null;pfState:import('./types').ProfitFactorState;qualified:boolean;autoPf?:GateProof["autoPf"]}
type StageWindowResult=WindowResult&Pick<GateProof,"windowScope"|"configWindow">&{windowKey?:string;configWindowKey?:string;endChecks?:EndGateCheck[]}
/** sharedReadOnly skips the defensive copy for a caller that only reads the view and never mutates it. */
type SnapshotOptions={fundedPositionsOnly?:boolean;laneLimit?:number;laneStage?:Stage;positionLimit?:number;positionStage?:Stage;includeCoordinationStats?:boolean;includeLastNPolicies?:boolean;lastNByCoordination?:boolean;sharedReadOnly?:boolean}
type StageSnapshot=Pick<EngineSnapshot,"stages"|"lanes"|"lastNPolicies">&{openLanes:LaneState[];coordinationStats?:ReturnType<TradingEngine["coordinationStats"]>}
// 999 is an internal no-loss compatibility value, never a measured range endpoint.
const finiteRatio = (value:number|null) => value!==null&&Number.isFinite(value)?value:null
// A compatibility numeric PF on an empty, flat or unknown history is not gate evidence.
function passedRatio(proof: {pfState?: GateProof["pfState"];profitFactor:number|null}): boolean {
  const ratio = proof.profitFactor
  return typeof ratio === "number" && Number.isFinite(ratio) &&
    (proof.pfState === "finite" || (proof.pfState === "no-losses" && ratio === 999))
}

const forwardTotals = () => ({open:0,closed:0,profit:0,loss:0,netPnl:0,cashClosed:0,cashProfit:0,cashLoss:0})
function addForward(totals: ReturnType<typeof forwardTotals>, open: boolean, settled: LaneState["postStage"]) {
  totals.open += Number(open)
  if (!settled) return
  totals.closed += settled.closed
  totals.profit += settled.profit
  totals.loss += settled.loss
  totals.netPnl += settled.netPnl
  totals.cashClosed += settled.cashClosed ?? 0
  totals.cashProfit += settled.cashProfit ?? 0
  totals.cashLoss += settled.cashLoss ?? 0
}
function summarizeForward({open,closed,profit,loss,netPnl,cashClosed,cashProfit,cashLoss}: ReturnType<typeof forwardTotals>) {
  const observed=describeProfitFactor(cashProfit,cashLoss,cashClosed)
  const partial=cashClosed!==closed
  const cash=partial?{profitFactor:null,pfState:"unknown" as const}:observed
  return {open,closed,netPnl,...describeProfitFactor(profit,loss,closed),cashPF:{samples:cashClosed,...cash},
    ...(partial&&cashClosed>0?{observedCashPF:{samples:cashClosed,...observed}}:{})}
}
const windowCache=new WeakMap<WindowEvidence,{closed:number;samples:number[];length:number;head:number|undefined;value:WindowResult}>()
const blockWindowCache=new WeakMap<WindowEvidence,{closed:number;samples:number[];head:number|undefined;length:number;key:string;value:WindowResult}>()
export type StageDecisionReason = "busy" | "lineage" | "axis" | "capacity" | "pause" | "next-wait" | "relate-wait" | "own-evidence" | "next-start" | "next-continue" | "opened" | "samples" | "pf-or-polarity" | "qualified" | "end-samples" | "end-pf" | "continuation-samples" | "continuation-pf" | "funded" | "disabled"
type ExactWindow = { minPF:number; autoFloor:number; auto?:AutoPfPolicy; timed:number; phase:number; cap?:number; sampleMinimum:number; value:WindowResult }
const exactWindows = new WeakMap<BlockPolicy,WeakMap<number[],ExactWindow>>()
const sharedBlockPrefixes = new WeakMap<number[], BlockPrefix>()
const emptySamples = Object.freeze([]) as unknown as number[]
const endBlockPolicies = new Map<number, BlockPolicy>()
function endBlockPolicy(count: number, short=0): BlockPolicy {
  const key=count*17+short
  let policy = endBlockPolicies.get(key)
  if (!policy) {
    policy = Object.freeze(execBlockPolicy(count, Math.abs(short), 0, short<0?"negative":"positive"))
    endBlockPolicies.set(key, policy)
  }
  return policy
}
function frozenRetained(values:number[],limit:number):number[] {
  if (values.length<=limit && Object.isFrozen(values)) return values
  const retained = values.slice(0,limit)
  Object.freeze(retained)
  return retained
}
const mirrorWindow: WindowResult = { count:0,required:0,minPF:0,profit:0,loss:0,enoughSamples:false,profitFactor:null,pfState:"empty",qualified:false }
const axisCache=new WeakMap<WindowEvidence,{closed:number;samples:number[];length:number;head:number|undefined;previous:number;last:number;outcome:string;threshold:number;allowed:boolean}>()
const sameProof = (one: unknown, other: unknown) => one === other || JSON.stringify(one) === JSON.stringify(other)
// Older checkpoints appended Pause as an unlabelled number. Accept that format
// only for the original positive Pause branch after the caller matches its lane ID.
function matchesBlockKey(key: string | undefined, blocks?: BlockPolicy): boolean {
  if (!blocks) return key == null
  if (key === blockPolicyKey(blocks)) return true
  return Boolean(blocks.pause && blocks.minimalPolarity === "positive" &&
    key === blockPolicyKey(blocks).replace(',"pause",', ','))
}
function gatePrefix(samples:number[],required:number):BlockPrefix {
  const cached = sharedBlockPrefixes.get(samples)
  if (cached && cached.n>=Math.min(samples.length,required)) return cached
  const prefix = blockPrefix(samples,required)
  if (Object.isFrozen(samples)) sharedBlockPrefixes.set(samples,prefix)
  return prefix
}
function knownWindow(samples:readonly unknown[],count:number):boolean {
  for(let i=0;i<count;i++)if(typeof samples[i]!=='number'||!Number.isFinite(samples[i]))return false
  return true
}
function laneAutoPf(lane: WindowEvidence | undefined, required: number) {
  return lane && autoPfEvidence(lane.config.autoPfPolicy,lane.samples,required,lane.timedSampleCount ?? lane.sampleTimes?.length ?? 0,lane)
}
export function windowMetrics(lane: WindowEvidence | undefined, required: number, minPF: number, blocks?:BlockPolicy, owner = lane,minEvidenceSamples=0):WindowResult {
  if (blocks && lane && owner === lane && Object.isFrozen(lane.samples) && Object.isFrozen(blocks)) {
    // Exec siblings can hold the same immutable closes. Qualification is pure
    // for this exact history, policy, cutoff and economics.
    let windows = exactWindows.get(blocks)
    if (!windows) exactWindows.set(blocks,windows=new WeakMap())
    const {autoPfPolicy:auto,maxWindowDrawdownPct:cap}=lane.config
    const autoFloor=lane.config.autoPfFloor??0
    const timed=lane.timedSampleCount??lane.sampleTimes?.length??0
    const minEvidence=Math.max(required,evidenceRequired(blocks,minEvidenceSamples))
    // Shared immutable histories can belong to Sets with different lifetime close counts.
    const phase=auto ? lane.closedCount % (auto.recalcEvery ?? 1) : 0
    const previous=windows.get(lane.samples)
    if(previous&&previous.minPF===minPF&&previous.autoFloor===autoFloor&&previous.auto===auto&&previous.timed===timed&&previous.phase===phase&&previous.cap===cap&&previous.sampleMinimum===minEvidence)return previous.value
    const autoPf=autoPfEvidence(auto,lane.samples,minEvidence,timed,lane)
    const floor=Math.max(minPF,autoFloor,autoPfMinimum(auto,autoPf))
    const metrics=evaluateWithMinimum(lane,required,floor,blocks,false,minEvidence)
    const value=Object.freeze(autoPf?{...metrics,autoPf:Object.freeze(autoPf)}:metrics)
    if(!auto||Object.isFrozen(auto))windows.set(lane.samples,{minPF,autoFloor,auto,timed,phase,cap,sampleMinimum:minEvidence,value})
    return value
  }
  const minEvidence=Math.max(required,blocks?evidenceRequired(blocks,minEvidenceSamples):minEvidenceSamples)
  const autoPf = owner===lane ? laneAutoPf(owner,minEvidence) :
    autoPfEvidence(owner?.config.autoPfPolicy??lane?.config.autoPfPolicy,lane?.samples??[],minEvidence,
      lane?.timedSampleCount??lane?.sampleTimes?.length??0,lane)
  const floor = Math.max(minPF, lane?.config.autoPfFloor ?? owner?.config.autoPfFloor ?? 0, autoPfMinimum(owner?.config.autoPfPolicy,autoPf))
  const metrics=evaluateWithMinimum(lane,required,floor,blocks,true,minEvidence)
  return autoPf ? { ...metrics, autoPf } : metrics
}
function evaluateWithMinimum(lane:WindowEvidence|undefined,required:number,floor:number,blocks:BlockPolicy|undefined,cacheLane:boolean,minEvidence:number):WindowResult {
  const pattern=evaluateWindow(lane,required,floor,blocks,cacheLane,minEvidence)
  if(minEvidence <= (pattern.pfSampleCount??pattern.count))return pattern
  const evidence=evaluateWindow(lane,minEvidence,floor,undefined,cacheLane)
  // Keep the exact signed pattern's width and identity. The reported PF and
  // risk must describe the wider Set window that actually supplied the PF.
  return {...pattern,profit:evidence.profit,loss:evidence.loss,pfSampleCount:evidence.pfSampleCount??evidence.count,
    profitFactor:evidence.profitFactor,pfState:evidence.pfState,
    ...(evidence.drawdownPct!==undefined?{drawdownPct:evidence.drawdownPct}:{}),
    ...(blocks?.next?{nextEligible:pattern.nextEligible&&evidence.qualified}:{}),
    enoughSamples:pattern.enoughSamples&&evidence.enoughSamples,qualified:pattern.qualified&&evidence.qualified}
}
function evaluateWindow(lane: WindowEvidence | undefined, required: number, minPF: number, blocks?:BlockPolicy, cacheLane=true, evidenceWidth=0):WindowResult {
  const cap=lane?.config.maxWindowDrawdownPct
  if(blocks){
    // A pullback-only pattern cannot itself have positive PF. Its sign is
    // tested here. windowMetrics must also pass the wider, own Set PF window.
    const pullbackOnly = evidenceWidth>blockRequired(blocks) && isPullbackOnly(blocks)
    if(pullbackOnly)cacheLane=false
    const samples=lane?.samples??emptySamples,key=blockPolicyKey(blocks),cached=lane&&cacheLane?blockWindowCache.get(lane):undefined;
    if(cached&&cached.closed===lane!.closedCount&&cached.samples===samples&&cached.length===samples.length&&cached.head===samples[0]&&cached.key===key&&cached.value.minPF===minPF&&cached.value.maxDrawdownPct===cap)return cached.value;
    const prefix = gatePrefix(samples,blockRequired(blocks))
    const result=evaluateBlocks(prefix,blocks,minPF);
    const patternPassed=result.state==="qualified" || pullbackOnly && patternQualified(result.long,result.short,result.minimal)
    const unknown=result.state==='unknown';
    const profit = result.long.gp + (blocks.lastRequiresPF ? result.short.gp + result.minimal.gp : 0)
    const loss = result.long.gl + (blocks.lastRequiresPF ? result.short.gl + result.minimal.gl : 0)
    const pfSampleCount = blocks.lastRequiresPF ? result.count : result.long.count
    const pf=unknown?{profitFactor:null,pfState:'unknown' as const}:describeProfitFactor(profit,loss,pfSampleCount);
    const drawdown:{drawdownPct?:number;maxDrawdownPct:number}|undefined=cap===undefined?undefined:unknown?{maxDrawdownPct:cap}:windowRisk(samples,result.required,cap)
    const riskPass=cap===undefined||drawdown?.drawdownPct!==undefined&&drawdown.drawdownPct<=cap
    // Keep only the Last trigger for the run. Every subsequent entry must still
    // pass its current, disjoint Short and Long blocks and its own net PF.
    const next=blocks.next?{
      nextSignal:result.minimal.state==="qualified",
      nextEligible:!unknown && result.count===result.required && riskPass &&
        [result.short,result.long].every(part=>part.state==="qualified"||part.state==="excluded") &&
        (pullbackOnly || profit>0 && (loss===0 || profit/loss>=minPF)),
    }:undefined
    const value={...next,profit:unknown?null:profit,loss:unknown?null:loss,pfSampleCount,count:result.count,required:result.required,minPF,enoughSamples:!unknown&&result.count===result.required,...pf,...drawdown,qualified:patternPassed&&riskPass,blockPolicyKey:result.key};
    if(lane&&cacheLane)blockWindowCache.set(lane,{closed:lane.closedCount,samples,head:samples[0],length:samples.length,key,value});
    return value;
  }
  const samples = lane?.samples ?? [], count = Math.min(samples.length, required)
  const cached=lane?windowCache.get(lane):undefined
  if(cached&&cached.closed===lane!.closedCount&&cached.samples===samples&&cached.length===samples.length&&cached.head===samples[0]&&cached.value.required===required&&cached.value.minPF===minPF&&cached.value.maxDrawdownPct===cap)return cached.value
  const unknown=()=>{
    const value:WindowResult={count,required,pfSampleCount:count,minPF,profit:null,loss:null,enoughSamples:false,profitFactor:null,pfState:'unknown',qualified:false,...(cap===undefined?{}:{maxDrawdownPct:cap})}
    if(lane)windowCache.set(lane,{closed:lane.closedCount,samples,length:samples.length,head:samples[0],value})
    return value
  }
  if(!knownWindow(samples,count))return unknown()
  let profit = 0, loss = 0
  for (let i = 0; i < count; i++) { profit += Math.max(0, samples[i]); loss += Math.max(0, -samples[i]) }
  if(!Number.isFinite(profit)||!Number.isFinite(loss))return unknown()
  const pf = describeProfitFactor(profit, loss, count)
  const drawdown=cap===undefined?undefined:windowRisk(samples,count,cap)
  const value={count,required,pfSampleCount:count,minPF,profit,loss,enoughSamples:count>=required,...pf,...drawdown,qualified:count>=required&&(minPF===0||profit>0)&&pf.profitFactor>=minPF&&(cap===undefined||drawdown!.drawdownPct<=cap)}
  if(lane)windowCache.set(lane,{closed:lane.closedCount,samples,length:samples.length,head:samples[0],value})
  return value
}
function windowRisk(samples:readonly number[],count:number,cap:number){
 let sum=0,peak=0,drawdownPct=0
 for(let i=Math.min(count,samples.length)-1;i>=0;i--){sum+=samples[i];peak=Math.max(peak,sum);drawdownPct=Math.max(drawdownPct,peak-sum)}
 return {drawdownPct,maxDrawdownPct:cap}
}
export function validateObservedCandles(candles:readonly Candle[]):void{
  let previous=-Infinity
  for(const candle of candles){
    if(![candle.timestamp,candle.open,candle.high,candle.low,candle.close,candle.volume].every(Number.isFinite)
      ||candle.timestamp<=0||candle.close<=0||candle.open<=0||candle.low<=0||candle.high<Math.max(candle.open,candle.close,candle.low)
      ||candle.low>Math.min(candle.open,candle.close)||candle.volume<0||candle.timestamp<=previous)throw new Error('Invalid or unsorted observed candles')
    previous=candle.timestamp
  }
}
const directPaths = new WeakMap<object, boolean>()
/** Every stage of this branch reads its own latest closes (0/0/0), without a Pause or Next rule. */
function isDirectPath(branch: NonNullable<StrategyConfig["branch"]>): boolean {
  let direct = directPaths.get(branch)
  if (direct === undefined) {
    const policies = Object.values(branch.windows ?? {})
    directPaths.set(branch, direct = policies.length > 0 && policies.every(policy => blockRequired(policy) === 0 && !policy.pause && !policy.next))
  }
  return direct
}
export class TradingEngine {
  private stageCloseObserver?: (trade: Readonly<ClosedTrade>) => void
  private stageDecisionObserver?: (decision: Readonly<{stage:Stage;symbol:string;configId:string;coordination:Coordination;direction:Direction;parentLaneId?:string;timestamp:number;reason:StageDecisionReason;observation?:boolean}>) => void
  /** Optional offline diagnostics, never used to make a qualification decision. */
  observeStageDecisions(observer: NonNullable<TradingEngine["stageDecisionObserver"]>) { this.stageDecisionObserver = observer }
  observeStageCloses(observer: (trade: Readonly<ClosedTrade>) => void) { this.stageCloseObserver = observer }
  private liveCloseObserver?:(trade:ClosedTrade)=>void
  observeLiveCloses(observer:(trade:ClosedTrade)=>void){this.liveCloseObserver=observer}
  // Memory guard. A lane is about 3.7 KB, and every admitted parent spawns a child lane per window variant and coordination, so a wide
  // Exec window grid can outgrow the heap and end the process (the earlier all-counts default exhausted a 3 GB heap on 8 symbols with 24
  // hours of prehistory and trading). Armed with the heap limit, the engine stops creating NEW child and Base-Set lanes at 75 % of it and
  // resumes below 60 %.
  // Lanes that exist keep trading and settling; observation lanes (one per geometry, side and coordination) and Live lanes (the ones that place orders) are never refused.
  private guardLimit = 0
  private guardEngaged = false
  private guardEngagedAt: number | null = null
  private guardTick = 0
  private guardBlocked = 0
  private guardHeap = 0
  setMemoryGuard(heapLimitBytes: number | undefined): void {
    this.guardLimit = typeof heapLimitBytes === "number" && Number.isFinite(heapLimitBytes) && heapLimitBytes > 0 ? heapLimitBytes : 0
    if (!this.guardLimit) { this.guardEngaged = false; this.guardEngagedAt = null; this.guardHeap = 0 } else this.measureHeap()
  }
  laneGuardStatus(): LaneGuardStatus | undefined {
    return this.guardLimit ? { engaged: this.guardEngaged, blockedSpawns: this.guardBlocked, heapMB: Math.round(this.guardHeap / 1e6), limitMB: Math.round(this.guardLimit / 1e6), engagedAt: this.guardEngagedAt } : undefined
  }
  private measureHeap(): void {
    this.guardHeap = process.memoryUsage().heapUsed
    const ratio = this.guardHeap / this.guardLimit
    if (!this.guardEngaged && ratio >= 0.75) { this.guardEngaged = true; this.guardEngagedAt = Date.now() }
    else if (this.guardEngaged && ratio <= 0.6) this.guardEngaged = false
  }
  /** True while new lanes must not be created. Cheap: the heap is read once per 1,024 lane creations or refused spawns. */
  private spawnBlocked(symbol: string): boolean {
    if (!this.guardLimit) return false
    if ((++this.guardTick & 1023) === 0) this.measureHeap()
    const granted = this.guardGrants
    if (this.guardEngaged) {
      // Fair share: first come, first served starved symbols that came later. Let a symbol at the current average
      // take its next lane; after that it waits for the others to catch up. A strict comparison here deadlocks when grants are even.
      const share = (granted.get(symbol) ?? 0) <= this.guardGranted / Math.max(1, this.state.settings.symbols.length)
      if (!share || this.guardHeap >= 0.9 * this.guardLimit) { this.guardBlocked++; return true }
    }
    granted.set(symbol, (granted.get(symbol) ?? 0) + 1); this.guardGranted++
    return false
  }
  private guardGrants = new Map<string, number>()
  private guardGranted = 0
  private state: EngineState
  private branches?: ParentBranches
  private geometry = new Map<string, StrategyConfig>()
  private childrenByLane = new Map<string, LaneState[]>()
  private groupKeys = new WeakMap<LaneState, string>()
  private tuningPolicies = new Map<string,{row:CoordinationTuning;policies:EngineSettings["coordinations"];ids:Partial<Record<Coordination,string>>}>()
  private policies(config:StrategyConfig):EngineSettings["coordinations"] {
    return (this.tuningPolicies.size && !config.execProfile && config.stepUnitPct===.1 && this.tuningPolicies.get(tuningKey(config))?.policies) || this.state.settings.coordinations
  }
  private tunedEconomics(coordination:Coordination,config:StrategyConfig):string|undefined {
    return this.tuningPolicies.size && !config.execProfile && config.stepUnitPct===.1 ? this.tuningPolicies.get(tuningKey(config))?.ids[coordination] : undefined
  }
  private economicsIds = {} as Record<Coordination, string>
  private profileDcaEconomicsId = ""
  private configs: StrategyConfig[]
  private signalsBySymbol = new Map<string,SymbolSignals>()
  private coordinationIds = {} as Record<Coordination, string>
  private processedCoordinationIds={} as Record<Coordination,string>
  /** Open lanes by symbol and id, in opening order. Lane objects are never replaced, so the per-candle loop needs no lookup by id. */
  private active = new Map<string, Map<string,LaneState>>()
  private activeMicro = new Map<string, Map<string,LaneState>>()
  private activeMinute = new Map<string, Map<string,LaneState>>()
  private livePositions = new Map<string,LaneState>()
  private intentIds = new Set<string>()
  private pending = new Map<string,ExecutionIntent>()
  private nextIntentRevision = 0
  private settledIntentCount = 0
  private sampleAppendClock = 0
  private sampleAppends = new WeakMap<number[], Map<string, { samples: number[]; times: number[]; previousTimes?: number[] }>>()
  private contexts=new Map<string,Map<string,LaneContext>>()
  private configWindows=new ConfigStageWindows()
  private validLineages=new Set<string>()
  private dirtyLaneIds=new Set<string>()
  private checkpointConfigs:Record<string,StrategyConfig>=Object.create(null)
  private encodedCheckpointConfigs?:LaneCheckpointPayload["configs"]
  private stageSnapshot?:StageSnapshot&{key:string}
  private dirtyEpoch=++tokenSequence
  private contextGeneration=++tokenSequence
  private volumeWeights=relationalVolumeSettings(undefined)
  private fixedVolumeWeight:number|undefined
  private readonly maxRecentTrades = 1000
  private nextRecentTrade=0
  private orderedRecentTrades?:ClosedTrade[]
  /** Parse an independently owned checkpoint without duplicating its entire ledger. */
  static fromSerialized(serialized: string): TradingEngine {
    const restored = JSON.parse(serialized) as EngineState
    if (!restored || typeof restored !== "object") throw new Error("Invalid engine state")
    return new TradingEngine(restored.settings, restored, OWN_PARSED_STATE)
  }
  /** Store loaders construct a fresh, exclusively owned state without a second whole-ledger clone. */
  static fromOwnedCheckpoint(restored:EngineState):TradingEngine{return new TradingEngine(restored.settings,restored,OWN_PARSED_STATE)}
  /** Metadata owns immutable configuration geometry once; lane rows retain only mutable state. */
  checkpointMetadata():string{
    const {lanes,...state}=this.state
    return JSON.stringify({laneRowsVersion:4,state:{...state,recentTrades:this.recentTradeRows()},configs:this.checkpointConfigs})
  }
  checkpointPayload():LaneCheckpointPayload{
    const {lanes,...state}=this.state
    return {state:{...state,recentTrades:this.recentTradeRows()},configs:this.encodedCheckpointConfigs??=encodeCheckpointConfigs(this.checkpointConfigs)}
  }
  *checkpointLanes(all=false):Generator<{id:string;data:string}>{
    const compact=(lane:LaneState)=>JSON.stringify(compactLaneV4(lane))
    if(all){for(const id in this.state.lanes)yield {id,data:compact(this.state.lanes[id])}}
    else for(const id of this.dirtyLaneIds)yield {id,data:compact(this.state.lanes[id])}
  }
  checkpointSaved():void{this.dirtyLaneIds.clear();this.dirtyEpoch=++tokenSequence}
  /** One Set probe per lane per checkpoint interval instead of one per mark. */
  private markDirty(lane:LaneState):void{
    const hidden=lane as LaneBookkeeping
    if(hidden[DIRTY_EPOCH]===this.dirtyEpoch)return
    hidden[DIRTY_EPOCH]=this.dirtyEpoch
    this.dirtyLaneIds.add(lane.id)
  }
  private immutableProof(proof:GateProof):GateProof{
    if(proof.edge)Object.freeze(proof.edge)
    if(proof.configWindow?.autoPf)Object.freeze(proof.configWindow.autoPf)
    if(proof.configWindow)Object.freeze(proof.configWindow)
    if(proof.autoPf)Object.freeze(proof.autoPf)
    return Object.freeze(proof)
  }
  /** Reuse the parent's immutable prefix instead of retaining a copied proof object in every child. */
  private internLineageProofs():void{
    const lanes=Object.values(this.state.lanes).sort((a,b)=>STAGE_INDEX[a.stage]-STAGE_INDEX[b.stage])
    for(const lane of lanes){
      const chain=lane.parentProof
      if(!chain?.length)continue
      const parent=this.state.lanes[chain.at(-1)!.laneId],prefix=parent?.parentProof
      if(prefix)for(let i=0;i<Math.min(prefix.length,chain.length-1);i++)
        if(JSON.stringify(chain[i])===JSON.stringify(prefix[i]))chain[i]=prefix[i]!
      for(const proof of chain)this.immutableProof(proof)
    }
  }
  constructor(settings: Partial<EngineSettings> = {}, restored?: EngineState, ownership?: symbol) {
    const validated = validateEngineSettings({ ...restored?.settings, ...settings })
    if (restored && restored.version !== 1) throw new Error("Unsupported engine state")
    if (restored && restored.settings.connectionId !== validated.connectionId) throw new Error("Restored engine belongs to another connection")
    this.state = restored ? ownership === OWN_PARSED_STATE ? restored : structuredClone(restored) : {
      version: 1, settings: validated, lanes: {}, signals: {}, lastTimestamp: {}, recentTrades: [], intents: [], processedCandles: 0,
      startedAt: Date.now(), updatedAt: 0, equity: validated.initialEquity, peakEquity: validated.initialEquity, maxDrawdownPct: 0, equityHistory: [],
    }
    this.state.settings = validated
    for (const intent of this.state.intents) {
      this.intentIds.add(intent.id)
      if (intent.status === "pending") this.pending.set(intent.id,intent)
      else this.settledIntentCount++
    }
    this.internLineageProofs()
    this.configs = generateEngineCatalog(validated)
    this.refreshSymbolCatalogs()
    this.state.recentLiveTrades??=this.state.recentTrades.filter(trade=>trade.stage==="live" &&
      (trade.executed || !this.state.lanes[trade.laneId]?.config.branch?.windows))
    this.state.recentTrades.reverse()
    this.refreshCoordinationIds()
    this.refreshCurrentLaneIds()
    this.state.nextActivationOrder??=0
    const openLanes:LaneState[]=[],orders=new Set<number>()
    for (const lane of Object.values(this.state.lanes)) {
      this.checkpointConfigs[lane.configId]??=lane.config
      if(lane.nextLeft!==undefined){
        const limit=lane.stage!=="live" && lane.config.branch?.windows?.[lane.stage]?.next
        if(!limit || !Number.isSafeInteger(lane.nextLeft) || lane.nextLeft<0 || lane.nextLeft>=limit)
          throw new Error("Invalid Next checkpoint counter")
      }
      if ((lane.sampleTimes?.length ?? 0) < lane.samples.length && lane.untimedSamplesThrough === undefined) {
        lane.untimedSamplesThrough = lane.sampleTimes?.at(-1) ?? lane.open?.openedAt ?? lane.lastTimestamp
        this.markDirty(lane)
      }
      this.trimSamples(lane)
      if(lane.open){
        const order=lane.open.activationOrder
        if(order!==undefined){if(!Number.isSafeInteger(order)||order<1||orders.has(order))throw new Error('Invalid active position order');orders.add(order);this.state.nextActivationOrder=Math.max(this.state.nextActivationOrder,order)}
        openLanes.push(lane)
      }
    }
    for(const lane of openLanes)if(lane.open!.activationOrder===undefined){lane.open!.activationOrder=++this.state.nextActivationOrder;this.markDirty(lane)}
    openLanes.sort((a,b)=>a.open!.activationOrder!-b.open!.activationOrder!)
    for(const lane of openLanes)this.activate(lane)
  }
  get settings(): EngineSettings { return structuredClone(this.state.settings) }
  managedSymbols():string[]{return [...new Set([...this.state.settings.symbols,...[...this.active].filter(([,lanes])=>lanes.size>0).map(([symbol])=>symbol)])]}
  lastProcessedAt(symbol: string,barSeconds:10|60=60): number | null { return (barSeconds===10?this.state.lastMicroTimestamp:this.state.lastTimestamp)?.[normalizeSymbol(symbol)] ?? null }
  updateSettings(input: Partial<EngineSettings>): void {
    const previous = this.state.settings
    if (input.connectionId && input.connectionId !== previous.connectionId) throw new Error("Use a separate engine for another connection")
    this.state.settings = validateEngineSettings({ ...previous, ...input,
      volumeRatios:{...previous.volumeRatios!,...input.volumeRatios},
      stageLastN: { ...previous.stageLastN, ...input.stageLastN }, stageMinPF: { ...previous.stageMinPF, ...input.stageMinPF },
      coordinations: { axis: { ...previous.coordinations.axis, ...input.coordinations?.axis }, block: { ...previous.coordinations.block, ...input.coordinations?.block }, dca: { ...previous.coordinations.dca, ...input.coordinations?.dca }, relate: { ...previous.coordinations.relate!, ...input.coordinations?.relate } },
    })
    if(JSON.stringify(previous)===JSON.stringify(this.state.settings))return
    this.stageSnapshot=undefined
    this.floorCache=new WeakMap()
    this.configs = generateEngineCatalog(this.state.settings)
    this.refreshSymbolCatalogs()
    this.refreshCoordinationIds()
    this.refreshCurrentLaneIds()
    this.checkpointConfigs=Object.create(null)
    this.encodedCheckpointConfigs=undefined
    for (const lane of Object.values(this.state.lanes)){
      this.checkpointConfigs[lane.configId]??=lane.config
      this.trimSamples(lane)
    }
  }
  exportState(): EngineState { return structuredClone({...this.state,recentTrades:this.recentTradeRows()}) }
  /** Existing retained model outcomes only; never reconstruct an absent exit. */
  retainedLiveCloses():ClosedTrade[]{return structuredClone(this.state.recentLiveTrades??[])}
  private refreshSymbolCatalogs(){
    const mode = this.state.settings.stageGateMode
    this.branches = mode === "parent-branches" || mode === "exec-branches" ? new ParentBranches(this.state.settings.catalog, mode === "exec-branches", config=>this.policies(config).relate?.startAfterLosses??[0]) : undefined
    this.geometry.clear()
    this.signalsBySymbol.clear()
    const cache = new Map<string,CatalogSignals>()
    for(const symbol of this.state.settings.symbols){
      const fees=this.state.settings.symbolFees?.[symbol],identity=JSON.stringify(fees??null)
      let cached=cache.get(identity)
      if (!cached) {
        const configs = fees ? generateEngineCatalog(this.state.settings,fees) : this.configs
        cached = catalogSignals(configs)
        cache.set(identity,cached)
        for (const config of configs) this.geometry.set(config.id,config)
      }
      const keys = cached.keys.map(parts=>JSON.stringify([symbol,...parts]))
      const portedKeys = new Map([...cached.minute.ported,...cached.micro.ported].map(({minutes})=>[minutes,portedStateKey(symbol,minutes)]))
      this.signalsBySymbol.set(symbol,{catalog:cached,keys,portedKeys})
    }
  }
  serializeState(): string { return JSON.stringify({...this.state,recentTrades:this.recentTradeRows()}) }
  /** Internal ring overwrites the oldest close in place. Public and durable histories are newest first. */
  private rememberTrade(trade:ClosedTrade):void{
    const trades=this.state.recentTrades
    this.orderedRecentTrades=undefined
    if(trades.length<this.maxRecentTrades){trades.push(trade);return}
    if(trades.length>this.maxRecentTrades)trades.splice(0,trades.length-this.maxRecentTrades)
    trades[this.nextRecentTrade]=trade
    this.nextRecentTrade=(this.nextRecentTrade+1)%this.maxRecentTrades
  }
  private recentTradeRows():ClosedTrade[]{
    if(!this.orderedRecentTrades){
      const trades=this.state.recentTrades,next=this.nextRecentTrade
      this.orderedRecentTrades=(next ? trades.slice(next).concat(trades.slice(0,next)) : trades.slice()).reverse()
    }
    return this.orderedRecentTrades
  }
  private activate(lane: LaneState) {
    if (!this.active.has(lane.symbol)) this.active.set(lane.symbol, new Map())
    this.active.get(lane.symbol)!.set(lane.id,lane)
    const source=(lane.config.signalTimeframeMinutes??1)<1?this.activeMicro:this.activeMinute
    if(!source.has(lane.symbol))source.set(lane.symbol,new Map())
    source.get(lane.symbol)!.set(lane.id,lane)
    if(lane.stage==="live"&&lane.open&&!lane.calculationOnly)this.livePositions.set(lane.open.id,lane)
  }
  private currentLane(lane:LaneState):boolean {
    // A lane's own stage never selects an ancestor, so its context is fixed when it is cached.
    const hidden=lane as LaneBookkeeping,context=hidden[LANE_CONTEXT]
    if(context!==undefined&&hidden[CONTEXT_GENERATION]===this.contextGeneration)return context[contextIndex(lane.direction,lane.coordination,lane.stage)]===lane
    return this.cachedLane(lane.symbol,lane.configId,lane.direction,lane.coordination,lane.stage)===lane
  }
  private cachedLane(symbol:string,configId:string,direction:Direction,coordination:Coordination,stage:Stage):LaneState|undefined{
    const ancestor = this.branches?.get(configId)?.branch?.ancestors[STAGE_INDEX[stage]]
    return this.contexts.get(symbol)?.get(ancestor?.configId ?? configId)?.[contextIndex(direction,ancestor?.coordination ?? coordination,stage)]
  }
  private cacheLane(lane:LaneState, deferPool=false):void{
    this.stageSnapshot=undefined
    let configs=this.contexts.get(lane.symbol);if(!configs){configs=new Map();this.contexts.set(lane.symbol,configs)}
    let context=configs.get(lane.configId);if(!context){context=[];configs.set(lane.configId,context)}
    context[contextIndex(lane.direction,lane.coordination,lane.stage)]=lane
    const hidden=lane as LaneBookkeeping;hidden[LANE_CONTEXT]=context;hidden[CONTEXT_GENERATION]=this.contextGeneration
    if(!deferPool&&this.stageScope(lane.config)!=="context")this.configWindows.add(lane,this.configWindowKey(lane))
  }
  private refreshCurrentLaneIds():void {
    const s=this.state.settings
    const symbols=new Set(s.symbols)
    this.contexts.clear();this.contextGeneration=++tokenSequence;this.validLineages.clear();this.configWindows=new ConfigStageWindows()
    this.childrenByLane.clear()
    this.groupKeys = new WeakMap()
    const pooledChildren: LaneState[] = []
    for (const lane of Object.values(this.state.lanes)) {
      if (!symbols.has(lane.symbol) || !this.coordinationEnabled(lane.coordination) ||
          (lane.config.execProfile && !PROFILE_BASE_COORDINATIONS.includes(lane.coordination))) continue
      if (lane.baseObservation) {
        if (!this.branches?.exec || lane.stage !== "base" || !this.signalsBySymbol.get(lane.symbol)?.catalog.configIds.has(lane.configId) ||
            (!this.branches.baseChoices(lane.config).includes(lane.coordination) && !this.baseAxisProbe(lane.config,lane.coordination))) continue
      } else if (this.branches) {
        const canonical = this.branches.restore(lane.config, this.geometry.get(lane.config.branch?.geometryId ?? ""), c => this.coordinationEnabled(c), lane.coordination)
        if (!canonical || !this.signalsBySymbol.get(lane.symbol)?.catalog.configIds.has(canonical.branch!.geometryId)) continue
        const depth = canonical.branch!.ancestors.length
        if (lane.stage === "base" && !this.branches.baseChoices(canonical).includes(lane.coordination)) continue
        if (lane.stage === "exec" && !this.branches.exec || depth !== Math.min(STAGE_INDEX[lane.stage], this.branches.evaluationStages.length - 1)) continue
        const previous = canonical.branch!.ancestors.at(-1)
        if (previous && !this.branches.choices(this.branches.evaluationStages[depth] as "main" | "real" | "exec", previous.coordination,canonical).includes(lane.coordination) && !this.axisReferenceOnly(canonical,lane.coordination,lane.stage)) continue
        if (lane.configId !== canonical.id || Boolean(lane.calculationOnly) !== this.calculationOnly(canonical,lane.coordination,lane.stage)) continue
        lane.config = canonical
      } else if (!this.signalsBySymbol.get(lane.symbol)?.catalog.configIds.has(lane.configId)) continue
      if (lane.id !== laneKey(s.connectionId,lane.symbol,lane.config,lane.direction,lane.coordination,lane.stage,this.coordinationIdentity(lane.coordination,lane.stage,lane.config,lane.symbol))) continue
      const deferPool = !!this.branches?.exec && lane.stage !== "base" && this.stageScope(lane.config)!=="context"
      this.cacheLane(lane,deferPool)
      if(deferPool)pooledChildren.push(lane)
      if (this.branches && lane.parentProof && (this.fedByParent(lane.stage,lane.config) || !this.branches.exec && lane.stage !== "live")) this.registerChild(lane)
    }
    // Checkpoint order can put children first. Resolve all parent identities before
    // admitting their outcomes into a shared configuration window.
    for(const lane of pooledChildren) {
      if(this.validLineage(lane))this.configWindows.add(lane,this.configWindowKey(lane))
    }
  }
  /** Rechecked after asynchronous exchange preflight, immediately before a new risk write. */
  isLiveIntentEligible(positionId:string,before=Infinity):boolean {
    const lane=this.livePositions.get(positionId)
    if(!lane?.open?.executionEligible||lane.open.id!==positionId||!this.currentLane(lane)||!this.processingAllows(lane,before))return false
    if (lane.config.branch?.windows) {
      const exec = this.cachedLane(lane.symbol,lane.configId,lane.direction,lane.coordination,"exec")
      const {open} = lane
      const parent = exec?.open, admission = open.admission
      const proof = parent?.executionProof, prefix = parent?.admission
      if (!exec || !parent?.executed || open.parentPositionId !== parent.id || parent.openedAt !== open.openedAt ||
          !admission || admission.length !== STAGE_INDEX.live || !prefix || prefix.length !== STAGE_INDEX.exec ||
          !proof || proof.stage !== "exec" || proof.laneId !== exec.id || !this.validLineage(lane)) return false
      const continuationCount=endSamples(this.state.settings,lane.config,"live")
      const continuation=this.continuationWindow(lane,open.openedAt)
      if(continuationCount>0&&(!continuation.enoughSamples||!continuation.qualified||!proof.continuation||
          !sameProof(proof.continuation,this.continuationEvidence(continuation,open.openedAt))))return false
      if(admission.some(isSharedProof))return false
      return admission.every((item,index)=>item.checkedAt===open.openedAt&&item.laneId===lane.parentProof![index].laneId&&
        sameProof(item,index===STAGE_INDEX.exec?proof:prefix[index])&&
        this.validGateProof(item,lane.config,EXEC_EVALUATION_STAGES[index],this.stageScope(lane.config)))
    }
    if(this.realMirror){const real=this.cachedLane(lane.symbol,lane.configId,lane.direction,lane.coordination,'real');if(!lane.open.parentPositionId||real?.open?.id!==lane.open.parentPositionId)return false}
    return this.hasParentEvidence(lane.symbol,lane.config,lane.direction,lane.coordination,"live",false,before,true)&&(lane.coordination!=="axis"||this.axisAllows(lane.symbol,lane.config,lane.direction,"live",before))
  }
  /** Exec End adds a disjoint signed Short suffix. Live keeps its own Long-only continuation. */
  endGate(lane: LaneState, before: number): StageWindowResult | undefined {
    const settings=this.state.settings, counts=endCounts(settings,lane.config,lane.stage==="live"?"live":"exec")
    if(!counts.length)return undefined
    const short=lane.stage==="exec" ? endShort(settings,lane.config) : 0
    const gateStage=lane.stage==="live"?"live":"exec"
    const minPF=Math.max(this.stageMinimum(lane.config,"exec"),settings.execEndMinPF??settings.execMinPF??DEFAULT_EXEC_MIN_PF,tpEndFloor(settings,lane.config,gateStage))
    const minSamples=endEvidenceMinimum(settings,lane.config,gateStage)
    const scope=this.stageScope(lane.config)
    const autoHistory=lane.config.autoPfPolicy?lane.config.autoPfPolicy.history+(lane.config.autoPfPolicy.recalcEvery??1)-1:0
    const exactEvidence=this.contextEvidence(lane,before)
    // A Live continuation funds real orders, so it always reads its own closes.
    const pooledEvidence=scope==="context"||scope==="shared"&&lane.stage==="live"?undefined:this.configWindows.evidence(lane,before,Math.max(Math.max(...counts)+Math.abs(short),minSamples)+autoHistory)
    const checks:StageWindowResult[]=counts.map(count=>{
      const policy=endBlockPolicy(count,short),required=blockRequired(policy)
      if(scope==="context")return {...windowMetrics(exactEvidence,required,minPF,policy,lane,minSamples),windowScope:scope}
      const exact=windowMetrics(exactEvidence,required,minPF,policy,lane,minSamples)
      if(scope==="shared"){
        if(exact.enoughSamples||!pooledEvidence)return {...exact,windowScope:scope}
        return {...windowMetrics(pooledEvidence,required,minPF,policy,lane,minSamples),windowScope:scope,shared:true}
      }
      const pooled=windowMetrics(pooledEvidence,required,minPF,policy,lane,minSamples)
      if(scope==="config"||scope==="both")return {...exact,windowScope:scope,configWindowKey:this.configWindowKey(lane),enoughSamples:exact.enoughSamples&&pooled.enoughSamples,
        qualified:exact.qualified&&pooled.qualified,configWindow:{count:pooled.count,pfSampleCount:pooled.pfSampleCount??pooled.count,
          profitFactor:pooled.profitFactor,pfState:pooled.pfState,qualified:pooled.qualified,minPF:pooled.minPF,
          profit:pooled.profit,loss:pooled.loss,...(pooled.autoPf?{autoPf:pooled.autoPf}:{}),
          ...(pooled.drawdownPct!==undefined?{drawdownPct:pooled.drawdownPct}:{}),
          ...(pooled.maxDrawdownPct!==undefined?{maxDrawdownPct:pooled.maxDrawdownPct}:{})}}
      return {...exact,windowScope:scope}
    })
    // Keep a representative 20-close view for existing summaries while preserving
    // every independent window in the proof. Promotion requires every selected count.
    const representative=checks[checks.length-1]
    return {...representative,enoughSamples:checks.every(check=>check.enoughSamples),
      qualified:checks.every(check=>check.qualified),
      ...(checks.some(check=>check.shared)?{shared:true as const}:{}),
      endChecks:checks.map(check=>({count:check.count,required:check.required,pfSampleCount:check.pfSampleCount,minPF:check.minPF,
        profitFactor:check.profitFactor,pfState:check.pfState,qualified:check.qualified,
        ...(check.blockPolicyKey?{blockPolicyKey:check.blockPolicyKey}:{}),
        ...(check.windowScope?{windowScope:check.windowScope}:{}),
        ...(check.shared?{shared:check.shared}:{}),
        ...(check.configWindow?{configWindow:{...check.configWindow}}:{}),
        ...(check.autoPf?{autoPf:check.autoPf}:{}),
        ...(check.drawdownPct!==undefined?{drawdownPct:check.drawdownPct}:{}),
        ...(check.maxDrawdownPct!==undefined?{maxDrawdownPct:check.maxDrawdownPct}:{})}))}
  }
  private continuationWindow(lane:LaneState,before:number):StageWindowResult{
    return this.endGate(lane,before)??this.stageWindow(lane,"exec",before)
  }
  private continuationEvidence(result:StageWindowResult,checkedAt:number):EndGateProof{
    return {count:result.count,required:result.required,pfSampleCount:result.pfSampleCount,minPF:result.minPF,profitFactor:result.profitFactor,pfState:result.pfState,
      qualified:result.qualified,checkedAt,...(result.blockPolicyKey?{blockPolicyKey:result.blockPolicyKey}:{}),
      ...(result.windowScope?{windowScope:result.windowScope}:{}),...(result.configWindow?{configWindow:{...result.configWindow}}:{}),
      ...(result.autoPf?{autoPf:result.autoPf}:{}),...(result.drawdownPct!==undefined?{drawdownPct:result.drawdownPct}:{}),
      ...(result.maxDrawdownPct!==undefined?{maxDrawdownPct:result.maxDrawdownPct}:{}),
      ...(result.endChecks?{checks:result.endChecks.map(check=>({...check,...(check.configWindow?{configWindow:{...check.configWindow}}:{})}))}:{})}
  }
  private processingAllows(lane: Pick<LaneState, "id" | "config" | "coordination" | "stage" | "symbol" | "configId" | "direction">, before=Infinity): boolean {
    const p = strategyProcessing(this.state.settings.catalog, lane.config)
    if ((lane.coordination === "normal" && !p.normal) || (lane.config.exitMode !== "fixed" && lane.config.trailing && !p.trailing)) return false
    // Keep an already funded DCA/Block position mirrored across Exec and Live
    // when its realized continuation window falls below the End floor: both
    // books stop scaling in together, while exits remain active. New Live
    // entries already use this same closed-outcome check in processBranches.
    if (this.branches?.exec && lane.config.branch?.windows && (lane.stage === "exec" || lane.stage === "live") &&
        (this.state.settings.execEndWindow ?? DEFAULT_EXEC_END_WINDOW) > 0) {
      const live = lane.stage === "live" ? this.state.lanes[lane.id] :
        this.cachedLane(lane.symbol,lane.configId,lane.direction,lane.coordination,"live")
      const exec = lane.stage === "exec" ? this.state.lanes[lane.id] :
        this.cachedLane(lane.symbol,lane.configId,lane.direction,lane.coordination,"exec")
      const local = this.state.lanes[lane.id]
      const funded = lane.stage === "live" ? Boolean(local?.open?.executed) :
        Boolean(local?.open?.executed || live?.open?.executed)
      if (funded) {
        if (!live?.open?.executed || !exec?.open || live.open.parentPositionId !== exec.open.id || !this.currentLane(live)) return false
        const continuation = this.continuationWindow(live,before)
        if (!continuation.enoughSamples || !continuation.qualified) return false
      }
    }
    return true
  }
  private refreshCoordinationIds(): void {
    const s = this.state.settings
    this.volumeWeights=relationalVolumeSettings(s.catalog.relationalVolumeRatios,true)
    this.fixedVolumeWeight=!this.volumeWeights.enabled||VOLUME_BUCKETS.every(bucket=>Object.keys(this.volumeWeights[bucket]).length===0)
      ? normalizedVolumeFactor(this.volumeWeights,{}) : undefined
    // Account balance changes alter future ticket sizes, not strategy identity or evidence cohorts.
    const budgetKey = (coordination: Coordination, parameters: unknown) => [s.volumeFactor,s.volumeRatios?.[coordination]??1,coordination==='axis'?s.volumeRatios?.normal:undefined,parameters]
    this.profileDcaEconomicsId = hashId(JSON.stringify(budgetKey("dca",PROFILE_DCA_SIZING)))
    for (const coordination of COORDINATIONS) {
      let parameters = coordination === "normal" ? null : s.coordinations[coordination]
      if (parameters && "auto" in parameters && !parameters.auto?.enabled) {
        const { auto: _auto, ...manual } = parameters
        parameters = manual
      }
      // Each start count is its own Set identity, so adding one never restarts its siblings.
      if (parameters && "startAfterLosses" in parameters) {
        const { startAfterLosses: _starts, ...sizing } = parameters
        parameters = sizing
      }
      this.economicsIds[coordination] = hashId(JSON.stringify(budgetKey(coordination,parameters)))
      const pfPolicy=[s.rangeMinPF,s.stageMinSamples??12,s.execMinPF,s.execEndWindow,s.execEndCounts,s.execEndMinPF,s.catalog.stepUnitPct??.1,s.catalog.tpStepMinPfMultiplier??2,s.catalog.stageMinPfGrowthFactor??1]
      this.coordinationIds[coordination] = hashId(JSON.stringify([s.volumeFactor,s.volumeRatios?.[coordination]??1,coordination==='axis'?s.volumeRatios?.normal:undefined,parameters,s.stageLastN,s.stageMinPF,pfPolicy,...(s.stageBlocks&&Object.keys(s.stageBlocks).length?[s.stageBlocks]:[])]))
      this.processedCoordinationIds[coordination]=hashId(this.coordinationIds[coordination]+':processed-sets-v1')
    }
    this.tuningPolicies.clear()
    for(const row of (s.catalog.strategyCoordinationTuning??[]) as CoordinationTuning[]){
      const policies=mergeCoordinationTuning(s.coordinations,row),ids:Partial<Record<Coordination,string>>={}
      for(const c of ["axis","block","dca","relate"] as const){
        if(!row[c])continue
        let parameters=policies[c]
        if(parameters && "auto" in parameters && !parameters.auto?.enabled){
          const {auto:_auto,...manual}=parameters;parameters=manual
        }
        if(parameters && "startAfterLosses" in parameters){
          const {startAfterLosses:_starts,...sizing}=parameters;parameters=sizing
        }
        ids[c]=hashId(JSON.stringify(budgetKey(c,parameters)))
      }
      this.tuningPolicies.set(tuningKey(row),{row,policies,ids})
    }
  }
  private get processedSets(){return this.state.settings.stageGateMode==='processed-sets'||!!this.branches}
  private get realMirror(){return this.processedSets||this.state.settings.liveEntryMode==='real-mirror'}
  private get progressionStages(): readonly Stage[] { return this.branches?.exec ? STAGES : LEGACY_STAGES }
  private get finalGate(): EvaluationStage { return this.branches?.exec ? "exec" : "real" }
  private stageScope(config:StrategyConfig):StageWindowScope{
    const {stageWindowScope,microStageWindowScope}=this.state.settings
    return (config.range==="Micro"||config.range==="Low-Range")&&microStageWindowScope&&microStageWindowScope!=="inherit"
      ? microStageWindowScope : stageWindowScope??"context"
  }
  private minimumStageSamples():number{return Math.max(1,this.state.settings.stageMinSamples??12)}
  private configWindowKey(lane:LaneState):string{
    const {config,coordination,stage,symbol,direction}=lane
    let key = this.groupKeys.get(lane)
    if (!key) { key = JSON.stringify([stage,coordination,direction,config.id,this.coordinationIdentity(coordination,stage,config,symbol)]); this.groupKeys.set(lane,key) }
    return key
  }
  private laneVolumeFactor(coordination:Coordination,config:StrategyConfig,symbol:string):number{
    return this.fixedVolumeWeight??normalizedVolumeFactor(this.volumeWeights,{indicationType:config.type,indication:config.indicationSourceId??config.type,strategy:coordination,configuration:config.branch?.geometryId??config.id,range:config.range,symbol})
  }
  private economicsId(coordination: Coordination, config: StrategyConfig): string {
    return coordination === "dca" && config.execProfile ? this.profileDcaEconomicsId : this.tunedEconomics(coordination,config)??this.economicsIds[coordination]
  }
  private endIdentity(stage:Stage, config:StrategyConfig) {
    if(stage!=="exec"&&stage!=="live")return []
    const settings=this.state.settings,short=endShort(settings,config)
    const pair=config.tpStep?settings.tpEndWindows?.[config.tpStep]:undefined
    // Both final books depend on the exact End and Live policy. Earlier Sets
    // remain usable and other TP steps' identities are unchanged.
    const ownEvidence=pair&&(pair.liveMinSamples!==undefined||pair.endMinPF!==undefined||pair.liveMinPF!==undefined)
      ? ["tp-end-evidence-v1",pair.liveMinSamples??null,pair.endMinPF??null,pair.liveMinPF??null]:[]
    return [...(short?["signed-end-v1",short]:[]),...(stage==="live" && endSamples(settings,config,"exec")>0?["long-only-v1"]:[]),endCounts(settings,config,"exec"),endCounts(settings,config,"live"),...ownEvidence]
  }
  private coordinationIdentity(coordination: Coordination,stage:Stage='base',config?:StrategyConfig,symbol?:string): string {
    if (this.branches && config?.branch && symbol) {
      const path = [...config.branch.ancestors.map(p => p.coordination), coordination]
      const parts = path.map((c,i) => [this.economicsId(c,config),this.laneVolumeFactor(c,config,symbol),this.stageWindowPolicy(config,STAGES[i] as EvaluationStage)])
      // A child formerly could inherit unqualified entries from a direct ancestor.
      // Keep those books available for exits, but never mix their evidence into new decisions.
      const strictParent = this.branches.exec && parts.some(([, ,policy],i)=>
        i<STAGE_INDEX[stage] && typeof policy==="object" && policy.direct)
      const version = strictParent ? "verified-direct-parent-v2" : this.branches.exec ? "exec-branches-v4" : "parent-branches-v1"
      return hashId(JSON.stringify([version,...(this.branches.exec&&config.adaptiveTiming?["adaptive-base-probe-v2"]:[]),...(this.edgeEnabled()?["edge-12-tp-v1"]:[]),...(this.fedByParent(stage,config)?["continuous-feed-v1"]:[]),parts,this.endIdentity(stage,config),
        this.minimumStageSamples(),this.stageMinimum(config,"exec"),this.state.settings.execEndMinPF??this.state.settings.execMinPF??DEFAULT_EXEC_MIN_PF,stage==="base"?null:this.stageScope(config),
        this.calculationOnly(config,coordination,stage)]))
    }
    if (this.branches?.exec && config && symbol && stage === "base") {
      return hashId(JSON.stringify(["base-observations-v3",...(config.adaptiveTiming?["adaptive-base-probe-v2"]:[]),...(this.edgeEnabled()?["edge-12-tp-v1"]:[]),this.minimumStageSamples(),this.economicsId(coordination,config),this.laneVolumeFactor(coordination,config,symbol),
        this.stageWindowPolicy(config,"base").minPF,this.state.settings.execEndWindow??DEFAULT_EXEC_END_WINDOW,endCounts(this.state.settings,config,"exec"),
        this.stageMinimum(config,"exec"),this.state.settings.execEndMinPF??this.state.settings.execMinPF??DEFAULT_EXEC_MIN_PF]))
    }
    let identity=this.processedSets&&stage!=='base'?this.processedCoordinationIds[coordination]:this.coordinationIds[coordination]
    if(config){const tuned=this.tunedEconomics(coordination,config);if(tuned&&tuned!==this.economicsIds[coordination])identity+=`:${tuned}`}
    if(stage==='live'&&!this.processedSets&&this.realMirror)identity+=':real-mirror-v1'
    if(config?.stepUnitPct===.1 && config.tpStep && (this.state.settings.catalog.tpStepPfMultipliers as Record<string,number>|undefined)?.[config.tpStep]!==undefined)
      identity+=`:tp-floor=${this.stageMinimum(config,"base")}`
    identity+=`:min-stage-samples=${this.minimumStageSamples()}`
    if(config&&symbol){const factor=this.laneVolumeFactor(coordination,config,symbol);if(factor!==1)identity+=`:weight=${factor}`}
    if(config&&stage!=="base"){const scope=this.stageScope(config);if(scope!=="context")identity+=`:window-scope=${scope}`}
    return coordination==='normal'&&stage==='live'&&config&&!strategyProcessing(this.state.settings.catalog,config).normal?identity+':calculation-only':identity
  }
  /** A decision can exclude the newest same-clock close and still read its full Last-N. */
  private sampleRetention(lane: Pick<LaneState, "stage" | "coordination" | "config" | "baseObservation">): number {
    const s = this.state.settings
    const source=lane.stage === "live" ? lane.config.branch?.windows&&this.branches?.exec ? "exec" : "real" : lane.stage
    const { required, blocks } = this.stageWindowPolicy(lane.config, source)
    // Live branch lanes use their own Long-only window to decide whether
    // the next position is funded. Retain the full continuation window here as
    // well as the stage block window, or Auto PF cannot be reconstructed at
    // its close-count boundary after a restart.
    const continuationWindow = this.branches?.exec && lane.stage === "live" && lane.config.branch?.windows
      ? Math.max(endSamples(s,lane.config,"live"),endEvidenceMinimum(s,lane.config,"live")) : 0
    const gateWindow = Math.max(this.minimumStageSamples(),lane.baseObservation && this.branches?.exec ? this.branches.baseSampleCounts(lane.config).at(-1)!
      : blocks ? evidenceRequired(blocks,this.minimumStageSamples()) : required
      , lane.stage === "exec" ? endSamples(s,lane.config,"exec") : 0, continuationWindow)
    const {axis,relate}=this.policies(lane.config)
    const axisWindow = !lane.config.execProfile && axis.enabled&&(
      axis.reference==="parent"?lane.stage!=="live":lane.coordination==="normal"&&(axis.reference!=="base"||lane.stage==="base"))
      ? axis.previous + axis.last : 0
    const relateWindow = lane.coordination === "relate" && lane.stage !== "base" ? relate?.evidenceMode==="level" ? relate.lastN : relate?.auto?.enabled ? relate.auto.lastN : relate?.lastN ?? 0 : 0
    // A Relate child counts its parent's losing run, so that run must survive a short window.
    const startWindow = this.branches?.exec && this.state.settings.coordinations.relate?.enabled ? Math.max(0,...relate?.startAfterLosses ?? []) : 0
    const retained = Math.max(gateWindow, axisWindow, relateWindow, startWindow) + (lane.config.autoPfPolicy ? lane.config.autoPfPolicy.history + (lane.config.autoPfPolicy.recalcEvery ?? 1) - 1 : 0)
    return Math.min(s.maxSamples, retained) + 1
  }
  private trimSamples(lane:LaneState):void {
    const retained=this.sampleRetention(lane)
    if(lane.samples.length>retained){
      if (Object.isFrozen(lane.samples)) lane.samples=lane.samples.slice(0,retained)
      else lane.samples.length=retained
      this.markDirty(lane)
    }
    if(lane.sampleTimes&&lane.sampleTimes.length>retained){
      if (Object.isFrozen(lane.sampleTimes)) lane.sampleTimes=lane.sampleTimes.slice(0,retained)
      else lane.sampleTimes.length=retained
      this.markDirty(lane)
    }
  }
  private recordSample(lane: LaneState, value: number, at: number): void {
    if (!lane.config.branch?.windows && !lane.baseObservation) {
      lane.samples.unshift(value)
      ;(lane.sampleTimes ??= []).unshift(at)
      this.trimSamples(lane)
      return
    }
    const retain = this.sampleRetention(lane)
    if (!retain) return
    if (this.sampleAppendClock !== at) {
      this.sampleAppendClock = at
      this.sampleAppends = new WeakMap()
    }
    // Position histories may share identical immutable snapshots. Each Set
    // replaces only its own reference on close, including when siblings diverge.
    let updates = this.sampleAppends.get(lane.samples)
    if (!updates) this.sampleAppends.set(lane.samples, updates = new Map())
    const key = `${retain}/${value}`
    let next = updates.get(key)
    if (!next || next.previousTimes !== lane.sampleTimes) {
      const samples = [value, ...lane.samples.slice(0, retain - 1)]
      const times = [at, ...(lane.sampleTimes ?? []).slice(0, retain - 1)]
      Object.freeze(samples)
      Object.freeze(times)
      next = { samples, times, previousTimes: lane.sampleTimes }
      updates.set(key, next)
    }
    lane.samples = next.samples
    lane.sampleTimes = next.times
  }
  private contextEvidence(lane: LaneState, before: number): WindowEvidence {
    const times = lane.sampleTimes
    const legacyThrough = lane.untimedSamplesThrough ?? 0
    if (Math.max(times?.[0] ?? 0, legacyThrough) < before) return lane
    let start = 0
    if (times) while (start < times.length && times[start] >= before) start++
    const end = legacyThrough >= before ? times?.length ?? 0 : lane.samples.length
    const samples = lane.samples.slice(start, end)
    if (Object.isFrozen(lane.samples)) Object.freeze(samples)
    return {config: lane.config, samples, closedCount: Math.max(0,lane.closedCount - start - (lane.samples.length-end)), timedSampleCount: Math.max(0, (times?.length ?? 0) - start)}
  }
  /** Resolve the configuration's TP-step floor, stage growth, and any higher configured range floor. */
  private floorCache = new WeakMap<StrategyConfig,Record<EvaluationStage,number>>()
  private stageMinimum(config: StrategyConfig | undefined, source: EvaluationStage): number {
    const settings = this.state.settings
    const configured = source === "exec" ? settings.execMinPF ?? DEFAULT_EXEC_MIN_PF : settings.stageMinPF[source]
    // A zero stage floor remains the explicit legacy-mode switch used by research fixtures.
    if (settings.stageGateMode !== "exec-branches" && configured <= 0) return configured
    if(!config)return progressiveStagePfFloors(config,settings)[source]
    let floors=this.floorCache.get(config)
    if(!floors){
      floors=progressiveStagePfFloors(config,settings)
      this.floorCache.set(config,floors)
    }
    return floors[source]
  }
  private stageWindowPolicy(config: StrategyConfig | undefined, source: EvaluationStage) {
    const settings = this.state.settings
    const ownBlocks = config?.branch?.windows?.[source]
    const minPF = this.stageMinimum(config, source)
    // Direct admission disables the pattern only. The PF check needs the
    // configured own-sample minimum and grows to the last 20 closes.
    if (ownBlocks && blockRequired(ownBlocks)===0) return {required:Math.min(20,settings.maxSamples), minPF, blocks:undefined, direct:true}
    if (ownBlocks) return { required: blockRequired(ownBlocks), minPF, blocks: ownBlocks }
    if (source === "exec") return { required: 1, minPF, blocks: undefined }
    const own = config?.stageLastN?.[source]
    return { required: own ?? settings.stageLastN[source], minPF,
      blocks: own === undefined ? settings.stageBlocks?.[source] : undefined }
  }
  /** Lifetime limit of a Set (`edgeMinSamples`, `edgeMinPF`): it keeps trading and sampling, but promotes nothing while its whole record loses. */
  private losingLifetime(lane: LaneState): boolean {
    const { edgeMinSamples = 0, edgeMinPF = 1 } = this.state.settings
    return edgeMinSamples > 0 && lane.closedCount >= edgeMinSamples && lane.grossProfit < edgeMinPF * lane.grossLoss
  }
  private edgeEnabled() { return this.branches?.exec && this.state.settings.stageEdgeEnabled }
  private stageWindow(lane:LaneState | undefined,source:EvaluationStage,before:number,exact=false):StageWindowResult {
    const local=this.localStageWindow(lane,source,before,exact)
    const window=local.qualified&&lane&&this.losingLifetime(lane)?{...local,qualified:false}:local
    if(!this.edgeEnabled() || !lane || lane.stage==="live")return window
    const edge=lane.edge
    const complete=edge?.count===lane.closedCount && (lane.sampleTimes?.[0]??0)<before
    return {...window,edge,enoughSamples:window.enoughSamples&&complete&&edge.count>=12,
      qualified:window.qualified&&complete&&edgePasses(edge,window.minPF)}
  }
  private localStageWindow(lane:LaneState | undefined,source:EvaluationStage,before:number,exact=false):StageWindowResult {
    const { required, minPF, blocks, direct } = this.stageWindowPolicy(lane?.config, source)
    const minSamples=this.minimumStageSamples()
    const scope=lane&&!exact?this.stageScope(lane.config):"context"
    const context=lane?this.contextEvidence(lane,before):undefined
    // Window metrics can be cached across siblings. Apply the mutable counter
    // only after the pure evidence lookup and never spend it on a snapshot.
    const ownWindow=(width:number)=>{
      const result=windowMetrics(context,width,minPF,blocks,lane,minSamples)
      if(!blocks?.next || lane?.nextLeft===undefined)return result
      return {...result,qualified:lane.nextLeft>0 && result.nextEligible===true}
    }
    if(!lane||scope==="context")return ownWindow(direct ? Math.max(1,Math.min(required,context?.samples.length??0)) : required)
    if(scope==="shared"){
      const own=ownWindow(direct ? Math.max(1,Math.min(required,context?.samples.length??0)) : required)
      if(own.enoughSamples||lane.stage==="live")return {...own,windowScope:scope}
      const evidence=this.sharedEvidence(lane,before,Math.max(blocks?evidenceRequired(blocks,minSamples):minSamples,required))
      const width=direct ? Math.max(1,Math.min(required,evidence?.samples.length??0)) : required
      const wide=windowMetrics(evidence,width,minPF,blocks,lane,minSamples)
      const patterned=lane.nextLeft!==undefined&&blocks?.next?{...wide,qualified:lane.nextLeft>0&&wide.nextEligible===true}:wide
      return {...patterned,windowScope:scope,shared:true}
    }
    const autoHistory=lane.config.autoPfPolicy?lane.config.autoPfPolicy.history+(lane.config.autoPfPolicy.recalcEvery??1)-1:0
    const configEvidence=this.configWindows.evidence(lane,before,Math.max(blocks?evidenceRequired(blocks,minSamples):minSamples,required)+autoHistory)
    const width=direct ? Math.max(1,Math.min(required,configEvidence?.samples.length??0,context?.samples.length??required)) : required
    const wide=windowMetrics(configEvidence,width,minPF,blocks,lane,minSamples)
    const own=ownWindow(width)
    return {...own,windowScope:scope,enoughSamples:own.enoughSamples&&wide.enoughSamples,qualified:own.qualified&&wide.qualified,
      configWindowKey:this.configWindowKey(lane),
      configWindow:{count:wide.count,pfSampleCount:wide.pfSampleCount??wide.count,profitFactor:wide.profitFactor,pfState:wide.pfState,qualified:wide.qualified,minPF:wide.minPF,profit:wide.profit,loss:wide.loss,
        ...(wide.autoPf?{autoPf:wide.autoPf}:{}),...(wide.drawdownPct!==undefined?{drawdownPct:wide.drawdownPct}:{}),
        ...(wide.maxDrawdownPct!==undefined?{maxDrawdownPct:wide.maxDrawdownPct}:{})}}
  }
  /**
   * The newest closes of one configuration, stage, coordination and direction on every symbol. A Base Set reads the observation
   * stream of its geometry, which takes every entry, so window variants of one trade never count twice.
   */
  private sharedEvidence(lane:LaneState,before:number,limit:number) {
    const geometryId=lane.stage==="base"?lane.config.branch?.geometryId:undefined
    const probe=geometryId?this.cachedLane(lane.symbol,geometryId,lane.direction,lane.coordination,"base"):undefined
    const auto=lane.config.autoPfPolicy
    return this.configWindows.evidence(probe?.baseObservation?probe:lane,before,limit+(auto?auto.history+(auto.recalcEvery??1)-1:0))
  }
  private lane(symbol: string, config: StrategyConfig, direction: Direction, coordination: Coordination, stage: Stage, baseObservation=false): LaneState {
    const cached=this.cachedLane(symbol,config.id,direction,coordination,stage);if(cached)return cached
    const id = laneKey(this.state.settings.connectionId, symbol, config, direction, coordination, stage, this.coordinationIdentity(coordination,stage,config,symbol))
    if (!this.state.lanes[id]) {
      this.state.lanes[id] = { id, symbol, configId: config.id, direction, coordination, stage, ...(baseObservation && {baseObservation:true}), ...(baseObservation || this.calculationOnly(config,coordination,stage) ? {calculationOnly:true} : {}), config: Object.freeze(config), samples: baseObservation||config.branch?.windows ? emptySamples : [], closedCount: 0, wins: 0, netPnl: 0, grossProfit: 0, grossLoss: 0, lastTimestamp: 0, admissionCount: 0, costTotal:0,admittedClosed:0,admittedProfit:0,admittedLoss:0,admittedNetPnl:0 }
      if(!this.checkpointConfigs[config.id]){
        this.checkpointConfigs[config.id]=config
        this.encodedCheckpointConfigs=undefined
      }
    }
    this.cacheLane(this.state.lanes[id])
    return this.state.lanes[id]
  }
  private validEndGateProof(proof:EndGateProof|undefined,config:StrategyConfig,counts:readonly number[],scope:StageWindowScope,checkedAt:number,stage:"exec"|"live"):boolean{
    const allowIncomplete=stage==="live"
    if(!counts.length)return proof===undefined
    if(!proof||proof.checkedAt!==checkedAt||(proof.windowScope??"context")!==scope)return false
    const checks=proof.checks??(counts.length===1?[proof]:undefined)
    if(!checks||checks.length!==counts.length)return false
    const settings=this.state.settings,baseFloor=Math.max(this.stageMinimum(config,"exec"),
      settings.execEndMinPF??settings.execMinPF??DEFAULT_EXEC_MIN_PF,config.autoPfFloor??0,tpEndFloor(settings,config,stage))
    const cap=config.maxWindowDrawdownPct
    const short=stage==="exec"?endShort(settings,config):0
    const validCheck=(check:EndGateCheck,long:number):boolean=>{
      const expected=long+Math.abs(short)
      const pfTarget=Math.max(expected,endEvidenceMinimum(settings,config,stage))
      if(!Number.isInteger(check.count)||check.count<0||check.count>expected||check.required!==expected||
          !Number.isInteger(check.pfSampleCount)||check.pfSampleCount!<0||check.pfSampleCount!>pfTarget||
          (check.qualified&&check.pfSampleCount!==pfTarget)||
          (check.qualified&&check.count!==expected)||
          (check.blockPolicyKey??null)!==blockPolicyKey(endBlockPolicy(long,short))||
          (check.windowScope!==undefined&&check.windowScope!==scope)||
          !(check.profitFactor===null||typeof check.profitFactor==="number"&&Number.isFinite(check.profitFactor))||
          !["finite","no-losses","unknown","empty","flat"].includes(check.pfState)||
          !validAutoPfEvidence(config.autoPfPolicy,check.autoPf)||
          (check.maxDrawdownPct??0)!==(cap??0))return false
      const floor=Math.max(baseFloor,autoPfMinimum(config.autoPfPolicy,check.autoPf))
      if(check.autoPf===undefined?check.minPF<floor:check.minPF!==floor)return false
      if(check.qualified&&(!passedRatio(check)||check.profitFactor===null||check.profitFactor<check.minPF))return false
      if(!allowIncomplete&&!check.qualified)return false
      if(cap!==undefined&&(!Number.isFinite(check.drawdownPct)||check.drawdownPct!<0||check.drawdownPct!>cap))return false
      const wide=check.configWindow
      if(scope==="both"||scope==="config"){
        if(!wide||!Number.isInteger(wide.count)||wide.count<0||wide.count>expected||!Number.isInteger(wide.pfSampleCount)||wide.pfSampleCount!<0||wide.pfSampleCount!>pfTarget||
            (check.qualified&&wide.pfSampleCount!==pfTarget)||
            (check.qualified&&(!wide.qualified||wide.count!==expected||typeof wide.profitFactor!=="number"||!Number.isFinite(wide.profitFactor)||!passedRatio(wide)))||
            !validAutoPfEvidence(config.autoPfPolicy,wide.autoPf)||
            (wide.maxDrawdownPct??0)!==(cap??0))return false
        const wideFloor=Math.max(baseFloor,autoPfMinimum(config.autoPfPolicy,wide.autoPf))
        if(wide.minPF!==undefined&&(wide.autoPf===undefined?wide.minPF<wideFloor:wide.minPF!==wideFloor))return false
        if(check.qualified&&(wide.minPF!==wideFloor||wide.profitFactor===null||wide.profitFactor<wideFloor))return false
        if(cap!==undefined&&check.qualified&&(!Number.isFinite(wide.drawdownPct)||wide.drawdownPct!<0||wide.drawdownPct!>cap))return false
      }else if(wide)return false
      return true
    }
    if(!counts.every((count,index)=>validCheck(checks[index],count)))return false
    const representative=checks[checks.length-1]
    const allQualified=checks.every(check=>check.qualified)
    if(proof.count!==representative.count||proof.required!==representative.required||proof.pfSampleCount!==representative.pfSampleCount||proof.minPF!==representative.minPF||
        proof.profitFactor!==representative.profitFactor||proof.pfState!==representative.pfState||
        proof.qualified!==allQualified||(proof.blockPolicyKey??null)!==(representative.blockPolicyKey??null)||
        (proof.maxDrawdownPct??0)!==(cap??0))return false
    if(!allowIncomplete&&!allQualified)return false
    if(proof.autoPf!==undefined&&!validAutoPfEvidence(config.autoPfPolicy,proof.autoPf))return false
    if(cap!==undefined&&allQualified&&(!Number.isFinite(proof.drawdownPct)||proof.drawdownPct!<0||proof.drawdownPct!>cap))return false
    if((scope==="both"||scope==="config")&&!proof.configWindow)return false
    if(scope!=="both"&&scope!=="config"&&proof.configWindow)return false
    return true
  }
  private validGateProof(proof: GateProof, config: StrategyConfig, source: EvaluationStage, scope: StageWindowScope): boolean {
    const { required, blocks, minPF, direct } = this.stageWindowPolicy(config,source)
    // Direct 0/0/0 policies intentionally grow from the closed entries that
    // the parent admitted. Their effective width is recorded in the proof;
    // comparing it with the configured 20-close ceiling would reject every
    // valid direct lane that qualified after the minimum evidence count.
    const expectedPfSamples=Math.max(direct?proof.required:required,blocks?evidenceRequired(blocks,this.minimumStageSamples()):this.minimumStageSamples())
    if (this.edgeEnabled() && !edgePasses(proof.edge,proof.minPF))return false
    if (proof.directAdmission!==undefined || !validAutoPfEvidence(config.autoPfPolicy,proof.autoPf)) return false
    const floor = Math.max(minPF,config.autoPfFloor??0,autoPfMinimum(config.autoPfPolicy,proof.autoPf))
    const cap = config.maxWindowDrawdownPct
    if (proof.stage!==source||!proof.qualified||!passedRatio(proof)||(proof.windowScope??"context")!==scope||
        !Number.isFinite(proof.checkedAt)||proof.checkedAt<=0||typeof proof.profitFactor!=="number"||
        !Number.isFinite(proof.profitFactor)||proof.profitFactor<floor||proof.minPF!==floor||
        proof.pfSampleCount!==expectedPfSamples||
        proof.count!==proof.required||(direct ? !Number.isInteger(proof.required)||proof.required<1||proof.required>required : proof.required!==(blocks?blockRequired(blocks):required))||
        !matchesBlockKey(proof.blockPolicyKey,blocks)||(proof.maxDrawdownPct??0)!==(cap??0)) return false
    if (cap!==undefined&&(!Number.isFinite(proof.drawdownPct)||proof.drawdownPct!<0||proof.drawdownPct!>cap)) return false
    const wide = proof.configWindow
    if (scope==="both"||scope==="config") {
      if(!wide?.qualified||wide.pfState!==undefined&&!passedRatio(wide)||wide.count!==proof.required||wide.pfSampleCount!==expectedPfSamples||typeof wide.profitFactor!=="number"||!Number.isFinite(wide.profitFactor))return false
      if(!validAutoPfEvidence(config.autoPfPolicy,wide.autoPf))return false
      const wideFloor=Math.max(minPF,config.autoPfFloor??0,autoPfMinimum(config.autoPfPolicy,wide.autoPf))
      if(wide.minPF!==undefined&&wide.minPF!==wideFloor||wide.profitFactor<wideFloor)return false
      if(cap!==undefined&&(!Number.isFinite(wide.drawdownPct)||wide.drawdownPct!<0||wide.drawdownPct!>cap))return false
      if((wide.maxDrawdownPct??0)!==(cap??0))return false
    }
    const execCounts=endCounts(this.state.settings,config,"exec")
    if(source!=="exec"||!execCounts.length)return proof.endGate===undefined&&proof.continuation===undefined
    if(!this.validEndGateProof(proof.endGate,config,execCounts,scope,proof.checkedAt,"exec"))return false
    const liveCounts=endCounts(this.state.settings,config,"live")
    if(proof.continuation&&!this.validEndGateProof(proof.continuation,config,liveCounts,scope,proof.checkedAt,"live"))return false
    return true
  }
  private validLineage(lane:LaneState|undefined):boolean{
    if(!lane)return false
    if(this.validLineages.has(lane.id))return true
    const stages = this.progressionStages
    const index=stages.indexOf(lane.stage)
    const scope=this.stageScope(lane.config)
    const valid=index===0||Boolean(lane.parentProof?.length===index&&lane.parentProof.every((proof,i)=>{
      const source=stages[i] as EvaluationStage
      const parent=this.cachedLane(lane.symbol,lane.configId,lane.direction,lane.coordination,source)
      return !!parent && proof.laneId===parent.id && this.validGateProof(proof,lane.config,source,scope)
    }))
    if (!valid) return false
    if (this.branches && index > 0) {
      const chain = lane.parentProof!, last = chain[index-1], parent = this.state.lanes[last.laneId]
      if (!this.validLineage(parent) || chain.some((p,i) => i > 0 && p.checkedAt < chain[i-1].checkedAt)) return false
      for (let i=0; i<index-1; i++) {
        const previous = parent.parentProof?.[i]
        if (!previous || !sameProof(chain[i],previous)) return false
      }
    }
    this.validLineages.add(lane.id)
    return true
  }
  private hasParentEvidence(symbol: string, config: StrategyConfig, direction: Direction, coordination: Coordination, stage: Stage,creation=false,before=Infinity,exact=false): boolean {
    if (stage === "base") return true
    if (config.branch?.windows) {
      const lane = this.cachedLane(symbol,config.id,direction,coordination,stage)
      return this.validLineage(lane)
    }
    if(this.processedSets){
      if(stage!=='live'&&!creation)return this.validLineage(this.cachedLane(symbol,config.id,direction,coordination,stage))
      const parent=this.progressionStages[this.progressionStages.indexOf(stage)-1] as EvaluationStage,lane=this.cachedLane(symbol,config.id,direction,coordination,parent)
      return this.validLineage(lane) && this.stageWindow(lane,parent,before,exact).qualified &&
        (stage !== "live" || this.stageScope(config) === "context" || this.stageWindow(lane,parent,before,!exact).qualified)
    }
    for(let i=LEGACY_STAGES.indexOf(stage as typeof LEGACY_STAGES[number])-1;i>=0;i--){
      const parent=LEGACY_STAGES[i] as EvaluationStage
      const lane=this.cachedLane(symbol,config.id,direction,coordination,parent)
      if(!this.stageWindow(lane,parent,before,exact).qualified)return false
    }
    return true
  }
  private axisAllows(symbol: string, config: StrategyConfig, direction: Direction, stage: Stage, before=Infinity): boolean {
    const axis = this.policies(config).axis
    const parent=axis.reference==="parent"&&stage!=="base"?config.branch?.ancestors[STAGE_INDEX[stage]-1]:undefined
    const referenceStage=parent?STAGES[STAGE_INDEX[stage]-1]:axis.reference==="base"?"base":stage==="live"&&this.realMirror?this.finalGate:stage
    const referenceConfig=parent?.configId??(referenceStage==="base"&&this.branches?.exec?config.branch?.geometryId??config.id
      :config.branch?.ancestors[STAGE_INDEX[referenceStage]]?.configId??config.id)
    const reference=this.cachedLane(symbol,referenceConfig,direction,parent?.coordination??"normal",referenceStage)
    if (!reference) return false
    const source = this.contextEvidence(reference,before)
    if (source.samples.length < axis.previous + axis.last) return false
    const autoPf = laneAutoPf(source, axis.previous + axis.last)
    const threshold = Math.max(this.stageWindowPolicy(config, referenceStage === "live" ? "real" : referenceStage).minPF, config.autoPfFloor??0,autoPfMinimum(reference.config.autoPfPolicy,autoPf))
    const cached=axisCache.get(source),samples=source.samples
    if(cached&&cached.closed===source.closedCount&&cached.samples===samples&&cached.length===samples.length&&cached.head===samples[0]&&cached.previous===axis.previous&&cached.last===axis.last&&cached.outcome===axis.outcome&&cached.threshold===threshold)return cached.allowed
    if(!knownWindow(samples,axis.last+axis.previous)){
      axisCache.set(source,{closed:source.closedCount,samples,length:samples.length,head:samples[0],previous:axis.previous,last:axis.last,outcome:axis.outcome,threshold,allowed:false});return false
    }
    let profit=0,loss=0,lastNet=0
    for(let i=0;i<axis.last;i++)lastNet+=samples[i]
    for(let i=axis.last;i<axis.last+axis.previous;i++){profit+=Math.max(0,samples[i]);loss+=Math.max(0,-samples[i])}
    const allowed=[profit,loss,lastNet].every(Number.isFinite)&&describeProfitFactor(profit,loss,axis.previous).profitFactor>=threshold&&(axis.outcome==='any'||(axis.outcome==='positive'?lastNet>0:lastNet<0))
    axisCache.set(source,{closed:source.closedCount,samples,length:samples.length,head:samples[0],previous:axis.previous,last:axis.last,outcome:axis.outcome,threshold,allowed})
    return allowed
  }
  private gateProof(lane: LaneState | undefined, stage: EvaluationStage, checkedAt: number, proof = this.stageWindow(lane, stage, checkedAt), end?:StageWindowResult,continuation?:StageWindowResult): GateProof {
    const endGate:EndGateProof|undefined=end?{count:end.count,required:end.required,pfSampleCount:end.pfSampleCount,minPF:end.minPF,profitFactor:end.profitFactor,pfState:end.pfState,qualified:end.qualified,checkedAt,...(end.blockPolicyKey?{blockPolicyKey:end.blockPolicyKey}:{}),...(end.windowScope?{windowScope:end.windowScope}:{}),...(end.shared?{shared:end.shared}:{}),...(end.configWindow?{configWindow:{...end.configWindow}}:{}),...(end.autoPf?{autoPf:end.autoPf}:{}),...(end.drawdownPct!==undefined?{drawdownPct:end.drawdownPct}:{}),...(end.maxDrawdownPct!==undefined?{maxDrawdownPct:end.maxDrawdownPct}:{}),...(end.endChecks?{checks:end.endChecks.map(check=>({...check,...(check.configWindow?{configWindow:{...check.configWindow}}:{})}))}:{})}:undefined
    const continuationProof=continuation?this.continuationEvidence(continuation,checkedAt):undefined
    return {stage,laneId:lane?.id??"",...(proof.edge?{edge:proof.edge}:{}),count:proof.count,required:proof.required,pfSampleCount:proof.pfSampleCount,minPF:proof.minPF,profitFactor:proof.profitFactor,pfState:proof.pfState,qualified:proof.qualified,checkedAt,...(proof.maxDrawdownPct!==undefined?{drawdownPct:proof.drawdownPct,maxDrawdownPct:proof.maxDrawdownPct}:{}),...(proof.blockPolicyKey?{blockPolicyKey:proof.blockPolicyKey}:{}),...(proof.windowScope?{windowScope:proof.windowScope}:{}),...(proof.shared?{shared:proof.shared}:{}),...(proof.configWindow?{configWindow:{...proof.configWindow}}:{}),...(proof.autoPf?{autoPf:proof.autoPf}:{}),...(endGate?{endGate}:{}),...(continuationProof?{continuation:continuationProof}:{})}
  }
  private attachLineage(lane:LaneState,entryProof:GateProof[]) {
    if (!lane.parentProof) {
      const direct = entryProof.at(-1)!
      const parent = this.state.lanes[direct.laneId]
      lane.parentProof = [...(parent.parentProof ?? []), direct]
    }
    if (!this.validLineage(lane)) throw new Error("Exec Set lineage does not match its own parent")
  }
  private open(lane: LaneState, candle: Candle, mirror?:PaperPosition, entryProof?:GateProof[], observation=false): PaperPosition {
    this.stageSnapshot=undefined
    this.markDirty(lane)
    const s = this.state.settings
    const policy=this.policies(lane.config)
    let block = policy.block
    let dca = lane.config.execProfile ? PROFILE_DCA_SIZING : policy.dca
    if(dca.distanceSlRatio!==undefined)dca={...dca,distancePct:lane.config.stoploss*100*dca.distanceSlRatio}
    let relation = policy.relate
    // Freeze the effective threshold at entry. Raises cannot inherit another
    // TP's decision, or use a weaker threshold than the owning Set.
    if(!mirror && ((lane.coordination==="block" && block.auto?.enabled) ||
      (lane.coordination==="dca" && dca.auto?.enabled) ||
      (lane.coordination==="relate" && lane.stage!=="base" && relation?.enabled))){
      const source=lane.stage==="live" ? (this.branches?.exec?"exec":"real") : lane.stage
      const floor=lane.config.autoPfPolicy ? this.localStageWindow(lane,source,candle.timestamp,true).minPF
        : Math.max(this.stageMinimum(lane.config,source),lane.config.autoPfFloor??0)
      if(lane.coordination==="block" && block.auto && floor>block.auto.minPF)
        block={...block,auto:{...block.auto,minPF:floor}}
      if(lane.coordination==="dca" && dca.auto && floor>dca.auto.minPF)
        dca={...dca,auto:{...dca.auto,minPF:floor}}
      if(lane.coordination==="relate" && relation)
        relation={...relation,minPF:Math.max(floor,relation.minPF),
          auto:relation.auto && {...relation.auto,minPF:Math.max(floor,relation.auto.minPF)}}
    }
    const proof=(stage:EvaluationStage)=>this.gateProof(this.cachedLane(lane.symbol,lane.configId,lane.direction,lane.coordination,stage),stage,candle.timestamp)
    let admission = entryProof
    if (entryProof) {
      this.attachLineage(lane,entryProof)
    } else if(observation) {
      if(!this.validLineage(lane))throw new Error('Observed Set lineage does not match its own parent')
    } else if(lane.stage!=='base'){
      const depth = LEGACY_STAGES.indexOf(lane.stage as typeof LEGACY_STAGES[number])
      if(this.processedSets){
        if(lane.stage==='live'||!lane.parentProof){
          const parent=LAST_N_STAGES[depth-1],parentLane=this.cachedLane(lane.symbol,lane.configId,lane.direction,lane.coordination,parent)!
          if(!this.validLineage(parentLane))throw new Error('Processed parent has no valid own-set lineage')
          admission=[...(parentLane.parentProof??[]),this.immutableProof(proof(parent))]
          lane.parentProof??=admission
        }else admission=lane.parentProof.map(p=>({...p}))
        if(!this.validLineage(lane))throw new Error('Processed set lineage does not match this configuration')
      }else admission=LAST_N_STAGES.slice(0,depth).map(proof)
    }
    if(admission?.some(proof=>!proof.qualified))throw new Error('Cannot admit a trade without its own qualified parent evidence')
    const total = s.baseNotional * (s.volumeFactor / SYSTEM_VOLUME_DIVISOR)*(s.volumeRatios?.[lane.coordination]??1)*this.laneVolumeFactor(lane.coordination,lane.config,lane.symbol)
    const relateEvidence = lane.coordination === "relate" && lane.stage !== "base" && !mirror
      ? this.contextEvidence(lane,candle.timestamp) : undefined
    const relateAuto = relation?.auto
    const inherited = relateEvidence && relation?.evidenceMode!=="level" && relateAuto?.enabled && relateAuto.inherit ? this.relateInherited(lane,candle.timestamp,relateAuto.lastN) : undefined
    const relate = relateEvidence ? relateAllocation(relateEvidence.samples,lane.config,relation!,
      relateEvidence.timedSampleCount ?? relateEvidence.sampleTimes?.length,inherited) : 1
    // A quantity-based rising-price add costs more than its entry-priced
    // tranche. Reserve headroom up front, not by silently increasing the
    // budget or starving the final long Block / short DCA addition.
    const dcaHeadroom=lane.coordination==="dca"&&dca.addBasis==="quantity"&&lane.direction==="short"?(1+lane.config.stoploss)**dca.steps:1
    const blockHeadroom=lane.coordination==="block"&&block.addBasis==="quantity"&&lane.direction==="long"?(1+lane.config.takeprofit)**block.steps:1
    const notional = lane.coordination==="dca" && dca.budgetMode==="shared" ? total/(1+dca.steps*dca.multiplier*dcaHeadroom)
      : lane.coordination !== "block" ? total * relate : block.behavior==="rounds" ? total*blockRoundBudget(lane,block) : block.mode === "shared" ? total / (1 + block.steps * block.ratio*blockHeadroom) : total
    const quantity = notional / candle.close
    const exitMode = lane.config.exitMode ?? (lane.config.trailing ? "trailing" : "fixed")
    const position: PaperPosition = {
      id: `${lane.id}@${candle.timestamp}`, activationOrder:++this.state.nextActivationOrder!,openedAt: candle.timestamp, direction: lane.direction,...(admission?{admission}:{}),...(observation?{observation:true as const}:{}),
      fills: [{ price: candle.close, quantity, timestamp: candle.timestamp, kind: "entry" }], quantity,
      sizing: { baseBudget: total, block, dca },
      entryPrice: candle.close, peak: candle.close, lastAddPrice: candle.close, addedSteps: 0,
      costPct: lane.config.roundTripCostPct ?? POSITION_COST_PCT_DEFAULT,
      takeProfitPct: lane.config.takeprofit * 100, stopLossPct: lane.config.stoploss * 100,
      exitMode, maxHoldMinutes: mirror?.maxHoldMinutes ?? (lane.config.autoMaxHold ? lane.maxHold : lane.timing)?.hold ?? lane.config.maxHoldMinutes ?? 240, notional,
      trailingBasis: (lane.config.catalogVersion ?? 2)>=3?"peak":"entry",
      ...(isFixedTrailing(exitMode) ? { trailingReferencePrice: candle.close } : {}),
      trailDistancePct:lane.config.trailDistancePct,exitPolicyVersion:lane.config.catalogVersion??2,
      ...(lane.config.trailStartPct!==undefined?{trailStartPct:lane.config.trailStartPct}:{}),...(lane.config.trailRatio!==undefined?{trailRatio:lane.config.trailRatio}:{}),
    }
    const minHold = mirror ? mirror.minHoldMinutes : lane.config.autoMinHold ? lane.minHold?.hold ?? lane.config.minHoldMinutes : lane.config.minHoldMinutes
    if (minHold) position.minHoldMinutes = minHold
    if (minHold && lane.config.autoMinHold && !mirror) position.holdTrial = []
    if (lane.config.autoMaxHold && !mirror) position.maxHoldTrial = []
    if (lane.coordination === "dca" && dca.auto?.enabled && !mirror) position.dcaProbePrices = []
    if (lane.coordination === "block" && block.auto?.enabled && !mirror) {
      if (block.behavior === "rounds") position.blockRoundLevel = lane.blockRound?.level ?? 0
      else position.blockProbePrices = []
    }
    if(mirror){
      // Use the final gate's allocation, including its Block recovery budget.
      position.fills=mirror.fills.map(fill=>({...fill}));position.quantity=mirror.quantity
      position.notional=mirror.notional;position.entryPrice=mirror.entryPrice;position.sizing=mirror.sizing
    }
    lane.open = position; lane.lastTimestamp = candle.timestamp; lane.admittedAt ??= candle.timestamp; lane.admissionCount++
    this.activate(lane)
    return position
  }
  /**
   * Older returns of the same trade stream held by ancestor Sets, newest first.
   * Each ancestor contributes only closes before the descendant's first admission.
   * A coordination that can alter the entry basis ends the comparable stream.
   */
  private relateInherited(lane: LaneState, before: number, limit: number): number[] | undefined {
    const chain = lane.parentProof
    if (!chain?.length) return undefined
    const out: number[] = []
    let horizon = Math.min(before, lane.admittedAt ?? before)
    // Closes from before the wait belong to another trade stream.
    const start = lane.config.branch?.relateStart
    for (let i = chain.length - 1; i >= (start ? STAGE_INDEX[start.stage] : 0) && out.length < limit; i--) {
      const ancestor = this.state.lanes[chain[i].laneId]
      if (!ancestor || ancestor.coordination==="dca" || ancestor.coordination==="block") break
      const times = ancestor.sampleTimes
      if (times) for (let k = 0; k < times.length && out.length < limit; k++) if (times[k] < horizon) out.push(ancestor.samples[k])
      if (ancestor.admittedAt !== undefined) horizon = Math.min(horizon, ancestor.admittedAt)
    }
    return out
  }
  private close(lane: LaneState, candle: Candle, reason: string): ClosedTrade {
    this.stageSnapshot=undefined
    this.markDirty(lane)
    const open = lane.open!, sign = lane.direction === "long" ? 1 : -1
    const grossPnl = sign * (candle.close - open.entryPrice) * open.quantity
    // Expected fees+slippage at recorded entry notional. Exchange settlements remain separate.
    const cost = open.notional * open.costPct / 100, netPnl = grossPnl - cost
    const netReturnPct = netPnl / open.notional * 100
    const trade: ClosedTrade = { id: open.id, laneId: lane.id, configId: lane.configId, symbol: lane.symbol, direction: lane.direction, stage: lane.stage, coordination: lane.coordination,
      openedAt: open.openedAt, closedAt: candle.timestamp, entryPrice: open.entryPrice, exitPrice: candle.close,
      quantity: open.quantity, notional: open.notional, grossPnl, cost, netPnl, netReturnPct, reason, fills: open.fills.map(f=>({...f})), source: "paper",...(open.executed?{executed:true}:{}),...(open.executionProof?{executionProof:open.executionProof}:{}),...(open.progressionProof?{progressionProof:open.progressionProof}:{}),...(open.admission?{admission:open.admission.map(p=>({...p}))}:{}),...(open.parentPositionId?{parentPositionId:open.parentPositionId}:{}),...(open.observation?{observation:true as const}:{}) }
    if (lane.coordination === "block") {
      if (open.sizing?.block.behavior === "rounds" && !(this.processedSets && lane.stage === "live")) settleBlockRound(lane, netPnl, open.sizing.block)
      settleBlockSteps(lane, open, candle.close, netReturnPct)
    }
    if (lane.coordination === "dca") settleDcaSteps(lane, open, candle.close)
    if (lane.pauseRun !== undefined && lane.stage !== "live") {
      const policy = lane.config.branch?.windows?.[lane.stage]
      if (policy?.pause && !(policy.minimalPolarity === "positive" ? netReturnPct > 0 : netReturnPct < 0)) {
        delete lane.pauseRun
        delete lane.pauseLeft
      }
    }
    // A constant set budget preserves the full impact of larger losses.
    // Keep netReturnPct and both settlement ledgers in their original units.
    const gateReturn=lane.config.cashPfGates && open.sizing?.baseBudget
      ? 100*netPnl/(lane.cashPfBudget??=open.sizing.baseBudget) : netReturnPct
    if (lane.config.adaptiveTiming && (!lane.calculationOnly || lane.baseObservation) && !(lane.stage==="live" && (this.branches || this.realMirror))) {
      const base=lane.config.maxHoldMinutes ?? 240
      settleTiming(lane.timing ??= newTiming(base),base,lane.config.tpStep!,open.openedAt,candle.timestamp,gateReturn)
    }
    if (lane.config.autoMinHold && (!lane.calculationOnly || lane.baseObservation) && !(lane.stage==="live" && (this.branches || this.realMirror))) {
      const limit=lane.config.minHoldMinutes!
      settleMinHold(lane.minHold ??= newMinHold(limit),limit,open.minHoldMinutes ?? 0,open.holdTrial,netReturnPct)
    }
    if (open.maxHoldTrial && (!lane.calculationOnly || lane.baseObservation) && !(lane.stage==="live" && (this.branches || this.realMirror))) {
      const limit=lane.config.maxHoldMinutes!
      settleMaxHold(lane.maxHold ??= newMaxHold(limit),limit,open.maxHoldMinutes,open.maxHoldTrial,netReturnPct)
    }
    if(this.edgeEnabled() && lane.stage!=="live"){
      const previous=lane.edge
      lane.edge=Object.freeze({count:(previous?.count??0)+1,profit:(previous?.profit??0)+Math.max(0,gateReturn),
        loss:(previous?.loss??0)+Math.max(0,-gateReturn)})
    }
    this.recordSample(lane,gateReturn,candle.timestamp)
    lane.closedCount++; lane.wins += netPnl > 0 ? 1 : 0; lane.netPnl += netPnl
    this.configWindows.settled(lane,candle.timestamp)
    if(lane.costTotal!==undefined)lane.costTotal+=cost
    lane.grossProfit += Math.max(0, netReturnPct); lane.grossLoss += Math.max(0, -netReturnPct)
    const depth = lane.stage === "live" && !lane.config.branch?.windows ? LEGACY_STAGES.indexOf("live") : STAGE_INDEX[lane.stage]
    if(lane.stage!=='base'&&open.admission?.length===depth&&open.admission.every(p=>p.qualified&&
      (!lane.config.branch?.windows||p.count===p.required&&p.checkedAt===open.openedAt))){
      lane.admittedClosed=(lane.admittedClosed??0)+1;lane.admittedProfit=(lane.admittedProfit??0)+Math.max(0,netReturnPct);lane.admittedLoss=(lane.admittedLoss??0)+Math.max(0,-netReturnPct);lane.admittedNetPnl=(lane.admittedNetPnl??0)+netPnl
      if(lane.stage==="live" && lane.config.branch?.windows){
        const cash=lane.liveContinuationCash??={closed:0,profit:0,loss:0}
        cash.closed++;cash.profit+=Math.max(0,netPnl);cash.loss+=Math.max(0,-netPnl)
      }
    }
    const settleForward=(ledger:"executed"|"postStage")=>{
      const cohort = lane[ledger] ??= { closed: 0, profit: 0, loss: 0, netPnl: 0 }
      if (ledger==="executed" && lane.stage==="live") {
        // Never reconstruct missing lifetime counts from the bounded recent-trade list.
        if (!cohort.closed || cohort.wins!==undefined) cohort.wins=(cohort.wins??0)+Number(netPnl>0)
        if (!cohort.closed || cohort.fees!==undefined) cohort.fees=(cohort.fees??0)+cost
      }
      cohort.closed++
      cohort.profit += Math.max(0, netReturnPct)
      cohort.loss += Math.max(0, -netReturnPct)
      cohort.netPnl += netPnl
      cohort.cashClosed = (cohort.cashClosed ?? 0) + 1
      cohort.cashProfit = (cohort.cashProfit ?? 0) + Math.max(0,netPnl)
      cohort.cashLoss = (cohort.cashLoss ?? 0) + Math.max(0,-netPnl)
    }
    // Admission and funding are independent facts. A qualified Exec candidate
    // contributes to post-stage PF; only a position actually mirrored to Live
    // contributes to the realized Executed PF.
    if(open.progressionProof)settleForward("postStage")
    if(open.executed)settleForward("executed")
    lane.open = undefined; this.active.get(lane.symbol)?.delete(lane.id)
    this.activeMicro.get(lane.symbol)?.delete(lane.id);this.activeMinute.get(lane.symbol)?.delete(lane.id)
    if (!lane.calculationOnly) this.rememberTrade(trade)
    // Every Live position is indexed at activation, including unfunded continuation
    // samples. A settled ID must never point to the next position in that lane.
    if (lane.stage === "live") this.livePositions.delete(open.id)
    const fundedLive = lane.stage === "live" && !lane.calculationOnly && (!lane.config.branch?.windows || open.executed)
    if (fundedLive) {
      this.state.recentLiveTrades!.unshift(trade);this.state.recentLiveTrades!.length=Math.min(this.state.recentLiveTrades!.length,this.maxRecentTrades)
      this.state.equity += netPnl; this.state.peakEquity = Math.max(this.state.peakEquity, this.state.equity)
      const dd = this.state.peakEquity > 0 ? 100 * (this.state.peakEquity - this.state.equity) / this.state.peakEquity : 0
      this.state.maxDrawdownPct = Math.max(this.state.maxDrawdownPct, dd)
      this.state.equityHistory.push({ timestamp: candle.timestamp, equity: this.state.equity, drawdownPct: dd })
      if (this.state.equityHistory.length > 1000) this.state.equityHistory.shift()
    }
    if (!lane.calculationOnly) this.stageCloseObserver?.(trade)
    if(fundedLive)this.liveCloseObserver?.(trade)
    return trade
  }
  private mark(lane: LaneState, candle: Candle, ordered=false): EngineEvent | undefined {
    const open = lane.open
    if (!open || candle.timestamp<open.openedAt || (!ordered&&candle.timestamp===open.openedAt) || candle.timestamp<lane.lastTimestamp || (!ordered&&candle.timestamp===lane.lastTimestamp)) return
    this.markDirty(lane)
    lane.lastTimestamp = candle.timestamp
    const sign = lane.direction === "long" ? 1 : -1
    const acceptedExec = open.executed || lane.stage === "exec" && open.progressionProof || lane.stage === "live" && lane.config.branch?.windows
    const trailingEnabled = Boolean(acceptedExec) || strategyTrailing(this.state.settings.catalog,lane.config)
    const exit=observedExitInto(exitScratch,open,candle.close,candle.timestamp,trailingEnabled,open.trailingBasis??((lane.config.catalogVersion??2)>=3?"peak":"entry"))
    open.peak=exit.peak
    if((open.exitPolicyVersion??3)>=4){open.trailingActive=exit.trailingActive;if(exit.trailingActive){open.trailingStopPrice=exit.stop;if(open.exitMode==='bracket-trail-dynamic')open.trailingAnchor=exit.anchor}}
    const reason=exit.reason
    if (reason) return { type: "closed", laneId: lane.id, timestamp: candle.timestamp, stage: lane.stage, trade: this.close(lane, candle, reason) }
    if(open.holdTrial){
      const move=sign*(candle.close-open.entryPrice)/open.entryPrice*100
      if(move+1e-12>=open.takeProfitPct)noteTakeProfit(open.holdTrial,open.minHoldMinutes!,(candle.timestamp-open.openedAt)/60_000,move-open.costPct)
    }
    if(open.maxHoldTrial){
      const move=sign*(candle.close-open.entryPrice)/open.entryPrice*100
      noteOpen(open.maxHoldTrial,maxHoldSteps(lane.config.maxHoldMinutes!),open.maxHoldMinutes,(candle.timestamp-open.openedAt)/60_000,move-open.costPct)
    }
    if(lane.coordination!=="block"&&lane.coordination!=="dca")return
    const branchContinuation=Boolean(lane.config.branch?.windows&&(lane.stage==="exec"||lane.stage==="live"))
    if(!(this.branches ? this.currentLane(lane) : this.signalsBySymbol.get(lane.symbol)?.catalog.configIds.has(lane.configId))||!this.state.settings.coordinations[lane.coordination]?.enabled||
      (!branchContinuation&&lane.stage==="live"&&(!this.currentLane(lane)||!this.processingAllows(lane,candle.timestamp))))return
    if(lane.stage==="live"&&open.parentPositionId){
      const parent=this.cachedLane(lane.symbol,lane.configId,lane.direction,lane.coordination,lane.config.branch?.windows?"exec":"real")?.open
      const fill=parent?.fills[open.addedSteps+1]
      // The parent is processed first. Project its exact add on equal-clock ticks.
      if(!parent||parent.id!==open.parentPositionId||parent.addedSteps!==open.addedSteps+1||fill?.kind!==lane.coordination||
        fill.timestamp!==candle.timestamp||fill.price!==candle.close)return
      open.fills.push({...fill});open.notional=parent.notional;open.quantity=parent.quantity;open.entryPrice=parent.entryPrice
      open.lastAddPrice=parent.lastAddPrice;open.addedSteps=parent.addedSteps
      return {type:"added",laneId:lane.id,timestamp:candle.timestamp,stage:lane.stage}
    }
    const s = this.state.settings
    const sizing = open.sizing ?? { baseBudget: s.baseNotional * s.volumeFactor, block: this.policies(lane.config).block, dca: this.policies(lane.config).dca }
    let addNotional = 0, kind: "block" | "dca" = "block"
    const block = sizing.block
    if (lane.coordination === "block" && block.behavior !== "rounds" && open.addedSteps < block.steps &&
      (!block.auto?.enabled || this.currentLane(lane)) && checkBlockPyramidAdd(lane, open, candle.close, block)) {
      const requested=block.addBasis==="quantity" ? open.fills[0].quantity*block.ratio*candle.close
        : sizing.baseBudget*block.ratio/(block.mode==="shared"?1+block.steps*block.ratio:1)
      // A capped pyramid either adds an entire configured tranche or skips it.
      // No partial/redefined ratios are sent to the exchange.
      const ceiling=block.mode==="shared"?1:block.pyramidBudgetCap
      if(ceiling===undefined||open.notional+requested<=sizing.baseBudget*ceiling+1e-10)addNotional=requested
    }
    if (lane.coordination === "dca" && open.addedSteps < sizing.dca.steps) {
      const auto = sizing.dca.auto
      let allowed: boolean
      if (auto?.enabled) {
        if (!this.currentLane(lane)) return
        const step = observeDcaStep(open, candle.close, sizing.dca.steps, sizing.dca.distancePct)
        allowed = step === open.addedSteps + 1 && dcaStepVerdict(lane, step, auto).state === "qualified"
      } else {
        const adverse = -sign * (candle.close - open.lastAddPrice) / open.lastAddPrice * 100
        allowed = adverse >= sizing.dca.distancePct
      }
      if (allowed) {
        const requested=sizing.dca.addBasis==="quantity" ? open.fills[0].quantity*sizing.dca.multiplier*candle.close
          : sizing.baseBudget*sizing.dca.multiplier/(sizing.dca.budgetMode==="shared"?1+sizing.dca.steps*sizing.dca.multiplier:1)
        if(sizing.dca.budgetMode!=="shared"||open.notional+requested<=sizing.baseBudget+1e-10)addNotional=requested
        kind = "dca"
      }
    }
    if (addNotional > 0) {
      // Re-evaluate the live End window only when an add is actually due. The
      // Exec parent makes the same check before mutating; its Live child then
      // mirrors that exact fill, so a failed window never splits the pair.
      if(branchContinuation&&!this.processingAllows(lane,candle.timestamp))return
      const quantity = (kind==="dca"?sizing.dca.addBasis:block.addBasis)==="quantity"
        ? open.fills[0].quantity*(kind==="dca"?sizing.dca.multiplier:block.ratio):addNotional/candle.close
      open.fills.push({ price: candle.close, quantity, timestamp: candle.timestamp, kind })
      open.notional += addNotional; open.quantity += quantity; open.entryPrice = open.notional / open.quantity
      open.lastAddPrice = candle.close; open.addedSteps++
      return { type: "added", laneId: lane.id, timestamp: candle.timestamp, stage: lane.stage }
    }
  }
  private enqueueIntent(lane: LaneState, position: PaperPosition, candle: Candle, kind: "entry" | "add" | "close", requestedQuantity: number): void {
    const id = `ctsc_${hashId(`${position.id}:${kind}:${candle.timestamp}:${position.addedSteps}`)}`
    if (this.intentIds.has(id)) return
    const intent: ExecutionIntent = { id, kind, positionId: position.id, requestedQuantity,
      connectionId: this.state.settings.connectionId, laneId: lane.id, configId: lane.configId, symbol: lane.symbol, direction: lane.direction,
      timestamp: candle.timestamp, price: candle.close, notional: requestedQuantity * candle.close,
      takeProfitPct: position.takeProfitPct, stopLossPct: position.stopLossPct, exitMode: position.exitMode,...(position.minHoldMinutes?{engineTakeProfit:true as const}:{}),qualificationId:position.admission?.length?hashId(JSON.stringify(position.admission)):undefined,
      ...(((lane.coordination==='block'&&position.sizing?.block.behavior!=='rounds')||lane.coordination==='dca')?{minimumAddRatio:lane.coordination==='block'?position.sizing?.block.ratio:position.sizing?.dca.multiplier}:{}),
      ...(position.parentPositionId ? lane.config.branch?.windows ? {execPositionId:position.parentPositionId} : {realPositionId:position.parentPositionId} : {}),
      source: lane.config.branch?.windows ? "exec-qualified" : "real-qualified", status: "pending" }
    if(kind==='entry'&&position.sizing&&(lane.coordination==='relate'||(lane.coordination==='block'&&position.sizing.block.behavior==='rounds')))intent.entryAllocationRatio=position.notional/position.sizing.baseBudget
    this.state.intents.push(intent)
    this.intentIds.add(id)
    this.pending.set(id,intent)
    this.nextIntentRevision++
  }
  private axisReferenceOnly(config: StrategyConfig, coordination: Coordination, stage: Stage): boolean {
    if (!this.branches || coordination !== "normal" || stage === "base" || stage === "live") return false
    const previous = config.branch?.ancestors.at(-1)
    return previous !== undefined && this.needsAxisReference(this.branches.choices(stage,previous.coordination,config),config)
  }

  private needsAxisReference(choices: readonly Coordination[],config:StrategyConfig): boolean {
    const axis = this.policies(config).axis
    return axis.enabled && (axis.reference===undefined||axis.reference==="same-stage") && choices.includes("axis") && !choices.includes("normal")
  }

  /** An Axis route can use a Normal Base observation without funding a Normal Set. */
  private baseAxisProbe(config: StrategyConfig, coordination: Coordination): boolean {
    if (coordination !== "normal" || config.execProfile || !this.policies(config).axis.enabled) return false
    const plan = this.branches!
    return plan.baseChoices(config).includes("axis") || (this.policies(config).axis.reference === "base" &&
      (["main","real","exec"] as const).some(stage=>plan.choices(stage,"normal",config).includes("axis")))
  }

  private calculationOnly(config: StrategyConfig, coordination: Coordination, stage: Stage) {
    return this.axisReferenceOnly(config,coordination,stage) ||
      (coordination === "normal" && stage === "live" && !strategyProcessing(this.state.settings.catalog,config).normal)
  }

  private coordinationEnabled(coordination: Coordination): boolean {
    return coordination === "normal" || this.state.settings.coordinations[coordination]?.enabled === true
  }

  /**
   * Continuous stage feed (Exec branches). A child Set starts at zero closes when its qualified parent creates it. Without the feed it
   * only collects while that parent passes at the same instant, so most children never reach their own minimum. With it an existing
   * child also takes every other entry of its own parent as an observation: its own position, close and window, and no admission proof,
   * no post-stage or executed credit, no funding and no new descendants. Those still need the whole chain qualified at the entry.
   * "direct" feeds only the Sets whose whole path is 0/0/0; "continuous" feeds every Set. Both collect the same tape for a direct Set.
   */
  private fedByParent(stage: Stage, config: StrategyConfig): boolean {
    if (stage === "base" || !this.branches?.exec || !config.branch) return false
    const feed = this.state.settings.catalog.strategyStageFeed
    return feed === "continuous" || feed === "direct" && isDirectPath(config.branch)
  }

  private registerChild(lane: LaneState): void {
    const id = lane.parentProof!.at(-1)!.laneId
    const siblings = this.childrenByLane.get(id)
    if (siblings) siblings.push(lane)
    else this.childrenByLane.set(id, [lane])
  }

  /** A run stays armed until a nonmatching settlement, even after its first close rolls out. */
  private skipPausedOpen(lane: LaneState, policy: BlockPolicy, before: number): boolean {
    // Last 0 is not part of the policy, so there is no run of closes that could start a Pause.
    if (!policy.pause || !policy.minimal) return false
    if (lane.pauseRun === undefined) {
      const { samples } = this.contextEvidence(lane, before)
      if (samples.length < policy.minimal) return false
      for (let i = 0; i < policy.minimal; i++) {
        if (!(policy.minimalPolarity === "positive" ? samples[i] > 0 : samples[i] < 0)) return false
      }
      lane.pauseRun = lane.closedCount
      lane.pauseLeft = policy.pause
    }
    if (!lane.pauseLeft) return false
    lane.pauseLeft--
    this.markDirty(lane)
    return true
  }
  /** One observed parent entry can feed every eligible child once. Child books own their trades and exits. */
  private processBranches(symbol: string, geometry: StrategyConfig, direction: Direction, candle: Candle,
    coordinations: readonly Coordination[], allowExecution: boolean, emit: (event: EngineEvent) => void): void {
    const plan = this.branches!, s = this.state.settings
    const enabled = geometry.execProfile ? PROFILE_BASE_COORDINATIONS : coordinations
    const {block,axis}=this.policies(geometry)
    const visit = (config: StrategyConfig, coordination: Coordination, stage: Stage, parent?: PaperPosition, entryProof?: GateProof[], baseGate?:WindowResult, observation=false) => {
      const observe=this.stageDecisionObserver
      const decision = (reason:StageDecisionReason) => observe?.({stage,symbol,configId:config.id,coordination,direction,parentLaneId:entryProof?.at(-1)?.laneId,timestamp:candle.timestamp,reason,...(observation?{observation:true}:{})})
      let lane = this.cachedLane(symbol,config.id,direction,coordination,stage)
      if (lane?.open || lane && lane.lastTimestamp >= candle.timestamp) { decision("busy"); return }
      if (stage!=="live" && coolingDown(lane?.timing,candle.timestamp)) { decision("pause"); return }
      if(lane && !this.validLineage(lane)) { decision("lineage"); return }
      const waitingForAxis = coordination === "axis" && !(plan.exec && stage === "live") &&
        !this.axisAllows(symbol,config,direction,stage,candle.timestamp)
      if(waitingForAxis && (!plan.exec || !entryProof || lane)){ decision("axis"); return }
      if(observation && (!lane || !parent || parent.openedAt!==candle.timestamp || this.state.lanes[lane.parentProof?.at(-1)?.laneId??""]?.open!==parent))
        throw new Error("An observation belongs to an existing Set and its own parent entry")
      // Validate the actual opening receipt before allocating even a waiting
      // child. A restored first-admission proof is not a new entry receipt.
      if(plan.exec && stage!=="base" && !observation){
        const source=entryProof?.at(-1),upstream=source&&this.state.lanes[source.laneId]
        const index=STAGE_INDEX[stage],ancestor=config.branch!.ancestors[index-1]
        if(!parent||!source?.qualified||source.checkedAt!==candle.timestamp||parent.openedAt!==candle.timestamp||
            !upstream||upstream.open!==parent||upstream.stage!==STAGES[index-1]||upstream.symbol!==symbol||upstream.direction!==direction||
            upstream.configId!==(ancestor?.configId??config.id)||upstream.coordination!==(ancestor?.coordination??coordination)||
            entryProof!.length!==index||entryProof!.slice(0,-1).some((p,i)=>!sameProof(p,parent.admission?.[i]))||
            (lane?.parentProof&&lane.parentProof.at(-1)?.laneId!==source.laneId))
          throw new Error("Missing current qualified parent position")
      }
      const start = coordination === "relate" ? config.branch?.relateStart : undefined
      if (start?.stage === stage) {
        // The parent Set trades every entry, so a skipped position still settles there and ends or extends the series.
        const source = this.state.lanes[(lane?.parentProof ?? entryProof)!.at(-1)!.laneId]
        if (losingRun(this.contextEvidence(source,candle.timestamp).samples,start.losses) < start.losses) {
          if (!lane && entryProof && this.fedByParent(stage,config)) {
            lane = this.lane(symbol,config,direction,coordination,stage)
            this.attachLineage(lane,entryProof)
            this.registerChild(lane)
            this.markDirty(lane)
          }
          decision("relate-wait")
          return
        }
      }
      const created = !lane
      if (created && stage !== "live" && this.spawnBlocked(symbol)) { decision("capacity"); return }
      lane ??= this.lane(symbol,config,direction,coordination,stage)
      // Allocate every child of a qualified Exec-branch parent exactly once.
      // An Axis child waiting for its own reference has a lineage but no trade.
      if(waitingForAxis){
        this.attachLineage(lane,entryProof!)
        if(created && this.fedByParent(stage,config))this.registerChild(lane)
        this.markDirty(lane)
        decision("axis")
        return
      }
      if (coordination === "block" && stage !== "live" && block.behavior === "rounds" &&
          consumeBlockPause(lane,block)) {
        this.markDirty(lane)
        decision("pause");return
      }
      // 0/0/0 is direct parent admission: it creates/fills this stage's own
      // Set from an eligible entry, even before that Set has enough closes to
      // validate its own PF. The Set's independent window below still gates
      // every promotion to the next stage.
      // Opening cannot change the prior closed tape. Evaluate once for Pause
      // and promotion. Warmup entries are always collected independently.
      const shared=this.stageScope(config)==="shared"
      const warming=plan.exec && !shared && lane.closedCount<this.minimumStageSamples()
      const policy = stage !== "live" ? config.branch?.windows?.[stage] : undefined
      // An observation promotes nothing, so its gate only matters to a Set that can pause or arm a run.
      const gate = stage === "live" || warming || observation && !policy?.pause && !policy?.next ? undefined : baseGate && !this.edgeEnabled() && !this.state.settings.edgeMinSamples && this.stageScope(config) === "context"
        ? baseGate : this.stageWindow(lane, stage, candle.timestamp)
      if(policy?.next && lane.nextLeft===0 && gate?.nextSignal===false)delete lane.nextLeft
      if (policy?.pause && gate?.qualified && this.skipPausedOpen(lane, policy, candle.timestamp)) { decision("pause"); return }
      // A direct receiver collects this qualified parent entry immediately.
      // Its own closed results decide whether it may forward the entry further.
      const position = this.open(lane,candle,stage === "live" ? parent : undefined,entryProof,observation)
      decision("opened")
      if (parent) position.parentPositionId = parent.id
      if (created && lane.parentProof && (this.fedByParent(stage,config) || !plan.exec && stage !== "live")) this.registerChild(lane)
      // The entry goes no further as a promotion: the Sets this one already owns still observe it.
      const observeChildren = () => {
        if (plan.exec) for (const child of this.childrenByLane.get(lane!.id) ?? []) {
          visit(child.config,child.coordination,child.stage,position,undefined,undefined,true)
        }
      }
      if (!lane.calculationOnly) emit({type:"opened",laneId:lane.id,timestamp:candle.timestamp,stage})
      if (lane.calculationOnly) { decision("disabled"); return }
      if (observation) {
        if (stage !== "live") observeChildren()
        return
      }
      if (stage === "live") {
        // The selected Exec Set is now being carried into its continuation
        // lane; retain this independently of whether funding is allowed.
        if(plan.exec&&parent&&entryProof)parent.progressionProof??=entryProof.at(-1)
        let continuationQualified=true
        if (plan.exec) {
          const continuation=this.continuationWindow(lane,candle.timestamp)
          // A funded continuation needs a complete, already-closed Live window.
          // Keep the paper mirror open below when it is warming or failing so
          // this independent lane can continue gathering outcomes and recover.
          const continuationCount=endSamples(s,config,"live")
          continuationQualified=continuationCount<=0||Boolean(continuation?.enoughSamples&&continuation.qualified&&
            entryProof?.at(-1)?.continuation&&sameProof(entryProof.at(-1)!.continuation!,this.continuationEvidence(continuation,candle.timestamp)))
          // Closes of other symbols move a Set through the simulated stages only. Funding needs its own closes at every stage.
          const ownEvidence=!entryProof?.some(isSharedProof)
          const funded=continuationQualified&&ownEvidence
          if(continuationQualified&&!ownEvidence)decision("own-evidence")
          else decision(funded?"funded":!continuation.enoughSamples?"continuation-samples":"continuation-pf")
          continuationQualified=funded
          if(continuationQualified){
            parent!.executed = true
            parent!.executionProof = entryProof!.at(-1)!
            position.executionProof = entryProof!.at(-1)!
            position.executed=true
          }
        }
        if (allowExecution && continuationQualified && !lane.calculationOnly) {
          position.executionEligible = true
          if (this.isLiveIntentEligible(position.id,candle.timestamp)) this.enqueueIntent(lane,position,candle,"entry",position.quantity)
          else position.executionEligible = false
        }
        return
      }
      if (plan.exec && parent && entryProof) parent.progressionProof ??= entryProof.at(-1)
      if(warming){ decision("samples");observeChildren();return }
      const scoped = gate!
      if (plan.exec && (!scoped.qualified || scoped.count < 1 || scoped.count !== scoped.required)) { decision(lane.nextLeft===0?"next-wait":scoped.enoughSamples?"pf-or-polarity":"samples"); observeChildren(); return }
      if(scoped.qualified)decision("qualified")
      // A pooled check can only narrow the exact market decision.
      const qualified = scoped.qualified
      const final = stage === this.finalGate
      let endResult:StageWindowResult|undefined, continuationResult:StageWindowResult|undefined
      if (final) {
        if (!qualified || (plan.exec && !this.processingAllows(lane))) { decision("disabled"); observeChildren(); return }
        if(plan.exec){
          endResult=this.endGate(lane,candle.timestamp)
          if((this.state.settings.execEndWindow??DEFAULT_EXEC_END_WINDOW)>0&&!endResult?.qualified){ decision(endResult?.enoughSamples?"end-pf":"end-samples");observeChildren();return }
          const continuationLane=this.cachedLane(symbol,config.id,direction,coordination,"live")
          const continuationCount=endSamples(this.state.settings,lane.config,"live")
          continuationResult=continuationCount>0&&continuationLane?this.continuationWindow(continuationLane,candle.timestamp):undefined
        }
      }
      // Count this eligible stage entry once, after Exec End and before child
      // fan-out. A continuing signal cannot refill an exhausted allowance.
      if(policy?.next && qualified){
        decision(lane.nextLeft===undefined?"next-start":"next-continue")
        lane.nextLeft=(lane.nextLeft??policy.next)-1
        if(!lane.nextLeft && !scoped.nextSignal)delete lane.nextLeft
      }
      const nextProof = plan.exec ? [...(entryProof ?? []),
        this.immutableProof(this.gateProof(lane,stage,candle.timestamp,scoped,endResult,continuationResult))] : undefined
      if (final) {
        // Every Exec configuration with its own qualified End proof gets an
        // independent Live continuation lane and funding decision.
        visit(config,coordination,"live",position,nextProof)
        return
      }
      const next = stage === "base" ? "main" : stage === "main" ? "real" : "exec"
      if (qualified) {
        const choices = plan.choices(next,coordination,config)
        // Same-stage Axis may consult the Normal child of this exact parent.
        const reference = this.needsAxisReference(choices,config)
        const targets = choices === COORDINATIONS ? enabled : enabled.filter(c=>choices.includes(c) || (reference && c === "normal"))
        if (!targets.length) return
        for (const child of plan.variants(config,coordination,next)) {
          for (const c of targets) {
            if (c !== "relate") visit(child,c,next,position,nextProof)
            else for (const set of plan.relateSets(child,next)) visit(set,c,next,position,nextProof)
          }
        }
      } else if (!plan.exec) {
        // Preserve the independent processing of previously admitted legacy Sets.
        for (const child of this.childrenByLane.get(lane.id) ?? []) {
          visit(child.config,child.coordination,next,position)
        }
      }
    }
    if (!plan.exec) {
      for (const base of plan.variants(geometry,undefined,"base")) for (const c of enabled) visit(base,c,"base")
      return
    }
    const baseSampleCounts = plan.baseSampleCounts(geometry)
    const windows = plan.baseWindows(geometry)
    const minPF = this.stageMinimum(geometry, "base")
    const baseChoices = plan.baseChoices(geometry)
    const resumeBase = (coordination: Coordination, afterCount = 0) => {
      // A restored or busy probe cannot stall a Base Set with its own history.
      for (const base of plan.materializedBase(geometry)) {
        if (blockRequired(base.branch!.windows!.base!) > afterCount &&
            this.cachedLane(symbol,base.id,direction,coordination,"base")) visit(base,coordination,"base")
      }
    }
    for (const coordination of enabled) {
      if (!baseChoices.includes(coordination)) {
        if (this.baseAxisProbe(geometry,coordination)) {
          const probe = this.cachedLane(symbol,geometry.id,direction,coordination,"base") ??
            this.lane(symbol,geometry,direction,coordination,"base",true)
          if (!probe.open && probe.lastTimestamp < candle.timestamp && !coolingDown(probe.timing,candle.timestamp)) this.open(probe,candle)
        }
        continue
      }
      if (coordination === "axis" && !this.axisAllows(symbol,geometry,direction,"base",candle.timestamp)) {
        resumeBase(coordination)
        continue
      }
      // Direct Base owns its positions from the first opportunity. Never copy
      // probe returns into it or revisit it when resuming measured siblings.
      if (windows[0]?.required===0) visit(plan.baseConfig(geometry,windows[0],true),coordination,"base")
      // Only measured siblings and Axis need a separate observation tape.
      if (windows.length===1 && windows[0].required===0 && !(coordination==="normal" && axis.enabled)) continue
      const observation = this.cachedLane(symbol,geometry.id,direction,coordination,"base") ??
        this.lane(symbol,geometry,direction,coordination,"base",true)
      if (observation.open || observation.lastTimestamp >= candle.timestamp || coolingDown(observation.timing,candle.timestamp)) {
        resumeBase(coordination)
        continue
      }
      if (coordination === "block" && block.behavior === "rounds" && consumeBlockPause(observation,block)) {
        this.markDirty(observation)
        resumeBase(coordination)
        continue
      }
      const own = observation.samples.length >= baseSampleCounts[0] ? this.contextEvidence(observation,candle.timestamp) : undefined
      const pool = this.stageScope(geometry)==="shared" ? this.sharedEvidence(observation,candle.timestamp,baseSampleCounts.at(-1)!) : undefined
      const evidence = pool && pool.samples.length>(own?.samples.length??0) ? pool : own
      this.open(observation,candle)
      if (!evidence || evidence.samples.length < baseSampleCounts[0]) {
        resumeBase(coordination)
        continue
      }
      let preparedPrefix = false
      for (const window of windows) {
        if (window.required===0) continue
        if (window.required > evidence.samples.length) {
          resumeBase(coordination,evidence.samples.length)
          break
        }
        const base = plan.baseConfig(geometry,window)
        if (base && this.cachedLane(symbol,base.id,direction,coordination,"base")) {
          visit(base,coordination,"base")
          continue
        }
        // Only unmaterialized Base Sets need to read the probe's shared gate prefix.
        if (!preparedPrefix) {
          gatePrefix(evidence.samples,baseSampleCounts.at(-1)!)
          preparedPrefix = true
        }
        const ownGate = own && evidence!==own ? windowMetrics(own,window.required,minPF,window.policy,observation,this.minimumStageSamples()) : undefined
        const gate = ownGate?.enoughSamples ? ownGate : windowMetrics(evidence,window.required,minPF,window.policy,observation,this.minimumStageSamples())
        if (!gate.qualified) continue
        const config = base ?? plan.baseConfig(geometry,window,true)
        if (this.spawnBlocked(symbol)) continue
        const candidate = this.lane(symbol,config,direction,coordination,"base")
        const retention = this.sampleRetention(candidate)
        // Seeded samples keep their original scale. Descendants establish their own budget on first close.
        if (observation.edge) candidate.edge=observation.edge
        if (observation.cashPfBudget!==undefined) candidate.cashPfBudget=observation.cashPfBudget
        candidate.samples = frozenRetained(observation.samples,retention)
        if (observation.sampleTimes) candidate.sampleTimes = frozenRetained(observation.sampleTimes,retention)
        if (observation.untimedSamplesThrough !== undefined) candidate.untimedSamplesThrough = observation.untimedSamplesThrough
        const { closedCount,wins,netPnl,grossProfit,grossLoss,costTotal,blockRound,dcaStepReturns,blockStepReturns } = observation
        Object.assign(candidate,{closedCount,wins,netPnl,grossProfit,grossLoss,costTotal,admissionCount:observation.admissionCount-1})
        // `lane()` registers the new Set in its configuration-wide window
        // before this retained Base history is copied. Reconcile the pooled
        // counters and clock after seeding so later stage/Auto-PF checks see
        // the same history as the candidate lane.
        this.configWindows.sync(candidate)
        if (observation.timing) candidate.timing = structuredClone(observation.timing)
        if (observation.minHold) candidate.minHold = structuredClone(observation.minHold)
        if (observation.maxHold) candidate.maxHold = structuredClone(observation.maxHold)
        if (blockRound) candidate.blockRound = {...blockRound}
        if (dcaStepReturns) candidate.dcaStepReturns = structuredClone(dcaStepReturns)
        if (blockStepReturns) candidate.blockStepReturns = structuredClone(blockStepReturns)
        visit(config,coordination,"base",undefined,undefined,gate)
      }
    }
  }

  processCandles(symbolInput: string, candles: Candle[], options: CandleProcessing = {}): EngineEvent[] {
    return this.processObservedCandles(symbolInput,candles,options)
  }

  private processObservedCandles(symbolInput:string,candles:Candle[],options:CandleProcessing,prepared?:PortedHistory):EngineEvent[] {
    const symbol = normalizeSymbol(symbolInput), s = this.state.settings
    const symbolSignals = this.signalsBySymbol.get(symbol)
    const micro=options.barSeconds===10,cursors=micro?(this.state.lastMicroTimestamp??={}):this.state.lastTimestamp
    const frame = micro ? symbolSignals?.catalog.micro : symbolSignals?.catalog.minute
    if (!symbolSignals&&!this.active.get(symbol)?.size) throw new Error(`Symbol ${symbol} is not configured`)
    const events: EngineEvent[] = []
    const eventLimit=options.eventLimit??Infinity
    if(eventLimit!==Infinity&&(!Number.isInteger(eventLimit)||eventLimit<0))throw new Error('Invalid event limit')
    let eventIndex=0
    const emit=(event:EngineEvent)=>{options.eventObserver?.(event);if(eventLimit===0)return;if(events.length<eventLimit)events.push(event);else{events[eventIndex]=event;eventIndex=(eventIndex+1)%eventLimit}}
    const coordinations = COORDINATIONS.filter(coordination => coordination === "normal" || s.coordinations[coordination]?.enabled)
    // Validate the complete batch before any mutation, so rejected input is atomic.
    validateObservedCandles(candles)
    const historicalSignals=prepared??new Map<number,ReturnType<typeof historicalPortedSignals>>()
    if(!prepared&&frame?.ported.length&&!micro&&!options.allowExecution&&candles.length>1){
      const unseen=candles.filter(c=>c.timestamp>(this.state.lastTimestamp[symbol]??0))
      if(unseen.length>1)for(const group of frame.ported)if(!group.usesReferences){
        const state=this.state.signals[symbolSignals!.portedKeys.get(group.minutes)!]??=newSignalState()
        historicalSignals.set(group.minutes,historicalPortedSignals(state,unseen,group.minutes,group.ids,symbol))
      }
    }
    for (const candle of candles) {
      if (candle.timestamp <= (cursors[symbol] ?? 0)) continue
      for (const lane of (micro?this.activeMicro:this.activeMinute).get(symbol)?.values() ?? []) {
        const position = lane.open!
        // A source candle may manage only its own timeframe family. Present-time
        // 10s bars cannot settle minute positions inside historical recovery.
        if(micro!==((lane.config.signalTimeframeMinutes??1)<1))continue
        const event = this.mark(lane, candle)
        if (event) {
          if (!lane.calculationOnly) emit(event)
          if (lane.stage === "live" && position.executionEligible) {
            if (event.type === "closed") this.enqueueIntent(lane, position, candle, "close", position.quantity)
            if (event.type === "added") this.enqueueIntent(lane, position, candle, "add", position.fills.at(-1)!.quantity)
          }
        }
      }
      const signals: Direction[] = []
      for (const {config,slot} of frame?.ordinary ?? []) {
        const state = this.state.signals[symbolSignals!.keys[slot]] ??= newSignalState()
        const signal = advanceConfiguredSignal(state,candle,config)
        if (signal) signals[slot] = signal
      }
      for(const group of frame?.ported ?? []){
        const state=this.state.signals[symbolSignals!.portedKeys.get(group.minutes)!]??=newSignalState()
        const history = historicalSignals.get(group.minutes)
        const peers=!history&&group.usesReferences?s.symbols.filter(peer=>peer!==symbol).flatMap(peer=>{const rows=this.state.signals[portedStateKey(peer,group.minutes)]?.portedBars;return rows?[{symbol:peer,bars:rows}]:[]}):[]
        const output=history ? history.get(candle.timestamp) : advancePortedSources(state,candle,group.minutes,group.ids,{symbol,peers})
        for(const {config,slot} of group.routes){
          const signal=output?.get(config.indicationSourceId!)
          if (signal) signals[slot]=signal
        }
      }
      if (signals.length) for (const {config,slot} of frame!.routes) {
        const signal = signals[slot]
        if (!signal) continue
        if (this.branches) {
          this.processBranches(symbol,config,signal,candle,coordinations,options.allowExecution === true,emit)
          continue
        }
        for (const coordination of coordinations) {
          let realPositionId:string|undefined
          for (const stage of LEGACY_STAGES) {
            // Disabled Normal keeps an internal reference for same-stage Axis; it never receives execution funding.
            let lane=this.cachedLane(symbol,config.id,signal,coordination,stage)
            const axisReady=coordination!=="axis"||this.axisAllows(symbol,config,signal,stage,candle.timestamp)
            const parentReady=!this.processedSets||this.hasParentEvidence(symbol,config,signal,coordination,stage,!lane,candle.timestamp)
            const mirrorReady=!this.realMirror||stage!=='live'||Boolean(realPositionId)
            if(axisReady&&parentReady&&mirrorReady&&!coolingDown(lane?.timing,candle.timestamp)&&!lane?.open&&(!lane||lane.lastTimestamp<candle.timestamp)){
              lane??=this.lane(symbol, config, signal, coordination, stage)
              if(coordination==='block'&&this.policies(config).block.behavior==='rounds'&&!(this.realMirror&&stage==='live')&&consumeBlockPause(lane,this.policies(config).block)){
                this.markDirty(lane)
                if(!this.processedSets&&stage!=='live'&&!this.stageWindow(lane,stage,candle.timestamp).qualified)break
                continue
              }
              const mirror=this.realMirror&&stage==='live'?this.cachedLane(symbol,config.id,signal,coordination,'real')?.open:undefined
              const position = this.open(lane, candle,mirror)
              if(stage==='real')realPositionId=position.id
              if(this.realMirror&&stage==='live')position.parentPositionId=realPositionId
              if (!lane.calculationOnly) emit({ type: "opened", laneId: lane.id, timestamp: candle.timestamp, stage })
              if (stage === "live" && !lane.calculationOnly && options.allowExecution) {
                position.executionEligible = true
                if(this.stageScope(config)==="context"||this.isLiveIntentEligible(position.id,candle.timestamp))this.enqueueIntent(lane, position, candle, "entry", position.quantity)
                else position.executionEligible=false
              }
            }
            // No downstream stage can admit when any preceding gate fails.
            if(!this.processedSets&&stage!=="live"&&!this.stageWindow(lane,stage,candle.timestamp).qualified)break
          }
        }
      }
      cursors[symbol] = candle.timestamp; this.state.updatedAt = Math.max(this.state.updatedAt, candle.timestamp); this.state.processedCandles++
    }
    return eventIndex?[...events.slice(eventIndex),...events.slice(0,eventIndex)]:events
  }
  /** Process multi-symbol research candles in one causal order. All series are checked before mutation. */
  processMarketCandles(series: Readonly<Record<string, readonly Candle[]>>): void {
    const entries=Object.entries(series).map(([symbol,bars])=>({symbol:normalizeSymbol(symbol),bars,index:0}))
    const allowed=new Set(this.managedSymbols()), seen=new Set<string>()
    for(const entry of entries){
      const {symbol,bars}=entry
      if(!allowed.has(symbol)||seen.has(symbol))throw new Error("Invalid market candle symbol")
      seen.add(symbol);validateObservedCandles(bars)
      const cursor=this.state.lastTimestamp[symbol]??0
      const index=bars.findIndex(bar=>bar.timestamp>cursor)
      if(index>=0&&bars[index].timestamp<=this.state.updatedAt)throw new Error("Market candle batch overlaps the decision clock")
      entry.index=index<0?bars.length:index
    }
    entries.sort((a,b)=>a.symbol<b.symbol?-1:a.symbol>b.symbol?1:0)
    const drain=(batch:typeof entries,signals?:ReadonlyMap<string,PortedHistory>)=>{
      for(;;){
        let first:typeof entries[number]|undefined
        for(const entry of batch)if(entry.index<entry.bars.length&&(!first||entry.bars[entry.index].timestamp<first.bars[first.index].timestamp))first=entry
        if(!first)return
        const bars=[first.bars[first.index++]],prepared=signals?.get(first.symbol)
        if(prepared)this.processObservedCandles(first.symbol,bars,{eventLimit:0},prepared)
        else this.processCandles(first.symbol,bars,{eventLimit:0})
      }
    }
    const referenceFrames=new Set(entries.flatMap(({symbol})=>this.signalsBySymbol.get(symbol)?.catalog.minute.ported
      .filter(group=>group.usesReferences).map(group=>group.minutes)??[]))
    if(!referenceFrames.size){drain(entries);return}
    for(;;){
      const oldest=Math.min(...entries.map(entry=>entry.bars[entry.index]?.timestamp??Infinity))
      if(oldest===Infinity)return
      const cutoff=oldest+512*60_000
      const batch=entries.flatMap(entry=>{
        const start=entry.index
        while(entry.index<entry.bars.length&&entry.bars[entry.index].timestamp<cutoff)entry.index++
        return entry.index===start?[]:[{symbol:entry.symbol,bars:entry.bars.slice(start,entry.index),index:0}]
      })
      const native=new Map(batch.map(entry=>[entry.symbol,entry.bars]))
      const references=new Map([...referenceFrames].map(minutes=>[minutes,this.state.settings.symbols.map(symbol=>({symbol,
        bars:marketReferenceBars(this.state.signals[portedStateKey(symbol,minutes)],native.get(symbol)??[],minutes),
      }))]))
      const prepared=new Map<string,PortedHistory>()
      for(const {symbol,bars} of batch){
        const sources=this.signalsBySymbol.get(symbol)
        for(const group of sources?.catalog.minute.ported??[])if(group.usesReferences){
          const state=this.state.signals[sources!.portedKeys.get(group.minutes)!]??=newSignalState()
          const history=prepared.get(symbol)??new Map()
          history.set(group.minutes,historicalPortedSignals(state,bars,group.minutes,group.ids,symbol,references.get(group.minutes)))
          prepared.set(symbol,history)
        }
      }
      drain(batch,prepared)
    }
  }
  /** Manage existing positions on observed quote ticks; signals remain closed-bar only. */
  processTick(symbolInput: string, price: number, timestamp: number, ordered=false, scope:"all"|"micro"="all"): EngineEvent[] {
    const symbol = normalizeSymbol(symbolInput)
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(timestamp) || timestamp <= 0) throw new Error("Invalid observed quote")
    const candle: Candle = { timestamp, open: price, high: price, low: price, close: price, volume: 0 }
    const events: EngineEvent[] = []
    for (const lane of (scope==='micro'?this.activeMicro:this.active).get(symbol)?.values() ?? []) {
      const position = lane.open!
      if(scope==="micro"&&(lane.config.signalTimeframeMinutes??1)>=1)continue
      const event = this.mark(lane, candle, ordered)
      if (!event) continue
      if (!lane.calculationOnly) events.push(event)
      if (lane.stage === "live" && position.executionEligible) {
        if (event.type === "closed") this.enqueueIntent(lane, position, candle, "close", position.quantity)
        if (event.type === "added") this.enqueueIntent(lane, position, candle, "add", position.fills.at(-1)!.quantity)
      }
    }
    this.state.updatedAt = Math.max(this.state.updatedAt, timestamp)
    return events
  }
  pendingIntents(): ExecutionIntent[] { return structuredClone([...this.pending.values()]) }
  get intentRevision(): number { return this.nextIntentRevision }
  markExecution(id: string, result: { status: "acknowledged" | "rejected"; exchangeOrderId?: string; error?: string }): void {
    const intent = this.pending.get(id)
    if (!intent) {
      if (!this.intentIds.has(id)) throw new Error("Execution intent not found")
      return
    }
    Object.assign(intent, result)
    this.pending.delete(id)
    this.settledIntentCount++
    if (this.settledIntentCount > 1050) {
      let discard = this.settledIntentCount - 1000
      this.state.intents = this.state.intents.filter(row => {
        if (!discard || row.status === "pending") return true
        discard--
        this.intentIds.delete(row.id)
        return false
      })
      this.settledIntentCount = 1000
    }
  }
  activePositionIds(): Set<string> {
    const ids = new Set<string>()
    for (const lanes of this.active.values()) for (const lane of lanes.values()) {
      const position = lane.open
      if (position && !lane.calculationOnly) ids.add(position.id)
    }
    return ids
  }
  activeLivePositionIds(): Set<string> { return new Set(this.livePositions.keys()) }
  hasOpenPositions(): boolean { return [...this.active.values()].some(lanes => [...lanes.values()].some(lane=>!lane.calculationOnly)) }
  private coordinationReport(){
    const table=STAGES.map(stage=>COORDINATIONS.map(coordination=>({stage,coordination,lanes:0,closed:0,enoughSamples:0,profit:0,loss:0,netPnl:0,validatedSets:0,gateProfit:0,gateLoss:0,gateSamples:0,gateMin:Infinity,gateMax:0,forward:forwardTotals(),funded:forwardTotals(),notionalFactor:this.state.settings.volumeRatios?.[coordination]??1})))
    const validatedWindows=new Set<string>()
    return {
      add:(lane:LaneState,metrics:StageWindowResult,validated:boolean)=>{
        const row=table[STAGE_INDEX[lane.stage]][COORDINATION_INDEX[lane.coordination]]
        row.lanes++;row.closed+=lane.closedCount;row.profit+=lane.grossProfit;row.loss+=lane.grossLoss;row.netPnl+=lane.netPnl
        row.enoughSamples+=Number(metrics.enoughSamples)
        const key=metrics.windowKey
        if(validated&&(!key||!validatedWindows.has(key))){
          if(key)validatedWindows.add(key)
          row.validatedSets++;row.gateProfit+=metrics.profit??0;row.gateLoss+=metrics.loss??0
          row.gateSamples+=metrics.pfSampleCount??metrics.count
          row.gateMin=Math.min(row.gateMin,metrics.minPF);row.gateMax=Math.max(row.gateMax,metrics.minPF)
        }
        if(lane.stage==="live"&&lane.config.branch?.windows){
          const cash=lane.liveContinuationCash
          addForward(row.forward,Boolean(lane.open),{closed:lane.admittedClosed??0,profit:lane.admittedProfit??0,loss:lane.admittedLoss??0,
            netPnl:lane.admittedNetPnl??0,cashClosed:cash?.closed??0,cashProfit:cash?.profit??0,cashLoss:cash?.loss??0})
        }else addForward(row.forward,Boolean(lane.open?.progressionProof),lane.postStage)
        addForward(row.funded,Boolean(lane.open?.executed),lane.executed)
      },
      result:()=>table.flat().filter(row=>row.coordination!=="relate"||this.state.settings.coordinations.relate?.enabled)
        .map(({profit,loss,validatedSets,gateSamples,gateProfit,gateLoss,gateMin,gateMax,forward,funded,...row})=>{
          const own=describeProfitFactor(profit,loss,row.closed),normal=table[STAGE_INDEX[row.stage]][COORDINATION_INDEX.normal],baseline=describeProfitFactor(normal.profit,normal.loss,normal.closed)
          return {...row,...own,samplesPercent:row.lanes && !(row.stage === "live" && this.branches?.exec)?100*row.enoughSamples/row.lanes:null,normalPF:baseline.profitFactor,normalPfState:baseline.pfState,normalCloses:normal.closed,pfRatio:own.pfState==='finite'&&baseline.pfState==='finite'&&baseline.profitFactor>0?own.profitFactor/baseline.profitFactor:null,
            validated:{sets:validatedSets,samples:gateSamples,...describeProfitFactor(gateProfit,gateLoss,gateSamples),minPF:validatedSets?gateMin:null,maxPF:validatedSets?gateMax:null},
            later:summarizeForward(forward),
            ...((row.stage === "exec" || row.stage==="live") && {executed:summarizeForward(funded)})}
        }),
    }
  }
  coordinationStats():ReturnType<ReturnType<TradingEngine["coordinationReport"]>["result"]>{
    return this.snapshot({includeCoordinationStats:true,laneLimit:0,positionLimit:0}).coordinationStats
  }
  snapshot(options:SnapshotOptions&{includeCoordinationStats:true}):EngineSnapshot&{coordinationStats:ReturnType<TradingEngine["coordinationStats"]>}
  snapshot(options?:SnapshotOptions):EngineSnapshot
  snapshot(options:SnapshotOptions={}):EngineSnapshot&Pick<StageSnapshot,"coordinationStats"> {
    const laneLimit = options.laneLimit ?? Infinity, positionLimit = options.positionLimit ?? Infinity
    for (const limit of [laneLimit, positionLimit]) if (limit !== Infinity && (!Number.isInteger(limit) || limit < 0)) throw new Error("Invalid snapshot limit")
    // Keep only one bounded dashboard view. Price marks and intents are read
    // from current state even when the underlying stage books did not change.
    const key=options.includeCoordinationStats&&laneLimit<=500&&positionLimit<=1000
      ? JSON.stringify([laneLimit,positionLimit,options.laneStage,options.positionStage,options.fundedPositionsOnly===true,options.includeLastNPolicies===true,options.lastNByCoordination===true]) : undefined
    if(key!==undefined&&this.stageSnapshot?.key===key)return this.snapshotView(this.stageSnapshot,options.sharedReadOnly===true)
    const s = this.state.settings
    const lanes: EngineSnapshot["lanes"] = [], openLanes:LaneState[]=[]
    const lastNPolicies=options.includeLastNPolicies?new Map<string,LastNPolicyMetrics>():undefined
    const coordinationReport=options.includeCoordinationStats?this.coordinationReport():undefined
    const stageStats = Object.fromEntries(STAGES.map(stage => [stage, { stage, lanes: 0, open: 0, closed: 0, enoughSamples: 0, enoughSamplesPct: 0, qualified: 0, profitFactor: 1, netPnl: 0, profit: 0, loss: 0,wins:0,fees:0 as number|null,longOpen:0,shortOpen:0,currentLanes:0,currentEnoughSamples:0,currentQualified:0,admissionReady:0,blockedByParent:0,currentProfit:0,currentLoss:0,currentCount:0,currentUnknown:0,validatedProfit:0,validatedLoss:0,validatedCount:0,validatedSets:0,validatedMinPF:Infinity,validatedMaxPF:0,validatedMinSetPF:Infinity,validatedMaxSetPF:0,validatedConfigProfit:0,validatedConfigLoss:0,validatedConfigCount:0,validatedConfigSets:0,validatedConfigMinPF:Infinity,validatedConfigMaxPF:0,validatedConfigMinSetPF:Infinity,validatedConfigMaxSetPF:0,admittedCount:0,admittedProfit:0,admittedLoss:0,admittedNet:0 }])) as Record<Stage,StageMetricsAccumulator>
    const tpTotals = () => ({sets:0,samples:0,profit:0,loss:0,defaults:0,effective:0,
      weighted:0,historySets:0,later:forwardTotals(),executed:forwardTotals()})
    const byTp = STAGES.map(()=>new Map<number,ReturnType<typeof tpTotals>>())
    const forwarded = STAGES.map(forwardTotals)
    const currentForwarded = STAGES.map(forwardTotals)
    const currentPairs = STAGES.map(()=>new Map<string,{range:string;tpStep:number|null;book:ReturnType<typeof forwardTotals>}>())
    const fundedExec=forwardTotals(), fundedLive=forwardTotals(), liveContinuation=forwardTotals()
    let fundedWins:number|null=0, fundedFees:number|null=0, longOpen=0, shortOpen=0
    const profileTotals = new Map<NonNullable<StrategyConfig["execProfile"]>,typeof forwarded[number]>()
    for (const profile of EXEC_PROFILES) if (execProfileEnabled(s,profile)) profileTotals.set(profile.id,forwardTotals())
    let baseObserved = 0, baseEnough = 0
    const currentWindows=new Set<string>(), validatedWindows=new Set<string>(),validatedConfigWindows=new Set<string>()
    const policyValidatedWindows=new Map<string,Set<string>>(),policyValidatedConfigWindows=new Map<string,Set<string>>()
    const feedableParents = new WeakMap<GateProof,boolean>()
    const endTotals=()=>({stageQualified:0,enoughSamples:0,qualified:0,liveReady:0,samples:0,profit:0,loss:0,min:Infinity,max:0})
    const endAll=endTotals(), endByTp=new Map<number,ReturnType<typeof endTotals>>()
    const endSummary=({profit,loss,min,max,samples,...counts}:ReturnType<typeof endTotals>)=>({
      ...counts,samples,...describeProfitFactor(profit,loss,samples),minPF:counts.qualified?min:null,maxPF:counts.qualified?max:null
    })
    const freshAncestors = (lane:LaneState) => lane.parentProof?.every(proof=>{
      const cached = feedableParents.get(proof)
      if (cached!==undefined) return cached
      const parent = this.state.lanes[proof.laneId]
      const passes = Boolean(parent&&this.currentLane(parent)&&this.validLineage(parent)&&
        this.validGateProof(proof,parent.config,proof.stage as EvaluationStage,this.stageScope(parent.config)))
      feedableParents.set(proof,passes)
      return passes
    }) ?? false
    for (const id in this.state.lanes) {
      const lane=this.state.lanes[id]
      if (lane.calculationOnly) {
        if (lane.baseObservation && this.branches?.exec && this.currentLane(lane) &&
            this.branches.baseChoices(lane.config).includes(lane.coordination)) {
          const counts = this.branches.baseSampleCounts(lane.config)
          baseObserved += counts.length
          let count = 0
          while (count < counts.length && Math.max(this.minimumStageSamples(),counts[count]) <= lane.samples.length) count++
          baseEnough += count
        }
        continue
      }
      const source = lane.stage === "live"&&lane.config.branch?.windows&&this.branches?.exec ? "exec" : lane.stage === "live" ? "real" : lane.stage
      const current=this.currentLane(lane)
      const directMirror = lane.stage === "live" && Boolean(lane.config.branch?.windows) && !this.branches?.exec
      let metrics:StageWindowResult=mirrorWindow
      if (!directMirror) {
        if(current)metrics=lane.stage==='live'&&lane.config.branch?.windows&&this.branches?.exec
          ?this.continuationWindow(lane,Infinity):this.stageWindow(lane,source,Infinity)
        else {
          const {required,minPF,blocks}=this.stageWindowPolicy(lane.config,source)
          metrics=windowMetrics(lane,required,minPF,blocks)
        }
      }
      const windowKey=metrics.windowKey
      const stats = stageStats[lane.stage]
      stats.lanes++; stats.open += lane.open ? 1 : 0; stats.closed += lane.closedCount
      stats.enoughSamples += metrics.enoughSamples ? 1 : 0; stats.qualified += metrics.qualified ? 1 : 0
      stats.profit += lane.grossProfit; stats.loss += lane.grossLoss; stats.netPnl += lane.netPnl
      stats.wins+=lane.wins
      const step = lane.config.tpStep ?? 0
      const group = byTp[STAGE_INDEX[lane.stage]]
      let tp = group.get(step)
      if (!tp) group.set(step,tp=tpTotals())
      const postOpen=Boolean(lane.open?.progressionProof)
      if (postOpen || lane.postStage) addForward(tp.later,postOpen,lane.postStage)
      if (lane.open?.executed || lane.executed) addForward(tp.executed,!!lane.open?.executed,lane.executed)
      if (postOpen || lane.postStage) addForward(forwarded[STAGE_INDEX[lane.stage]],postOpen,lane.postStage)
      // Compare current settings to lifetime without conditioning on a later
      // win, loss or requalification. Each promoted parent contributes once.
      if(current && lane.stage!=="live" && (postOpen || lane.postStage)){
        const index=STAGE_INDEX[lane.stage]
        const range=lane.config.range??"Legacy", key=range+"/"+step
        const pairs=currentPairs[index]
        let pair=pairs.get(key)
        if(!pair)pairs.set(key,pair={range,tpStep:step||null,book:forwardTotals()})
        addForward(pair.book,postOpen,lane.postStage)
        addForward(currentForwarded[index],postOpen,lane.postStage)
      }
      const acceptedOpen=Boolean(lane.open?.executed)
      const liveOpen=Boolean(lane.open && (!lane.config.branch?.windows || acceptedOpen))
      if (lane.stage==="live") {
        if(lane.config.branch?.windows){
          const cash=lane.liveContinuationCash
          const own={closed:lane.admittedClosed??0,profit:lane.admittedProfit??0,loss:lane.admittedLoss??0,netPnl:lane.admittedNetPnl??0,
            cashClosed:cash?.closed??0,cashProfit:cash?.profit??0,cashLoss:cash?.loss??0}
          const admittedOpen=Boolean(lane.open?.admission?.length===STAGE_INDEX.live && lane.open.parentPositionId)
          addForward(liveContinuation,admittedOpen,own)
          addForward(tp.later,admittedOpen,own)
        }
        const ledger=lane.config.branch?.windows ? lane.executed : {
          closed:lane.closedCount,profit:lane.grossProfit,loss:lane.grossLoss,netPnl:lane.netPnl,
          wins:lane.wins,fees:lane.costTotal,
        }
        addForward(fundedLive,liveOpen,ledger)
        if(liveOpen){if(lane.direction==="long")longOpen++;else shortOpen++}
        if(ledger?.closed){
          if(fundedWins!==null)fundedWins=ledger.wins===undefined?null:fundedWins+ledger.wins
          if(fundedFees!==null)fundedFees=ledger.fees===undefined?null:fundedFees+ledger.fees
        }
      }
      if(lane.stage==="exec"&&(acceptedOpen||lane.executed))addForward(fundedExec,acceptedOpen,lane.executed)
      if (lane.stage==="exec" && lane.config.execProfile) {
        const id = lane.config.execProfile
        let totals = profileTotals.get(id)
        if (!totals) profileTotals.set(id,totals=forwardTotals())
        if (acceptedOpen || lane.executed) addForward(totals,acceptedOpen,lane.executed)
      }
      stats.admittedCount+=lane.admittedClosed??0;stats.admittedProfit+=lane.admittedProfit??0;stats.admittedLoss+=lane.admittedLoss??0;stats.admittedNet+=lane.admittedNetPnl??0
      if(stats.fees!==null){if(lane.closedCount&&lane.costTotal===undefined)stats.fees=null;else stats.fees+=lane.costTotal??0}
      if(lane.open)stats[lane.direction==="long"?"longOpen":"shortOpen"]++
      const parentReady=current&&this.hasParentEvidence(lane.symbol,lane.config,lane.direction,lane.coordination,lane.stage)&&
        (!lane.config.branch?.windows||lane.stage==="base"||directMirror||freshAncestors(lane))
      // Exec-branch Live is a mirror of that exact Exec coordination. It
      // does not independently consult an Axis reference on the mirror.
      const axisReady=current&&(directMirror||lane.stage==="live"&&this.branches?.exec||lane.coordination!=="axis"||this.axisAllows(lane.symbol,lane.config,lane.direction,lane.stage))
      const stageQualified=Boolean(!directMirror&&metrics.qualified&&parentReady&&axisReady)
      let validated=stageQualified
      let endQualified:boolean|undefined,continuationQualified:boolean|undefined
      if(current && lane.stage==="exec" && this.branches?.exec && endCounts(s,lane.config,"exec").length){
        endQualified=false;continuationQualified=false
        if(stageQualified){
          const end=this.endGate(lane,Infinity)!
          endQualified=end.qualified
          validated=endQualified
          if(endQualified){
            const live=this.cachedLane(lane.symbol,lane.configId,lane.direction,lane.coordination,"live")
            continuationQualified=!!(live&&this.validLineage(live)&&this.continuationWindow(live,Infinity).qualified)
          }
          let perStep=endByTp.get(step)
          if(!perStep)endByTp.set(step,perStep=endTotals())
          for(const total of [endAll,perStep]){
            total.stageQualified++
            total.enoughSamples+=Number(end.enoughSamples)
            total.qualified+=Number(endQualified)
            total.liveReady+=Number(continuationQualified)
            if(endQualified){
              total.samples+=end.pfSampleCount??end.count
              total.profit+=end.profit??0
              total.loss+=end.loss??0
              total.min=Math.min(total.min,end.minPF)
              total.max=Math.max(total.max,end.minPF)
            }
          }
        }
      }
      if(metrics.qualified&&(metrics.profitFactor===null||metrics.profitFactor+1e-12<metrics.minPF))throw new Error(`Qualified ${lane.stage} lane ${lane.id} has PF ${metrics.profitFactor} below its effective floor ${metrics.minPF}`)
      if(metrics.configWindow?.qualified&&(metrics.configWindow.profitFactor===null||metrics.configWindow.profitFactor+1e-12<(metrics.configWindow.minPF??metrics.minPF)))throw new Error(`Qualified ${lane.stage} configuration window ${lane.id} has PF ${metrics.configWindow.profitFactor} below its effective floor ${metrics.configWindow.minPF??metrics.minPF}`)
      if(validated&&metrics.configWindow&&!metrics.configWindow.qualified)throw new Error(`Validated ${lane.stage} lane ${lane.id} has an unqualified configuration window`)
      if(lastNPolicies&&lane.stage!=="live"){
        const policy=lane.config.branch?.windows?.[lane.stage]
        if(policy){
          const policyKey=JSON.stringify([lane.stage,policy.long,policy.short,policy.minimal,policy.shortPolarity,policy.minimalPolarity,policy.shortMinWins??0,policy.pause??0,...(policy.next?["next",policy.next]:[]),...(options.lastNByCoordination?[lane.coordination]:[])])
          let row=lastNPolicies.get(policyKey)
          if(!row){row={stage:lane.stage,long:policy.long,short:policy.short,minimal:policy.minimal,shortPolarity:policy.shortPolarity,minimalPolarity:policy.minimalPolarity,...(policy.shortMinWins?{shortMinWins:policy.shortMinWins}:{}),...(policy.pause?{pause:policy.pause}:{}),...(policy.next?{next:policy.next}:{}),...(options.lastNByCoordination?{coordination:lane.coordination}:{}),lanes:0,closed:0,wins:0,profit:0,loss:0,netPnl:0,qualifiedLanes:0,validSets:0,gateSamples:0,gateProfit:0,gateLoss:0,gateUnknownLanes:0,minPF:null,maxPF:null,minSetPF:null,maxSetPF:null,meetsMinPF:null,configGateSamples:0,configGateProfit:0,configGateLoss:0,configGateUnknownLanes:0,configMinPF:null,configMaxPF:null,configMinSetPF:null,configMaxSetPF:null,configMeetsMinPF:null,postClosed:0,postProfit:0,postLoss:0,postNetPnl:0,postCashClosed:0,postCashProfit:0,postCashLoss:0};lastNPolicies.set(policyKey,row)}
          row.lanes++;row.closed+=lane.closedCount;row.wins+=lane.wins;row.profit+=lane.grossProfit;row.loss+=lane.grossLoss;row.netPnl+=lane.netPnl
          row.qualifiedLanes+=Number(metrics.qualified)
          if(validated){
            const validatedKey=metrics.windowKey??lane.id
            let seen=policyValidatedWindows.get(policyKey);if(!seen)policyValidatedWindows.set(policyKey,seen=new Set())
            if(!seen.has(validatedKey)){
              seen.add(validatedKey);row.validSets++;row.gateSamples+=metrics.pfSampleCount??metrics.count
              row.gateUnknownLanes+=Number(metrics.pfState==="unknown")
              if(metrics.pfState!=="unknown"){row.gateProfit+=metrics.profit??0;row.gateLoss+=metrics.loss??0}
              row.minPF=row.minPF===null?metrics.minPF:Math.min(row.minPF,metrics.minPF)
              row.maxPF=row.maxPF===null?metrics.minPF:Math.max(row.maxPF,metrics.minPF)
              if(metrics.profitFactor!==null){
                const ratio = metrics.pfState==="no-losses" ? Infinity : metrics.profitFactor
                row.minSetPF=row.minSetPF===null?ratio:Math.min(row.minSetPF,ratio)
                row.maxSetPF=row.maxSetPF===null?ratio:Math.max(row.maxSetPF,ratio)
              }
            }
            if(metrics.configWindow&&metrics.configWindowKey){
              let configSeen=policyValidatedConfigWindows.get(policyKey);if(!configSeen)policyValidatedConfigWindows.set(policyKey,configSeen=new Set())
              if(!configSeen.has(metrics.configWindowKey)){
                configSeen.add(metrics.configWindowKey);const wide=metrics.configWindow
                row.configGateSamples+=wide.pfSampleCount??wide.count;row.configGateUnknownLanes+=Number(wide.pfState==="unknown")
                if(wide.pfState!=="unknown"){row.configGateProfit+=wide.profit??0;row.configGateLoss+=wide.loss??0}
                const floor=wide.minPF??metrics.minPF
                row.configMinPF=row.configMinPF===null?floor:Math.min(row.configMinPF,floor)
                row.configMaxPF=row.configMaxPF===null?floor:Math.max(row.configMaxPF,floor)
                if(wide.profitFactor!==null){
                  const ratio = wide.pfState==="no-losses" ? Infinity : wide.profitFactor
                  row.configMinSetPF=row.configMinSetPF===null?ratio:Math.min(row.configMinSetPF,ratio)
                  row.configMaxSetPF=row.configMaxSetPF===null?ratio:Math.max(row.configMaxSetPF,ratio)
                }
              }
            }
          }
          const forward=lane.postStage
          if(forward){row.postClosed+=forward.closed;row.postProfit+=forward.profit;row.postLoss+=forward.loss;row.postNetPnl+=forward.netPnl
              row.postCashClosed+=forward.cashClosed??0
              row.postCashProfit+=forward.cashProfit??0
              row.postCashLoss+=forward.cashLoss??0
            }
        }
      }
      if(current){
        coordinationReport?.add(lane,metrics,validated)
        if (metrics.autoPf) {
          const auto = stats.autoPf ??= {historySets:0,fallbackSets:0,minThreshold:metrics.minPF,maxThreshold:metrics.minPF}
          if (metrics.autoPf.mode==="set-history") auto.historySets++
          else auto.fallbackSets++
          auto.minThreshold=Math.min(auto.minThreshold,metrics.minPF)
          auto.maxThreshold=Math.max(auto.maxThreshold,metrics.minPF)
        }
        stats.currentLanes++;stats.currentEnoughSamples+=Number(metrics.enoughSamples)
        stats.admissionReady+=Number(parentReady&&axisReady&&(!directMirror||Boolean(lane.open)))
        stats.blockedByParent+=Number(!parentReady)
        stats.currentQualified+=Number(validated)
        if(validated&&(!windowKey||!validatedWindows.has(windowKey))){
          if(windowKey)validatedWindows.add(windowKey)
          const effectiveFloor=metrics.minPF
          tp.sets++
          tp.samples+=metrics.pfSampleCount??metrics.count
          tp.historySets+=Number(metrics.autoPf?.mode==="set-history")
          tp.profit+=metrics.profit??0
          tp.loss+=metrics.loss??0
          const endFloor=lane.stage==="live" && metrics.endChecks
            ? Math.max(s.execEndMinPF??s.execMinPF??DEFAULT_EXEC_MIN_PF,tpEndFloor(s,lane.config,"live")) : 0
          tp.defaults+=Math.max(endFloor,this.stageMinimum(lane.config,source))
          tp.effective+=effectiveFloor
          tp.weighted+=(metrics.loss??0)*effectiveFloor
          stats.validatedSets++;stats.validatedProfit+=metrics.profit??0;stats.validatedLoss+=metrics.loss??0;stats.validatedCount+=metrics.pfSampleCount??metrics.count
          stats.validatedMinPF=Math.min(stats.validatedMinPF,effectiveFloor);stats.validatedMaxPF=Math.max(stats.validatedMaxPF,effectiveFloor)
          if(metrics.profitFactor!==null){
            const ratio = metrics.pfState==="no-losses" ? Infinity : metrics.profitFactor
            stats.validatedMinSetPF=Math.min(stats.validatedMinSetPF,ratio)
            stats.validatedMaxSetPF=Math.max(stats.validatedMaxSetPF,ratio)
          }
        }
        if(validated&&metrics.configWindow&&metrics.configWindowKey&&!validatedConfigWindows.has(metrics.configWindowKey)){
          validatedConfigWindows.add(metrics.configWindowKey)
          const configWindow=metrics.configWindow
          stats.validatedConfigSets++;stats.validatedConfigProfit+=configWindow.profit??0;stats.validatedConfigLoss+=configWindow.loss??0;stats.validatedConfigCount+=configWindow.pfSampleCount??configWindow.count
          const effectiveFloor=configWindow.minPF??metrics.minPF
          stats.validatedConfigMinPF=Math.min(stats.validatedConfigMinPF,effectiveFloor);stats.validatedConfigMaxPF=Math.max(stats.validatedConfigMaxPF,effectiveFloor)
          if(configWindow.profitFactor!==null){
            const ratio = configWindow.pfState==="no-losses" ? Infinity : configWindow.profitFactor
            stats.validatedConfigMinSetPF=Math.min(stats.validatedConfigMinSetPF,ratio)
            stats.validatedConfigMaxSetPF=Math.max(stats.validatedConfigMaxSetPF,ratio)
          }
        }
        if(!windowKey||!currentWindows.has(windowKey)){
          if(windowKey)currentWindows.add(windowKey)
          if(metrics.pfState==='unknown')stats.currentUnknown++
          else {stats.currentProfit+=metrics.profit??0;stats.currentLoss+=metrics.loss??0;stats.currentCount+=metrics.pfSampleCount??metrics.count}
        }
      }
      if (lanes.length < laneLimit && (!options.laneStage || options.laneStage === lane.stage)) {
        const {windowKey:_,...display}=metrics
        lanes.push({ id: lane.id, symbol: lane.symbol, configId: lane.configId, stage: lane.stage, direction: lane.direction, coordination: lane.coordination, ...display, current,admissionReady:parentReady&&axisReady,validated,...(endQualified!==undefined?{stageQualified,endQualified,continuationQualified}:{}),isOpen:Boolean(lane.open),netPnl: lane.netPnl })
      }
      if (lane.open && (!options.fundedPositionsOnly || lane.stage!=="live" || liveOpen) && (!options.positionStage || options.positionStage === lane.stage) && openLanes.length < positionLimit) openLanes.push(lane)
    }
    const stages = STAGES.filter(stage=>stage!=="exec"||this.branches?.exec||stageStats.exec.lanes>0).map(stage => {
      const { profit, loss,currentProfit,currentLoss,currentCount,currentUnknown,validatedProfit,validatedLoss,validatedCount,validatedSets,validatedMinPF,validatedMaxPF,validatedMinSetPF,validatedMaxSetPF,validatedConfigProfit,validatedConfigLoss,validatedConfigCount,validatedConfigSets,validatedConfigMinPF,validatedConfigMaxPF,validatedConfigMinSetPF,validatedConfigMaxSetPF,admittedCount,admittedProfit,admittedLoss,admittedNet, ...stats } = stageStats[stage]
      stats.enoughSamplesPct = stats.lanes ? 100 * stats.enoughSamples / stats.lanes : 0
      const current=currentUnknown?{profitFactor:null,pfState:'unknown' as const}:describeProfitFactor(currentProfit,currentLoss,currentCount)
      const validated=describeProfitFactor(validatedProfit,validatedLoss,validatedCount)
      const validatedFloor=validatedSets?validatedMinPF:null
      // Floors can vary by config TP and Auto-PF history. Validate each set
      // against its own effective floor; the pooled PF is descriptive only.
      const validatedMeetsFloor=validatedSets?true:null
      const validatedConfig=describeProfitFactor(validatedConfigProfit,validatedConfigLoss,validatedConfigCount)
      const validatedConfigFloor=validatedConfigSets?validatedConfigMinPF:null
      const validatedConfigMeetsFloor=validatedConfigSets?true:null
      const post = summarizeForward(forwarded[STAGE_INDEX[stage]])
      const tpPf=[...byTp[STAGE_INDEX[stage]]].sort(([a],[b])=>a-b).map(([step,t])=>({
        tpStep:step||null,sets:t.sets,samples:t.samples,historySets:t.historySets,
        defaultMean:t.sets?t.defaults/t.sets:null,effectiveMean:t.sets?t.effective/t.sets:null,
        lossWeightedFloor:t.loss?t.weighted/t.loss:null,...describeProfitFactor(t.profit,t.loss,t.samples),
        later:summarizeForward(t.later),executed:summarizeForward(t.executed),
      }))
      return { ...stats, tpPf, ...(stage==="exec"&&this.branches?.exec&&s.execEndWindow!==0?{endValidation:{...endSummary(endAll),byTp:[...endByTp].sort(([a],[b])=>a-b).map(([step,end])=>({tpStep:step||null,end:endSummary(end)}))}}:{}), ...describeProfitFactor(profit, loss, stats.closed),currentProfitFactor:current.profitFactor,currentPfState:current.pfState,validatedWindow:{samples:validatedCount,sets:validatedSets,profit:validatedProfit,loss:validatedLoss,...validated,minPF:validatedFloor,maxPF:validatedSets?validatedMaxPF:null,minSetPF:validatedSets?finiteRatio(validatedMinSetPF):null,maxSetPF:validatedSets?finiteRatio(validatedMaxSetPF):null,meetsMinPF:validatedMeetsFloor,...(validatedConfigSets?{configWindow:{samples:validatedConfigCount,sets:validatedConfigSets,...validatedConfig,minPF:validatedConfigFloor,maxPF:validatedConfigMaxPF,minSetPF:finiteRatio(validatedConfigMinSetPF),maxSetPF:finiteRatio(validatedConfigMaxSetPF),meetsMinPF:validatedConfigMeetsFloor}}:{})},admittedForward:{closes:admittedCount,...describeProfitFactor(admittedProfit,admittedLoss,admittedCount),netPnl:admittedNet,unprovenCloses:stats.closed-admittedCount},
        ...(stage === "base" && this.branches?.exec && {baseCandidates:{observed:baseObserved,enoughSamples:baseEnough}}),
        ...(stage !== "live" && (this.branches?.exec || post.open || post.closed) && {
          postStage:post,currentPostStage:summarizeForward(currentForwarded[STAGE_INDEX[stage]]),
          currentLaterByRange:[...currentPairs[STAGE_INDEX[stage]].values()]
            .sort((a,b)=>a.range.localeCompare(b.range)||(a.tpStep??0)-(b.tpStep??0))
            .map(({range,tpStep,book})=>({range,tpStep,later:summarizeForward(book)}))
        }),
        ...(stage === "exec" && {executed:summarizeForward(fundedExec)}),
        ...(stage === "live" && { ...(this.branches?.exec?{continuation:summarizeForward(liveContinuation)}:{}),fundedLive:{...summarizeForward(fundedLive),longOpen,shortOpen,wins:fundedWins,fees:fundedFees}}),
        ...(stage === "exec" && profileTotals.size && {execProfiles:Object.fromEntries([...profileTotals].map(([id,totals])=>
          [id,summarizeForward(totals)]))}) }
    })
    const policyRows=lastNPolicies&&[...lastNPolicies.values()].map(row=>{
      const gate=describeProfitFactor(row.gateProfit,row.gateLoss,row.gateSamples)
      const configGate=describeProfitFactor(row.configGateProfit,row.configGateLoss,row.configGateSamples)
      // The pooled ratio can sit below a high-TP config's floor while every
      // independent set passes its own floor. Keep the per-set extrema above.
      const meetsMinPF=row.validSets?true:null
      const configMeetsMinPF=row.configGateSamples?true:null
      return {...row,minSetPF:finiteRatio(row.minSetPF),maxSetPF:finiteRatio(row.maxSetPF),
        configMinSetPF:finiteRatio(row.configMinSetPF),configMaxSetPF:finiteRatio(row.configMaxSetPF),
        gateProfitFactor:row.gateUnknownLanes?null:gate.pfState==="finite"?gate.profitFactor:null,gatePfState:row.gateUnknownLanes?"unknown":gate.pfState,
        meetsMinPF,configGateProfitFactor:row.configGateUnknownLanes?null:configGate.pfState==="finite"?configGate.profitFactor:null,
        configGatePfState:row.configGateUnknownLanes?"unknown":configGate.pfState,configMeetsMinPF}
    })
    const report={stages,lanes,openLanes,...(policyRows&&{lastNPolicies:policyRows}),...(coordinationReport&&{coordinationStats:coordinationReport.result()})}
    if(key!==undefined)this.stageSnapshot={key,...report}
    return this.snapshotView(report,options.sharedReadOnly===true)
  }
  private snapshotView({stages,lanes,openLanes,coordinationStats,lastNPolicies}:StageSnapshot,shared=false):EngineSnapshot&Pick<StageSnapshot,"coordinationStats">{
    const s=this.state.settings
    const positions=openLanes.map(lane=>({...lane.open!,laneId:lane.id,symbol:lane.symbol,configId:lane.configId,stage:lane.stage,coordination:lane.coordination}))
    const view={ settings: s, catalogCount: this.configs.length * (this.branches && !this.branches.exec ? lastNVariantCount(checkLastNGrid(s.catalog.strategyLastNGrid)) : 1), symbolCount: s.symbols.length, processedCandles: this.state.processedCandles, updatedAt: this.state.updatedAt,
      equity: this.state.equity, peakEquity: this.state.peakEquity, maxDrawdownPct: this.state.maxDrawdownPct, stages,
      positions, trades: this.recentTradeRows(),liveTrades:this.state.recentLiveTrades!, intents: this.state.intents, equityHistory: this.state.equityHistory, lanes,
      ...(coordinationStats&&{coordinationStats}),...(lastNPolicies&&{lastNPolicies}),...(this.guardLimit&&{laneGuard:this.laneGuardStatus()}) }
    return shared?view:structuredClone(view)
  }
}
// Deterministic client IDs survive restart and retries; credentials are never inputs.
function hashId(text: string): string { return createHash("sha256").update(text).digest("hex").slice(0, 32) }
type StageMetricsAccumulator = Omit<import("./types").StageMetrics,"pfState"|"currentProfitFactor"|"currentPfState"|"validatedWindow"> & {profit:number;loss:number;currentProfit:number;currentLoss:number;currentCount:number;currentUnknown:number;validatedProfit:number;validatedLoss:number;validatedCount:number;validatedSets:number;validatedMinPF:number;validatedMaxPF:number;validatedMinSetPF:number;validatedMaxSetPF:number;validatedConfigProfit:number;validatedConfigLoss:number;validatedConfigCount:number;validatedConfigSets:number;validatedConfigMinPF:number;validatedConfigMaxPF:number;validatedConfigMinSetPF:number;validatedConfigMaxSetPF:number;admittedCount:number;admittedProfit:number;admittedLoss:number;admittedNet:number}
