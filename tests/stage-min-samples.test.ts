import assert from "node:assert/strict"
import { test } from "node:test"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine, validateEngineSettings, windowMetrics } from "../core/engine"
import { checkExecWindows, signedWindow, execBlockPolicy } from "../core/last-n-grid"
import { DEFAULTS, flatEngineSettings, hydrate, validateConfiguration } from "../core/settings-schema"

const symbol="BTC-USDT"
const direct={selected:[signedWindow(0,0,0)]}
const directWindows=checkExecWindows({base:direct,main:direct,real:direct,exec:direct})
const bars=Array.from({length:420},(_,i)=>{
  const close=100*1.006**i
  return {timestamp:1790000000000+i*60_000,open:close,high:close,low:close,close,volume:1}
})
const cfg=()=>validateEngineSettings({
  ...DEFAULT_ENGINE_SETTINGS,symbols:[symbol],stageGateMode:"exec-branches",stageWindowScope:"context",
  stageMinSamples:12,stageMinPF:{base:1,main:1,real:1},execEndWindow:0,
  coordinations:{axis:{...DEFAULT_ENGINE_SETTINGS.coordinations.axis,enabled:false},block:{...DEFAULT_ENGINE_SETTINGS.coordinations.block,enabled:false},
    dca:{...DEFAULT_ENGINE_SETTINGS.coordinations.dca,enabled:false},relate:{...DEFAULT_ENGINE_SETTINGS.coordinations.relate!,enabled:false}},
  catalog:{...DEFAULT_ENGINE_SETTINGS.catalog,strategyEnabledRanges:["Micro"],strategyIndicationTypes:["Trend"],strategySignalPeriods:[10],
    strategyTpSteps:[3],strategySlRatios:[1],strategyExitModes:["fixed"],autoPfEnabled:false,strategyExecWindows:directWindows},
})

test("the 12-close PF minimum is saved, validated and retained by flat settings",()=>{
  assert.equal(DEFAULT_ENGINE_SETTINGS.stageMinSamples,12)
  assert.equal(DEFAULTS.stageMinSamples,12)
  assert.equal(hydrate({}).stageMinSamples,12)
  assert.equal(validateConfiguration({...DEFAULTS,stageMinSamples:12}).stageMinSamples,12)
  const engine=validateEngineSettings({stageMinSamples:13})
  assert.equal(engine.stageMinSamples,13)
  assert.equal(flatEngineSettings(engine,{symbolCount:1,historyCandles:3000}).stageMinSamples,13)
  assert.throws(()=>validateEngineSettings({stageMinSamples:0}),/Minimum stage PF samples/)
  assert.throws(()=>validateEngineSettings({maxSamples:20,stageMinSamples:21}),/exceed retained/)
  assert.throws(()=>validateEngineSettings({stageMinSamples:251}),/Minimum stage PF samples/)
})

test("0/0/0 admits only valid parent entries while each new Set waits for its own 12-close PF",()=>{
  const engine=new TradingEngine(cfg())
  let firstMain:{id:string;parentProof?:{required:number;pfSampleCount?:number;qualified:boolean}[];closedCount:number}|undefined
  engine.observeStageDecisions(({stage,reason,configId})=>{
    if(stage!=="main"||reason!=="opened"||firstMain)return
    const lane=Object.values(engine.exportState().lanes).find(item=>item.configId===configId&&item.stage==="main")
    if(lane)firstMain={id:lane.id,parentProof:lane.parentProof,closedCount:lane.closedCount}
  })
  engine.processCandles(symbol,bars,{eventLimit:0,allowExecution:false})
  assert.ok(firstMain,"a direct Main Set is created from a validated Base parent")
  assert.equal(firstMain.closedCount,0,"direct admission does not claim that the new Main Set has its own PF evidence")
  assert.ok(firstMain.parentProof?.at(-1)?.qualified)
  assert.equal(firstMain.parentProof?.at(-1)?.pfSampleCount,12,"the parent admission PF has its own complete evidence window")

  const internals=engine as unknown as {lane:(symbol:string,config:any,direction:"long"|"short",coordination:"normal",stage:"main")=>any;stageWindow:(lane:any,stage:"main",before:number)=>any}
  const config=engine.exportState().lanes[firstMain.id].config
  const long=internals.lane(symbol,config,"long","normal","main")
  const short=internals.lane(symbol,config,"short","normal","main")
  long.samples=Array(11).fill(1);long.closedCount=11;long.sampleTimes=undefined
  short.samples=Array(12).fill(-1);short.closedCount=12;short.sampleTimes=undefined
  const shortGate=internals.stageWindow(short,"main",Infinity)
  assert.equal(shortGate.pfSampleCount,12)
  assert.equal(shortGate.qualified,false,"the short Set's own losing closes cannot borrow the long Set's PF")
  long.samples.push(1);long.closedCount=12
  const longGate=internals.stageWindow(long,"main",Infinity)
  assert.equal(longGate.pfSampleCount,12)
  assert.equal(longGate.qualified,true,"the direct Main Set can forward only after its own 12 closed outcomes pass")
})

