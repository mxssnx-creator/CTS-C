// node --import tsx scripts/end-short-study.mjs DIR INDEX cash|return narrow|wide [signed-short]
// Independent Live tapes per Exec set and candidate. The selected candidate is
// checked against the actual engine at every Exec close, including warm-up.
import { readFileSync, readdirSync } from 'node:fs'
import { TradingEngine, DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG, windowMetrics } from '../core/engine.ts'
import { applyFlatSettings } from '../core/flat-settings.ts'
import { execBlockPolicy } from '../core/last-n-grid.ts'
const [dir,index,basis,width,selected='0']=process.argv.slice(2)
const files=readdirSync(dir).filter(x=>/^[A-Z0-9]+-USDT\.json$/.test(x)).sort()
const symbol=files[+index].split('.')[0]
const bars=JSON.parse(readFileSync(dir+'/'+files[+index]))
if(bars.length<28800||bars.some((b,i)=>b.timestamp!==bars[0].timestamp+i*60000))throw Error(symbol)
const cfg=JSON.parse(readFileSync(new URL('../research-data/qualified-trend.json',import.meta.url)))
const steps={Micro:[1,2,3,4,5,6],Minimal:[5,6,7,8,9,10],Short:[8,9,10,11,12,13,14]}
Object.assign(cfg,{strategyIndicationTypes:['Trend','Signals','Active_VWAP_Reclaim'],strategyEnabledRanges:Object.keys(steps),
 strategyRangeTpSteps:steps,strategyRangeSlSteps:width==='narrow'?{Micro:[2],Minimal:[3],Short:[4]}:{Micro:[4],Minimal:[6],Short:[8]},
 variantDcaEnabled:true,dcaDistancePct:.15,autoPfRecalcEvery:32,adaptiveSetTiming:true,
 cashPfGates:basis==='cash',execEndShort:Number(selected),
 tpEndWindows:Object.fromEntries(Object.values(steps).flat().map(i=>[i,{exec:5,live:5}]))})
for(const [stage,w] of Object.entries(cfg.strategyExecWindows)){
 w.short=[0]
 cfg.strategyStageCoordinations[stage]=['dca']
}
const {settings}=applyFlatSettings({...DEFAULT_ENGINE_SETTINGS,symbols:[symbol],catalog:structuredClone(STEP_ENGINE_CATALOG)},cfg,{symbolCount:files.length,historyCandles:bars.length})
const e=new TradingEngine(settings),rows={},pending=new Map(),history=new Map()
const cutoff=bars[7200].timestamp,split=bars[Math.floor((7200+bars.length)/2)].timestamp
const checks=[5,10,20].flatMap(long=>Array.from({length:17},(_,i)=>({long,short:i-8,policy:Object.freeze(execBlockPolicy(long,Math.abs(i-8),0,i<8?'negative':'positive'))})))
const livePolicy=Object.freeze(execBlockPolicy(5,0,0))
const end=e.endGate.bind(e)
const retention=e.sampleRetention.bind(e)
e.sampleRetention=lane=>lane.stage==='exec'?Math.max(100,retention(lane)):retention(lane)
e.endGate=(lane,now)=>{
 const actual=end(lane,now)
 if(lane.stage!=='exec'||!lane.open||lane.open.openedAt!==now)return actual
 const context=e.contextEvidence(lane,now)
 const floor=Math.max(e.stageMinimum(lane.config,'exec'),settings.execEndMinPF)
 const candidates=history.get(lane.id)??new Map()
 history.set(lane.id,candidates)
 const passed=[]
 for(const {long,short,policy} of checks){
  const n=long+Math.abs(short)
  if(context.samples.length<n||!windowMetrics(context,n,floor,policy).qualified)continue
  const key=long+'/'+short
  let tape=candidates.get(key)
  if(!tape){tape={config:lane.config,samples:[],closedCount:0,timedSampleCount:0};candidates.set(key,tape)}
  const funded=windowMetrics(tape,5,floor,livePolicy).qualified
  passed.push({key,tape,funded})
 }
 pending.set(lane.open.id,passed)
 return actual
}
let verified=0,mirror=0,execCash=0,liveCash=0
e.observeStageCloses(t=>{
 if(t.stage==='live'&&t.executed){mirror++;liveCash+=t.netPnl}
 if(t.stage!=='exec')return
 const passed=pending.get(t.id)??[]
 pending.delete(t.id)
 const expected=passed.find(p=>p.key==='5/'+selected)
 if(Boolean(expected)!==Boolean(t.progressionProof)||!!expected?.funded!==!!t.executed)throw Error('End or funding mismatch '+t.id)
 const cash=t.fills.reduce((sum,f)=>sum+(t.direction==='long'?1:-1)*(t.exitPrice-f.price)*f.quantity,0)-t.cost
 if(!Number.isFinite(cash)||Math.abs(cash-t.netPnl)>1e-8)throw Error('Settlement mismatch')
 const lane=e.state.lanes[t.laneId],c=lane.config
 const sample=basis==='cash'?100*t.netPnl/(t.fills[0].quantity*t.fills[0].price):t.netReturnPct
 if(Math.abs(sample-lane.samples[0])>1e-8)throw Error('Gate basis mismatch')
 if(t.executed){verified++;execCash+=cash}
 for(const {key,tape,funded} of passed){
  tape.samples.unshift(lane.samples[0]);if(tape.samples.length>100)tape.samples.pop()
  tape.closedCount++;tape.timedSampleCount=tape.samples.length
  if(t.openedAt<cutoff)continue
  const k=[key,c.range,c.tpStep,c.type,t.openedAt<split?'A':'B'].join('|')
  const a=rows[k]??=[0,0,0,0,0,0,0,0]
  a[0]++;a[1]+=Math.max(0,cash);a[2]+=Math.max(0,-cash)
  if(funded){a[3]++;a[4]+=Math.max(0,cash);a[5]+=Math.max(0,-cash);a[6]+=Math.max(0,t.netReturnPct);a[7]+=Math.max(0,-t.netReturnPct)}
 }
})
e.processCandles(symbol,bars,{eventLimit:0})
if(mirror!==verified||Math.abs(execCash-liveCash)>1e-7)throw Error('Live mismatch')
console.log(JSON.stringify({symbol,basis,width,selected,verified,start:bars[0].timestamp,cutoff,split,minutes:bars.length,rows}))
