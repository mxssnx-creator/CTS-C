import {test} from 'node:test'
import assert from 'node:assert/strict'
import {portedStates,StreamMath} from './index.ts'
import {ENSEMBLE_SOURCES,ensembleUsesBtc} from './ensemble-sources.ts'
import {generateStrategyCatalog} from '../../core/catalog'

const dt=60_000,base=1_790_000_000_000
const prices=Array.from({length:400},(_,i)=>100*Math.exp(.012*Math.sin(i/6)+.02*Math.sin(i/37)+i*.0001))
const rows=(delay=0)=>prices.map((p,i)=>{const close=prices[Math.max(0,i-delay)],open=prices[Math.max(0,i-delay-1)];return {timestamp:base+i*dt,close,open,high:Math.max(close,open)*1.002,low:Math.min(close,open)*.998,volume:20+15*Math.abs(Math.sin(i/3))}})
const ids=ENSEMBLE_SOURCES.map(s=>s.id),btcIds=ids.filter(ensembleUsesBtc),local=ids.filter(x=>!ensembleUsesBtc(x))
test('all ensemble sources are individually selectable and cover Micro through Long TP steps',()=>{
 const catalog=generateStrategyCatalog('ensemble',{strategyGeometry:'steps',strategyIndicationTypes:['Tactic'],strategyIndicationSources:ids,strategyEnabledRanges:['Micro','Minimal','Short','Normal','Long'],strategyRangeTpSteps:{Micro:[1,2,3,4,5],Minimal:[6,7,8,9,10],Short:[11,12,13,14],Normal:[15,16,17,18,19,20],Long:[21,22,23,24,25,26,27,28,29,30]},strategyRangeSlSteps:{Micro:[1],Minimal:[3],Short:[4],Normal:[6],Long:[10]},strategySignalTimeframes:[1],strategyExitModes:['fixed']})
 assert.equal(catalog.length,ids.length*30)
 for(const id of ids)assert.equal(new Set(catalog.filter(x=>x.indicationSourceId===id).map(x=>x.tpStep)).size,30)
})
test('local combinations are causal, stream-equivalent and reject gaps / unsupported frames',()=>{
 const bars=rows(),full=portedStates('X-USDT',1,bars,local).states,stream=new StreamMath()
 for(const n of [65,110,220,400]){
  const partial=portedStates('X-USDT',1,bars.slice(0,n),local,[],stream).states
  for(const id of local)assert.deepEqual(partial[id],full[id].slice(0,n))
 }
 const gap=bars.filter((_,i)=>i!==220),out=portedStates('X-USDT',1,gap,local).states
 for(const id of local){assert.ok(out[id].slice(220,260).every(x=>x===0));assert.equal(portedStates('X-USDT',30,bars,[id]).available[id],false)}
 assert.ok(local.some(id=>full[id].some(x=>x!==0)))
})
test('BTC sources use only strictly preceding aligned bars and fail closed for absent/stale BTC',()=>{
 const bars=rows(3),btc=rows(),peer={symbol:'BTC-USDT',bars:btc}
 const result=portedStates('X-USDT',1,bars,btcIds,[peer]),missing=portedStates('X-USDT',1,bars,btcIds)
 assert.ok(btcIds.every(id=>!missing.available[id]&&missing.states[id].every(x=>x===0)))
 for(const n of [80,170,290]){
  const prefix=portedStates('X-USDT',1,bars.slice(0,n),btcIds,[{...peer,bars:btc.slice(0,n-1)}])
  for(const id of btcIds)assert.deepEqual(prefix.states[id],result.states[id].slice(0,n))
 }
 const stale=portedStates('X-USDT',1,bars,btcIds,[{...peer,bars:btc.slice(0,180)}])
 for(const id of btcIds){assert.ok(stale.states[id].slice(181).every(x=>x===0));assert.equal(portedStates('BTC-USDT',1,btc, [id]).available[id],false)}
})
