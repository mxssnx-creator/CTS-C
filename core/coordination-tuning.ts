import { STEP_DOMAIN } from "./step-geometry"
import { checkRelateStarts, DEFAULT_RELATE, validateRelateAuto } from "./relate"
import { validateStepAuto } from "./step-evidence"
import type { StageCoordinations } from "./stage-branches"
import type { EngineSettings, StrategyConfig, StrategyRange } from "./types"
type Policies = EngineSettings["coordinations"]
type Override<K extends keyof Policies> = Partial<Omit<NonNullable<Policies[K]>,"enabled">>
export type CoordinationTuning = {range:StrategyRange;tpStep:number;stages?:StageCoordinations;axis?:Override<"axis">;block?:Override<"block">;dca?:Override<"dca">;relate?:Override<"relate">}
/** Independent geometry policies. Disabled global coordinations cannot be enabled by an override. */
const fallback:Policies={axis:{enabled:true,previous:8,last:3,outcome:"any",reference:"same-stage"},block:{enabled:true,steps:3,ratio:.2,mode:"shared"},dca:{enabled:true,steps:2,distancePct:1,multiplier:2},relate:DEFAULT_RELATE}
const finite=(value:number,name:string,min:number,max:number,integer=false)=>{
  if(!Number.isFinite(value)||value<min||value>max||integer&&!Number.isInteger(value))throw new Error("Invalid "+name)
}
const fields={axis:["previous","last","outcome","reference"],block:["steps","ratio","mode","behavior","size","pauseRounds","maxMultiplier","triggerTpRatio","pyramidBudgetCap","addBasis","auto"],dca:["steps","distancePct","multiplier","distanceSlRatio","budgetMode","addBasis","auto"],relate:["steps","ratio","stepMode","startAfterLosses","evidenceMode","lastN","minTrades","minPF","maxMultiplier","maxSlRatio","auto"]} as const
const keys=Object.keys(fields) as (keyof Policies)[]
const plain=(x:unknown):x is Record<string,unknown>=>Boolean(x&&typeof x==="object"&&!Array.isArray(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x)))
export const tuningKey=(config:Pick<StrategyConfig,"range"|"tpStep">)=>config.range+":"+config.tpStep
export function mergeCoordinationTuning(base:Policies,row:CoordinationTuning):Policies{
  return {axis:{...base.axis,...row.axis},block:{...base.block,...row.block},dca:{...base.dca,...row.dca},relate:{...DEFAULT_RELATE,...base.relate,...row.relate}}
}
export function checkCoordinationTuning(raw:unknown):CoordinationTuning[]{
  if(raw===undefined)return []
  if(!Array.isArray(raw)||raw.length>100)throw new Error("Invalid coordination tuning list")
  const seen=new Set<string>()
  return raw.map(item=>{
    if(!plain(item)||Object.keys(item).some(k=>!["range","tpStep","stages",...keys].includes(k))||
       typeof item.range!=="string"||!Object.hasOwn(STEP_DOMAIN,item.range)||typeof item.tpStep!=="number"||
       !STEP_DOMAIN[item.range as StrategyRange].tp.includes(item.tpStep))throw new Error("Invalid coordination tuning geometry")
    const row=item as unknown as CoordinationTuning,key=tuningKey(row)
    if(seen.has(key))throw new Error("Duplicate coordination tuning geometry "+key)
    seen.add(key)
    for(const coord of keys){
      if(row[coord]===undefined)continue
      const value=item[coord]
      if(!plain(value)||!Object.keys(value).length||Object.keys(value).some(k=>!(fields[coord] as readonly string[]).includes(k)||value[k]===undefined))throw new Error("Invalid "+coord+" tuning")
      if(value.auto!==undefined&&(!plain(value.auto)||Object.keys(value.auto).some(k=>!["enabled","lastN","minSamples","minPF",...(coord==="relate"?["confidence","inherit"]:[])].includes(k))))throw new Error("Invalid step Auto tuning")
    }
    if(row.stages!==undefined){
      if(!plain(row.stages)||!Object.keys(row.stages).length||Object.entries(row.stages).some(([stage,list])=>
        !["base","main","real","exec"].includes(stage)||!Array.isArray(list)||!list.length||new Set(list).size!==list.length||
        list.some(c=>!["normal",...keys].includes(c))))throw new Error("Invalid coordination tuning stages")
    }
    if(!row.stages&&!keys.some(k=>row[k]!==undefined))throw new Error("Empty coordination tuning")
    // Engine validation also checks the effective merged settings and retention ceiling.
    validateCoordinationPolicies(mergeCoordinationTuning(fallback,row),250)
    // Stable property order for optional economics used in Set identities.
    const normalized:CoordinationTuning={range:row.range,tpStep:row.tpStep}
    if(row.stages)normalized.stages=structuredClone(row.stages)
    for(const c of keys){
      if(!row[c])continue
      const rawValue=item[c] as Record<string,unknown>
      const ordered=Object.fromEntries(fields[c].filter(k=>Object.hasOwn(rawValue,k)).map(k=>[k,rawValue[k]]))
      if(ordered.auto!==undefined){
        const auto=ordered.auto as Record<string,unknown>
        ordered.auto=Object.fromEntries(["enabled","lastN","minSamples","minPF","confidence","inherit"].filter(k=>Object.hasOwn(auto,k)).map(k=>[k,auto[k]]))
      }
      Object.assign(normalized,{[c]:structuredClone(ordered)})
    }
    return normalized
  })
}
export function validateCoordinationPolicies(policies:Policies,maxSamples:number):void{
  const { axis, block, dca } = policies
  finite(axis.previous, "axis previous", 1, maxSamples, true); finite(axis.last, "axis last", 1, maxSamples, true)
  if (axis.enabled && axis.previous + axis.last > maxSamples) throw new Error("Axis windows exceed retained samples")
  if (!["positive", "negative", "any"].includes(axis.outcome)) throw new Error("Invalid axis outcome")
  if(axis.reference!==undefined&&!['base','same-stage','parent'].includes(axis.reference))throw new Error('Invalid Axis reference stage')
  if(block.behavior!==undefined&&!['pyramid','rounds'].includes(block.behavior))throw new Error('Invalid Block behavior')
  finite(block.size??3,'block size',1,100,true);finite(block.pauseRounds??1,'block pause rounds',0,100,true);finite(block.maxMultiplier??3,'block multiplier cap',1,10)
  finite(block.steps, "block steps", 1, 20, true); finite(block.ratio, "block ratio", .01, 10)
  if (!["shared", "additive"].includes(block.mode)) throw new Error("Invalid block mode")
  if(block.addBasis!==undefined&&!["notional","quantity"].includes(block.addBasis))throw new Error("Invalid Block add basis")
  if(block.triggerTpRatio!==undefined)finite(block.triggerTpRatio,"Block TP trigger ratio",.05,.95)
  if(block.pyramidBudgetCap!==undefined)finite(block.pyramidBudgetCap,"Block pyramid budget cap",1,10)
  if (block.auto !== undefined) block.auto = validateStepAuto(block.auto, "Block")
  finite(dca.steps, "DCA steps", 1, 20, true); finite(dca.distancePct, "DCA distance", .001, 100); finite(dca.multiplier, "DCA multiplier", .01, 10)
  if(dca.addBasis!==undefined&&!["notional","quantity"].includes(dca.addBasis))throw new Error("Invalid DCA add basis")
  if(dca.distanceSlRatio!==undefined)finite(dca.distanceSlRatio,"DCA stop distance ratio",.05,.95)
  if(dca.budgetMode!==undefined&&!["shared","additive"].includes(dca.budgetMode))throw new Error("Invalid DCA budget mode")
  if (dca.auto !== undefined) dca.auto = validateStepAuto(dca.auto, "DCA")
  const relate = policies.relate!
  finite(relate.steps, "Relate steps", 2, 15, true)
  finite(relate.ratio, "Relate ratio", .2, 6)
  if (Math.abs(relate.ratio * 5 - Math.round(relate.ratio * 5)) > 1e-9) throw new Error("Relate ratio must use 0.2 increments")
  finite(relate.lastN, "Relate recent samples", 60, 250, true)
  finite(relate.minTrades, "Relate minimum samples", 60, relate.lastN, true)
  finite(relate.minPF, "Relate minimum PF", 1.01, 100)
  finite(relate.maxMultiplier, "Relate maximum multiplier", 1, 8)
  finite(relate.maxSlRatio, "Relate maximum SL-to-TP ratio", .01, .5)
  if (relate.enabled && relate.lastN > maxSamples) throw new Error("Relate window exceeds retained samples")
  if (relate.stepMode !== undefined && relate.stepMode !== "loss" && relate.stepMode !== "wins") throw new Error("Invalid Relate step mode")
  if(relate.startAfterLosses!==undefined)relate.startAfterLosses=checkRelateStarts(relate.startAfterLosses)
  if(relate.evidenceMode!==undefined&&!["overall","level"].includes(relate.evidenceMode))throw new Error("Invalid Relate evidence mode")
  if (relate.auto !== undefined) relate.auto = validateRelateAuto(relate.auto)
  if (relate.auto?.enabled && relate.auto.lastN > maxSamples) throw new Error("Relate Auto window exceeds retained samples")
  for (const enabled of [axis.enabled, block.enabled, dca.enabled, relate.enabled]) if (typeof enabled !== "boolean") throw new Error("Coordination enabled must be boolean")
}
