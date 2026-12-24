import assert from "node:assert/strict"
import { test } from "node:test"
import { ConfigStageWindows } from "../core/config-stage-windows"
import { TradingEngine, validateEngineSettings } from "../core/engine"
import { DEFAULTS, flatEngineSettings, hydrate, validateConfiguration } from "../core/settings-schema"
import type { Candle, EngineState, LaneState, Stage } from "../core/types"

const symbols = ["BTC-USDT", "ETH-USDT"]
const stages: Stage[] = ["base", "main", "real", "live"]
const settings = validateEngineSettings({
  symbols, stageGateMode: "processed-sets", stageWindowScope: "config", stageMinSamples:4,
  stageLastN: { base: 4, main: 4, real: 4 }, stageMinPF: { base: 0, main: 0, real: 0 },
  catalog: { strategyEnabledRanges: ["Micro"], strategyTpSteps: [3], strategySlRatios: [1, 1.4], strategyExitModes: ["fixed"], strategyIndicationTypes: ["Trend"] },
  coordinations: { axis: {enabled:true,previous:1,last:1,outcome:"any"}, block: {enabled:true,steps:2,ratio:.2,mode:"shared"}, dca: {enabled:true,steps:2,distancePct:.1,multiplier:.2} },
})
const bars = symbols.map((_, k) => Array.from({length: 390}, (_, i): Candle => {
  const close = 100 + 9 * Math.sin(i / 5 + k * 2) + 2 * Math.sin(i / 13)
  return {timestamp: 1790000000000 + i * 60000, open:close, high:close, low:close, close, volume:100}
}))
const series = (start=0,end=390) => Object.fromEntries(symbols.map((symbol,i)=>[symbol,bars[i].slice(start,end)]))

function marketSeed() {
  const engine = new TradingEngine(settings)
  engine.processMarketCandles(series(0,320))
  return engine
}

test("pooled close counters include each settlement and exclude same-clock closes",()=>{
  const engine=marketSeed(),internal=engine as any,lanes=Object.values(internal.state.lanes) as LaneState[]
  const current=lanes.filter(lane=>internal.currentLane(lane)&&internal.stageScope(lane.config)!=="context")
  assert.ok(current.length)
  for(const lane of current){
    const key=internal.configWindowKey(lane)
    const members=current.filter(member=>internal.configWindowKey(member)===key)
    const total=members.reduce((count,member)=>count+member.closedCount,0)
    const latest=Math.max(0,...members.map(member=>member.sampleTimes?.[0]??0))
    const all=internal.configWindows.evidence(lane,Infinity,250)
    const atClock=internal.configWindows.evidence(lane,latest,250)
    const sameClock=members.reduce((count,member)=>count+(member.sampleTimes??[]).filter(at=>at>=latest).length,0)
    assert.equal(all.closedCount,total,`${lane.stage}/${lane.coordination}/${lane.direction}: lifetime pooled close count`)
    assert.equal(atClock.closedCount,total-sameClock,`${lane.stage}/${lane.coordination}/${lane.direction}: same-clock closes must be excluded`)
  }
})

test("seeded Base Set history is reconciled into its configuration window",()=>{
  const engine=marketSeed(),template=Object.values(engine.exportState().lanes)[0]
  const candidate:LaneState={...template,id:"seeded-base-set",stage:"base",samples:[],sampleTimes:[],closedCount:0}
  const windows=new ConfigStageWindows()
  windows.add(candidate,"base-config/normal/long")
  candidate.samples=[3,-1]
  candidate.sampleTimes=[300,100]
  candidate.closedCount=3
  windows.sync(candidate)
  const evidence=windows.evidence(candidate,Infinity,3)
  assert.deepEqual(evidence?.samples,[3,-1])
  assert.equal(evidence?.closedCount,3,"bulk-copied lifetime closes are counted once")
  assert.equal(windows.evidence(candidate,300,3)?.closedCount,2,"the close at the decision clock stays unavailable")
})

