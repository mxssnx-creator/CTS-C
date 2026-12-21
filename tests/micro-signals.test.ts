import assert from 'node:assert/strict'
import { test } from 'node:test'
import { technicalSignal } from '../core/technical-signals'
import { newSignalState } from '../core/replay'
import { generateStrategyCatalog } from '../core/catalog'

test('Micro wick and drive require prior volatility, volume and the correct extreme',()=>{
  const ready=newSignalState()
  for(let i=0;i<24;i++)technicalSignal(ready,{timestamp:i*60000,open:100,close:100,low:99.7,high:100.3,volume:10},'Micro_Wick',20)
  const read=(type:string,close:number,low:number,high:number,volume=20)=>technicalSignal(structuredClone(ready),
    {timestamp:24*60000,open:100,close,high,low,volume},type,20)
  assert.equal(read('Micro_Wick',100.1,99,100.2),'long')
  assert.equal(read('Micro_Wick',99.9,99.8,101),'short')
  assert.equal(read('Micro_Wick',99.9,99.8,101,5),undefined)
  assert.equal(read('Micro_Drive',101,99.9,101.1),'long')
  assert.equal(read('Micro_Drive',99,98.9,100.1),'short')
  assert.equal(read('Micro_Drive',100.1,99,100.2),undefined)
})
test('TP1 and SL1 each add one full step to the round trip, with separate sources',()=>{
  const rows=generateStrategyCatalog('micro',{strategyGeometry:'steps',strategyIndicationTypes:['Micro_Wick','Micro_Drive'],
    strategyEnabledRanges:['Micro'],strategyRangeTpSteps:{Micro:[1]},strategyRangeSlSteps:{Micro:[1]},
    strategySignalPeriods:[20],strategySignalTimeframes:[1],strategyExitModes:['fixed'],stepAddsCosts:true})
  assert.equal(new Set(rows.map(r=>r.id)).size,2)
  for(const r of rows){
    assert.ok(Math.abs(r.takeprofit*100-r.roundTripCostPct!-.1)<1e-10)
    assert.ok(Math.abs(r.stoploss*100-r.roundTripCostPct!-.1)<1e-10)
  }
})

import allTight from '../research-data/all-tight-steps.json'
import { DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG } from '../core/engine'
import { applyFlatSettings } from '../core/flat-settings'
import { progressiveStagePfFloors } from '../core/stage-pf'

test('All 19 tight range and step pairs have distinct source IDs, native caps and progressive floors',()=>{
 const {settings}=applyFlatSettings({...DEFAULT_ENGINE_SETTINGS,catalog:structuredClone(STEP_ENGINE_CATALOG)},allTight,{symbolCount:30,historyCandles:24480})
 const rows=generateStrategyCatalog('tight',settings.catalog)
 assert.equal(new Set(rows.map(c=>c.id)).size,57)
 for(const [range,start,end,minutes] of [['Micro',1,6,15],['Minimal',5,10,30],['Short',8,14,60]] as const){
  for(let tp=start;tp<=end;tp++){
   const group=rows.filter(c=>c.tpStep===tp&&c.range===range)
   assert.equal(new Set(group.map(c=>c.type)).size,3)
   for(const c of group){
    assert.equal(c.maxHoldMinutes,minutes)
    assert.equal(c.adaptiveTiming,true)
    assert.equal(c.autoPfPolicy?.recalcEvery,32)
    const pf=progressiveStagePfFloors(c,settings)
    assert.ok(Math.abs(pf.base-(1+tp*.02))<1e-10)
    assert.ok(pf.exec>pf.real&&pf.real>pf.main&&pf.main>pf.base)
   }
  }
 }
})
