// node --import tsx scripts/set-study.mjs DIR 0 normal microMulti
// Each job reads one market. Sum profits and losses before computing PF.
// Unique counts group by symbol, direction and minute across all lanes.
// Compare those counts at the whole-market level only.
import {signedWindow} from '../core/last-n-grid.ts'
import {DEFAULT_TACTIC_PICK,DEFAULT_INVERSE_PICK} from "../core/default-selection.ts"
import {REVERSAL_SOURCES} from "../shared/cts-reversal/reversal.ts"
import {readFileSync,readdirSync} from 'node:fs'
import {TradingEngine,DEFAULT_ENGINE_SETTINGS,STEP_ENGINE_CATALOG} from '../core/engine.ts'
import {applyFlatSettings} from '../core/flat-settings.ts'
import {INDICATIONS} from '../core/indications.ts'
const [dir,index,coord,mode='control12']=process.argv.slice(2)
if(!['normal','axis','dca','block','relate'].includes(coord)||!['control12','adaptive12','grid12','wide12','micro12','microMulti','handoff12','slope15','slope25','allTight'].includes(mode)||!Number.isInteger(+index)||+index<0||+index>29)throw Error('Use directory, market index 0..29, coordination and study mode')
const files=readdirSync(dir).filter(x=>/^[A-Z0-9]+-USDT\.json$/.test(x)).sort()
if(files.length<30)throw Error('30 markets required')
const symbol=files[Math.floor(+index*files.length/30)].split('.')[0]
const earlier=process.argv[6]==='earlier'
const tape=JSON.parse(readFileSync(dir+'/'+symbol+'.json'))
const bars=earlier?tape.slice(0,18720):tape.slice(-24480)
if(bars.length!==(earlier?18720:24480)||bars.some((b,i)=>b.timestamp!==bars[0].timestamp+i*60000))throw Error(symbol)
const cfg=JSON.parse(readFileSync(new URL('../research-data/qualified-trend.json',import.meta.url)))
const grid={Micro:[3],Minimal:[7],Short:[12],'Low-Range':[3]}
Object.assign(cfg,{strategyIndicationTypes:INDICATIONS.filter(t=>!t.startsWith('Micro_')),strategyEnabledRanges:Object.keys(grid),strategyRangeTpSteps:grid,strategyRangeSlSteps:{Micro:[2],Minimal:[3],Short:[4],'Low-Range':[2]},variantDcaEnabled:coord==='dca',variantBlockEnabled:coord==='block',axisPrevEnabled:coord==='axis',relateEnabled:coord==='relate',tpEndWindows:Object.fromEntries([3,7,12].map(i=>[i,{exec:5,live:5}]))})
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
if(mode==='slope15'||mode==='slope25')cfg.tpStepMinPfMultiplier=mode==='slope15'?1.5:2.5
if(mode==='micro12'||mode==='microMulti'){
 Object.assign(cfg,{strategyIndicationTypes:mode==='micro12'?INDICATIONS.filter(t=>t!=='Low-Range'):['Micro_Wick','Micro_Drive','Trend_ADX','Signals'],
   strategyEnabledRanges:['Micro'],strategyRangeTpSteps:{Micro:[1]},strategyRangeSlSteps:{Micro:[1,2,4]},
   tpEndWindows:{1:{exec:5,live:5}},autoPfRecalcEvery:32})
}
if(mode==='handoff12'){
 const steps={Micro:[3,6],Minimal:[7,9],Short:[10,11,12,13,14]}
 Object.assign(cfg,{strategyIndicationTypes:['Trend_ADX'],strategyEnabledRanges:Object.keys(steps),
   strategyRangeTpSteps:steps,strategyRangeSlSteps:{Micro:[2],Minimal:[3],Short:[4]},
   tpEndWindows:Object.fromEntries(Object.values(steps).flat().map(i=>[i,{exec:5,live:5}]))})
}
if(mode==='microMulti'||mode==='handoff12'){
 for(const stage of ['main','real','exec'])cfg.strategyExecWindows[stage].short=[0,4]
}
if(mode==='microMulti')cfg.strategyExecWindows.exec.selected=[
 signedWindow(0,0,0),signedWindow(0,4,0),...[0,1,2,3,4,5].map(p=>signedWindow(0,4,1,p))]
if(mode==='allTight'){
 if(coord!=='normal')throw Error('All tight steps preset uses Normal')
 Object.assign(cfg,JSON.parse(readFileSync(new URL('../research-data/all-tight-steps.json',import.meta.url))))
}
const {settings}=applyFlatSettings({...DEFAULT_ENGINE_SETTINGS,symbols:[symbol],catalog:structuredClone(STEP_ENGINE_CATALOG)},cfg,{symbolCount:30,historyCandles:bars.length})

const e=new TradingEngine(settings),rows={}
let adds=0
const seen=new Set(),decisions={}
e.observeStageDecisions(({stage,reason,timestamp})=>{
 if(timestamp>=bars[7200].timestamp)decisions[stage+' '+reason]=(decisions[stage+' '+reason]??0)+1
})
e.observeStageCloses(t=>{
 if(t.openedAt<bars[7200].timestamp)return
 if(t.fills.length>1)adds++
 const c=e.state.lanes[t.laneId].config
 if(t.stage!=='base'&&(!t.parentPositionId||!t.admission?.length||t.admission.some(p=>
    !p.qualified||p.checkedAt!==t.openedAt||!p.count||p.count!==p.required||!Number.isFinite(p.profitFactor)||p.profitFactor<p.minPF)))throw Error('Missing qualified parent')
 const w=c.branch?.windows?.exec
 const source=mode==='microMulti'?(w?JSON.stringify([w.short,w.minimal,w.pause??0,...(w.next?["next",w.next]:[])]):''):c.indicationSourceId??''
 const range=mode.startsWith('micro')?c.range+' SL'+c.slStep:c.range
 const k=[c.type,source,range,c.tpStep,t.coordination,t.direction,t.openedAt<bars[earlier?12960:15840].timestamp?'A':'B'].join('|')
 const row=rows[k]??={}
 function add(key){
  const stamp=[t.openedAt,t.direction,key].join('/')
  if(!seen.has(stamp)){seen.add(stamp);(row[key+'Unique']??=[0,0,0,0])[0]++}
  const a=row[key]??=[0,0,0,0]
  a[0]++;a[1]+=Math.max(0,t.netReturnPct);a[2]+=Math.max(0,-t.netReturnPct);a[3]+=(t.closedAt-t.openedAt)/60000
 }
 add(t.stage)
 if(t.progressionProof)add(t.stage+'Later')
 if(t.executed)add(t.stage==='exec'?'funded':'mirror')
})
e.processCandles(symbol,bars,{eventLimit:0})
console.log(JSON.stringify({symbol,coord,mode,earlier,decisions,adds,start:bars[0].timestamp,peak:process.resourceUsage().maxRSS,timed:Object.values(e.state.lanes).filter(l=>l.timing).length,lanes:Object.keys(e.state.lanes).length,rows}))
