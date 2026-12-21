import { DEFAULT_EXEC_END_WINDOW } from "./last-n-grid"
import type { EngineSettings, StrategyConfig } from "./types"

export type TpEndWindows = Record<string, {exec:number;live:number;short?:number}>

export const DEFAULT_EXEC_END_COUNTS = [5,10,20] as const
export const EXEC_END_COUNT_OPTIONS = [5,10,20] as const

export function checkExecEndCounts(value:unknown,maxSamples=250):number[] {
  if(!Array.isArray(value)||!value.length||new Set(value).size!==value.length||
      value.some(n=>!Number.isSafeInteger(n)||Number(n)<1||Number(n)>Math.min(maxSamples,250)))
    throw Error("Exec End counts must be distinct positive retained Long windows")
  return [...value].sort((a,b)=>a-b) as number[]
}

export function checkTpEndWindows(value:unknown, maxSamples=250):TpEndWindows {
  if (!value || typeof value!=="object" || Array.isArray(value) ||
      ![Object.prototype,null].includes(Object.getPrototypeOf(value))) throw Error("Expected a TP window map")
  const result:TpEndWindows={}
  for(const [step,pair] of Object.entries(value)){
    if(!/^[1-9]\d*$/.test(step)||!Number.isSafeInteger(Number(step))||
       !pair||typeof pair!=="object"||Array.isArray(pair)||!["exec,live","exec,live,short"].includes(Object.keys(pair).sort().join())||
       ("short" in pair && !(typeof pair.short==="number"&&Number.isInteger(pair.short)&&Math.abs(pair.short)<=8))||
       ![pair.exec,pair.live].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=Math.min(maxSamples,250)))
      throw Error("Each TP step needs positive Exec and Live counts within retained history")
    result[step]={exec:pair.exec,live:pair.live,...(pair.short===undefined?{}:{short:pair.short})}
  }
  return result
}

/** Zero is the global off switch. TP overrides retain their existing single-count semantics. */
export function endCounts(settings:Pick<EngineSettings,"execEndWindow"|"execEndCounts"|"tpEndWindows">,config:Pick<StrategyConfig,"tpStep">,stage:"exec"|"live"):number[] {
  const enabled=settings.execEndWindow??DEFAULT_EXEC_END_WINDOW
  if(!enabled)return []
  const override=config.tpStep?settings.tpEndWindows?.[config.tpStep]?.[stage]:undefined
  return override===undefined
    ? checkExecEndCounts(settings.execEndCounts??DEFAULT_EXEC_END_COUNTS,250)
    : [override]
}

/** An explicit zero disables Short on just this TP. Live always uses Long only. */
export function endShort(settings:Pick<EngineSettings,"execEndShort"|"execEndWindow"|"tpEndWindows">,config:Pick<StrategyConfig,"tpStep">):number {
  if(settings.execEndWindow===0)return 0
  return (config.tpStep ? settings.tpEndWindows?.[config.tpStep]?.short : undefined) ?? settings.execEndShort ?? 0
}

export function endSamples(settings:Pick<EngineSettings,"execEndShort"|"execEndWindow"|"execEndCounts"|"tpEndWindows">,config:Pick<StrategyConfig,"tpStep">,stage:"exec"|"live"):number {
  const longest=Math.max(0,...endCounts(settings,config,stage))
  return longest && stage==="exec" ? longest+Math.abs(endShort(settings,config)) : longest
}
