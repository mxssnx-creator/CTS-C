// Run independent paper books with bounded concurrency. Each process owns its
// full chronological lane state. No exchange client or production settings.
import {compareFunded} from "./select-funded.mjs"
import {spawn} from "node:child_process"
import {mkdir,readFile,writeFile} from "node:fs/promises"
import {join,resolve} from "node:path"
import {fileURLToPath} from "node:url"
import {DEFAULT_EXEC_END_COUNTS} from "../core/tp-end.ts"

const [directory,...args]=process.argv.slice(2)
if(!directory||!args.includes("--data")||args.some(a=>["--out","--dump-ndjson","--dump-stages"].includes(a)))
  throw Error("Usage: node --import tsx scripts/end-sweep.mjs OUTPUT_DIRECTORY --data CANDLES [fast-sim options]")
const jobs=Number(process.env.SIM_JOBS??2)
if(!Number.isInteger(jobs)||jobs<1||jobs>6)throw Error("SIM_JOBS must be 1–6")
const out=resolve(directory)
await mkdir(out,{recursive:true})
const runner=fileURLToPath(new URL("./fast-sim.ts",import.meta.url))
const grid=process.env.SIM_GRID?JSON.parse(await readFile(process.env.SIM_GRID,"utf8")):[{}]
const allowed=new Set(["blockSize","blockSteps","blockVolumeRatio","blockVolumeFactor","axisVolumeRatio","dcaVolumeRatio","dcaMultiplier","relateRatio","relateVolumeRatio","normalVolumeRatio"])
if(!Array.isArray(grid)||!grid.length||grid.some(row=>!row||Array.isArray(row)||typeof row!=="object"||
    Object.entries(row).some(([key,value])=>!allowed.has(key)||!Number.isFinite(value))))throw Error("Invalid sizing grid")
const plans=grid.flatMap((sizing,index)=>[...DEFAULT_EXEC_END_COUNTS.map(n=>[n]),DEFAULT_EXEC_END_COUNTS]
  .map(counts=>({counts,sizing,index})))
const best=new Map()
const results=[]
let next=0
async function worker(){
  while(next<plans.length){
    const i=next++, {counts,sizing,index}=plans[i]
    const file=join(out,`${grid.length>1?"grid-"+index+"-":""}long-${counts.join("-")}.json`)
    await new Promise((ok,fail)=>{
      const child=spawn(process.execPath,["--import","tsx",runner,...args,"--funded-sets",
        ...Object.entries(sizing).flatMap(([key,value])=>["--set",key+"="+value]),
        "--set","execEndWindow=20","--set",`execEndCounts=${JSON.stringify(counts)}`,"--out",file],
        {stdio:["ignore","ignore","inherit"]})
      child.once("error",fail)
      child.once("close",code=>code===0?ok():fail(Error(`Failed simulation for Long ${counts}`)))
    })
    const {settings,summary,windows,tables}=JSON.parse(await readFile(file,"utf8"))
    if(summary.failedInvariants || windows.some(w=>w.laneGuard?.blockedSpawns) || JSON.stringify(settings.execEndCounts)!==JSON.stringify(counts))
      throw Error(`Invalid sweep evidence for Long ${counts}`)
    compareFunded(best,windows,i,settings.stageMinSamples??12)
    results[i]={counts,sizing,overrides:settings.tpEndWindows,summary,
      windows:windows.map(({simStart,simEnd,funded,liveMaxDrawdownUsdt,stages,laneGuard})=>
        ({simStart,simEnd,funded,liveMaxDrawdownUsdt,stages,laneGuard})),
      funded:tables.funded.live??null,byStrategy:tables.fundedCoordDirection}
  }
}
await Promise.all(Array.from({length:jobs},worker))
await writeFile(join(out,"qualified-sets.json"),JSON.stringify(Object.fromEntries(best),null,2))
await writeFile(join(out,"comparison.json"),JSON.stringify(results,null,2))
console.table(results.map(({counts,funded})=>({Long:counts.join(","),closes:funded?.closes??0,
  PF:funded?.pfState==="finite"?funded.pf:funded?.pfState??"empty",
  cashPF:funded?.cashPfState==="finite"?funded.cashPf:funded?.cashPfState??"empty",net:funded?.net??0})))
