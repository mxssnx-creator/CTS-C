import { DEFAULT_EXEC_END_WINDOW } from "./last-n-grid"
import type { EngineSettings, StrategyConfig } from "./types"

/** Additional per-TP evidence floors never lower the configured PF minimum.
 * Live may use a separately selected evidence minimum; the exact Long is still mandatory. */
/** Live=0 disables only the per-TP Live continuation gate; Exec remains independently checked. */
export type TpEndWindows = Record<string, {exec:number|number[];live:number;short?:number;endMinPF?:number;liveMinPF?:number;liveMinSamples?:number}>

export const DEFAULT_EXEC_END_COUNTS = [5,10,15,20,25] as const
export const EXEC_END_COUNT_OPTIONS = DEFAULT_EXEC_END_COUNTS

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
    const exec=Array.isArray(pair?.exec)
      ? checkExecEndCounts(pair.exec,maxSamples)
      : Number.isSafeInteger(pair?.exec)&&Number(pair.exec)>=1&&Number(pair.exec)<=Math.min(maxSamples,250)
        ? Number(pair.exec) : undefined
    if(!/^[1-9]\d*$/.test(step)||!Number.isSafeInteger(Number(step))||
       !pair||typeof pair!=="object"||Array.isArray(pair)||Object.keys(pair).some(k=>!["exec","live","short","endMinPF","liveMinPF","liveMinSamples"].includes(k))||
       ("short" in pair && !(typeof pair.short==="number"&&Number.isInteger(pair.short)&&Math.abs(pair.short)<=8))||
       (["endMinPF","liveMinPF"] as const).some(k=>k in pair && !(typeof pair[k]==="number"&&Number.isFinite(pair[k])&&pair[k]>=1&&pair[k]<=999))||
       ("liveMinSamples" in pair && !(Number.isSafeInteger(pair.liveMinSamples)&&pair.liveMinSamples>=5&&pair.liveMinSamples<=Math.min(maxSamples,250)))||
       exec===undefined||
       !(Number.isSafeInteger(pair.live)&&pair.live>=0&&pair.live<=Math.min(maxSamples,250)))
      throw Error("Each TP step needs a positive Exec count and a Live count 0–250 within retained history, optional PF floors 1–999 and Live minimum 5–250")
    result[step]={exec,live:pair.live,...(pair.short===undefined?{}:{short:pair.short}),
      ...(pair.endMinPF===undefined?{}:{endMinPF:pair.endMinPF}),...(pair.liveMinPF===undefined?{}:{liveMinPF:pair.liveMinPF}),
      ...(pair.liveMinSamples===undefined?{}:{liveMinSamples:pair.liveMinSamples})}
  }
  return result
}

export function tpEndFloor(settings:Pick<EngineSettings,"tpEndWindows">,config:Pick<StrategyConfig,"tpStep">,stage:"exec"|"live"):number {
  return (config.tpStep?settings.tpEndWindows?.[config.tpStep]?.[stage==="exec"?"endMinPF":"liveMinPF"]:undefined)??1
}

export function endEvidenceMinimum(settings:Pick<EngineSettings,"stageMinSamples"|"tpEndWindows">,config:Pick<StrategyConfig,"tpStep">,stage:"exec"|"live"):number {
  return (stage==="live"&&config.tpStep?settings.tpEndWindows?.[config.tpStep]?.liveMinSamples:undefined)??Math.max(1,settings.stageMinSamples??12)
}

/** Zero is the global off switch. TP overrides retain their existing single-count semantics. */
export function endCounts(settings:Pick<EngineSettings,"execEndWindow"|"execEndCounts"|"tpEndWindows">,config:Pick<StrategyConfig,"tpStep">,stage:"exec"|"live"):number[] {
  const enabled=settings.execEndWindow??DEFAULT_EXEC_END_WINDOW
  if(!enabled)return []
  const override=config.tpStep?settings.tpEndWindows?.[config.tpStep]?.[stage]:undefined
  if(stage==="live"&&override===0)return []
  return override===undefined
    ? checkExecEndCounts(settings.execEndCounts??DEFAULT_EXEC_END_COUNTS,250)
    : Array.isArray(override)?[...override]:[override]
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
