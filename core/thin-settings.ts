import { EXEC_PROFILES } from "./exec-profile"
import { checkExecWindows, DEFAULT_EXEC_WINDOWS, signedWindow } from "./last-n-grid"

/** Explicit research choices. No existing saved coordination or window is migrated. */
export const THIN_COORDINATIONS = {
  dca: {variantDcaEnabled:true,dcaSteps:2,dcaDistancePct:.25,dcaMultiplier:.25,dcaAutoEnabled:false},
  block: {variantBlockEnabled:true,blockBehavior:"pyramid",blockMode:"shared",blockSteps:2,blockVolumeRatio:.10,blockAutoEnabled:false},
  relate: {relateEnabled:true,relateSteps:2,relateStepMode:"wins",relateRatio:.2,relateMaxMultiplier:1.4,
    relateAutoEnabled:true,relateAutoLastN:20,relateAutoMinSamples:12,relateAutoMinPF:1.15,
    relateAutoConfidence:1.0,relateAutoInherit:false},
} as const

export function thinWindows() {
  const stage=(...selected:ReturnType<typeof signedWindow>[])=>({selected})
  return checkExecWindows({
    base:DEFAULT_EXEC_WINDOWS.base,
    main:stage(signedWindow(40,-4,-3,3),signedWindow(10,8,-1),signedWindow(0,0,3)),
    real:stage(signedWindow(20,8,-3,1),signedWindow(0,-4,2,4),signedWindow(0,0,1)),
    exec:stage(signedWindow(0,-4,5),signedWindow(10,0,-1,5),signedWindow(0,12,2)),
  })
}

/** The bridge evaluates the newest close while the longer signed lanes warm independently. */
export function squeezeWindows() {
  const stage=(...selected:ReturnType<typeof signedWindow>[])=>({selected})
  return checkExecWindows({
    base:stage(signedWindow(10,0,0),signedWindow(10,4,1,4),signedWindow(30,4,1)),
    main:stage(signedWindow(0,0,1),signedWindow(0,0,3),signedWindow(10,8,-1)),
    real:stage(signedWindow(0,0,1),signedWindow(0,-4,2,4),signedWindow(10,0,2)),
    exec:stage(signedWindow(0,0,1),signedWindow(0,-4,5),signedWindow(0,12,2)),
  })
}
// Exploratory selection from a retrospective grid. Opt-in only, with independent end gates.
export function selectedSqueezeWindows() {
  const stage=(...selected:ReturnType<typeof signedWindow>[])=>({selected})
  return checkExecWindows({
    base:stage(signedWindow(10,0,0),signedWindow(10,4,1,4),signedWindow(30,4,1)),
    main:stage(signedWindow(0,0,1),signedWindow(10,0,0),signedWindow(0,-4,2,2),signedWindow(10,-4,-2,2)),
    real:stage(signedWindow(0,0,1),signedWindow(0,0,1,2),signedWindow(10,0,0),signedWindow(0,8,-1)),
    exec:stage(signedWindow(0,0,1),signedWindow(0,0,3),signedWindow(0,4,0),signedWindow(0,8,1)),
  })
}

export const SQUEEZE_RESEARCH = {
  strategyGeometry:"steps",stepAddsCosts:true,stepUnitPct:.1,autoPfEnabled:false,
  strategyIndicationTypes:["Active_Squeeze_Release"],strategySignalPeriods:[10],strategySignalTimeframes:[1],
  strategyEnabledRanges:["Minimal","Short"],strategyRangeTpSteps:{Minimal:[10],Short:[8]},
  strategyRangeSlSteps:{Minimal:[6],Short:[8]},strategyExitModes:["fixed"],holdTimeFactor:1,
  strategyExecWindows:squeezeWindows(),
}

/** Prepare an isolated comparison without overwriting user fees, sizes or stricter floors. */
export function squeezeDraft(current:Record<string,unknown>) {
  return {...current,...structuredClone(SQUEEZE_RESEARCH),...THIN_COORDINATIONS.dca,
    ...Object.fromEntries(EXEC_PROFILES.map(profile=>[profile.setting,false])),
    strategyExecWindows:selectedSqueezeWindows(),stageGateMode:"exec-branches",stageWindowScope:"context",holdByTp:{},
    execEndWindow:Math.max(20,Number(current.execEndWindow??20)),
    strategyStageCoordinations:{base:["dca"],main:["dca"],real:["dca"],exec:["dca"]}}
}