test("Exec branch config windows pool symbols by configuration and direction while preserving exact lanes", () => {
  const engine=new TradingEngine({
    ...settings, symbols, stageGateMode:"exec-branches", stageWindowScope:"config",
    stageMinPF:{base:1,main:1,real:1},stageLastN:{base:4,main:3,real:4},
    catalog:{...settings.catalog, strategyExecWindows:undefined},
  })
  const config=(engine as any).configs[0]
  assert.ok(config)
  assert.equal((engine as any).stageScope(config),"config","branch config scope pools the configuration tape")
  const lane=(symbol:string,direction:"long"|"short")=>(engine as any).lane(symbol,config,direction,"normal","main") as LaneState
  const btc=lane("BTC-USDT","long"), eth=lane("ETH-USDT","long"), short=lane("ETH-USDT","short")
  const key=(value:LaneState)=>(engine as any).configWindowKey(value)
  assert.equal(key(btc),key(eth),"same config, coordination, stage and direction pool across symbols")
  assert.notEqual(key(eth),key(short),"long and short tapes stay independent")
  btc.samples=[3,2];btc.sampleTimes=[300,100];btc.closedCount=2;eth.samples=[1];eth.sampleTimes=[200];eth.closedCount=1
  const pooled=(engine as any).configWindows.evidence(btc,Infinity,3).samples
  assert.deepEqual(pooled,[3,1,2])
  const laneWindow=(engine as any).stageWindow(btc,"main",Infinity)
  assert.equal(laneWindow.qualified,false,"a pooled configuration cannot validate a Set with only two own closes")
  assert.equal(laneWindow.count,2,"the reported PF uses only this Set's own closes")
  assert.equal(laneWindow.configWindow?.count,3,"the pooled evidence remains supplemental for the explicitly selected config scope")
  assert.equal(laneWindow.configWindow?.qualified,false,"the pooled window also respects the minimum evidence floor")
  assert.deepEqual((engine as any).configWindows.evidence(short,Infinity,3).samples,[])

  const autoPfEngine=new TradingEngine({
    ...settings,symbols,stageGateMode:"exec-branches",stageWindowScope:"config",stageMinSamples:3,
    stageMinPF:{base:1,main:1,real:1},stageLastN:{base:4,main:3,real:4},
    catalog:{...settings.catalog,autoPfEnabled:true,autoPfMode:"set-history",autoPfFallback:1,autoPfMinSamples:3,
      autoPfHistory:3,autoPfAdjustment:.75,autoPfMax:2,autoPfRecalcEvery:1,strategyExecWindows:undefined},
  })
  const autoConfig=(autoPfEngine as any).configs[0]
  const autoLane=(symbol:string)=>(autoPfEngine as any).lane(symbol,autoConfig,"long","normal","main") as LaneState
  const a=autoLane(symbols[0]),b=autoLane(symbols[1])
  a.samples=[3,-1,-1];a.sampleTimes=[600,300,100];a.closedCount=3
  b.samples=[1,2,-1];b.sampleTimes=[500,400,200];b.closedCount=3
  const pooledAuto=(autoPfEngine as any).stageWindow(a,"main",Infinity)
  assert.deepEqual(pooledAuto.autoPf,{mode:"fallback",samples:0},"the Set's reported Auto PF comes from its own history")
  assert.deepEqual(pooledAuto.configWindow?.autoPf,{mode:"set-history",samples:3,profit:0,loss:3})
  assert.ok(pooledAuto.minPF<pooledAuto.configWindow.minPF,"the Set's own floor remains independent")
  assert.equal(pooledAuto.configWindow?.minPF,1.75,"pooled Auto PF is supplemental and independently calculated")
})

test("config windows select strictly earlier, newest own closes with stable ties and isolate sibling policies", () => {
  const engine = marketSeed()
  const template = Object.values(engine.exportState().lanes)[0]
  const lane = (id:string,samples:number[],sampleTimes?:number[]):LaneState => ({...template,id,samples,sampleTimes,closedCount:samples.length})
  const a = lane("a",[5,0,-2],[50,40,10]), b = lane("b",[8,4,-1],[60,40,20])
  const legacy = lane("legacy",[]), adjacent = lane("other",[199],[45])
  const book = new ConfigStageWindows()
  book.add(b,"group");book.add(a,"group");book.add(legacy,"group");book.add(adjacent,"other-stage-or-policy")
  assert.deepEqual(book.evidence(a,40,5)?.samples,[-1,-2])
  assert.deepEqual(book.evidence(b,60,4)?.samples,[5,0,4,-1])
  assert.deepEqual(book.evidence(adjacent,Infinity,4)?.samples,[199])
  a.samples.unshift(-12);a.sampleTimes!.unshift(70);book.settled(a,70)
  assert.deepEqual(book.evidence(b,Infinity,3)?.samples,[-12,8,5])
  const corrupt = lane("corrupt",[1,2],[1,2]);book.add(corrupt,"group")
  assert.deepEqual(book.evidence(a,Infinity,3)?.samples,[NaN])
})

