// node --import tsx scripts/later-audit.mjs DIR INDEX [5|10] [10|20] [multi|multi-min12|active|quality|pullback]
import {readFileSync,readdirSync} from 'node:fs'
import {TradingEngine,DEFAULT_ENGINE_SETTINGS,STEP_ENGINE_CATALOG} from '../core/engine.ts'
import {applyFlatSettings} from '../core/flat-settings.ts'
import {DEFAULTS,validateConfiguration} from '../core/settings-schema.ts'
import {signedWindow as w} from '../core/last-n-grid.ts'
const [dir,index,long='5',slip='10',mode='multi']=process.argv.slice(2)
const files=readdirSync(dir).filter(x=>/^[A-Z0-9]+-USDT\.json$/.test(x)).sort()
const symbol=files[+index].split('.')[0]
const bars=JSON.parse(readFileSync(dir+'/'+files[+index]))
if(bars.length<28800||bars.some((b,i)=>b.timestamp!==bars[0].timestamp+i*60000))throw Error(symbol)
const preset=JSON.parse(readFileSync(new URL('../research-data/CTS-C-Cash-L'+long+'-S-'+(+long/5)+'.json',import.meta.url)))
if(mode==='multi'||mode==='multi-min12'){
 for(const [stage,opts] of Object.entries(preset.strategyExecWindows)){
  opts.selected=stage==='base'?[w(0,0,0),w(10,0,-1),w(20,0,-1)]:[w(0,0,0),w(0,4,-1)]
 }
}
const cfg=validateConfiguration({...DEFAULTS,...preset,slippagePctOfFees:+slip})
const {settings}=applyFlatSettings({...DEFAULT_ENGINE_SETTINGS,symbols:[symbol],catalog:structuredClone(STEP_ENGINE_CATALOG)},cfg,{symbolCount:files.length,historyCandles:bars.length})
const e=new TradingEngine(settings),rows={},audit=new Map()
if(mode==='multi-min12'){
 const stageWindow=e.stageWindow.bind(e)
 e.stageWindow=(lane,stage,now,exact)=>{
  const gate=stageWindow(lane,stage,now,exact)
  if(!lane||!['base','main','real'].includes(stage)||lane.closedCount>=12)return gate
  return {...gate,enoughSamples:false,qualified:false}
 }
}
const cutoff=bars[7200].timestamp,split=bars[Math.floor((bars.length+7200)/2)].timestamp
if(mode==='active'){
 // Only consider a fresh Base signal after 20 completed minutes of movement.
 const enabled=new Set()
 let sum=0
 for(let i=1;i<bars.length;i++){
  if(i>20&&sum/20>=.25)enabled.add(bars[i].timestamp)
  sum+=Math.abs(bars[i].close/bars[i-1].close-1)*100
  if(i>20)sum-=Math.abs(bars[i-20].close/bars[i-21].close-1)*100
 }
 const process=e.processBranches.bind(e)
 e.processBranches=(sym,geometry,side,candle,...rest)=>{
  if(enabled.has(candle.timestamp))process(sym,geometry,side,candle,...rest)
 }
}
// Offline second filter. The set still trades while forwarding is paused.
// Only prior closed candidates enter the history, including rejected ones.
const candidates=new Map(),unsettled=new Set()
if(mode==='quality'||mode==='pullback'){
 const stageWindow=e.stageWindow.bind(e)
 e.stageWindow=(lane,stage,now,exact)=>{
  const gate=stageWindow(lane,stage,now,exact)
  if(!lane||!gate.qualified||stage==='exec'||!Number.isFinite(now)||lane.open)return gate
  unsettled.add(lane.id)
  const prior=candidates.get(lane.id)??[]
  const offset=Number(mode==='pullback')
  if(prior.length!==5+offset||prior[0].at>=now||(offset&&prior[0].net>=0))return {...gate,qualified:false}
  let gain=0,loss=0
  for(const entry of prior){gain+=Math.max(0,entry.net);loss+=Math.max(0,-entry.net)}
  return gain>0&&gain>=gate.minPF*loss?gate:{...gate,qualified:false}
 }
}
let checked=0
e.observeStageCloses(t=>{
 const lane=e.state.lanes[t.laneId],c=lane.config
 const cash=t.fills.reduce((sum,f)=>sum+(t.direction==='long'?1:-1)*(t.exitPrice-f.price)*f.quantity,0)-t.cost
 if(!Number.isFinite(cash)||Math.abs(cash-t.netPnl)>1e-8||Math.abs(cash*100/lane.cashPfBudget-lane.samples[0])>1e-7)throw Error('Settlement')
 if(unsettled.delete(lane.id)){
  const prior=candidates.get(lane.id)??[]
  prior.unshift({at:t.closedAt,net:cash})
  if(prior.length>5+Number(mode==='pullback'))prior.pop()
  candidates.set(lane.id,prior)
 }
 const state=audit.get(lane.id)??{n:0,last:0}
 if(t.openedAt<=state.last)throw Error('Repeated entry')
 state.n++;state.last=t.closedAt;audit.set(lane.id,state)
 if(t.stage!=='base'){
  if(state.n!==lane.closedCount)throw Error('Inherited closes')
  const proof=t.admission?.at(-1),parent=e.state.lanes[proof?.laneId]
  if(!parent||parent.symbol!==symbol||parent.direction!==lane.direction||parent.config.branch.geometryId!==c.branch.geometryId||
    t.parentPositionId!==parent.id+'@'+t.openedAt||t.admission.some(p=>!p.qualified||p.checkedAt!==t.openedAt||p.count!==p.required||!p.count||!Number.isFinite(p.profitFactor)||p.profitFactor<p.minPF))throw Error('Admission')
  checked++
 }
 if(t.progressionProof&&(t.progressionProof.laneId!==t.laneId||t.progressionProof.checkedAt!==t.openedAt||!t.progressionProof.qualified))throw Error('Progression')
 if(t.openedAt<cutoff)return
 const path=Object.values(c.branch.windows).map(b=>b.long?String(b.long):b.short?'4':'0').join('/')
 const k=[path,c.type,c.range,c.tpStep,t.openedAt<split?'A':'B'].join('|')
 const row=rows[k]??={}
 function add(key){
  const a=row[key]??=[0,0,0];a[0]++;a[1]+=Math.max(0,cash);a[2]+=Math.max(0,-cash)
 }
 add(t.stage)
 if(t.progressionProof)add(t.stage+'Later')
 if(t.executed)add(t.stage==='exec'?'funded':'mirror')
})
e.processCandles(symbol,bars,{eventLimit:0})
for(const r of Object.values(rows))if(JSON.stringify(r.funded)!==JSON.stringify(r.mirror))throw Error('Mirror')
console.log(JSON.stringify({symbol,checked,sets:audit.size,minStageSamples:mode==='multi-min12'?12:0,rows}))
