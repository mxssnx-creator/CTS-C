import assert from "node:assert/strict"
import { test } from "node:test"
import { coolingDown, newTiming, settleTiming } from "../core/set-timing"
import { generateStrategyCatalog } from "../core/catalog"
import { compactLaneV4, expandLaneV4 } from "../core/lane-checkpoint-codec"
import { applyFlatSettings } from "../core/flat-settings"
import { DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG, TradingEngine } from "../core/engine"
import { flatEngineSettings } from "../core/settings-schema"
import preset from "../research-data/qualified-trend.json"

test("Only a full batch can adjust the next hold and the appropriate outcome cooldown",()=>{
  const t=newTiming(30), sibling=newTiming(30)
  const trade=(i:number)=>settleTiming(t,30,7,(1+3*i)*60000,(3+3*i)*60000,i%2 ? -1 : 1)
  for(let i=0;i<31;i++)trade(i)
  assert.equal(t.hold,30)
  assert.equal(t.winPause,0)
  trade(31)
  assert.equal(t.hold,15)
  assert.equal(t.winPause,5)
  assert.equal(t.lossPause,0)
  assert.equal(coolingDown(t,t.lastClose+60000),false)
  trade(32)
  assert.equal(coolingDown(t,t.lastClose+60000),true)
  assert.equal(coolingDown(t,t.lastClose+300000),false)
  assert.deepEqual(sibling,newTiming(30))
})

test("Loss pauses expire, sparse wins recover the cap and long gaps release the pause",()=>{
  const t=newTiming(15)
  for(let i=0;i<32;i++)settleTiming(t,15,3,(1+2*i)*60000,(2+2*i)*60000,-1)
  assert.equal(t.lossPause,3)
  assert.equal(t.winPause,0)
  assert.equal(t.hold,15)
  for(let i=0;i<32;i++)settleTiming(t,15,3,(100+6*i)*60000,(102+6*i)*60000,-1)
  assert.equal(t.lossPause,0)
})

test("Step timing changes catalog identity, survives compact checkpoints and keeps symbols and TPs isolated",()=>{
  const control={symbolCount:2,historyCandles:3000}
  const {settings}=applyFlatSettings({...DEFAULT_ENGINE_SETTINGS,symbols:["BTC-USDT","ETH-USDT"],catalog:structuredClone(STEP_ENGINE_CATALOG)},
    {...preset,adaptiveSetTiming:true,autoPfRecalcEvery:32},control)
  assert.equal(flatEngineSettings(settings,control).adaptiveSetTiming,true)
  const ids=new Set(generateStrategyCatalog("test",{...settings.catalog,adaptiveSetTiming:false}).map(c=>c.id))
  assert.ok(generateStrategyCatalog("test",settings.catalog).every(c=>!ids.has(c.id)))
  const engine=new TradingEngine(settings)
  const bars=Array.from({length:3000},(_,i)=>{
    const close=100+3*Math.sin(i/15)+Math.sin(i/5)
    return {timestamp:1700000040000+i*60000,open:close,close,high:close,low:close,volume:100}
  })
  for(const s of settings.symbols)engine.processCandles(s,bars,{eventLimit:0})
  const lanes=Object.values(engine.exportState().lanes).filter(l=>l.timing)
  assert.equal(new Set(lanes.map(l=>l.symbol)).size,2)
  assert.equal(new Set(lanes.map(l=>l.config.tpStep)).size,4)
  assert.equal(new Set(lanes.map(l=>l.timing)).size,lanes.length)
  for(const lane of lanes){
    assert.equal(lane.timing!.count,lane.closedCount%32)
    assert.deepEqual(expandLaneV4(JSON.parse(JSON.stringify(compactLaneV4(lane))),lane.id,lane.config).timing,lane.timing)
  }
})

test("TP timing keeps fixed holds and directional pauses through restart without changing siblings",()=>{
  const control={symbolCount:1,historyCandles:3000}
  const timingByTp={"Short:10":{max:7,winPause:3,lossPause:9},"Short:12":{max:"auto"}}
  const base={...DEFAULT_ENGINE_SETTINGS,symbols:["BTC-USDT"],catalog:structuredClone(STEP_ENGINE_CATALOG)}
  const {settings}=applyFlatSettings(base,{...preset,timingByTp},control)
  assert.deepEqual(flatEngineSettings(settings,control).timingByTp,timingByTp)
  for(const row of [{"Short:10":{max:0}},{"Short:10":{lossPause:-1}},{"Micro:40":{max:1}}])
    assert.throws(()=>applyFlatSettings(base,{...preset,timingByTp:row},control))
  const engine=new TradingEngine(settings)
  const bars=Array.from({length:1400},(_,i)=>{
    const close=100+3*Math.sin(i/15)+Math.sin(i/5)
    return {timestamp:1700000040000+i*60000,open:close,close,high:close,low:close,volume:100}
  })
  engine.processCandles("BTC-USDT",bars,{eventLimit:0})
  const restored=TradingEngine.fromOwnedCheckpoint(engine.exportState())
  const lanes=Object.values(restored.exportState().lanes).filter(l=>l.stage==="base"&&l.closedCount)
  const fixed=lanes.filter(l=>l.config.tpStep===10)
  assert.deepEqual(new Set(fixed.map(l=>l.direction)),new Set(["long","short"]))
  for(const lane of fixed)assert.deepEqual([lane.timing?.hold,lane.timing?.winPause,lane.timing?.lossPause],[7,3,9])
  assert.ok(lanes.some(l=>l.config.tpStep===12&&l.timing))
  assert.ok(lanes.some(l=>l.config.tpStep===16&&!l.timing))
})
