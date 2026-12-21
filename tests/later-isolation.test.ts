import { test } from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG, TradingEngine } from "../core/engine"
import { applyFlatSettings } from "../core/flat-settings"
import { signedWindow as w } from "../core/last-n-grid"
import preset from "../research-data/CTS-C-Cash-L5-S-1.json"

const symbol="BTC-USDT"
const bars=Array.from({length:360},(_,i)=>{
 const close=100*1.009**i
 return {timestamp:1790000000000+60000*i,close,high:close,low:close,open:close,volume:10}
})
function setup(multi:boolean){
 const strategyExecWindows=Object.fromEntries(["base","main","real","exec"].map(stage=>[stage,{
  selected:multi?[w(0,0,0),stage==="base"?w(10,0,0):w(0,4,0)]:[w(0,0,0)]
 }]))
 return applyFlatSettings({...DEFAULT_ENGINE_SETTINGS,symbols:[symbol],catalog:structuredClone(STEP_ENGINE_CATALOG)},{
  ...preset,execEndShort:0,strategyExecWindows,strategyIndicationTypes:["Trend"],strategyEnabledRanges:["Micro","Minimal"],
  strategyRangeTpSteps:{Micro:[5],Minimal:[5]},strategyRangeSlSteps:{Micro:[2],Minimal:[3]}
 },{symbolCount:1,historyCandles:3000}).settings
}

test("measured Base sets inherit the seed scale while child sets use fresh budgets and closed entries",()=>{
 const settings=setup(true)
 let e=new TradingEngine(settings)
 let offset=0
 while(offset<bars.length){
  e.processCandles(symbol,[bars[offset++]])
  if(Object.values(e.exportState().lanes).some(l=>l.baseObservation&&l.closedCount===3))break
 }
 assert.ok(offset<bars.length)
 const probe=Object.values(e.exportState().lanes).find(l=>l.baseObservation&&l.closedCount===3)!
 assert.ok(probe.cashPfBudget)
 e=new TradingEngine(settings,e.exportState())
 e.updateSettings({baseNotional:settings.baseNotional*2})
 const seen=new Set(Object.values(e.exportState().lanes).filter(l=>l.stage!=="base"&&l.closedCount>0).map(l=>l.id))
 e.observeStageCloses(t=>{
  if(t.stage==="base"||seen.has(t.laneId))return
  seen.add(t.laneId)
  const l=e.exportState().lanes[t.laneId]
  assert.equal(l.closedCount,1)
  assert.equal(l.samples.length,1)
  assert.equal(t.parentPositionId,t.admission!.at(-1)!.laneId+"@"+t.openedAt)
 })
 e.processCandles(symbol,bars.slice(offset,130))
 const all=Object.values(e.exportState().lanes)
 const measured=all.find(l=>l.stage==="base"&&l.config.branch?.windows?.base?.long===10&&l.config.range===probe.config.range)!
 assert.equal(measured.cashPfBudget,probe.cashPfBudget)
 assert.equal(seen.size,88)
 const main=all.find(l=>l.stage==="main"&&l.parentProof![0].laneId===measured.id)!
 assert.equal(main.cashPfBudget,2*probe.cashPfBudget)
 assert.ok(main.closedCount<measured.closedCount)
})

test("sibling windows do not change direct results, duplicate parents, or mix retired pairs into current later PF",()=>{
 const e=new TradingEngine(setup(true)),solo=new TradingEngine(setup(false))
 for(const engine of [e,solo])engine.processCandles(symbol,bars)
 const all=e.exportState().lanes
 for(const l of Object.values(solo.exportState().lanes)){
  const current=all[l.id]
  assert.deepEqual(current.samples,l.samples)
  assert.deepEqual(current.postStage,l.postStage)
  assert.deepEqual(current.executed,l.executed)
 }
 const before=e.snapshot().stages[0]
 assert.deepEqual(before.currentPostStage,before.postStage)
 assert.equal(before.currentLaterByRange!.length,2)
 assert.equal(before.currentLaterByRange!.reduce((n,r)=>n+r.later.closed,0),before.postStage!.closed)
 const cfg=setup(true).catalog
 e.updateSettings({catalog:{...cfg,strategyEnabledRanges:["Micro"]}})
 const after=e.snapshot().stages[0]
 assert.deepEqual(after.postStage,before.postStage)
 assert.deepEqual(after.currentLaterByRange,before.currentLaterByRange!.filter(r=>r.range==="Micro"))
 assert.deepEqual(after.currentPostStage,after.currentLaterByRange![0].later)
})
