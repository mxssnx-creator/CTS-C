import { AUTO_PF_DEFAULTS } from './auto-pf'
import { validateEngineSettings } from './engine'
import { EXEC_PROFILES } from './exec-profile'
import { checkRelateStarts, DEFAULT_RELATE, DEFAULT_RELATE_AUTO } from './relate'
import { completeBook, editSelection, SELECTION_KEYS } from './pair-book'
import { flatEngineSettings, validateConfiguration } from './settings-schema'
import { DEFAULT_STEP_AUTO } from './step-evidence'
import { STEP_EXIT_MODES } from './step-geometry'
import { DEFAULT_EXIT_MODES, type EngineSettings, type ExitMode } from './types'

/**
 * Applies saved flat settings (the keys of the settings form and of research presets) to an engine configuration and
 * returns the validated result. The live runtime and every offline harness use this one mapping, so a preset replays
 * exactly the way it runs.
 */
export function applyFlatSettings(current: EngineSettings, rawInput: Record<string, unknown>, control: { symbolCount: number; historyCandles: number; symbolSelection?: string; symbolMinQuoteVolume?: number }): { settings: EngineSettings; input: Record<string, unknown> } {
  // Saved presets may still contain these retired limits. Ignore them so old settings cannot restore caps.
  const withoutLegacyCaps = { ...rawInput }
  delete withoutLegacyCaps.maxOrderNotional
  delete withoutLegacyCaps.maxOpenNotional
  let input = completeBook(validateConfiguration(withoutLegacyCaps, { partial: true }))
    let flat=flatEngineSettings(current,control)
    if(input.strategyWinningPairs===undefined&&SELECTION_KEYS.some(key=>input[key]!==undefined)){
      // An input that chooses its own lists without naming pairs: a default book gives way to their grid, a saved one unless they only narrow it.
      const implied=current.catalog.strategyWinningPairs===undefined
      if(implied||!(editSelection(flat,{...flat,...input}).strategyWinningPairs as string[]).length)input={...input,strategyWinningPairs:[]}
      if(implied)flat=flatEngineSettings({...current,catalog:{...current.catalog,strategyWinningPairs:[]}},control)
    }
    if(input.strategyGeometry!==undefined&&input.strategyGeometry!==flat.strategyGeometry&&input.strategyExitModes===undefined){
      // A geometry change keeps the exit modes both geometries know and otherwise falls back to that geometry's defaults.
      const steps=input.strategyGeometry==='steps',kept=(flat.strategyExitModes as ExitMode[]).filter(mode=>steps===(STEP_EXIT_MODES as readonly string[]).includes(mode)||mode==='fixed')
      input={...input,strategyExitModes:kept.length?kept:steps?[...STEP_EXIT_MODES]:[...DEFAULT_EXIT_MODES]}
    }
    validateConfiguration({...flat,...input})
    const next=structuredClone(current)
    const catalogKeys=['strategySignalsSources','strategyLowRangeSources','signalsMaxWindowDrawdownPct','microMinSlDistancePct','microMinTrailDistancePct','microTrailRatio',...Object.keys(AUTO_PF_DEFAULTS),'microTradeStream','relationalVolumeRatios','strategyIndicationSources','strategyEnsembleSelections','strategyCoordinationTuning','strategyNormalEnabled','strategyTrailingEnabled','strategyProcessingByRange','strategyEnabledRanges','strategyTpSteps','strategySlRatios','strategyPriceDistancesEnabled','strategyStopDistancePcts','strategyTrailDistancePcts','strategyLastNGrid','strategyExecWindows','strategyStageCoordinations','strategyExitModes','strategyGeometry','stepUnitPct','tpStepMinPfMultiplier','tpStepPfMultipliers','autoPfByTp','holdByTp','strategyStageFeed','stageMinPfGrowthFactor','stepAddsCosts','strategyMaxSlTpRatio','strategyRangeTpSteps','strategyRangeSlSteps','strategyTrailBaseSteps','strategyTrailStartSteps','strategyTrailRatios','strategyTrailFit','strategyIndicationTypes','strategyWinningPairs','strategySignalPeriods','strategyCoreSignalPeriods','strategySignalTimeframes','strategyTpFactor','strategySlFactor','strategyTrailRatio','holdTimeFactor','adaptiveSetTiming','cashPfGates','makerFeePct','takerFeePct','slippagePctOfFees']
    const gateMap:Record<string,['stageLastN'|'stageMinPF','base'|'main'|'real']>={prevPosWindow:['stageLastN','base'],mainEvalPosCount:['stageLastN','main'],realEvalPosCount:['stageLastN','real'],baseProfitFactor:['stageMinPF','base'],mainProfitFactor:['stageMinPF','main'],realProfitFactor:['stageMinPF','real']}
    const autoFields = {
      blockAutoEnabled: ["block", "enabled"], blockAutoLastN: ["block", "lastN"],
      blockAutoMinSamples: ["block", "minSamples"], blockAutoMinPF: ["block", "minPF"],
      dcaAutoEnabled: ["dca", "enabled"], dcaAutoLastN: ["dca", "lastN"],
      dcaAutoMinSamples: ["dca", "minSamples"], dcaAutoMinPF: ["dca", "minPF"],
    } as const
    const relateFields = {
      relateEnabled: "enabled", relateSteps: "steps", relateRatio: "ratio", relateLastN: "lastN",
      relateMinTrades: "minTrades", relateMinPF: "minPF", relateMaxMultiplier: "maxMultiplier", relateMaxSlRatio: "maxSlRatio",
    } as const
    for(const [key,value] of Object.entries(input)) {
      if(key==='stageBlocks'){next.stageBlocks=structuredClone(value) as EngineSettings['stageBlocks'];continue}
      if(key==='stageGateMode'){next.stageGateMode=value as EngineSettings['stageGateMode'];continue}
      if(key==='execMinPF'){next.execMinPF=Number(value);continue}
      if(key==='tpEndWindows'){next.tpEndWindows=structuredClone(value) as EngineSettings['tpEndWindows'];continue}
      if(key==='execEndShort'){next.execEndShort=Number(value);continue}
      if(key==='execEndWindow'){next.execEndWindow=Number(value);continue}
      if(key==='execEndCounts'){next.execEndCounts=[...(value as number[])];continue}
      if(key==='execEndMinPF'){next.execEndMinPF=Number(value);continue}
      if(key==='stageEdgeEnabled'){next.stageEdgeEnabled=value as boolean;continue}
      if(key==='stageMinSamples'){next.stageMinSamples=Number(value);continue}
      if(key==='rangeMinPF'){const map=value as Record<string,number>;if(Object.keys(map).length)next.rangeMinPF={...map};else delete next.rangeMinPF;continue}
      if(key==='stageWindowScope'){next.stageWindowScope=value as EngineSettings['stageWindowScope'];continue}
      if(key==='microStageWindowScope'){next.microStageWindowScope=value as EngineSettings['microStageWindowScope'];continue}
      if(key==='liveEntryMode'){next.liveEntryMode=value as EngineSettings['liveEntryMode'];continue}
      if(key==='strategyExecSingleEntry'||EXEC_PROFILES.some(profile=>profile.setting===key)||catalogKeys.includes(key)){next.catalog[key]=value;continue}
      if(gateMap[key]){const[group,stage]=gateMap[key];next[group][stage]=Number(value);continue}
      if(key==='historyCandles'||key==='symbolSelection'||key==='symbolMinQuoteVolume')continue // runtime control values, applied by the runtime
      if(key==='symbolCount'){if(!Number.isInteger(value)||Number(value)<1||Number(value)>500)throw new Error('Symbol count must be1..500');continue}
      const ratios:Record<string,'normal'|'axis'|'block'|'dca'|'relate'>={normalVolumeRatio:'normal',axisVolumeRatio:'axis',blockVolumeFactor:'block',dcaVolumeRatio:'dca',relateVolumeRatio:'relate'}
      if(ratios[key]){next.volumeRatios! [ratios[key]]=Number(value);continue}
      if(key==='volumeFactor'||key==='baseNotional'){next[key]=Number(value);continue}
      if(key==='variantBlockEnabled'){if(typeof value!=='boolean')throw new Error('Boolean required');next.coordinations.block.enabled=value;continue}
      if(key==='variantDcaEnabled'){if(typeof value!=='boolean')throw new Error('Boolean required');next.coordinations.dca.enabled=value;continue}
      if(key==='axisPrevEnabled'){if(typeof value!=='boolean')throw new Error('Boolean required');next.coordinations.axis.enabled=value;continue}
      if(key==='blockVolumeRatio'){next.coordinations.block.ratio=Number(value);continue}
      if(key==='axisPrevious'){next.coordinations.axis.previous=Number(value);continue}
      if(key==='axisLast'){next.coordinations.axis.last=Number(value);continue}
      if(key==='axisOutcome'){next.coordinations.axis.outcome=value as EngineSettings['coordinations']['axis']['outcome'];continue}
      if(key==='axisReferenceStage'){next.coordinations.axis.reference=value as 'base'|'same-stage'|'parent';continue}
      if(key==='blockBehavior'){next.coordinations.block.behavior=value as 'pyramid'|'rounds';continue}
      if(key==='blockSize'){next.coordinations.block.size=Number(value);continue}
      if(key==='blockPauseRounds'){next.coordinations.block.pauseRounds=Number(value);continue}
      if(key==='blockMaxMultiplier'){next.coordinations.block.maxMultiplier=Number(value);continue}
      if(key==='blockSteps'){next.coordinations.block.steps=Number(value);continue}
      if(key==='blockMode'){next.coordinations.block.mode=value as EngineSettings['coordinations']['block']['mode'];continue}
      if(key==='dcaSteps'){next.coordinations.dca.steps=Number(value);continue}
      if(key==='dcaDistancePct'){next.coordinations.dca.distancePct=Number(value);continue}
      if(key==='dcaMultiplier'){next.coordinations.dca.multiplier=Number(value);continue}
      if (Object.hasOwn(autoFields, key)) {
        const [coordination, field] = autoFields[key as keyof typeof autoFields]
        const policy = next.coordinations[coordination].auto ??= { ...DEFAULT_STEP_AUTO }
        if (field === "enabled") policy.enabled = value === true
        else policy[field] = Number(value)
        continue
      }
      if (key === "relateStepMode") {
        if (value !== "loss" && value !== "wins") throw new Error("Relate step mode must be loss or wins")
        const policy = next.coordinations.relate ??= { ...DEFAULT_RELATE }
        policy.stepMode = value
        continue
      }
      if (key === "relateStartAfterLosses") {
        const policy = next.coordinations.relate ??= { ...DEFAULT_RELATE }
        policy.startAfterLosses = checkRelateStarts(value)
        continue
      }
      if (key.startsWith("relateAuto")) {
        const policy = next.coordinations.relate ??= { ...DEFAULT_RELATE }
        const auto = policy.auto ??= { ...DEFAULT_RELATE_AUTO }
        if (key === "relateAutoEnabled" || key === "relateAutoInherit") {
          if (typeof value !== "boolean") throw new Error("Boolean required")
          auto[key === "relateAutoEnabled" ? "enabled" : "inherit"] = value
        } else {
          const field = ({ relateAutoLastN: "lastN", relateAutoMinSamples: "minSamples", relateAutoMinPF: "minPF", relateAutoConfidence: "confidence" } as const)[key as "relateAutoLastN"]
          if (!field) throw new Error(`Unknown setting ${key}`)
          auto[field] = Number(value)
        }
        continue
      }
      if (Object.hasOwn(relateFields, key)) {
        const field = relateFields[key as keyof typeof relateFields]
        const policy = next.coordinations.relate ??= { ...DEFAULT_RELATE }
        if (field === "enabled") policy.enabled = value === true
        else policy[field] = Number(value)
        continue
      }
      throw new Error(`Unknown setting ${key}`)
    }
    if (input.autoPfEnabled === true && current.catalog.autoPfEnabled !== true && next.catalog.autoPfMode === undefined) next.catalog.autoPfMode = AUTO_PF_DEFAULTS.autoPfMode
    validateEngineSettings(next)
  return { settings: next, input }
}
