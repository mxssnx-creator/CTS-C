import { STEP_DOMAIN, STEP_RANGES } from "./step-geometry"

export const timingKeys = STEP_RANGES.flatMap(range=>STEP_DOMAIN[range].tp.map(step=>`${range}:${step}`))
const allowed = new Set(timingKeys)
export type TimingRule = Partial<Record<"max"|"winPause"|"lossPause",number|"auto">>
export type TpTiming = Record<string,TimingRule>

export function checkTpTiming(raw:unknown):TpTiming {
  const plain=(x:unknown):x is Record<string,unknown>=>!!x && typeof x==="object" && !Array.isArray(x) &&
    [Object.prototype,null].includes(Object.getPrototypeOf(x))
  if(!plain(raw))throw Error("Expected a TP timing map")
  const result:TpTiming={}
  for(const [key,row] of Object.entries(raw)){
    if(!allowed.has(key)||!plain(row)||!Object.keys(row).length)throw Error("Invalid timing geometry "+key)
    const rule:TimingRule={}
    for(const field of Object.keys(row).sort()){
      if(field!=="max"&&field!=="winPause"&&field!=="lossPause")throw Error("Invalid timing field "+field)
      const value=row[field]
      if(value!=="auto" && (typeof value!=="number"||!Number.isSafeInteger(value)||value<(field==="max"?1:0)||value>10080))
        throw Error("Use auto or whole minutes up to one week for "+key+" "+field)
      rule[field]=value
    }
    result[key]=rule
  }
  return result
}
