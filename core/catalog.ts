import { checkTpTiming } from "./tp-timing"
import { checkTpStepMaxWindowDrawdownPct } from "./stage-pf"
import { ensembleSelectionIndex } from "./ensemble-selection"
import { TREND_BREAKOUT_SOURCES } from "../shared/cts-trend-breakout/signals.mjs"
import { REVERSAL_BY_ID, REVERSAL_SOURCES } from "../shared/cts-reversal/reversal.ts"
import { PORTED_CATALOG, DEFAULT_TACTIC_SOURCES, DEFAULT_INVERSE_SOURCES } from "../shared/cts-indications/catalog.ts"
import { DEFAULT_LOW_RANGE_SOURCES, LOW_RANGE_IDS, LOW_RANGE_STEPS, LOW_RANGE_TIMEFRAMES } from "../shared/cts-indications/low-range-catalog.ts"
import {checkedSignalsSources, SIGNALS_BY_ID} from '../shared/cts-indications/signals-catalog'
import { strategyProcessing, validateProcessingByRange } from "./strategy-processing"
import { relationalVolumeSettings } from "../shared/cts-volume/ratios"
import { DEFAULT_EXIT_MODES, EXIT_MODES, LEGACY_EXIT_MODES, type EngineSettings, type ExitMode, type StrategyConfig } from "./types"
import { createHash } from "node:crypto"
import { resolveTradingCostPct } from "./metrics"
import { CORE_INDICATIONS, CORE_SIGNAL_PERIODS, INDICATIONS,TECHNICAL_INDICATIONS, indicationPeriods } from "./indications"
import { DEFAULT_INVERSE_PICK, DEFAULT_RANGES, DEFAULT_SIGNALS_PICK, DEFAULT_TACTIC_PICK, DEFAULT_TYPES, DEFAULT_WINNING_PAIRS } from "./default-selection"
import { EXPANDED_CATALOG_MAX, legacyStopLoss, priceProtection, protectionVariants, type ProtectionVariant } from "./protection-grid"
import { checkLastNGrid, lastNVariants } from "./last-n-grid"
import { AUTO_PF_DEFAULTS, autoPfPolicy } from "./auto-pf"
import { RESEARCH_TACTIC_SOURCES, SIGNAL_TIMEFRAMES, supportsTacticTimeframe } from "../shared/cts-indications/research-sources"
import preset from "../research-data/exec-dca-trend-preset.json"
import { EXEC_PROFILES, STEP_PROFILE_PRESET, execProfileEnabled } from "./exec-profile"
import { INVERSE_CONTINUATION_SOURCES } from "../shared/cts-indications/inverse-sources"
import { FAMILY_TACTIC_SOURCES, RELATE_SOURCES } from "../shared/cts-indications/family-catalog"
import { checkMaxSlTpRatio, checkStepExitModes, checkStepSettings, isBracketTrail, SL_RATIO_DOMAIN, slWithinCap, strategyGeometry, stepDistances, stepGeometries, stepModeCode, type StepExitMode, type StepGeometry } from "./step-geometry"

