// Offline only. node --import tsx scripts/thin-engine.mjs SYMBOL-USDT.json normal|dca|block|relate|axis thin|default|squeeze|recovery|trail|unfiltered|all-tp|flow-tp|tp15|tp15-fast [10,14,20,40] [signed-window-book.json]
// CTS_REPLAY_TP_STEPS='1,3' tests only those steps in a tp15 plan.
// CTS_TP_END_WINDOWS='{"1":{"exec":12,"live":5}}' overrides TP 1. Scalar End zero disables both checks.
import {FLOW_SOURCES} from "../shared/cts-indications/flow-sources.ts"
import {allTpBrackets,STEP_RANGES,STEP_DOMAIN} from '../core/step-geometry.ts'
import {endCounts} from '../core/tp-end.ts'
import {generateEngineCatalog} from '../core/catalog.ts'
import {readFileSync} from 'node:fs'
import {TradingEngine,DEFAULT_ENGINE_SETTINGS as defaults} from '../core/engine.ts'
import {checkExecWindows,signedWindow,DEFAULT_EXEC_WINDOWS} from '../core/last-n-grid.ts'
import {THIN_COORDINATIONS,thinWindows,SQUEEZE_RESEARCH} from '../core/thin-settings.ts'
const [file,coord,plan,periods='10']=process.argv.slice(2)
const lookbacks=periods.split(',').map(Number)
const endWindow=Number(process.env.CTS_REPLAY_END??20)
const minStageSamples=Number(process.env.CTS_REPLAY_MIN_STAGE_SAMPLES??12)
const tpEndWindows=JSON.parse(process.env.CTS_TP_END_WINDOWS??'{}')
const warmup=Number(process.env.CTS_REPLAY_WARMUP??7200)
const split=Number(process.env.CTS_REPLAY_SPLIT??28800)
const autoPf=process.env.CTS_REPLAY_AUTO_PF===undefined?plan!=='squeeze':process.env.CTS_REPLAY_AUTO_PF==='1'
if(!Number.isInteger(endWindow)||endWindow<0||endWindow>250||!Number.isInteger(minStageSamples)||minStageSamples<1||minStageSamples>250||!Number.isInteger(warmup)||warmup<0||!Number.isInteger(split)||split<=warmup)throw Error('Invalid replay options')
const symbol=file.split('/').pop().split('.')[0],bars=JSON.parse(readFileSync(file))
if(!['thin','default','squeeze','recovery','trail','unfiltered','all-tp','flow-tp','tp15','tp15-fast'].includes(plan)||!['normal','dca','block','relate','axis'].includes(coord)||bars.length<=warmup||bars.some((b,i)=>b.timestamp!==bars[0].timestamp+i*60000))throw Error(file)
const {dca:d,block:b,relate:r}=THIN_COORDINATIONS
const coordinations={
 axis:{...defaults.coordinations.axis,...(process.env.CTS_AXIS_BASE==='1'?{reference:'base'}:{}),enabled:coord==='axis'},
 dca:{enabled:coord==='dca',steps:d.dcaSteps,distancePct:d.dcaDistancePct,multiplier:d.dcaMultiplier},
 block:{enabled:coord==='block',steps:b.blockSteps,ratio:b.blockVolumeRatio,mode:b.blockMode,behavior:b.blockBehavior},
 relate:{...defaults.coordinations.relate,enabled:coord==='relate',ratio:r.relateRatio,steps:r.relateSteps,stepMode:r.relateStepMode,maxMultiplier:r.relateMaxMultiplier,
 auto:{enabled:true,lastN:r.relateAutoLastN,minSamples:r.relateAutoMinSamples,minPF:r.relateAutoMinPF,confidence:r.relateAutoConfidence,inherit:r.relateAutoInherit}}}
