// Exact per-symbol paper replay for a selected signed window book. No exchange client.
import { readFileSync } from 'node:fs'
import { TradingEngine, DEFAULT_ENGINE_SETTINGS as defaults } from '../core/engine.ts'
import {DEFAULT_EXEC_WINDOWS} from '../core/last-n-grid.ts'
const [, , file, coord='dca', settingsFile] = process.argv
const windows=settingsFile?JSON.parse(readFileSync(settingsFile,'utf8')):DEFAULT_EXEC_WINDOWS
const symbol=file.split('/').pop().split('.')[0]
const bars=JSON.parse(readFileSync(file,'utf8'))
if(bars.length!==43200 || bars.some((b,i)=>b.timestamp!==bars[0].timestamp+i*60000))throw Error(file)
const engine=new TradingEngine({...defaults,symbols:[symbol],stageGateMode:'exec-branches',stageWindowScope:'context',execEndWindow:20,
  coordinations:{...Object.fromEntries(Object.entries(defaults.coordinations).map(([k,v])=>[k,{...v,enabled:false}])),
    dca:{enabled:coord==='dca',steps:2,distancePct:.25,multiplier:.5}},
  catalog:{...defaults.catalog,strategyExecWindows:windows,strategyStageCoordinations:Object.fromEntries(['base','main','real','exec'].map(k=>[k,[coord]])),
    strategyIndicationTypes:['Trend','Trend_Efficiency','Break','Break_Volume','Break_Reversal','Trend_Fade'],strategySignalPeriods:[10],
    strategyEnabledRanges:['Minimal','Short'],strategyTpSteps:[7,12],strategySlRatios:[.6,1.4],strategyExitModes:['fixed'],holdTimeFactor:3,autoPfEnabled:false}})
const rows={}, stages=['base','main','real','exec','live']
let proofs=0
engine.observeStageCloses(t=>{
 if(Math.abs(t.cost-.0011*t.notional)>1e-8||Math.abs(t.netPnl-t.grossPnl+t.cost)>1e-8||Math.abs(t.netReturnPct-100*t.netPnl/t.notional)>1e-8)throw Error("Cost mismatch "+JSON.stringify(t))
 const start=(t.openedAt-bars[0].timestamp)/60000,end=(t.closedAt-bars[0].timestamp)/60000
 if(start<7200 || (start<28800 && end>=28800))return
 if(Math.abs(t.fills.reduce((sum,f)=>sum+f.price*f.quantity,0)-t.notional)>1e-8)throw Error('Fill mismatch')
 const i=stages.indexOf(t.stage)
 if(t.coordination!==coord||i>0&&(!t.parentPositionId||t.admission?.length!==i))throw Error('Missing parent')
 for(const [j,g] of (t.admission??[]).entries()){
   const [,market,id,side,c,stage]=JSON.parse(g.laneId)
   if(market!==symbol||side!==t.direction||c!==coord||stage!==stages[j]||g.stage!==stage||g.checkedAt!==t.openedAt||
      !g.qualified||g.count!==g.required||!(g.profitFactor>=g.minPF)||(j===3?id!==t.configId:!t.configId.startsWith(id+'.'+c+'.')))throw Error('Invalid relation')
   proofs++
 }
 const key=[start<28800?0:1,t.stage,t.configId.split('.branch2.')[1]].join('|')
 const r=rows[key]??={n:0,gain:0,loss:0,post:0,pg:0,pl:0,funded:0,fg:0,fl:0,net:0,fees:0,postCashGain:0,postCashLoss:0,cashGain:0,cashLoss:0,wins:0}
 r.n++;r.gain+=Math.max(t.netReturnPct,0);r.loss+=Math.max(-t.netReturnPct,0)
 if(t.progressionProof){r.postCashGain+=Math.max(t.netPnl,0);r.postCashLoss+=Math.max(-t.netPnl,0);r.post++;r.pg+=Math.max(t.netReturnPct,0);r.pl+=Math.max(-t.netReturnPct,0)}
 if(t.executed){
   if(!t.executionProof?.continuation?.qualified||!t.executionProof?.endGate?.qualified)throw Error('Unproven execution')
   r.cashGain+=Math.max(t.netPnl,0);r.cashLoss+=Math.max(-t.netPnl,0);r.wins+=Number(t.netPnl>0);r.funded++;r.fg+=Math.max(t.netReturnPct,0);r.fl+=Math.max(-t.netReturnPct,0);r.net+=t.netPnl;r.fees+=t.cost
 }
})
engine.processCandles(symbol,bars,{eventLimit:0,allowExecution:false})
const snapshot=engine.snapshot({laneLimit:0,positionLimit:0,includeLastNPolicies:true,sharedReadOnly:true})
if(engine.pendingIntents().length||snapshot.catalogCount!==24)throw Error('Invalid replay')
for(const row of snapshot.lastNPolicies){
 if(row.validSets && (!row.meetsMinPF || row.gateSamples!==row.validSets*(row.long+row.short+row.minimal)
    || row.gateProfit+1e-9<row.gateLoss*row.minPF))throw Error('Invalid validated window')
}
for(const [key,r] of Object.entries(rows)){
 if(!key.includes('|exec|'))continue
 const live=rows[key.replace('|exec|','|live|')]
 for(const field of ['funded','fg','fl','fees','net'])if(Math.abs(r[field]-(live?.[field]??0))>1e-8)throw Error('Mirror mismatch')
}
console.log(JSON.stringify({symbol,coord,proofs,rows,policies:snapshot.lastNPolicies}))
