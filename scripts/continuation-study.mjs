// Offline only. node --import tsx scripts/continuation-study.mjs DIR fixed|progressive main|legacy|short|signed [standard|momentum|reversal|swing|pullback] [config|context|both]
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { TradingEngine, DEFAULT_ENGINE_SETTINGS as defaults } from '../core/engine.ts'
import { DEFAULT_EXEC_WINDOWS } from '../core/last-n-grid.ts'

const [, , directory, mode, plan, family="standard", scope="config"] = process.argv
const symbols = readdirSync(directory).filter(x=>/^[A-Z0-9]+-USDT\.json$/.test(x)).sort().map(x=>x.slice(0,-5))
const day = 1440, span = 5*day
const series = symbols.map(symbol=>JSON.parse(readFileSync(join(directory,symbol+'.json'),'utf8')).slice(-3*span))
if (!['fixed','progressive'].includes(mode) || symbols.length!==20 || series.some(rows=>rows.length!==3*span ||
  rows.some((row,i)=>row.timestamp!==series[0][0].timestamp+i*60000))) throw Error('Expected 20 aligned markets with 15 days of minute bars and a PF mode')
const base = { long:[10],short:[8],last:[1],lastOutcomes:['negative'] }
const child = { long:['none'],short:[4],last:[0] }
const short = { long:['none'],short:[0],last:[1] }
const signed = { long:['none'],short:[4],last:[1],lastOutcomes:['positive','negative'] }
const families = {
  standard: {},
  swing: {strategyIndicationTypes:['Trend','Trend_ADX','Trend_Efficiency'],strategyTpSteps:[10,12],
    strategySlRatios:[.8,1,1.2],strategySignalPeriods:[10,20]},
  pullback: {strategyIndicationTypes:['Trend_Pullback','MA_Inverse','RSI_Momentum','Break_Retest'],
    strategyTpSteps:[7,10,12],strategySlRatios:[.8,1.2]},
  momentum: {strategyIndicationTypes:['Trend','Trend_Efficiency','Break','Break_Volume'],
    strategyTpSteps:[7,10,12],strategySlRatios:[.6,1.4],holdTimeFactor:3},
  reversal: {strategyIndicationTypes:['Trend_Fade','Break_Reversal','RSI_Band','Bollinger_Bounce'],
    strategyTpSteps:[5,8,12],strategySlRatios:[.6,1.4],holdTimeFactor:3},
}
if (!Object.hasOwn(families,family)) throw Error('Unknown strategy family')
const plans = {
  main: DEFAULT_EXEC_WINDOWS,
  legacy: {base,main:child,real:child,exec:child},
  short: {base:{long:[10],short:[0],last:[0]},main:short,real:short,exec:short},
  signed: {base:{...base,short:[4],lastOutcomes:['positive','negative']},main:signed,real:signed,exec:signed}
}
if (!Object.hasOwn(plans,plan)) throw Error('Unknown window plan')
// The historical control replaces only the floor calculation. No exchange client is constructed.
class FixedFloorReplay extends TradingEngine { stageMinimum(){return 1.10} }
const Engine = mode==='fixed'?FixedFloorReplay:TradingEngine
const engine = new Engine({...defaults,symbols,stageGateMode:'exec-branches',stageWindowScope:scope,execEndWindow:20,
  coordinations:Object.fromEntries(Object.entries(defaults.coordinations).map(([k,v])=>[k,{...v,enabled:false}])),
  catalog:{...defaults.catalog,strategyExecWindows:plans[plan],strategyStageCoordinations:{base:['normal'],main:['normal'],real:['normal'],exec:['normal']},
    strategyIndicationTypes:['Trend','Break'],strategySignalPeriods:[10],strategyEnabledRanges:['Micro','Minimal','Short'],
    strategyTpSteps:[3,5,7,10],strategySlRatios:[1],strategyExitModes:['fixed'],autoPfEnabled:false,
    takerFeePct:.05,slippagePctOfFees:10,...families[family]}})
const periods = [1,2].map(n=>({start:new Date(series[0][n*span].timestamp-60000),end:new Date(series[0][(n+1)*span-1].timestamp),
  entries:0,adds:0,exits:0,stages:{},bySymbol:{},byConfig:{},daily:{}}))
