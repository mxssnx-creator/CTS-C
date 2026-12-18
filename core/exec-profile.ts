import preset from "../research-data/exec-dca-trend-preset.json"
import type { Coordination, EngineSettings } from "./types"
import { checkExecWindows } from "./last-n-grid"

export const DEFAULT_EXEC_SINGLE_ENTRY = false

const signed = {short:[4],last:[1],shortOutcomes:["positive","negative"],lastOutcomes:["positive","negative"]}
const recoveryWindows = checkExecWindows({base:{...signed,long:[10,20]},main:{...signed,long:["none"]},
  real:{...signed,long:["none"]},exec:{...signed,long:["none"]}})
const referenceWindows = checkExecWindows(preset.strategyExecWindows)

/**
 * Each reference profile keeps its research geometry in `catalogs` (legacy cost multiples: TP = n x round-trip cost, SL = ratio x TP)
 * and carries the same distances as static steps in `stepCatalogs` (1 step = 0.1 % of the price, the round-trip cost added on top).
 * The conversion is TP step = n and SL step = (ratio x n x 0.11 - 0.11) / 0.1 rounded to the range's grid, so TP and SL stay within
 * about 0.07 percentage points of the research values at the reference cost of 0.11 % (the wider Normal grid moves in 0.2 % steps). A runtime on the step geometry uses
 * `stepCatalogs`; a saved cost-ratio runtime keeps `catalogs`.
 */
