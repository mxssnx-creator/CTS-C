import { ENSEMBLE_IDS } from "../shared/cts-indications/ensemble-sources"
import { STEP_DOMAIN } from "./step-geometry"
import type { StrategyRange } from "./types"

/** Optional exact allow-list for the Ensemble/Reverse/BTC sources. Empty means
 * no restriction. Other indication families are unaffected. Research profiles
 * must not enable an untested sibling of a qualified source/TP/SL/frame. */
export type EnsembleSelection = {source:string;range:StrategyRange;tp:number;sl:number;frame:number}
export function checkEnsembleSelections(raw:unknown):EnsembleSelection[]{
  if(raw==null)return []
  if(!Array.isArray(raw))throw Error("Invalid exact ensemble selections")
  const keys=new Set<string>()
  return raw.map(r=>{
    if(!r||typeof r!=="object"||Object.keys(r).some(k=>!["source","range","tp","sl","frame"].includes(k))||
       !ENSEMBLE_IDS.has(r.source)||!Object.hasOwn(STEP_DOMAIN,r.range)||
       !STEP_DOMAIN[r.range as StrategyRange].tp.includes(r.tp)||!STEP_DOMAIN[r.range as StrategyRange].sl.includes(r.sl)||
       ![1,5,15].includes(r.frame))throw Error("Invalid exact ensemble selection")
    const row={source:r.source,range:r.range,tp:r.tp,sl:r.sl,frame:r.frame} as EnsembleSelection
    const key=ensembleSelectionKey(row)
    if(keys.has(key))throw Error("Duplicate exact ensemble selection")
    keys.add(key);return row
  })
}
export const ensembleSelectionKey=(r:EnsembleSelection)=>JSON.stringify([r.source,r.range,r.tp,r.sl,r.frame])
export function ensembleSelectionIndex(raw:unknown){
  const rows=checkEnsembleSelections(raw),keys=new Set(rows.map(ensembleSelectionKey))
  return {rows,restricted:(source:string|undefined)=>Boolean(keys.size&&source&&ENSEMBLE_IDS.has(source)),
    allows:(source:string,range:StrategyRange,tp:number,sl:number,frame:number,mode:string)=>mode==="fixed"&&keys.has(ensembleSelectionKey({source,range,tp,sl,frame}))}
}