test("signed windows check newest Last, preceding Short and older Long independently on the same closed tape",()=>{
  const config=(new TradingEngine(cfg()) as any).configs[0]
  const long=Array(10).fill(2),short=Array(4).fill(-1),last=[1]
  const policy=Object.freeze(execBlockPolicy(10,4,1,"negative","positive"))
  for(const frozen of [false,true]){
    const gate=(values:number[],p=policy,minimum=12)=>{
      const samples=[...values]
      if(frozen)Object.freeze(samples)
      const lane={config,samples,closedCount:samples.length} as any
      return windowMetrics(lane,p.long+p.short+p.minimal,1.1,p,lane,minimum)
    }
    const good=gate([...last,...short,...long])
    assert.equal(good.qualified,true)
    assert.equal(good.profitFactor,21/4)
    assert.equal(gate([...short,...last,...long]).qualified,false)
    assert.equal(gate([...last,...long,...short]).qualified,false)
    assert.equal(gate([...last,...short,...long.slice(1)]).qualified,false)
    assert.equal(gate([100,...short,...Array(10).fill(-1)]).qualified,false)
    const negative=Object.freeze(execBlockPolicy(0,0,1,"positive","negative",undefined,2))
    const pullback=gate([-1,...Array(11).fill(1)],negative)
    assert.deepEqual([pullback.qualified,pullback.count,pullback.pfSampleCount,pullback.profitFactor],[true,1,12,11])
    assert.equal(gate([-1,...Array(10).fill(1)],negative).qualified,false)
    assert.equal(gate([-11,...Array(11).fill(1)],negative).qualified,false)
    assert.equal(gate([1,...Array(11).fill(1)],negative).qualified,false)
    assert.equal(gate([-1],negative,1).qualified,false)
  }
})

test("three child policies multiply on every valid parent and resume the same Sets after restart",()=>{
  const child={selected:[signedWindow(0,0,0),signedWindow(0,0,1),signedWindow(0,0,2)]}
  const settings=cfg()
  settings.catalog.strategyExecWindows=checkExecWindows({base:direct,main:child,real:child,exec:child})
  const engine=new TradingEngine({...settings,stageEdgeEnabled:true})
  engine.processCandles(symbol,bars.slice(0,260),{eventLimit:0})
  const first=engine.exportState()
  const restarted=TradingEngine.fromSerialized(engine.serializeState())
  restarted.processCandles(symbol,bars.slice(260),{eventLimit:0})
  const final=restarted.exportState()
  const book=Object.values(final.lanes).filter(l=>!l.calculationOnly)
  const counts=["base","main","real","exec","live"].map(stage=>book.filter(l=>l.stage===stage).length)
  assert.deepEqual(counts,[1,3,9,27,27])
  assert.deepEqual(Object.keys(first.lanes).sort(),Object.keys(final.lanes).sort())
  for(const lane of book){
    assert(lane.closedCount>first.lanes[lane.id].closedCount)
    const parent=lane.parentProof?.at(-1)
    if(lane.stage!=="base"){
      assert(parent?.qualified&&parent.edge&&parent.edge.count>=12)
      assert(parent.edge.profit>0)
      assert.equal(final.lanes[parent.laneId].symbol,lane.symbol)
    }
    if(lane.stage!=="live"){
      const children=book.filter(l=>l.parentProof?.at(-1)?.laneId===lane.id)
      assert.equal(children.length,lane.stage==="exec"?1:3)
      assert.equal(new Set(children.map(l=>l.configId)).size,children.length)
    }
  }
})
test("a neutral display value on flat history never qualifies a PF 1 window",()=>{
  const config=(new TradingEngine(cfg()) as any).configs[0]
  assert.equal(windowMetrics({samples:Array(12).fill(0),closedCount:12,config},12,1).qualified,false)
})

test("Edge uses the lower Base floor and the above-1 Main floor on the same TP Set",()=>{
  for(const factor of [2,4] as const){
    const settings=cfg()
  Object.assign(settings.catalog,{strategyGeometry:"steps",strategyRangeTpSteps:{Micro:[3]},strategyRangeSlSteps:{Micro:[2]}})
    settings.catalog.tpStepPfMultipliers={"3":factor}
    const engine=new TradingEngine({...settings,stageEdgeEnabled:true}) as any
    engine.processCandles(symbol,bars.slice(0,120),{eventLimit:0})
    const lane=Object.values(engine.state.lanes).find((l:any)=>l.stage==="base"&&l.config.branch) as any
    assert(lane.closedCount>=12)
    lane.edge={count:lane.closedCount,profit:108,loss:100}
    const gate=engine.stageWindow(lane,"base",Infinity)
    assert.equal(gate.minPF,.8+3*factor/100)
    assert.equal(gate.qualified,true)
    const main=engine.lane(symbol,lane.config,"long","normal","main")
    assert.equal(engine.stageWindow(main,"main",Infinity).minPF,1+3*factor/100)
    lane.edge.count--
    assert.equal(engine.stageWindow(lane,"base",Infinity).qualified,false)
  }
})

test("Auto raises on a DCA or Block position use its own TP and stage, preserving stricter user floors",()=>{
  const settings=cfg()
  Object.assign(settings.catalog,{strategyGeometry:"steps",strategyRangeTpSteps:{Micro:[3]},strategyRangeSlSteps:{Micro:[2]}})
  settings.catalog.tpStepPfMultipliers={"3":5}
  const engine=new TradingEngine({...settings,coordinations:{...settings.coordinations,
    block:{...settings.coordinations.block,enabled:true,auto:{enabled:true,lastN:10,minSamples:5,minPF:1.28}},
    dca:{...settings.coordinations.dca,enabled:true,auto:{enabled:true,lastN:10,minSamples:5,minPF:1.01}}}}) as any
  const config=engine.configs[0]
  for(const coordination of ["block","dca"]){
    const lane=engine.lane(symbol,config,"long",coordination,"base")
    const pos=engine.open(lane,bars[0])
    assert.equal(pos.sizing[coordination].auto.minPF,coordination==="block"?1.28:1.01)
    assert.equal(engine.settings.coordinations.dca.auto.minPF,1.01)
  }
})