export const STRATEGY_RANGES = ["Micro", "Minimal", "Short", "Normal", "Long", "Wide", "Low-Range"] as const
/** Relate is its own indication family. It is not part of the legacy `INDICATIONS` list, so research catalogs that spread that list stay unchanged. */
export const STRATEGY_TYPES = [...INDICATIONS, "Relate"] as const
export { EXIT_MODES, type ExitMode } from "./types"
export { strategyGeometry }
export type StrategyRange = typeof STRATEGY_RANGES[number]
const bounds = [5, 8, 12, 18, 24, 30]
const holdMinutes = [15, 30, 60, 240, 720, 1440]
/** The step whose range clock is unchanged. A smaller take-profit, including step 1, holds for less. */
const holdReferenceStep: Record<StrategyRange, number> = { Micro: 2, Minimal: 5, Short: 8, Normal: 12, Long: 20, Wide: 30, "Low-Range": 2 }
export function holdMinutesFor(range: StrategyRange, tpStep: number | undefined, holdFactor = 1): number {
  const rangeHold = range === "Low-Range" ? 15 : holdMinutes[STRATEGY_RANGES.indexOf(range)] ?? 60
  const stepped = !tpStep || !Number.isFinite(tpStep) ? rangeHold : Math.max(1, Math.round(rangeHold * tpStep / holdReferenceStep[range]))
  return Math.max(1, Math.round(stepped * holdFactor))
}
const distanceKey = (pct:number) => {
  const tenths = Math.round(pct*10)
  return Math.abs(pct*10-tenths)<1e-9 ? String(tenths) : `${Math.round(pct*100)}bps`
}
const SCREEN_KEYS = ["strategyEnabledRanges", "strategyIndicationTypes", "strategyRangeTpSteps", "strategyRangeSlSteps", "strategyIndicationSources", "strategySignalsSources", "strategyLowRangeSources", "strategyWinningPairs"]
const LOW_RANGE_ID_SET = new Set(LOW_RANGE_IDS)
/** A new runtime, with no saved selection, trades only the screened pairs. An explicit selection keeps the cartesian grid. */
function screenedBookSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const parsed = DEFAULT_WINNING_PAIRS.map(pair => {
    const [source, range, tp, sl] = pair.split("|")
    return { source, range, tp: Number(tp), sl: Number(sl) }
  })
  const tp: Record<string, number[]> = {}
  const sl: Record<string, number[]> = {}
  const tactics: string[] = []
  const signals: string[] = []
  const lowRange: string[] = []
  for (const row of parsed) {
    const takeProfits = tp[row.range] ??= []
    const stops = sl[row.range] ??= []
    if (!takeProfits.includes(row.tp)) takeProfits.push(row.tp)
    if (!stops.includes(row.sl)) stops.push(row.sl)
    if (LOW_RANGE_ID_SET.has(row.source)) lowRange.push(row.source)
    else if (SIGNALS_BY_ID.has(row.source)) signals.push(row.source)
    else tactics.push(row.source)
  }
  const types = ["Tactic", ...(signals.length ? ["Signals"] : []), ...(lowRange.length ? ["Low-Range"] : [])]
  return {
    ...settings,
    strategyEnabledRanges: [...new Set(parsed.map(row => row.range))],
    strategyIndicationTypes: types,
    strategyIndicationSources: [...new Set(tactics)],
    ...(signals.length ? { strategySignalsSources: [...new Set(signals)] } : {}),
    ...(lowRange.length ? { strategyLowRangeSources: [...new Set(lowRange)] } : {}),
    strategyRangeTpSteps: tp,
    strategyRangeSlSteps: sl,
    strategyWinningPairs: [...DEFAULT_WINNING_PAIRS],
  }
}
export function strategyRangeForStep(step: number): StrategyRange {
  if (!Number.isInteger(step) || step < 1 || step > 30) throw new Error("TP step must be an integer from 1 to 30")
  return STRATEGY_RANGES[bounds.findIndex(bound => step <= bound)]
}
function values(settings: Record<string, unknown>, name: string, defaults: readonly unknown[]): unknown[] {
  const raw = settings[name]
  if (raw === undefined || raw === null || raw === "") return [...defaults]
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw
  if (!Array.isArray(parsed)) throw new Error(`${name} must be an array`)
  return [...new Set(parsed)]
}
function selected<T extends string>(settings: Record<string, unknown>, name: string, allowed: readonly T[], defaults: readonly T[] = allowed): T[] {
  const parsed = values(settings, name, defaults)
  if (parsed.some(value => !allowed.includes(value as T))) throw new Error(`Unsupported ${name}`)
  return parsed as T[]
}
/** Complete, deterministic Cartesian catalog. No head truncation can silently omit a tactic or range. */
export function generateStrategyCatalog(connectionId: string, settings: Record<string, unknown> = {}, now = new Date().toISOString()): StrategyConfig[] {
  const geometryKind = strategyGeometry(settings)
  const stepMode = geometryKind === "steps"
  if (stepMode && SCREEN_KEYS.every(key => settings[key] === undefined)) settings = screenedBookSettings(settings)
  if(settings.relationalVolumeRatios!==undefined)relationalVolumeSettings(settings.relationalVolumeRatios,true)
  for (const key of ["strategyNormalEnabled", "strategyTrailingEnabled"]) if (settings[key] !== undefined && typeof settings[key] !== "boolean") throw new Error(`${key} must be boolean`)
  if (settings.strategyProcessingByRange !== undefined) validateProcessingByRange(settings.strategyProcessingByRange)
  const ensembleSelection=ensembleSelectionIndex(settings.strategyEnsembleSelections)
  if(!stepMode&&ensembleSelection.rows.length)throw Error("Exact Ensemble profiles require step geometry")
  // A new step runtime with no saved selection trades the screened pair book. An explicit selection,
  // and the cost-ratio geometry, keep the catalog they were written with.
  const ranges = selected(settings, "strategyEnabledRanges", STRATEGY_RANGES, stepMode ? DEFAULT_RANGES : STRATEGY_RANGES.filter(r => r !== "Low-Range"))
  const types = selected(settings, "strategyIndicationTypes", STRATEGY_TYPES, stepMode ? DEFAULT_TYPES : CORE_INDICATIONS)
  if (!stepMode && values(settings, "strategyExitModes", []).some(mode => isBracketTrail(mode as ExitMode))) {
    throw new Error("Bracket trailing modes belong to the step geometry; the cost-ratio geometry keeps its own trailing modes")
  }
  const modes = stepMode ? checkStepExitModes(settings.strategyExitModes) as readonly ExitMode[] : selected(settings, "strategyExitModes", LEGACY_EXIT_MODES, DEFAULT_EXIT_MODES)
  const periods=values(settings,'strategySignalPeriods',[20]).map(Number),timeframes=values(settings,'strategySignalTimeframes',[1]).map(Number)
  if(!periods.length||periods.some(p=>![10,14,20,40,60].includes(p))||!timeframes.length||timeframes.some(t=>!SIGNAL_TIMEFRAMES.some(tf=>tf===t)))throw new Error('Unsupported signal periods or timeframes')
  const commonPeriods=values(settings,"strategyCoreSignalPeriods",[0]).map(Number)
  if (!commonPeriods.length||commonPeriods.some(p=>!CORE_SIGNAL_PERIODS.some(period=>period===p))) throw new Error("Unsupported common indication periods")
  const steps = stepMode ? [] : [...new Set(values(settings, "strategyTpSteps", Array.from({length: 30}, (_, i) => i + 1)).map(Number))]
  if (steps.some(step => !Number.isInteger(step) || step < 1 || step > 30)) throw new Error("strategyTpSteps must contain integers 1..30")
  const ratios = stepMode ? [] : [...new Set(values(settings, "strategySlRatios", Array.from({length: 15}, (_, i) => (i + 2) / 10)).map(Number))]
  if (ratios.some(r => !SL_RATIO_DOMAIN.some(allowed=>Math.abs(allowed-r)<1e-9))) throw new Error("strategySlRatios must use the selectable 0.1–2.2 SL ratios")
  const price = stepMode ? { enabled: false, stops: [], trails: [] } as ReturnType<typeof priceProtection> : priceProtection(settings)
  const stepSettings = stepMode ? checkStepSettings(settings) : undefined
  const windowVariants = lastNVariants(checkLastNGrid(settings.strategyLastNGrid))
  const expanded = price.enabled || windowVariants[0] !== undefined
  for (const key of ["makerFeePct", "takerFeePct", "slippagePctOfFees"]) {
    if (settings[key] !== undefined && (!Number.isFinite(Number(settings[key])) || Number(settings[key]) < 0 || Number(settings[key]) > 100)) throw new Error(`Invalid ${key}`)
  }
  const cost = resolveTradingCostPct({ makerFeePct: Number(settings.makerFeePct), takerFeePct: Number(settings.takerFeePct), slippagePctOfFees: Number(settings.slippagePctOfFees) })
  if (cost <= 0) throw new Error("Cost-step strategy requires a positive round-trip cost")
  const factor=(key:string,fallback=1)=>{const value=Number(settings[key]??fallback);if(!Number.isFinite(value)||value<.05||value>10)throw new Error(`Invalid ${key}`);return value}
  const timingByTp=checkTpTiming(settings.timingByTp??{})
  const tpFactor=factor('strategyTpFactor'),slFactor=factor('strategySlFactor'),trailRatio=factor('strategyTrailRatio'),microTrailRatio=factor('microTrailRatio',.5),holdFactor=factor('holdTimeFactor')
  if (stepMode && (tpFactor !== 1 || slFactor !== 1 || trailRatio !== 1)) throw new Error("strategyTpFactor, strategySlFactor and strategyTrailRatio scale the cost-ratio geometry; the step geometry takes its distances only from the step lists")
  const microDistance=(key:string,fallback:number)=>{const value=Number(settings[key]??fallback);if(!Number.isFinite(value)||value<0||value>10)throw new Error(`Invalid ${key}`);return value}
  const microMinSl=microDistance('microMinSlDistancePct',.01)/100,microMinTrail=microDistance('microMinTrailDistancePct',.05)
  const maxSlTp = checkMaxSlTpRatio(settings.strategyMaxSlTpRatio)
  const selectedSources=values(settings,'strategyIndicationSources',stepMode?[...DEFAULT_TACTIC_PICK,...DEFAULT_INVERSE_PICK]:[...DEFAULT_TACTIC_SOURCES,...DEFAULT_INVERSE_SOURCES]).map(String)
  const sourceKinds=new Map<string,string>([...PORTED_CATALOG,...RESEARCH_TACTIC_SOURCES,...INVERSE_CONTINUATION_SOURCES,...REVERSAL_SOURCES,...TREND_BREAKOUT_SOURCES,...RELATE_SOURCES,...FAMILY_TACTIC_SOURCES].map(s=>[s.id,s.kind]))
  if(selectedSources.some(id=>!sourceKinds.has(id)))throw new Error('Unknown indication source')
  const signalsSources=checkedSignalsSources(settings.strategySignalsSources??(stepMode?DEFAULT_SIGNALS_PICK:undefined))
  const lowRangeSources = selected(settings, "strategyLowRangeSources", LOW_RANGE_IDS, DEFAULT_LOW_RANGE_SOURCES)
  const winningPairs = values(settings, "strategyWinningPairs", [])
  const winningPairSet = winningPairs.length ? new Set(winningPairs.map(String)) : null
  const lowRangePairRanges = new Set<string>()
  if (winningPairSet) for (const pair of winningPairSet) {
    const [source, pairRange] = pair.split("|")
    if (source && LOW_RANGE_ID_SET.has(source)) lowRangePairRanges.add(pairRange)
  }
  const signalsMaxWindowDrawdownPct=Number(settings.signalsMaxWindowDrawdownPct??3)
  if(!Number.isFinite(signalsMaxWindowDrawdownPct)||signalsMaxWindowDrawdownPct<0||signalsMaxWindowDrawdownPct>50)throw Error('Invalid Signals return drawdown limit')
  const maxDrawdownByTp=checkTpStepMaxWindowDrawdownPct(settings.tpStepMaxWindowDrawdownPct??{})
  const sourceList=(type:string)=>type==='Signals'?signalsSources:type==='Low-Range'?lowRangeSources:type==='Relate'?selectedSources.filter(id=>sourceKinds.get(id)==='relate'):(["Tactic","Inverse","Trend-Reversal"].includes(type))?selectedSources.filter(id=>sourceKinds.get(id)===type.toLowerCase()):[undefined]
  for(const type of types)if(!sourceList(type).length)throw new Error(`Choose at least one ${type} source`)
  const periodsByType = new Map(types.map(type=>[type,indicationPeriods(type,periods,commonPeriods)]))
  const adaptivePf = autoPfPolicy(settings)
  const distancePf = settings.autoPfEnabled === true && !adaptivePf
  const autoPfRatio=Number(settings.autoPfRatio??AUTO_PF_DEFAULTS.autoPfRatio),autoPfMax=Number(settings.autoPfMax??AUTO_PF_DEFAULTS.autoPfMax)
  const configs: StrategyConfig[] = []
  type Cell = { range: StrategyRange; step: number; geometries: readonly (ProtectionVariant | StepGeometry)[] }
  const cells: Cell[] = []
  if (stepMode) {
    // Static steps: each range owns its TP and SL grid, so ranges may overlap in step values.
    for (const range of STRATEGY_RANGES) {
      if (!ranges.includes(range)) continue
      const allowed = modes.filter(mode => mode === "fixed" || strategyProcessing(settings, { range }).trailing) as StepExitMode[]
      const byStep = new Map<number, StepGeometry[]>()
      for (const geometry of stepGeometries(range, stepSettings!, allowed, cost)) {
        const list = byStep.get(geometry.tpStep) ?? []
        list.push(geometry); byStep.set(geometry.tpStep, list)
      }
      for (const [step, geometries] of byStep) cells.push({ range, step, geometries })
    }
  } else {
    const variants = new Map(ranges.map(range => [range, protectionVariants(range,
      modes.filter(mode => mode === "fixed" || strategyProcessing(settings, { range }).trailing),
      ratios, price, microDistance('microMinSlDistancePct', .01), microMinTrail)]))
    for (const step of steps) for(const range of [strategyRangeForStep(step),...(step<=8?["Low-Range" as const]:[])]) {
      if (ranges.includes(range)) cells.push({ range, step, geometries: variants.get(range)! })
    }
  }
  for (const { range, step, geometries: allGeometries } of cells) {
    // Overall limit: no stop wider than maxSlTp x its take-profit. Step geometries are already pruned in `stepGeometries`.
    const geometries = stepMode ? allGeometries : allGeometries.filter(geometry => {
      const tp = cost / 100 * step * tpFactor, sl = legacyStopLoss(geometry as ProtectionVariant, tp, slFactor, range === "Micro" || range === "Low-Range" ? microMinSl : 0)
      // An impossible distance is a settings error whether or not the limit would have dropped the pair.
      if (tp >= 1 || sl >= 1) throw new Error('TP, SL and trailing distances must be below 100%')
      return slWithinCap(tp, sl, maxSlTp)
    })
    if (!geometries.length) continue
    const applicableTypes = ((range === "Low-Range" && LOW_RANGE_STEPS.some(candidate => candidate === step)) || lowRangePairRanges.has(range))
      ? types : types.filter(type => type !== "Low-Range")
    for (const type of applicableTypes) for (const indicationSourceId of sourceList(type)) for (const geometry of geometries) {
     const exitMode = geometry.exitMode
     const maxWindowDrawdownPct=maxDrawdownByTp[String(step)]??(type==='Signals'?signalsMaxWindowDrawdownPct:undefined)
     const stopPct = "stopPct" in geometry ? geometry.stopPct : undefined, trailPct = "trailPct" in geometry ? geometry.trailPct : undefined
     const stepGeometry = "tpStep" in geometry ? geometry : undefined
     if (winningPairSet && stepGeometry && !winningPairSet.has(`${indicationSourceId}|${range}|${stepGeometry.tpStep}|${stepGeometry.slStep}`)) continue
     const technical=(TECHNICAL_INDICATIONS as readonly string[]).includes(type),ported=!!indicationSourceId
     for(const period of periodsByType.get(type)!)for(const timeframe of timeframes){
      if(type==='Inverse'&&![1,5,15].includes(timeframe))continue
      if(type==='Relate'&&timeframe!==1)continue
      if(type==='Tactic'&&!supportsTacticTimeframe(indicationSourceId!,timeframe))continue
      if(ensembleSelection.restricted(indicationSourceId)&&(!stepGeometry||!ensembleSelection.allows(indicationSourceId!,range,step,stepGeometry.slStep,timeframe,exitMode)))continue
      if(indicationSourceId?.includes("trend-reversal-") && ![1,5,15,30].includes(timeframe))continue
      if (type === "Low-Range" && !LOW_RANGE_TIMEFRAMES.some(minutes => minutes === timeframe)) continue
      const micro=range==="Micro"||range==="Low-Range"
      const distances = stepGeometry ? stepDistances(stepGeometry, stepSettings!, cost) : undefined
      const takeprofit = distances ? Math.round(distances.takeProfitPct * 1e10) / 1e12 : cost / 100 * step*tpFactor
      const stoploss = distances ? Math.round(distances.stopLossPct * 1e10) / 1e12 : legacyStopLoss(geometry as ProtectionVariant, takeprofit, slFactor, micro ? microMinSl : 0)
      const ratio = distances ? stoploss / takeprofit : (geometry as ProtectionVariant).ratio ?? stoploss / takeprofit
      const trailDistancePct = distances ? distances.trailBasePct ?? 0 : trailPct ?? Math.max(stoploss*100*trailRatio*(micro?microTrailRatio:1),micro?microMinTrail:0)
      if(takeprofit>=1||stoploss>=1||trailDistancePct>=100)throw new Error('TP, SL and trailing distances must be below 100%')
      const reversalId = indicationSourceId?.replace(/^sig-(?=trend-reversal-)/, "")
      const lookback = (reversalId && REVERSAL_BY_ID.get(reversalId)?.period) || period
      const timingRule=stepMode ? timingByTp[range+":"+step] : undefined
      const maxHoldMinutes = typeof timingRule?.max==="number" ? timingRule.max : (range==="Low-Range"?15:holdMinutes[STRATEGY_RANGES.indexOf(range)])*holdFactor
      const autoPfFloor=distancePf?Math.max(1.01,Math.min(autoPfMax,1+Math.floor(takeprofit*1000+1e-9)/10*autoPfRatio)):undefined
      const cash = settings.cashPfGates === true
      const timed = stepMode && settings.adaptiveSetTiming === true
      const economics = createHash("sha256").update(JSON.stringify([type, takeprofit, stoploss, cost, maxHoldMinutes, lookback, exitMode,trailDistancePct, "ratcheted-trailing-v2",...(distances?["steps-v1",stepSettings!.unitPct,stepSettings!.addsCosts,distances.trailStartPct??0,distances.trailRatio??0]:[]),...(exitMode==="bracket-trail-dynamic"&&(distances?.trailRatio??0.5)!==0.5?["update-ratio-0.5"]:[]),...(indicationSourceId?[indicationSourceId]:[]),...(timeframe!==1||technical||ported?[timeframe,'closed-ohlcv-v1']:[]),autoPfFloor,...(cash?["cash-gate-v1"]:[]),...(timed?["set-timing-v1"]:[]),...(timingRule?["tp-timing-v1",timingRule]:[]),...(adaptivePf?["set-auto-pf-v1",adaptivePf]:[]),...(type==='Signals'?['signals-risk-v1',maxWindowDrawdownPct]:[]),...(maxWindowDrawdownPct!==undefined&&maxWindowDrawdownPct>0?['window-risk-v1',maxWindowDrawdownPct]:[])])).digest("hex").slice(0, 20)
      const distanceId = stepGeometry ? `sl${stepGeometry.slStep}` : stopPct === undefined ? `sl${Math.round(ratio * 10)}` : `sp${distanceKey(stopPct)}_gp${distanceKey(trailPct!)}`
      const id = stepGeometry ? `v5_${type}_${range}_tp${step}_${distanceId}_${stepModeCode(stepGeometry)}_${economics}` : `v4_${type}_${range}_tp${step}_${distanceId}_${exitMode}_${economics}`
      if (expanded && configs.length + windowVariants.length > EXPANDED_CATALOG_MAX) {
        throw new Error(`Expanded catalog exceeds ${EXPANDED_CATALOG_MAX} configurations. Select fewer distances, sources, timeframes or windows.`)
      }
      for (const stageLastN of windowVariants) configs.push({
        id: stageLastN ? `${id}_n${stageLastN.base ?? 0}-${stageLastN.main ?? 0}-${stageLastN.real ?? 0}` : id,
        ...(stageLastN ? { stageLastN } : {}), connectionId, createdAt: now, enabled: true, catalogVersion: stepGeometry ? 5 : 4,
        type, ...(cash?{cashPfGates:true}:{}), ...(timed?{adaptiveTiming:true}:{}), ...(timingRule?{timingRule}:{}), ...(autoPfFloor!==undefined?{autoPfFloor}:{}), ...(adaptivePf?{autoPfPolicy:adaptivePf}:{}), ...(maxWindowDrawdownPct!==undefined&&maxWindowDrawdownPct>0?{maxWindowDrawdownPct}:{}), ...(indicationSourceId?{indicationSourceId}:{}), range, tpStep: step, slRatio: ratio, exitMode,
        ...(stepGeometry ? { slStep: stepGeometry.slStep, stepUnitPct: stepSettings!.unitPct, ...(distances!.trailStartPct !== undefined ? { trailStartPct: distances!.trailStartPct } : {}), ...(distances!.trailRatio !== undefined ? { trailRatio: distances!.trailRatio } : {}) } : {}),
        // Indicator lookback is separate from the cost-distance step.
        position_cost_step: lookback,
        takeprofit, stoploss, trailing: exitMode !== "fixed", roundTripCostPct: cost,
        maxHoldMinutes,trailDistancePct,signalTimeframeMinutes:timeframe,
      })
     }
    }
  }
  return configs
}