export const EXEC_PROFILES = [
  {id:"trend-dca-v1", setting:"strategyTrendDcaEnabled", label:"Trend + DCA", enabledByDefault:true, windows:referenceWindows, catalogs:[{}], stepCatalogs:[{}]},
  {id:"sar-dca-v1", setting:"strategySarDcaEnabled", label:"Parabolic SAR + DCA", enabledByDefault:true, windows:referenceWindows, catalogs:[{
    strategyIndicationTypes:["Tactic"], strategyIndicationSources:["parabolic-sar-0.01-0.15","sar-fast"],
  }], stepCatalogs:[{
    strategyIndicationTypes:["Tactic"], strategyIndicationSources:["parabolic-sar-0.01-0.15","sar-fast"],
  }]},
  {id:"rsi-continuation-dca-v1", setting:"strategyRsiContinuationDcaEnabled", label:"RSI Momentum + DCA", enabledByDefault:true, windows:referenceWindows, catalogs:[{
    strategyIndicationTypes:["Tactic"], strategyIndicationSources:["rsi-mom-8-35-follow"],
    strategyEnabledRanges:["Normal"], strategyTpSteps:[18],
  },{
    strategyIndicationTypes:["Tactic"], strategyIndicationSources:["rsi-mom-5-35"],
    strategyEnabledRanges:["Minimal"], strategyTpSteps:[8],
  }], stepCatalogs:[{
    strategyIndicationTypes:["Tactic"], strategyIndicationSources:["rsi-mom-8-35-follow"],
    strategyEnabledRanges:["Normal"], strategyRangeTpSteps:{Normal:[18]}, strategyRangeSlSteps:{Normal:[22]},
  },{
    strategyIndicationTypes:["Tactic"], strategyIndicationSources:["rsi-mom-5-35"],
    strategyEnabledRanges:["Minimal"], strategyRangeTpSteps:{Minimal:[8]}, strategyRangeSlSteps:{Minimal:[9]},
  }]},
  {id:"breakout-continuation-dca-v1", setting:"strategyBreakoutContinuationDcaEnabled", label:"Breakout Continuation + DCA", enabledByDefault:true, windows:referenceWindows, catalogs:[{
    strategyIndicationTypes:["Break_Continuation"], strategySignalPeriods:[20], strategySlRatios:[.8],
  }], stepCatalogs:[{
    strategyIndicationTypes:["Break_Continuation"], strategySignalPeriods:[20], strategyRangeSlSteps:{Short:[9]},
  }]},
  {id:"trend-recovery-dca-v1", setting:"strategyTrendRecoveryDcaEnabled", label:"Trend Efficiency + DCA", enabledByDefault:true, windows:recoveryWindows, catalogs:[{
    strategyIndicationTypes:["Trend_Efficiency"], strategyEnabledRanges:["Minimal"], strategyTpSteps:[8], strategySlRatios:[.8],
  }], stepCatalogs:[{
    strategyIndicationTypes:["Trend_Efficiency"], strategyEnabledRanges:["Minimal"], strategyRangeTpSteps:{Minimal:[8]}, strategyRangeSlSteps:{Minimal:[6]},
  }]},
  {id:"breakout-recovery-dca-v1", setting:"strategyBreakoutRecoveryDcaEnabled", label:"Breakout Retest + DCA", enabledByDefault:true, windows:recoveryWindows, catalogs:[{
    strategyIndicationTypes:["Break_Retest"], strategySlRatios:[.8],
  }], stepCatalogs:[{
    strategyIndicationTypes:["Break_Retest"], strategyRangeSlSteps:{Short:[9]},
  }]},
  {id:"sar-af04-dca-v1", setting:"strategySar04DcaEnabled", label:"Parabolic SAR 0.04/0.10 + DCA", enabledByDefault:true, windows:referenceWindows, catalogs:[{
    strategyIndicationTypes:["Tactic"], strategyIndicationSources:["parabolic-sar-0.04-0.1"], strategySlRatios:[.8],
  }], stepCatalogs:[{
    strategyIndicationTypes:["Tactic"], strategyIndicationSources:["parabolic-sar-0.04-0.1"], strategyRangeSlSteps:{Short:[9]},
  }]},
  {id:"inverse-recovery-dca-v1", setting:"strategyInverseRecoveryDcaEnabled", label:"Inverse RSI turn and SAR + DCA", enabledByDefault:false, windows:recoveryWindows, catalogs:[{
    strategyIndicationTypes:["Inverse"], strategyIndicationSources:["inverse-rsi2-turn-10","inverse-follow-sar-std"],
    strategyEnabledRanges:["Minimal","Low-Range"], strategyTpSteps:[7], strategySlRatios:[1.2],
  }], stepCatalogs:[{
    strategyIndicationTypes:["Inverse"], strategyIndicationSources:["inverse-rsi2-turn-10","inverse-follow-sar-std"],
    strategyEnabledRanges:["Minimal","Low-Range"], strategyRangeTpSteps:{Minimal:[7],"Low-Range":[6]}, strategyRangeSlSteps:{Minimal:[8],"Low-Range":[8]},
  }]},
  {id:"activity-momentum-dca-v1", setting:"strategyActivityMomentumDcaEnabled", label:"Activity ATR Momentum + DCA", enabledByDefault:false, windows:recoveryWindows, catalogs:[{
    strategyIndicationTypes:["Tactic"], strategyIndicationSources:["act-hf-8"],
    strategyEnabledRanges:["Minimal"], strategyTpSteps:[8], strategySlRatios:[.8],
  }], stepCatalogs:[{
    strategyIndicationTypes:["Tactic"], strategyIndicationSources:["act-hf-8"],
    strategyEnabledRanges:["Minimal"], strategyRangeTpSteps:{Minimal:[8]}, strategyRangeSlSteps:{Minimal:[6]},
  }]},
] as const
/** The preset a step-geometry profile starts from: the reference preset on static steps (Short TP 12 / SL 15, fixed exit), without the cost-ratio distances. */
const {strategyTpSteps: _tp, strategySlRatios: _sl, strategyPriceDistancesEnabled: _pd, strategyTpFactor: _tf, strategySlFactor: _sf, ...stepBase} = preset
export const STEP_PROFILE_PRESET = {
  ...stepBase, strategyGeometry:"steps", strategyRangeTpSteps:{Short:[12]}, strategyRangeSlSteps:{Short:[15]}, strategyExitModes:["fixed"],
} as Record<string, unknown>
export type ExecProfile = typeof EXEC_PROFILES[number]
export const PROFILE_BASE_COORDINATIONS: readonly Coordination[] = ["normal", "dca"]
export const PROFILE_CHILD_COORDINATIONS: readonly Coordination[] = ["dca"]
export const PROFILE_DCA_SIZING: EngineSettings["coordinations"]["dca"] = Object.freeze({
  enabled:true, steps:preset.dcaSteps, distancePct:preset.dcaDistancePct, multiplier:preset.dcaMultiplier,
})

export function execProfileEnabled(settings: EngineSettings, profile: ExecProfile): boolean {
  return settings.stageGateMode === "exec-branches" && settings.catalog[profile.setting] === true && settings.coordinations.dca.enabled
}

/** Adopt the product default for old checkpoints without overriding a saved preference. */
export function withDefaultExecProfile(settings: EngineSettings): EngineSettings {
  const defaults = EXEC_PROFILES.filter(profile=>settings.catalog[profile.setting]===undefined)
  if (!defaults.length) return settings
  return {...settings,catalog:{...settings.catalog,...Object.fromEntries(defaults.map(profile=>[profile.setting,profile.enabledByDefault]))}}
}
