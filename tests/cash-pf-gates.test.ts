import { test } from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine } from "../core/engine"
import { applyFlatSettings } from "../core/flat-settings"
import { flatEngineSettings } from "../core/settings-schema"
import { generateStrategyCatalog } from "../core/catalog"
import type { ClosedTrade } from "../core/types"

test("cash gates preserve DCA exposure through size changes and restart without rewriting trade returns",()=>{
 const symbol="BTC-USDT"
 const control={symbolCount:1,historyCandles:3000}
 const {settings}=applyFlatSettings({...DEFAULT_ENGINE_SETTINGS,symbols:[symbol]},{
  stageGateMode:"processed-sets",cashPfGates:true,execEndShort:-4,variantDcaEnabled:true,dcaDistancePct:.05,
  strategyGeometry:"steps",strategyIndicationTypes:["Trend"],strategySignalPeriods:[10],strategyEnabledRanges:["Short"],
  strategyRangeTpSteps:{Short:[12]},strategyRangeSlSteps:{Short:[8]},strategyExitModes:["fixed"],
  axisPrevEnabled:false,variantBlockEnabled:false,relateEnabled:false
 },control)
 assert.equal(flatEngineSettings(settings,control).cashPfGates,true)
 assert.equal(flatEngineSettings(settings,control).execEndShort,-4)
 const [config]=generateStrategyCatalog("test",settings.catalog)
 assert.notEqual(config.id,generateStrategyCatalog("test",{...settings.catalog,cashPfGates:false})[0].id)
 const bars=Array.from({length:1400},(_,i)=>{
  const price=100+1.6*Math.sin(i/9)
  return {timestamp:1790000000000+i*60000,open:price,close:price,high:price,low:price,volume:10}
 })
 let engine=new TradingEngine(settings)
 const closed:Readonly<ClosedTrade>[]=[]
 engine.observeStageCloses(t=>closed.push(t))
 engine.processCandles(symbol,bars.slice(0,700))
 const state=engine.exportState()
 const lane=Object.values(state.lanes).find(l=>l.coordination==="dca"&&l.stage==="base"&&l.cashPfBudget)
 assert.ok(lane?.cashPfBudget)
 engine=new TradingEngine(settings,state)
 engine.updateSettings({baseNotional:settings.baseNotional*2})
 engine.observeStageCloses(t=>closed.push(t))
 engine.processCandles(symbol,bars.slice(700))
 const restored=engine.exportState().lanes[lane.id]
 assert.equal(restored.cashPfBudget,lane.cashPfBudget)
 const own=closed.filter(t=>t.laneId===lane.id).reverse()
 assert.ok(own.some(t=>t.fills.length>1))
 assert.ok(own[0].openedAt>=bars[700].timestamp)
 for(const [i,sample] of restored.samples.entries()){
  const t=own[i]
  assert.ok(Math.abs(sample-t.netPnl*100/lane.cashPfBudget)<1e-8)
  assert.ok(Math.abs(t.netReturnPct-t.netPnl*100/t.notional)<1e-8)
 }
})

import cash5 from "../research-data/CTS-C-Cash-L5-S-1.json"
import cash10 from "../research-data/CTS-C-Cash-L10-S-2.json"
import { DEFAULTS, validateConfiguration } from "../core/settings-schema"
import { endSamples } from "../core/tp-end"

test("cash research drafts keep independent TP overrides, DCA size and Live Long 5",()=>{
 for(const [preset,long,short] of [[cash5,5,-1],[cash10,10,-2]] as const){
  const imported=validateConfiguration(preset,{partial:true})
  const draft=validateConfiguration({...DEFAULTS,...imported},{formNumbers:true})
  const {settings}=applyFlatSettings(DEFAULT_ENGINE_SETTINGS,draft,{symbolCount:50,historyCandles:28800})
  const configs=generateStrategyCatalog("test",settings.catalog)
  assert.equal(configs.length,57)
  assert.equal(settings.execEndShort,short)
  assert.equal(settings.coordinations.dca.enabled,true)
  assert.equal(settings.coordinations.dca.steps,2)
  assert.equal(settings.coordinations.dca.multiplier,2)
  assert.equal(settings.coordinations.dca.distancePct,.15)
  for(const config of configs){
   assert.equal(config.cashPfGates,true)
   assert.equal(endSamples(settings,config,"exec"),long+Math.abs(short))
   assert.equal(endSamples(settings,config,"live"),5)
  }
  assert.equal(DEFAULT_ENGINE_SETTINGS.execEndShort,undefined)
 }
})