/** Reference profiles use independent geometries with the connection's fee and slippage inputs. */
export function generateEngineCatalog(settings: EngineSettings, fees?: NonNullable<EngineSettings["symbolFees"]>[string]): StrategyConfig[] {
  const catalog: Record<string,unknown> = {...settings.catalog,...fees}
  if (settings.stageGateMode === "parent-branches" || settings.stageGateMode === "exec-branches") catalog.strategyLastNGrid = undefined
  const createdAt = "1970-01-01T00:00:00.000Z"
  const configs = generateStrategyCatalog(settings.connectionId,catalog,createdAt)
  const steps = strategyGeometry(catalog) === "steps"
  // Profile geometry stays isolated. Apply the saved Auto PF controls before
  // hashing so an old policy cannot supply evidence to its replacement.
  const autoSettings = Object.fromEntries(Object.keys(AUTO_PF_DEFAULTS)
    .filter(key => catalog[key] !== undefined).map(key => [key, catalog[key]]))
  // Every profile uses the configured history fallback and its own TP floor.
  // Importing the historic DCA preset must not flatten the first four steps.
  autoSettings.autoPfFallback ??= AUTO_PF_DEFAULTS.autoPfFallback
  for (const profile of EXEC_PROFILES) if (execProfileEnabled(settings,profile)) {
    for (const variant of steps ? profile.stepCatalogs : profile.catalogs) {
      const geometries = generateStrategyCatalog(settings.connectionId,{
        ...(steps ? STEP_PROFILE_PRESET : preset),...variant,...autoSettings,
        ...(steps ? {stepUnitPct:catalog.stepUnitPct,stepAddsCosts:catalog.stepAddsCosts} : {}),
        cashPfGates:catalog.cashPfGates, adaptiveSetTiming:catalog.adaptiveSetTiming,
        strategyMaxSlTpRatio:catalog.strategyMaxSlTpRatio,
        makerFeePct:catalog.makerFeePct,takerFeePct:catalog.takerFeePct,slippagePctOfFees:catalog.slippagePctOfFees,
      },createdAt)
      for (const geometry of geometries) configs.push({...geometry,id:`${geometry.id}.${profile.id}`,execProfile:profile.id})
    }
  }
  // The range floor is already applied in stageMinimum. It must never
  // reduce a stricter Auto PF fallback.
  return configs
}