function add(rows,key,t){
  const r=rows[key]??={closes:0,wins:0,gain:0,loss:0,net:0,fees:0,peak:0,drawdown:0}
  r.closes++; r.wins+=Number(t.netPnl>0); r.net+=t.netPnl;r.fees+=t.cost
  r.gain+=Math.max(0,t.netReturnPct);r.loss+=Math.max(0,-t.netReturnPct)
  r.peak=Math.max(r.peak,r.net);r.drawdown=Math.max(r.drawdown,r.peak-r.net)
  r.pf=r.loss?r.gain/r.loss:r.gain?'no-losses':'flat'
}
// Diagnostics use only prices strictly preceding each decision. Never promote a
// failed Set. These additional filters are hypothetical subsets of funded intents.
const funded = new Map()
const markets = new Map(symbols.map((s,i)=>[s,series[i]]))
function confirmations(intent, i) {
  const sign=intent.direction==="long"?1:-1
  const side=(rows,n)=>sign*(rows[i-1].close-rows[i-n-1].close)>0
  const own=markets.get(intent.symbol)
  const tags=[]
  for(const n of [15,60,240]){
    if(side(own,n))tags.push('trend'+n)
    if(series.filter(rows=>side(rows,n)).length>=14)tags.push('breadth'+n)
  }
  if([15,60,240].every(n=>side(own,n)))tags.push('aligned')
  if([15,60,240].every(n=>!side(own,n)))tags.push('reversal')
  return tags
}
const stages=['base','main','real','exec','live']
let checked=0
engine.observeStageCloses(t=>{
  const p=periods.find(p=>t.closedAt>+p.start&&t.closedAt<=+p.end)
  if (p && t.stage==="live" && t.executed && funded.has(t.id)) {
    add(p.stages,'settled',t)
    for(const tag of funded.get(t.id))add(p.filters??={},tag,t)
  }
  if(!p)return
  if(t.stage!=='base'){
    const depth=stages.indexOf(t.stage)
    if(!t.parentPositionId || t.admission?.length!==depth)throw Error('Missing admission')
    for(let i=0;i<depth;i++){
      const proof=t.admission[i]
      const [,symbol,id,side,coord,stage]=JSON.parse(proof.laneId)
      const samePath=i===3?t.configId===id:t.configId.startsWith(id+'.'+coord+'.')
      if(!samePath||symbol!==t.symbol||side!==t.direction||stage!==stages[i]||proof.stage!==stage||
        proof.checkedAt!==t.openedAt||!proof.qualified||proof.count!==proof.required||!(proof.profitFactor>=proof.minPF))
        throw Error('Invalid stage, relation, PF or sample count')
      checked++
    }
  }
  add(p.stages,t.stage,t)
  if(t.progressionProof)add(p.stages,t.stage+'Post',t)
  if(t.stage==='live'&&t.executed){
    for(const proof of [t.executionProof?.endGate,t.executionProof?.continuation]){
      if(!proof?.qualified||proof.count!==20||proof.checkedAt!==t.openedAt||!(proof.profitFactor>=proof.minPF))
        throw Error('Invalid funding proof')
    }
    if(t.openedAt>+periods[0].start&&!funded.has(t.id))throw Error('Missing paper entry')
    if(!funded.has(t.id)||t.openedAt<=+p.start)return
    add(p.stages,'funded',t);add(p.bySymbol,t.symbol,t);add(p.byConfig,t.configId.split('.branch')[0],t)
    add(p.daily,new Date(t.closedAt-1).toISOString().slice(0,10),t)
  }
})
for(let i=0;i<3*span;i++){
  const p=periods[Math.floor(i/span)-1]
  const revision=engine.intentRevision
  for(let j=0;j<symbols.length;j++)engine.processCandles(symbols[j],[series[j][i]],{allowExecution:!!p,eventLimit:0})
  if(p&&revision!==engine.intentRevision)for(const intent of engine.pendingIntents()){
    if(intent.kind==='entry'){funded.set(intent.positionId,confirmations(intent,i));p.entries++}
    else if(funded.has(intent.positionId)){if(intent.kind==='close'){p.exits++;funded.delete(intent.positionId)}else p.adds++}
    engine.markExecution(intent.id,{status:'acknowledged'})
  }
  if((i+1)%day===0)console.error(mode,plan,(i+1)/day,p?.entries,Math.round(process.memoryUsage().heapUsed/1e6))
  if(p&&(i+1)%span===0){
    const snapshot=engine.snapshot({laneLimit:0,positionLimit:0,sharedReadOnly:true})
    p.gates=snapshot.stages.map(s=>({stage:s.stage,sets:s.validatedWindow.sets,pf:s.validatedWindow.sets?s.validatedWindow.profitFactor:null}))
    if ((p.stages.settled?.closes??0)!==p.exits) throw Error('Unreconciled simulated exits')
    p.openAtEnd=funded.size
    p.catalog=snapshot.catalogCount
    p.cumulativeProofChecks=checked
  }
}
console.log(JSON.stringify({mode,plan,family,scope,symbols,periods},null,2))