const stages=['base','main','real','exec','live']
const overrides=process.argv[6]?JSON.parse(readFileSync(process.argv[6])):undefined
const windowBook=overrides?checkExecWindows(Object.fromEntries(stages.slice(0,4).map(s=>[s,{selected:overrides[s].map(w=>signedWindow(...w))}]))):undefined
const trail=plan==='trail'?{
 strategyIndicationTypes:['Active_Squeeze_Release','Break','Trend_Efficiency','Bollinger_Bounce'],
 strategyEnabledRanges:['Micro','Minimal','Short'],strategyRangeTpSteps:{Micro:[3],Minimal:[6,10],Short:[8,12]},
 strategyRangeSlSteps:{Micro:[3],Minimal:[6],Short:[8]},
 strategyExitModes:['fixed','bracket-trail-fixed','bracket-trail-dynamic'],
 strategyTrailStartSteps:[3,5],strategyTrailBaseSteps:[1],strategyTrailRatios:[.5],
}: {}
const tp15Steps=process.env.CTS_REPLAY_TP_STEPS?.split(',').map(Number)??Array.from({length:15},(_,index)=>index+1)
if(new Set(tp15Steps).size!==tp15Steps.length || tp15Steps.some(step=>!Number.isInteger(step)||step<1||step>15))
 throw Error('Use distinct TP steps from 1 to 15')
const tp15Ranges=STEP_RANGES.filter(range=>STEP_DOMAIN[range].tp.some(tp=>tp15Steps.includes(tp)))
const tp15={
 ...allTpBrackets(),
 strategyEnabledRanges:tp15Ranges,
 strategyRangeTpSteps:Object.fromEntries(tp15Ranges.map(range=>[range,STEP_DOMAIN[range].tp.filter(tp=>tp15Steps.includes(tp))])),
 strategyExitModes:['fixed','bracket-trail-fixed','bracket-trail-dynamic'],
 strategyTrailStartSteps:[1],
 strategyTrailBaseSteps:[1],
 strategyTrailRatios:[.5],
 strategyIndicationTypes:['Active_Trend','Active_VWAP_Reclaim','Active_CMF_Reversal','Active_Keltner_Impulse','Tactic'],
 strategyIndicationSources:['g02-streak','g02-spike','h-band','h-reclaim','flow-channel','flow-trap','flow-retest'],
 strategySignalTimeframes:[1],
}
const tp15Fast={
 ...tp15,
 strategyExitModes:['fixed'],
 strategyIndicationTypes:['Active_Trend','Active_CMF_Reversal','Tactic'],
 strategyIndicationSources:['h-band','h-reclaim'],
}
const engine=new TradingEngine({...defaults,symbols:[symbol],coordinations,stageGateMode:'exec-branches',stageWindowScope:'context',stageMinSamples:minStageSamples,execEndCounts:endWindow?[endWindow]:[5,10,20],execEndWindow:endWindow,tpEndWindows,
 catalog:{...defaults.catalog,strategyGeometry:'steps',stepAddsCosts:true,stepUnitPct:.1,autoPfEnabled:autoPf,
 strategyExecWindows:plan==='thin'?thinWindows():DEFAULT_EXEC_WINDOWS,
 strategyStageCoordinations:Object.fromEntries(stages.slice(0,4).map(s=>[s,[coord]])),
 strategyIndicationTypes:['Trend','VWAP_Reclaim','CMF_Reversal','Keltner_Impulse'].map(type=>plan==='unfiltered'?type:'Active_'+type),
 strategyEnabledRanges:['Micro','Minimal','Short'],
 strategyRangeTpSteps:{Micro:[1,6],Minimal:[10],Short:[14]},strategyRangeSlSteps:{Micro:[2],Minimal:[6],Short:[8]},strategyExitModes:['fixed'],...(plan==='squeeze'?SQUEEZE_RESEARCH:{}),...(plan==='recovery'?{strategyIndicationTypes:['Break','Trend_Efficiency','Bollinger_Bounce'],strategyEnabledRanges:['Short'],strategyRangeTpSteps:{Short:[12]},strategyRangeSlSteps:{Short:[9]}}:{}),...trail,...(plan==='all-tp'?allTpBrackets():{}),
 ...(plan==='flow-tp'?{...allTpBrackets(),strategyIndicationTypes:['Tactic'],strategyIndicationSources:FLOW_SOURCES.map(s=>s.id),strategySignalTimeframes:[1]}:{}),...(plan==='tp15'?tp15:plan==='tp15-fast'?tp15Fast:{}),autoPfEnabled:autoPf,strategySignalPeriods:lookbacks,...(windowBook?{strategyExecWindows:windowBook}:{})}})