test("pooled stage progression preserves independent Set lineage, causal replay and restart order", () => {
  const engine = new TradingEngine(settings)
  engine.processMarketCandles(series())
  const expected = engine.exportState()
  const partial = new TradingEngine(settings)
  partial.processMarketCandles(series(0,180))
  const restored = TradingEngine.fromSerialized(partial.serializeState())
  restored.processMarketCandles(Object.fromEntries(Object.entries(series(180)).reverse()))
  const withoutStart = ({startedAt: _startedAt,...rest}:EngineState) => rest
  assert.deepEqual(withoutStart(restored.exportState()),withoutStart(expected))
  assert.throws(()=>engine.processMarketCandles({...series(0,1),"ETH-USDT":[bars[1][1],bars[1][0]]}),/unsorted/)
  assert.deepEqual(engine.exportState(),expected)
  const live = Object.values(expected.lanes).filter(lane=>lane.stage==="live")
  assert.deepEqual(new Set(live.map(lane=>lane.coordination)),new Set(["normal","axis","block","dca"]))
  for (const lane of live) {
    assert.equal(lane.parentProof?.length,3)
    for (const [index, proof] of lane.parentProof!.entries()) {
      const parent = expected.lanes[proof.laneId]
      assert.ok(parent)
      assert.deepEqual([parent.symbol,parent.direction,parent.configId,parent.coordination,parent.stage],
        [lane.symbol,lane.direction,lane.configId,lane.coordination,stages[index]])
      assert.equal(proof.windowScope,"config")
    }
  }
  const base = engine.snapshot().stages[0]
  assert.ok(base.validatedWindow!.sets>0)
  assert.equal(base.currentQualified,base.validatedWindow!.sets,"each qualifying market keeps its own PF evidence")
  assert.ok(base.validatedWindow!.configWindow!.sets<base.validatedWindow!.sets,"only the supplementary pooled result is deduplicated")
  assert.equal(base.validatedWindow!.samples,4*base.validatedWindow!.sets)
  assert.ok(Object.values(expected.lanes).some(lane=>lane.sampleTimes?.length===5),"retain the prior Last-N when the newest close is simultaneous")
})

test("market replay rejects a second batch with an unseen earlier or same-clock symbol",()=>{
  const engine=new TradingEngine(settings)
  engine.processMarketCandles({"BTC-USDT":bars[0].slice(0,2)})
  const checkpoint=engine.serializeState()
  assert.throws(()=>engine.processMarketCandles({"ETH-USDT":bars[1].slice(1,3)}),/overlaps the decision clock/)
  assert.equal(engine.serializeState(),checkpoint)
})

for (const scope of ["context", "both"] as const) {
  test(`${scope} stage and Axis admission use strictly prior exact-lane closes`, () => {
    const engine = new TradingEngine({
      ...settings, symbols: [symbols[0]], stageMinSamples:1, stageWindowScope: scope,
      stageLastN: {base: 1, main: 1, real: 1},
    })
    const closes = new Map<string, number[]>()
    for (const bar of bars[0].slice(0, 240)) {
      for (const event of engine.processCandles(symbols[0], [bar])) {
        if (event.type !== "closed") continue
        const times = closes.get(event.laneId) ?? []
        times.push(event.timestamp)
        closes.set(event.laneId, times)
      }
    }

    const lanes = Object.values(engine.exportState().lanes)
    const derived = lanes.filter(lane => lane.coordination === "normal" && lane.stage !== "base")
    const axis = lanes.filter(lane => lane.coordination === "axis" && lane.admittedAt)
    assert.ok(derived.some(lane => lane.stage === "live"))
    assert.ok(axis.some(lane => lane.stage === "real"))
    for (const lane of derived) {
      const proof = lane.parentProof!.at(-1)!
      const prior = closes.get(proof.laneId)?.filter(time => time < proof.checkedAt) ?? []
      assert.ok(prior.length >= proof.required, `${lane.stage} used a same-clock exact parent close`)
    }
    for (const lane of axis) {
      const referenceStage = lane.stage === "live" ? "real" : lane.stage
      const reference = lanes.find(source => source.stage === referenceStage &&
        source.coordination === "normal" && source.configId === lane.configId && source.direction === lane.direction)
      const prior = closes.get(reference!.id)?.filter(time => time < lane.admittedAt!) ?? []
      assert.ok(prior.length >= 2, `Axis ${lane.stage} used a same-clock reference close`)
    }
  })
}

