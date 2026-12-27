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
test('two-bar Micro breakouts are causal and trend/activity variants confirm independently',()=>{
  const ready=(type:string)=>{
    const state=newSignalState()
    for(let i=0;i<24;i++)technicalSignal(state,{timestamp:i*60000,open:100,close:100,low:99.8,high:100.2,volume:10},type,10)
    return state
  }
  const candle=(close:number,low:number,high:number,volume=20)=>({timestamp:24*60000,open:100,close,low,high,volume})
  assert.equal(technicalSignal(ready('Micro_Break_2'),candle(100.3,100,100.35),'Micro_Break_2',10),'long')
  assert.equal(technicalSignal(ready('Micro_Break_2'),candle(99.7,99.65,100),'Micro_Break_2',10),'short')
  assert.equal(technicalSignal(ready('Micro_Break_2'),candle(100.19,100,100.3),'Micro_Break_2',10),undefined,'a wick through the prior channel is not a close breakout')
  assert.equal(technicalSignal(ready('Micro_ActivityBreak_2'),candle(100.3,100,100.35,12),'Micro_ActivityBreak_2',10),undefined,'activity must exceed the prior two-bar mean')
  assert.equal(technicalSignal(ready('Micro_ActivityBreak_2'),candle(100.3,100,100.35,20),'Micro_ActivityBreak_2',10),'long')
  assert.equal(technicalSignal(ready('Micro_ActivityBreak_2'),candle(99.7,99.65,100,20),'Micro_ActivityBreak_2',10),'short')
  const trend=ready('Micro_TrendBreak_2')
  for(let i=24;i<70;i++)technicalSignal(trend,{timestamp:i*60000,open:100+i*.1,close:100+i*.1,low:100+i*.1-.05,high:100+i*.1+.05,volume:10},'Micro_TrendBreak_2',10)
  const up=technicalSignal(trend,{timestamp:70*60000,open:107,close:107.4,low:107,high:107.45,volume:20},'Micro_TrendBreak_2',10)
  assert.equal(up,'long','trend combination confirms the same two-bar channel break in trend direction')
  const down=ready('Micro_TrendBreak_2')
  for(let i=24;i<70;i++)technicalSignal(down,{timestamp:i*60000,open:100-(i-24)*.1,close:100-(i-24)*.1,low:100-(i-24)*.1-.05,high:100-(i-24)*.1+.05,volume:10},'Micro_TrendBreak_2',10)
  assert.equal(technicalSignal(down,{timestamp:70*60000,open:95.2,close:95.1,low:95.05,high:95.2,volume:20},'Micro_TrendBreak_2',10),'short')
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
    const lift=tp*Number(settings.catalog.tpStepMinPfMultiplier??3)/100
    assert.ok(Math.abs(pf.base-((tp<=4?.8:1)+lift))<1e-10)
    assert.ok(pf.exec>pf.real&&pf.real>pf.main&&pf.main>pf.base)
   }
  }
 }
})
