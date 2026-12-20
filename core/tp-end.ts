import { DEFAULT_EXEC_END_WINDOW } from "./last-n-grid"
import type { EngineSettings, StrategyConfig } from "./types"

export type TpEndWindows = Record<string, {exec:number;live:number}>

export function checkTpEndWindows(value:unknown, maxSamples=250):TpEndWindows {
  if (!value || typeof value!=="object" || Array.isArray(value) ||
      ![Object.prototype,null].includes(Object.getPrototypeOf(value))) throw Error("Expected a TP window map")
  const result:TpEndWindows={}
  for(const [step,pair] of Object.entries(value)){
    if(!/^[1-9]\d*$/.test(step)||!Number.isSafeInteger(Number(step))||
       !pair||typeof pair!=="object"||Array.isArray(pair)||Object.keys(pair).sort().join()!=="exec,live"||
       ![pair.exec,pair.live].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=Math.min(maxSamples,250)))
      throw Error("Each TP step needs positive Exec and Live counts within retained history")
    result[step]={exec:pair.exec,live:pair.live}
  }
  return result
}

/** Zero is the global off switch. Unlisted steps inherit the scalar setting. */
export function endSamples(settings:Pick<EngineSettings,"execEndWindow"|"tpEndWindows">,config:Pick<StrategyConfig,"tpStep">,stage:"exec"|"live"):number {
  const count=settings.execEndWindow??DEFAULT_EXEC_END_WINDOW
  return count && config.tpStep ? settings.tpEndWindows?.[config.tpStep]?.[stage]??count : count
}