test("a legacy checkpoint keeps its exact evidence when strictly later bars arrive", () => {
  const selected = { ...settings, symbols: [symbols[0]], stageWindowScope: "context" as const }
  const engine = new TradingEngine(selected)
  engine.processCandles(symbols[0], bars[0].slice(0, 180))
  const legacy = engine.exportState()
  for (const lane of Object.values(legacy.lanes)) delete lane.sampleTimes
  const restored = new TradingEngine(selected, legacy)
  const remaining = bars[0].slice(180)
  assert.deepEqual(restored.processCandles(symbols[0], remaining), engine.processCandles(symbols[0], remaining))
})

test("a passing pooled Real window cannot replace exact Real promotion evidence", () => {
  const engine = marketSeed()
  let state = engine.exportState()
  const openLive = () => Object.values(state.lanes).find(lane=>lane.stage==="live"&&lane.coordination==="normal"&&lane.open)
  for(let i=320;!openLive()&&i<350;i++){
    engine.processMarketCandles(series(i,i+1));state=engine.exportState()
  }
  const live = openLive()
  assert.ok(live?.open)
  const real = Object.values(state.lanes).find(lane=>lane.open?.id===live.open!.parentPositionId)
  assert.ok(real)
  const neighbor = Object.values(state.lanes).find(lane=>lane.stage==="real"&&lane.id!==real.id&&lane.configId===real.configId&&lane.coordination===real.coordination&&(lane.sampleTimes?.length??0)>=4)
  assert.ok(neighbor)
  const times = [1,2,3,4].map(n=>state.updatedAt-n*60000)
  real.sampleTimes=times;real.samples=[2,2,2,2]
  live.open.executionEligible=true
  const eligible = new TradingEngine(settings,state)
  assert.equal(eligible.isLiveIntentEligible(live.open.id),true)
  assert.equal(eligible.isLiveIntentEligible(live.open.id,times[0]),false)
  assert.equal(eligible.isLiveIntentEligible(live.open.id,times[0]+1),true)
  real.sampleTimes=[];real.samples=[]
  neighbor.sampleTimes=times;neighbor.samples=[2,2,2,2]
  const check = new TradingEngine(settings,state)
  assert.equal(check.snapshot().lanes.find(lane=>lane.id===real.id)?.qualified,false,"a sibling's four pooled closes do not validate the exact Real Set")
  assert.equal(check.isLiveIntentEligible(live.open.id),false)
})

test("Micro override requires both windows and setting edits cannot reuse derived Sets", () => {
  const engine=marketSeed()
  const before=engine.exportState()
  engine.updateSettings({microStageWindowScope:"both"})
  engine.processMarketCandles(series(320))
  const newMain=engine.snapshot().lanes.filter(lane=>lane.stage==="main"&&lane.current)
  assert.ok(newMain.length)
  assert.ok(newMain.every(lane=>!before.lanes[lane.id]&&lane.windowScope==="both"&&lane.configWindow))
  assert.deepEqual(Object.values(engine.exportState().lanes).filter(lane=>lane.stage==="base").map(lane=>lane.id),
    Object.values(before.lanes).filter(lane=>lane.stage==="base").map(lane=>lane.id))
  const form=flatEngineSettings(engine.settings,{symbolCount:2,historyCandles:100})
  form.baseProfitFactor=1;form.mainProfitFactor=1;form.realProfitFactor=1
  const flat=validateConfiguration(form)
  assert.equal(flat.stageWindowScope,"config");assert.equal(flat.microStageWindowScope,"both")
  assert.throws(()=>validateConfiguration({stageWindowScope:"other"},{partial:true}),/stageWindowScope/)
})

test("new and implicit Exec settings isolate every market lane unless pooling is explicitly selected",()=>{
  assert.equal(validateEngineSettings().stageWindowScope,"context")
  assert.equal(validateEngineSettings({stageGateMode:"exec-branches"}).stageWindowScope,"context")
  assert.equal(validateEngineSettings({stageGateMode:"exec-branches",stageWindowScope:"config"}).stageWindowScope,"config")
  assert.equal(validateConfiguration(DEFAULTS).stageWindowScope,"shared","new connections")
  assert.equal(hydrate({holdTimeFactor:"1"}).stageWindowScope,"context","saved settings without a scope")
})