// Optional per-entry audit keeps the historical events format unchanged.
const fundingAudit=process.env.CTS_FUNDING_AUDIT==="1"?[]:undefined
const rows={},laneRows={},events=[],decisions={},byStep={}
const tpEvents=plan.startsWith("tp15")?[]:undefined
const tapes=process.env.CTS_STAGE_TAPES==='1'?{}:undefined
const stepById=new Map(),byRangeStep={}
engine.observeStageDecisions(d=>{
 if(d.timestamp<bars[warmup].timestamp)return
 let identity=stepById.get(d.configId)
 if(!identity){
  const match=/_([^_]+)_tp(\d+)_/.exec(d.configId)
  if(!match)throw Error('Missing TP step')
  identity={step:match[2],rangeStep:match[1]+'/'+match[2]}
  stepById.set(d.configId,identity)
 }
 const {step,rangeStep}=identity
 const key=[d.stage,d.reason].join('|')
 const group=byRangeStep[rangeStep]??={}
 group[key]=(group[key]??0)+1
 const counts=byStep[step]??={}
 counts[key]=(counts[key]??0)+1
 decisions[key]=(decisions[key]??0)+1
})
let proofs=0
engine.observeStageCloses(t=>{
 const start=(t.openedAt-bars[0].timestamp)/60000,end=(t.closedAt-bars[0].timestamp)/60000
 if(t.coordination!==coord||Math.abs(t.cost-.0011*t.notional)>1e-8||Math.abs(t.netPnl-t.grossPnl+t.cost)>1e-8)throw Error('Incorrect settlement')
 const stageIndex=stages.indexOf(t.stage)
 if(stageIndex&&(!t.parentPositionId||t.admission?.length!==stageIndex))throw Error('Orphan')
 for(const [i,p] of (t.admission??[]).entries()){
  const [,market,id,side,c,stage]=JSON.parse(p.laneId)
  if(market!==symbol||side!==t.direction||c!==coord||stage!==stages[i]||p.checkedAt!==t.openedAt||!p.qualified||!Number.isSafeInteger(p.count)||p.count<1||p.count!==p.required||!(p.profitFactor>=p.minPF)||(i===3?id!==t.configId:!t.configId.startsWith(id+'.'+c+'.')))throw Error('Lineage')
  proofs++
 }
 if(tapes&&stageIndex>=1&&stageIndex<=3){
  const lane=JSON.stringify([t.stage,t.configId,t.direction])
  ;(tapes[lane]??=[]).push([start,end,t.netReturnPct,t.notional])
 }
 if(start<warmup||start<split&&end>=split)return
 const fold=Number(start>=split)
 const key=[fold,t.stage,t.configId].join('|')
 const a=rows[key]??={n:0,post:0,g:0,l:0,cg:0,cl:0,adds:0,raised:0,funded:0,fg:0,fl:0,fee:0}
 const laneKey=[fold,t.stage,t.configId,t.direction].join('|')
 const lane=laneRows[laneKey]??={n:0,post:0,g:0,l:0,cg:0,cl:0,adds:0,raised:0,funded:0,fg:0,fl:0,fee:0}
 for(const row of [a,lane]){
  row.n++;row.adds+=t.fills.length-1;row.raised+=Number(t.fills[0].price*t.fills[0].quantity>.20000001)
  if(t.progressionProof){
   row.post++;row.g+=Math.max(0,t.netReturnPct);row.l+=Math.max(0,-t.netReturnPct)
   row.cg+=Math.max(0,t.netPnl);row.cl+=Math.max(0,-t.netPnl)
  }
 }
 if(t.executed){
  const tpStep=Number(/_tp(\d+)_/.exec(t.configId)?.[1])
  const execCount=endCounts(engine.settings,{tpStep},'exec').at(-1)??0
  const liveCount=endCounts(engine.settings,{tpStep},'live').at(-1)??0
  if(execCount>0||liveCount>0){
   const {endGate,continuation}=t.executionProof??{}
   for(const [gate,count] of [[endGate,execCount],[continuation,liveCount]]){
    if(!count&&!gate)continue
    if(!gate?.qualified||gate.count!==count)throw Error('Missing or incorrect TP window')
    if(gate.checkedAt!==t.openedAt||gate.count!==gate.required||!Number.isFinite(gate.profitFactor)||
       !Number.isFinite(gate.minPF)||gate.minPF<1||gate.profitFactor<gate.minPF)throw Error('Invalid funded PF proof')
   }
   if(t.stage==='exec')fundingAudit?.push({start,end,config:t.configId,side:t.direction,net:t.netPnl,
    execPF:endGate?.profitFactor??null,execFloor:endGate?.minPF??null,livePF:continuation?.profitFactor??null,liveFloor:continuation?.minPF??null})
  }
  for(const row of [a,lane]){row.funded++;row.fg+=Math.max(0,t.netPnl);row.fl+=Math.max(0,-t.netPnl);row.fee+=t.cost}
  if(t.stage==='exec'){
   events.push([end,t.netPnl])
   tpEvents?.push([tpStep,fold,end,t.netPnl])
  }
 }
})
engine.processCandles(symbol,bars,{eventLimit:0,allowExecution:false})
const snapshot=engine.snapshot({laneLimit:Infinity,laneStage:"base",positionLimit:0,includeLastNPolicies:true,sharedReadOnly:true})
if(!snapshot.catalogCount||!['flow-tp','trail','tp15','tp15-fast'].includes(plan)&&snapshot.catalogCount!==lookbacks.length*(plan==='squeeze'?2:plan==='recovery'?3:plan==='all-tp'?4*STEP_RANGES.reduce((n,r)=>n+STEP_DOMAIN[r].tp.length,0):16)||engine.pendingIntents().length)throw Error('Catalog or orders')
for(const [k,v] of Object.entries(rows))if(k.includes('|exec|')){
 const live=rows[k.replace('|exec|','|live|')]
 for(const f of ['funded','fg','fl','fee'])if(Math.abs(v[f]-(live?.[f]??0))>1e-8)throw Error('Live divergence')
}
for(const [k,v] of Object.entries(laneRows))if(k.includes('|exec|')){
 const live=laneRows[k.replace('|exec|','|live|')]
 for(const f of ['funded','fg','fl','fee'])if(Math.abs(v[f]-(live?.[f]??0))>1e-8)throw Error('Live lane divergence')
}
// Snapshot each independent Base decision once, even when several children used it.
const baseSets=snapshot.lanes.filter(l=>l.current&&l.validated&&l.coordination===coord).map(l=>{
 if(!l.qualified||l.count!==l.required||!(l.profitFactor>=l.minPF)||!(l.profit>0)||!(l.loss>=0))throw Error('Invalid Base decision')
 return {id:l.id,config:l.configId,side:l.direction,count:l.pfSampleCount??l.count,profit:l.profit,loss:l.loss,floor:l.minPF}
})
const configs=generateEngineCatalog(engine.settings)
const sources=Object.fromEntries(configs.map(c=>[c.id,c.indicationSourceId??c.type]))
if(plan==='flow-tp')for(const {id} of FLOW_SOURCES){
 const tp=new Set(configs.filter(c=>c.indicationSourceId===id).map(c=>c.tpStep))
 if(tp.size!==40)throw Error('Missing TP for '+id)
}
if(plan.startsWith('tp15')){
 const steps=new Set(configs.map(c=>c.tpStep))
 if(steps.size!==tp15Steps.length||tp15Steps.some(step=>!steps.has(step)))throw Error('Missing requested TP geometry')
}
const geometries=configs.map(c=>c.id)
if(geometries.length!==snapshot.catalogCount)throw Error("Missing geometry")
const decisionsMatch=(groups)=>{
 const total={}
 for(const counts of Object.values(groups))for(const [key,value]of Object.entries(counts))total[key]=(total[key]??0)+value
 return Object.keys(decisions).length===Object.keys(total).length&&Object.entries(decisions).every(([key,value])=>total[key]===value)
}
if(!decisionsMatch(byStep)||!decisionsMatch(byRangeStep))throw Error('Decision totals do not reconcile across TP, range and stage')
console.log(JSON.stringify({fundingAudit,tapes,tpEvents,axisReference:coordinations.axis.reference,candleCount:bars.length,firstClose:bars[0].timestamp,sources,geometries,baseSets,catalog:snapshot.catalogCount,symbol,coord,plan,lookbacks,endWindow,tpEndWindows,windowBook,...(plan.startsWith("tp15")&&process.env.CTS_REPLAY_TP_STEPS?{tp15Steps}:{}),warmup,split,autoPf,minStageSamples,decisions,byStep,byRangeStep,proofs,rows,laneRows,events,policies:snapshot.lastNPolicies}))
