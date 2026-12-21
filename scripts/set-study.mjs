import {DEFAULT_TACTIC_PICK,DEFAULT_INVERSE_PICK} from "../core/default-selection.ts"
import {REVERSAL_SOURCES} from "../shared/cts-reversal/reversal.ts"
import {readFileSync,readdirSync} from 'node:fs'
import {TradingEngine,DEFAULT_ENGINE_SETTINGS,STEP_ENGINE_CATALOG} from '../core/engine.ts'
import {applyFlatSettings} from '../core/flat-settings.ts'
import {INDICATIONS} from '../core/indications.ts'
const [dir,index,coord,mode='control12']=process.argv.slice(2)
if(!['normal','axis','dca','block','relate'].includes(coord)||!['control12','adaptive12','grid12','wide12'].includes(mode)||!Number.isInteger(+index)||+index<0||+index>29)throw Error('Use directory, market index 0..29, coordination and study mode')
const files=readdirSync(dir).filter(x=>/^[A-Z0-9]+-USDT\.json$/.test(x)).sort()
if(files.length<30)throw Error('30 markets required')
const symbol=files[Math.floor(+index*files.length/30)].split('.')[0]
const bars=JSON.parse(readFileSync(dir+'/'+symbol+'.json')).slice(-24480)
if(bars.length!==24480||bars.some((b,i)=>b.timestamp!==bars[0].timestamp+i*60000))throw Error(symbol)
const cfg=JSON.parse(readFileSync(new URL('../research-data/qualified-trend.json',import.meta.url)))
const grid={Micro:[3],Minimal:[7],Short:[12],'Low-Range':[3]}
Object.assign(cfg,{strategyIndicationTypes:INDICATIONS,strategyEnabledRanges:Object.keys(grid),strategyRangeTpSteps:grid,strategyRangeSlSteps:{Micro:[2],Minimal:[3],Short:[4],'Low-Range':[2]},variantDcaEnabled:coord==='dca',variantBlockEnabled:coord==='block',axisPrevEnabled:coord==='axis',relateEnabled:coord==='relate',tpEndWindows:Object.fromEntries([3,7,12].map(i=>[i,{exec:5,live:5}]))})
for(const [stage,w] of Object.entries(cfg.strategyExecWindows)){
 w.short=[0]
 cfg.strategyStageCoordinations[stage]=[coord]
}
cfg.strategyIndicationSources=[...DEFAULT_TACTIC_PICK,...DEFAULT_INVERSE_PICK,REVERSAL_SOURCES[0].id]
if(mode==="adaptive12")Object.assign(cfg,{adaptiveSetTiming:true,autoPfRecalcEvery:32})
if(mode==='grid12'||mode==='wide12'){
 const steps={Micro:[1,2,3,4,5,6],Minimal:[5,6,7,8,9,10],Short:[8,9,10,11,12,13,14]}
 Object.assign(cfg,{strategyIndicationTypes:['Trend','Signals','Active_VWAP_Reclaim'],strategyEnabledRanges:Object.keys(steps),
   strategyRangeTpSteps:steps,strategyRangeSlSteps:mode==='grid12'?{Micro:[2],Minimal:[3],Short:[4]}:{Micro:[4],Minimal:[6],Short:[8]},
   dcaDistancePct:.15,autoPfRecalcEvery:32,adaptiveSetTiming:true,
   tpEndWindows:Object.fromEntries(Object.values(steps).flat().map(i=>[i,{exec:5,live:5}]))})
}
const {settings}=applyFlatSettings({...DEFAULT_ENGINE_SETTINGS,symbols:[symbol],catalog:structuredClone(STEP_ENGINE_CATALOG)},cfg,{symbolCount:30,historyCandles:bars.length})

const e=new TradingEngine(settings),rows={}
let adds=0
e.observeStageCloses(t=>{
 if(t.openedAt<bars[7200].timestamp)return
 if(t.fills.length>1)adds++
 const c=e.state.lanes[t.laneId].config
 const k=[c.type,c.indicationSourceId??'',c.range,c.tpStep,t.coordination,t.direction,t.openedAt<bars[15840].timestamp?'A':'B'].join('|')
 const row=rows[k]??={}
 function add(key){
  const a=row[key]??=[0,0,0,0]
  a[0]++;a[1]+=Math.max(0,t.netReturnPct);a[2]+=Math.max(0,-t.netReturnPct);a[3]+=(t.closedAt-t.openedAt)/60000
 }
 add(t.stage)
 if(t.progressionProof)add(t.stage+'Later')
 if(t.executed&&t.stage==='exec')add('funded')
})
e.processCandles(symbol,bars,{eventLimit:0})
console.log(JSON.stringify({symbol,coord,mode,adds,start:bars[0].timestamp,peak:process.resourceUsage().maxRSS,timed:Object.values(e.state.lanes).filter(l=>l.timing).length,lanes:Object.keys(e.state.lanes).length,rows}))
