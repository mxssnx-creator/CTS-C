import { allTpBrackets, STEP_DOMAIN, STEP_RANGES } from "../core/step-geometry"
import assert from "node:assert/strict"
import { test } from "node:test"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine, validateEngineSettings } from "../core/engine"
import { DEFAULT_EXEC_END_WINDOW, checkExecWindows } from "../core/last-n-grid"
import { DEFAULT_EXEC_END_COUNTS, endCounts, endSamples, endEvidenceMinimum, tpEndFloor } from "../core/tp-end"
import { DEFAULTS, hydrate, validateConfiguration } from "../core/settings-schema"
import { progressiveStagePfFloors } from "../core/stage-pf"
import { blockPolicyKey } from "../shared/cts-lastn/blocks"
import type { Candle, EngineSettings, EngineState, LaneState } from "../core/types"

const symbol = "BTC-USDT"
const bars: Candle[] = Array.from({ length: 202 }, (_, index) => {
  const close = 100 * 1.006 ** index
  return { timestamp: 1790000000000 + index * 60_000, open: close, high: close, low: close, close, volume: 1 }
})
const base: Partial<EngineSettings> = {
  symbols: [symbol], stageGateMode: "exec-branches", baseNotional: 100, volumeFactor: 1,
  coordinations: {
    axis: { ...DEFAULT_ENGINE_SETTINGS.coordinations.axis, enabled: false },
    block: { ...DEFAULT_ENGINE_SETTINGS.coordinations.block, enabled: false },
    dca: { ...DEFAULT_ENGINE_SETTINGS.coordinations.dca, enabled: false },
  },
  catalog: {
    strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10],
    strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"],
    strategyExecWindows: {
      base: { long: [10, 20], short: [4], last: [1] }, main: { long: ["none", "inherit"], short: [4], last: [1] },
      real: { long: ["none"], short: [4], last: [1] }, exec: { long: ["none", "inherit"], short: [4], last: [1] },
    },
  },
}
const liveOpened = (settings: Partial<EngineSettings>) => {
  const engine = new TradingEngine(settings)
  let opened = 0
  engine.processCandles(symbol, bars, { eventLimit: 0 })
  for (const lane of Object.values(engine.exportState().lanes)) if (lane.stage === "live") opened += 1
  return { engine, live: opened }
}

test("the End gate independently evaluates 5 through 25 closes in steps of five by default in settings and engine", () => {
  assert.equal(DEFAULT_EXEC_END_WINDOW, 20)
  assert.deepEqual(DEFAULT_EXEC_END_COUNTS,[5,10,15,20,25])
  assert.equal(DEFAULTS.execEndWindow, 20)
  assert.deepEqual(DEFAULTS.execEndCounts,[5,10,15,20,25])
  assert.equal(hydrate({}).execEndWindow, 20)
  assert.deepEqual(hydrate({}).execEndCounts,[5,10,15,20,25])
  assert.deepEqual(validateConfiguration({...DEFAULTS,execEndCounts:[20,5,10]}).execEndCounts,[5,10,20])
  assert.throws(()=>validateConfiguration({...DEFAULTS,execEndCounts:[5,5]}))
  assert.deepEqual(endCounts(DEFAULT_ENGINE_SETTINGS,{tpStep:3},"exec"),[5,10,15,20,25])
  assert.deepEqual(endCounts({...DEFAULT_ENGINE_SETTINGS,execEndWindow:0},{tpStep:3},"exec"),[])
  const offSettings=validateEngineSettings({...base,execEndWindow:0})
  assert.deepEqual(offSettings.execEndCounts,[5,10,15,20,25],"zero disables evaluation while retaining valid configured defaults")
  assert.deepEqual(endCounts(offSettings,{tpStep:3},"live"),[])
  assert.equal(DEFAULTS.execEndMinPF, 1)
  assert.equal(DEFAULTS.execMinPF, 1)
  assert.equal(validateConfiguration({ ...DEFAULTS, execEndWindow: 0 }).execEndWindow, 0)
  assert.throws(() => validateConfiguration({ ...DEFAULTS, execEndWindow: 251 }))
  assert.equal(validateConfiguration({ ...DEFAULTS, execEndMinPF: 1 }).execEndMinPF, 1)
  assert.throws(() => validateEngineSettings({ ...base, execEndWindow: 1.5 }), /End window/)
  assert.equal(validateEngineSettings({ ...base, execEndMinPF: 1 }).execEndMinPF, 1)
  assert.equal(validateEngineSettings(base).execEndWindow, undefined, "an unset engine value means the default of 20")
})

test("the End gate holds Live back until the Exec lane has the closes, and 0 switches it off", () => {
  const off = liveOpened({ ...base, execEndWindow: 0 })
  assert.ok(off.live > 0, "without the gate the tape promotes lanes to Live")
  const gated = liveOpened({ ...base })
  const strict = liveOpened({ ...base, execEndWindow: 250 })
  assert.ok(gated.live <= off.live, "the gate only removes Live entries")
  const short = liveOpened({ ...base, execEndWindow: 3 })
  assert.ok(short.live > 0 && short.live <= off.live, `a 3-close End window still lets lanes through (${short.live} of ${off.live})`)
  for (const lane of Object.values(short.engine.exportState().lanes)) {
    if (lane.stage !== "live") continue
    const exec = Object.values(short.engine.exportState().lanes).find(item => item.id === lane.parentProof!.at(-1)!.laneId)!
    assert.ok(exec.closedCount >= 3)
  }
  assert.equal(strict.live, 0, "an Exec lane never has 250 closes on this tape, so nothing reaches Live")
  for (const lane of Object.values(gated.engine.exportState().lanes)) {
    if (lane.stage !== "live") continue
    const exec = Object.values(gated.engine.exportState().lanes).find(item => item.id === lane.parentProof!.at(-1)!.laneId)!
    assert.ok(exec.closedCount >= 25, "every Live entry of the gated run came from an Exec lane with at least 25 closes")
    const proof=lane.open?.admission?.at(-1)?.endGate ?? lane.parentProof?.at(-1)?.endGate
    assert.ok(proof, "the Exec proof records the additional End evaluation")
    assert.equal(proof.count,25)
    assert.equal(proof.required,25)
    assert.equal(proof.windowScope,"context","the final gate uses this exact Exec lane's closed entries")
    assert.ok(proof.minPF>1, "the TP-step progressive Exec floor is strictly profitable")
    assert.equal(proof.blockPolicyKey,blockPolicyKey({long:25,short:0,minimal:0,shortPolarity:"positive",minimalPolarity:"positive",lastRequiresPF:true}))
    assert.deepEqual(proof.checks?.map(check=>check.required),[5,10,15,20,25])
    for(const check of proof.checks!)assert.equal(check.blockPolicyKey,blockPolicyKey({long:check.required,short:0,minimal:0,shortPolarity:"positive",minimalPolarity:"positive",lastRequiresPF:true}))
    assert.ok(proof.checks?.every(check=>check.minPF>1&&check.qualified&&check.profitFactor!>=check.minPF),"every independent End window clears its own above-neutral PF floor")
  }
  const validatedExec=gated.engine.snapshot().stages.find(stage=>stage.stage==="exec")?.validatedWindow
  assert.ok(validatedExec&&validatedExec.sets>0,"Exec reports its validated Sets separately")
  assert.ok(validatedExec.minPF!==null&&validatedExec.minPF>1,"every validated Exec Set carries its own above-neutral floor")
  assert.ok(validatedExec.pfState==="no-losses"||(validatedExec.profitFactor??0)>1,"pooled validated Exec PF stays above 1")
  assert.equal(validatedExec.meetsMinPF,true)
  assert.ok(gated.engine.snapshot().stages.find(stage=>stage.stage==="live")?.validatedWindow,
    "Live exposes the rolling Exec-window check on its own realized outcomes")
  const funded=gated.engine.exportState().lanes
  const liveFundedCloses=Object.values(funded).filter(lane=>lane.stage==="live").reduce((n,lane)=>n+(lane.executed?.closed??0),0)
  assert.equal(gated.engine.snapshot().stages.find(stage=>stage.stage==="exec")!.executed!.closed,liveFundedCloses,
    "Executed PF counts only the Live positions that actually passed continuation")
  const actual=gated.engine.retainedLiveCloses().filter(trade=>trade.executed)
  assert.equal(actual.length,liveFundedCloses)
  for(const trade of actual){
    const proof=trade.executionProof?.continuation
    assert.ok(proof?.qualified&&proof.count===25&&proof.required===25&&proof.checkedAt===trade.openedAt)
    assert.deepEqual(proof.checks?.map(check=>check.required),[5,10,15,20,25])
    for(const check of proof.checks!)assert.equal(check.blockPolicyKey,blockPolicyKey({long:check.required,short:0,minimal:0,shortPolarity:"positive",minimalPolarity:"positive",lastRequiresPF:true}))
    assert.ok(proof.checks?.every(check=>check.qualified&&check.profitFactor!>=check.minPF))
    assert.ok(proof.profitFactor!>=proof.minPF)
  }
})

test("each End sample count is evaluated independently and a failing window blocks promotion",()=>{
  const {engine}=liveOpened({...base,stageWindowScope:"context"})
  const internals=engine as unknown as {state:EngineState;endGate:(lane:LaneState,before:number)=>{qualified:boolean;endChecks?:{required:number;qualified:boolean;profitFactor:number|null}[]}|undefined}
  const lane=Object.values(internals.state.lanes).find(item=>item.stage==="exec")!
  lane.samples=[-1,-1,-1,-1,-1,10,10,10,10,10,...Array(15).fill(10)]
  lane.closedCount=25
  lane.sampleTimes=undefined
  const result=internals.endGate(lane,Infinity)!
  assert.deepEqual(result.endChecks?.map(check=>check.required),[5,10,15,20,25])
  assert.deepEqual(result.endChecks?.map(check=>check.qualified),[false,true,true,true,true])
  assert.equal(result.qualified,false,"one failed independent PF window blocks promotion")
})

test("a failed realized continuation window pauses mirrored Exec and Live scale-ins", () => {
  const settings:Partial<EngineSettings>={...base,stageMinSamples:3,stageWindowScope:"context",execEndWindow:3,
    coordinations:{axis:{...DEFAULT_ENGINE_SETTINGS.coordinations.axis,enabled:false},
      block:{...DEFAULT_ENGINE_SETTINGS.coordinations.block,enabled:false},
      dca:{...DEFAULT_ENGINE_SETTINGS.coordinations.dca,enabled:true}}}
  const engine=new TradingEngine(settings)
  engine.processCandles(symbol,bars,{eventLimit:0})
  const internals=engine as unknown as {state:EngineState;processingAllows:(lane:LaneState,before:number)=>boolean}
  const live=Object.values(internals.state.lanes).find(lane=>lane.stage==="live"&&lane.coordination==="dca"&&lane.parentProof?.length)
  assert.ok(live,"the qualifying tape creates an independent DCA continuation Set")
  const parent=internals.state.lanes[live.parentProof!.at(-1)!.laneId]
  assert.ok(parent&&parent.stage==="exec")
  const parentPositionId=`${parent.id}:position`
  parent.open={id:parentPositionId} as NonNullable<LaneState["open"]>
  live.open={id:`${live.id}:position`,executed:true,parentPositionId} as NonNullable<LaneState["open"]>
  live.samples=Array(3).fill(-1)
  live.sampleTimes=undefined
  assert.equal(internals.processingAllows(parent,Infinity),false,"the Exec source pauses scale-ins with its funded continuation")
  assert.equal(internals.processingAllows(live,Infinity),false,"the Live mirror pauses scale-ins on the same failed window")
  live.samples=Array(3).fill(1)
  assert.equal(internals.processingAllows(parent,Infinity),true,"both books resume after the closed window passes again")
  assert.equal(internals.processingAllows(live,Infinity),true)
})

test("Live continuation shadows settle only in stage history and release their active IDs",()=>{
  const engine=new TradingEngine({...base,execEndWindow:3})
  const reported:string[]=[],funded:string[]=[],shadow:string[]=[]
  engine.observeLiveCloses(t=>reported.push(t.id))
  engine.observeStageCloses(t=>{
    if(t.stage==="live")(t.executed?funded:shadow).push(t.id)
  })
  engine.processCandles(symbol,bars,{allowExecution:true,eventLimit:0})
  assert.ok(shadow.length && funded.length)
  assert.deepEqual(reported,funded)
  const open=Object.values(engine.exportState().lanes).flatMap(l=>l.stage==="live"&&l.open?[l.open.id]:[])
  assert.deepEqual(engine.activeLivePositionIds(),new Set(open))
  for(const id of shadow)assert.equal(engine.isLiveIntentEligible(id),false)
})

test("restored child outcomes with a sibling parent cannot feed a valid market's pooled Set",()=>{
  const other="ETH-USDT"
  const engine=new TradingEngine({...base,symbols:[symbol,other],stageWindowScope:"config",execEndWindow:3})
  engine.processMarketCandles({[symbol]:bars,[other]:bars})
  const state=engine.exportState()
  const lanes=Object.values(state.lanes)
  const invalid=lanes.find(l=>l.symbol===other&&l.stage==="main"&&l.closedCount>10)!
  const valid=lanes.find(l=>l.symbol===symbol&&l.configId===invalid.configId&&l.coordination===invalid.coordination&&l.direction===invalid.direction)!
  assert.ok(valid.closedCount>10)
  invalid.parentProof=[{...invalid.parentProof![0],laneId:valid.parentProof![0].laneId}]
  state.lanes=Object.fromEntries(Object.entries(state.lanes).reverse())
  const restored=TradingEngine.fromOwnedCheckpoint(state)
  const pool=(restored as any).configWindows
  assert.equal(pool.evidence(invalid,Infinity,10),undefined)
  assert.deepEqual(pool.evidence(valid,Infinity,4).samples,valid.samples.slice(0,4))
  assert.equal(pool.evidence(valid,Infinity,4).closedCount,valid.closedCount)
})

test("funded Live totals reconcile with closed positions, fees and equity across restart",()=>{
  const engine=new TradingEngine({...base,execEndWindow:3})
  engine.processCandles(symbol,bars,{allowExecution:true,eventLimit:0})
  const snap=engine.snapshot({fundedPositionsOnly:true,positionStage:"live"})
  const live=snap.stages.find(s=>s.stage==="live")!
  const actual=live.fundedLive!
  assert.ok(live.closed>actual.closed&&actual.closed>0)
  assert.equal(actual.closed,snap.liveTrades.length)
  assert.equal(actual.wins,snap.liveTrades.filter(t=>t.netPnl>0).length)
  assert.ok(Math.abs(actual.fees!-snap.liveTrades.reduce((s,t)=>s+t.cost,0))<1e-8)
  assert.ok(Math.abs(actual.netPnl-(snap.equity-snap.settings.initialEquity))<1e-8)
  assert.ok(snap.positions.every(p=>p.executed))
  const state=engine.exportState()
  delete state.recentLiveTrades
  const restored=TradingEngine.fromOwnedCheckpoint(state)
  assert.ok(restored.retainedLiveCloses().every(t=>t.executed))
  assert.deepEqual(restored.snapshot().stages.find(s=>s.stage==="live")!.fundedLive,actual)
})

test("restoring a numeric PF on unknown or empty proof cannot qualify a child",()=>{
  const engine=new TradingEngine({...base,stageWindowScope:"config",execEndWindow:3})
  engine.processCandles(symbol,bars)
  for(const pfState of ["empty","flat","unknown","no-losses"] as const){
    const state=engine.exportState()
    const invalid=Object.values(state.lanes).find(l=>l.stage==="main"&&l.closedCount>10)!
    invalid.parentProof=[{...invalid.parentProof![0],pfState,profitFactor:2.5}]
    const restored=TradingEngine.fromOwnedCheckpoint(state)
    assert.equal((restored as any).configWindows.evidence(invalid,Infinity,10),undefined)
    assert.equal(restored.snapshot().lanes.find(l=>l.id===invalid.id)?.validated,false)
  }
})

test("stage decision diagnostics do not change simulation outcomes", () => {
  const settings={...base,execEndWindow:20}
  const control=new TradingEngine(settings), observed=new TradingEngine(settings)
  const counts=new Map<string,number>()
  observed.observeStageDecisions(({stage,reason})=>{
    const key=stage+":"+reason
    counts.set(key,(counts.get(key)??0)+1)
  })
  control.processCandles(symbol,bars,{eventLimit:0,allowExecution:false})
  observed.processCandles(symbol,bars,{eventLimit:0,allowExecution:false})
  assert.deepEqual(observed.snapshot().stages,control.snapshot().stages)
  assert.ok(counts.get("exec:opened"))
  assert.ok(counts.get("exec:end-samples"))
  assert.ok(counts.get("live:funded"))
})

test("TP overrides keep Exec and Live proof lengths independent through restart",()=>{
 const tpEndWindows={3:{exec:5,live:12},4:{exec:12,live:5}}
 assert.deepEqual(hydrate({tpEndWindows:JSON.stringify(tpEndWindows)}).tpEndWindows,tpEndWindows)
 for(const bad of [{3:{exec:12}},{0:{exec:5,live:5}}]){
  assert.throws(()=>validateConfiguration({...DEFAULTS,tpEndWindows:bad}))
 }
 for(const stageWindowScope of ["context","config","both"] as const){
  const first=new TradingEngine({...base,stageWindowScope,tpEndWindows,
   catalog:{...base.catalog,strategyTpSteps:[3,4],strategyExecWindows:Object.fromEntries(["base","main","real","exec"].map(stage=>[stage,{selected:[{long:stage==="base"?10:0,short:0,last:1}]}]))}})
  first.processCandles(symbol,bars.slice(0,125),{eventLimit:0})
  const engine=TradingEngine.fromOwnedCheckpoint(first.exportState())
  engine.processCandles(symbol,bars.slice(125),{eventLimit:0})
  const state=engine.exportState()
  const seen=new Set()
  for(const lane of Object.values(state.lanes)){
   if(lane.stage!=="live"||!lane.executed?.closed)continue
   const step=lane.config.tpStep as 3|4
   const proof=engine.retainedLiveCloses().find(t=>t.executed&&t.configId===lane.configId&&t.openedAt>=bars[125].timestamp)!.executionProof!
   assert.equal(proof.endGate?.required,tpEndWindows[step].exec)
   assert.equal(proof.continuation?.required,tpEndWindows[step].live)
   assert.ok(lane.samples.length>=tpEndWindows[step].live)
   seen.add(step)
  }
  assert.deepEqual(seen,new Set([3,4]))
 }
})

test("per-TP Exec End arrays keep all 5–25 windows and Live End disabled",()=>{
 const tpEndWindows={2:{exec:[5,10,15,20,25],live:0},3:{exec:[5,10,15,20,25],live:0}}
 const settings=validateEngineSettings({...base,tpEndWindows,execEndWindow:25,execEndCounts:[5,10,15,20,25]})
 assert.deepEqual(endCounts(settings,{tpStep:2},"exec"),[5,10,15,20,25])
 assert.deepEqual(endCounts(settings,{tpStep:3},"exec"),[5,10,15,20,25])
 assert.deepEqual(endCounts(settings,{tpStep:2},"live"),[])
 assert.deepEqual(hydrate({tpEndWindows:JSON.stringify(tpEndWindows)}).tpEndWindows,tpEndWindows)
 assert.throws(()=>validateEngineSettings({...base,tpEndWindows:{2:{exec:[5,5],live:0}}}),/distinct positive retained Long windows/)
 assert.throws(()=>validateEngineSettings({...base,maxSamples:20,tpEndWindows:{2:{exec:[5,10,15,20,25],live:0}}}),/Exec End counts must be distinct/)
})

test("TP Live 0 disables only Live continuation eval while Exec End remains independently required",()=>{
 const tpEndWindows={3:{exec:5,live:0}}
 const settings=validateEngineSettings({...base,tpEndWindows,execEndWindow:20})
 assert.deepEqual(endCounts(settings,{tpStep:3},"exec"),[5])
 assert.deepEqual(endCounts(settings,{tpStep:3},"live"),[])
 assert.equal(endSamples(settings,{tpStep:3},"live"),0)
 assert.deepEqual(validateConfiguration({...DEFAULTS,tpEndWindows}).tpEndWindows,tpEndWindows)
 const {engine}=liveOpened({...base,tpEndWindows})
 const live=engine.retainedLiveCloses().filter(trade=>trade.executed)
 assert.ok(live.length>0,"Exec-approved entries reach Live without Live-only waiting samples")
 for(const trade of live){
   assert.ok(trade.executionProof?.endGate,"the Exec proof is retained")
   assert.equal(trade.executionProof?.continuation,undefined,"no Live evaluation proof is fabricated")
 }
})

test("TP sample overrides round-trip, inherit for siblings and respect global off",async()=>{
 const {endSamples}=await import("../core/tp-end")
 const {applyFlatSettings}=await import("../core/flat-settings")
 const {flatEngineSettings}=await import("../core/settings-schema")
 const tpEndWindows={3:{exec:12,live:5}}
 const detached=validateEngineSettings({...base,tpEndWindows})
 assert.notEqual(detached.tpEndWindows?.[3],tpEndWindows[3])
 const control={symbolCount:1,historyCandles:57600}
 const {settings}=applyFlatSettings(validateEngineSettings({...base}),{tpEndWindows},control)
 assert.deepEqual(flatEngineSettings(settings,control).tpEndWindows,tpEndWindows)
 for(const stage of ["exec","live"] as const){
  assert.deepEqual(endCounts(settings,{tpStep:3},stage),[tpEndWindows[3][stage]])
  assert.equal(endSamples(settings,{tpStep:3},stage),tpEndWindows[3][stage])
  assert.deepEqual(endCounts(settings,{tpStep:4},stage),[5,10,15,20,25])
  assert.equal(endSamples(settings,{tpStep:4},stage),25)
  assert.deepEqual(endCounts({...settings,execEndWindow:0},{tpStep:3},stage),[])
  assert.equal(endSamples({...settings,execEndWindow:0},{tpStep:3},stage),0)
 }
 assert.throws(()=>validateEngineSettings({...base,tpEndWindows:{3:{exec:12,live:251}}}),/retained history/)
})

test("each TP owns independent End and Live PF floors and a complete explicit Live evidence minimum",()=>{
 const tpEndWindows={3:{exec:5,live:5,endMinPF:1.75,liveMinPF:1.6,liveMinSamples:5},4:{exec:5,live:5}}
 const settings:Partial<EngineSettings>={...base,stageMinSamples:12,stageWindowScope:"context",tpEndWindows,
   catalog:{...base.catalog,strategyTpSteps:[3,4],strategyExecWindows:Object.fromEntries(["base","main","real","exec"].map(stage=>[stage,{selected:[{long:0,short:0,last:0}]}]))}}
 assert.deepEqual(hydrate({tpEndWindows:JSON.stringify(tpEndWindows)}).tpEndWindows,tpEndWindows)
 assert.deepEqual(validateConfiguration({...DEFAULTS,tpEndWindows}).tpEndWindows,tpEndWindows)
 for(const field of ["endMinPF","liveMinPF"]){
  for(const bad of [0.99,NaN,Infinity,1000,"1.5",null])assert.throws(()=>validateEngineSettings({...base,tpEndWindows:{3:{exec:5,live:5,[field]:bad}}}))
 }
 for(const bad of [4,251,5.2,"5",null])assert.throws(()=>validateEngineSettings({...base,tpEndWindows:{3:{exec:5,live:5,liveMinSamples:bad}} as unknown as EngineSettings["tpEndWindows"]}))
 assert.equal(endEvidenceMinimum(settings,{tpStep:3},"exec"),12)
 assert.equal(endEvidenceMinimum(settings,{tpStep:3},"live"),5)
 assert.equal(endEvidenceMinimum(settings,{tpStep:4},"live"),12)
 assert.equal(tpEndFloor(settings,{tpStep:3},"exec"),1.75)
 assert.equal(tpEndFloor(settings,{tpStep:3},"live"),1.6)
 const engine=new TradingEngine(settings)
 engine.processCandles(symbol,bars.slice(0,125),{eventLimit:0})
 const restored=TradingEngine.fromOwnedCheckpoint(engine.exportState())
 restored.processCandles(symbol,bars.slice(125),{eventLimit:0})
 const actual=restored.retainedLiveCloses().filter(t=>t.executed)
 assert.ok(actual.length)
 const state=restored.exportState()
 for(const step of [3,4]){
  const found=actual.filter(t=>state.lanes[t.laneId]?.config.tpStep===step)
  assert.ok(found.length,`TP ${step} should fund`)
  for(const t of found){
   const proof=t.executionProof!
   assert.equal(proof.endGate?.pfSampleCount,12)
   assert.equal(proof.continuation?.pfSampleCount,step===3?5:12)
   assert.ok(proof.endGate!.minPF>=(step===3?1.75:1))
   assert.ok(proof.continuation!.minPF>=(step===3?1.6:1))
  }
 }
 const exact=Object.values(state.lanes).find(l=>l.stage==="live"&&l.config.tpStep===3)!
 const sibling=Object.values(state.lanes).find(l=>l.stage==="live"&&l.config.tpStep===4)!
 const cutoff=1_000_000
 const evidence=(l:LaneState,values:number[])=>({...l,samples:values,sampleTimes:values.map((_,i)=>cutoff-i-1),closedCount:values.length})
 assert.equal(restored.endGate(evidence(exact,[1,1,1,1]),cutoff)!.enoughSamples,false)
 assert.equal(restored.endGate(evidence(exact,[1,1,1,1,1]),cutoff)!.qualified,true)
 assert.equal(restored.endGate(evidence(sibling,[1,1,1,1,1]),cutoff)!.enoughSamples,false)
 assert.equal(restored.endGate(evidence(exact,[1,1,1,-1,-1]),cutoff)!.qualified,false,"explicit Live floor must still pass")
 const sameClock=evidence(exact,[1,1,1,1,1]);sameClock.sampleTimes![0]=cutoff
 assert.equal(restored.endGate(sameClock,cutoff)!.enoughSamples,false)
 const nextSettings={...tpEndWindows,3:{...tpEndWindows[3],live:10}}
 restored.updateSettings({tpEndWindows:nextSettings})
 assert.equal(restored.endGate(evidence(exact,[1,1,1,1,1]),cutoff)!.enoughSamples,false,"requested Long 10 is not shortened by a lower evidence minimum")
 const current=restored.snapshot().lanes
 assert.ok(current.filter(l=>l.configId===exact.configId&&(l.stage==="exec"||l.stage==="live")).every(l=>!l.current),"changed final evidence cannot reuse old final books")
 assert.ok(current.find(l=>l.id===sibling.id)?.current,"the unrelated TP retains its current evidence")
})

test("direct receivers collect immediately but each sending TP needs its own stage and End proofs",()=>{
  const direct={selected:[{long:0,short:0,last:0}]}
  const engine=new TradingEngine({...base,catalog:{...base.catalog,strategyTpSteps:[2,3],
    strategyExecWindows:checkExecWindows({base:direct,main:direct,real:direct,exec:direct})}})
  engine.processCandles(symbol,bars,{eventLimit:0})
  const state=engine.exportState()
  const lanes=Object.values(state.lanes).filter(l=>l.config.branch)
  for(const tp of [2,3]){
    const own=lanes.filter(l=>l.config.tpStep===tp)
    for(const stage of ["base","main","real","exec","live"]){
      const lane=own.find(l=>l.stage===stage)
      assert.ok(lane && lane.closedCount>0,stage+" TP "+tp)
      if(stage==="live"){
        const proofs=lane.parentProof!
        assert.equal(proofs.length,4)
        for(const proof of proofs){
          const floors=progressiveStagePfFloors(lane.config,engine.settings)
          assert.ok(proof.qualified && proof.count>=1 && proof.count<=20 && proof.count===proof.required)
          assert.ok(proof.minPF>=floors[proof.stage as keyof typeof floors])
          assert.ok(proof.profitFactor!>=proof.minPF)
        }
        assert.equal(proofs.at(-1)!.endGate!.count,25)
      }
    }
  }
  const restored=TradingEngine.fromOwnedCheckpoint(state)
  assert.deepEqual(Object.keys(restored.exportState().lanes).sort(),Object.keys(state.lanes).sort())
})

test("every fixed TP 1–40 reaches funded Live independently, including shared range boundaries",()=>{
  const direct={selected:[{long:0,short:0,last:0}]}
  const preset=allTpBrackets()
  const saved=validateConfiguration({...DEFAULTS,...preset})
  assert.deepEqual(saved.strategyRangeTpSteps,preset.strategyRangeTpSteps)
  const tpEndWindows=Object.fromEntries(Array.from({length:40},(_,i)=>[i+1,{exec:5+i%3,live:8+i%4}]))
  const engine=new TradingEngine({...base,tpEndWindows,catalog:{...base.catalog,...preset,
    strategyExecWindows:checkExecWindows({base:direct,main:direct,real:direct,exec:direct})}})
  const expected=new Set(STEP_RANGES.flatMap(range=>STEP_DOMAIN[range].tp.map(tp=>range+":"+tp)))
  assert.equal(expected.size,56)
  assert.deepEqual(new Set(Object.values(preset.strategyRangeTpSteps).flat()),new Set(Array.from({length:40},(_,i)=>i+1)))
  const funded=new Set<string>()
  engine.observeStageCloses(t=>{
    if(t.stage!=="live"||!t.executed)return
    const [,range,tp]=/_([^_]+)_tp(\d+)_/.exec(t.configId)!
    const proof=t.executionProof!
    assert.equal(proof.endGate!.count,tpEndWindows[tp].exec)
    assert.equal(proof.continuation!.count,tpEndWindows[tp].live)
    for(const parent of t.admission!){
      assert.ok(JSON.parse(parent.laneId)[2].includes('_'+range+'_tp'+tp+'_'))
    }
    funded.add(range+":"+tp)
  })
  // Deterministic rising prices exercise every bracket, not a performance estimate.
  engine.processCandles(symbol,bars.map((bar,i)=>{
    const price=100*1.05**i
    return {...bar,open:price,high:price,low:price,close:price}
  }),{eventLimit:0,allowExecution:false})
  assert.deepEqual(funded,expected)
  const state=engine.exportState()
  const restored=TradingEngine.fromOwnedCheckpoint(state)
  assert.deepEqual(Object.keys(restored.exportState().lanes).sort(),Object.keys(state.lanes).sort())
})

test("signed End Short is disjoint from Long and cannot bypass combined PF or use a same-tick close",()=>{
 const lane=Object.values(liveOpened({...base,stageWindowScope:"context"}).engine.exportState().lanes).find(l=>l.stage==="exec")!
 for(let short=-8;short<=8;short++){
  const engine=new TradingEngine({...base,stageWindowScope:"context",execEndShort:short})
  const n=Math.abs(short)
  lane.samples=[...Array(n).fill(short<0?-.1:1),...Array(25).fill(1)]
  lane.closedCount=lane.samples.length
  lane.sampleTimes=lane.samples.map((_,i)=>100-i)
  const result=engine.endGate(lane,101)!
  assert.deepEqual(result.endChecks?.map(c=>c.required),[5+n,10+n,15+n,20+n,25+n])
  assert.equal(result.qualified,true)
  assert.equal(engine.endGate(lane,100)?.enoughSamples,false)
  assert.deepEqual(engine.endGate({...lane,stage:"live"},101)?.endChecks?.map(c=>c.required),[5,10,15,20,25])
  if(short){
   lane.samples=[...Array(n).fill(short<0?1:-.1),...Array(25).fill(1)]
   assert.equal(engine.endGate(lane,101)?.qualified,false)
  }
  if(short<0){
   lane.samples=[...Array(n).fill(-100),...Array(25).fill(1)]
   assert.equal(engine.endGate(lane,101)?.qualified,false)
  }
 }
 for(const v of [-9,9,1.5,NaN])assert.throws(()=>validateEngineSettings({...base,execEndShort:v}))
 assert.throws(()=>validateEngineSettings({...base,execEndWindow:250,execEndShort:1}),/retained history/)
})

test("signed End proof survives restart with TP overrides and retains separate Live evidence",()=>{
 const settings={...base,stageWindowScope:"context" as const,execEndShort:3,tpEndWindows:{3:{exec:5,live:10}}}
 const {engine}=liveOpened(settings)
 const trades=engine.retainedLiveCloses().filter(t=>t.executed)
 assert.ok(trades.length)
 for(const t of trades){
  assert.equal(t.executionProof?.endGate?.required,8)
  assert.equal(t.executionProof?.continuation?.required,10)
 }
 const restored=new TradingEngine(settings,engine.exportState())
 const more=bars.map(b=>({...b,timestamp:b.timestamp+bars.length*60000}))
 for(const e of [engine,restored])e.processCandles(symbol,more,{eventLimit:0})
 assert.deepEqual(restored.retainedLiveCloses(),engine.retainedLiveCloses())
})

test("TP-specific signed Exec End Short overrides isolate zero, negative and inherited values",()=>{
 const tpEndWindows={3:{exec:5,live:10,short:2},4:{exec:10,live:5,short:0},8:{exec:20,live:5,short:-4}}
 const settings=validateEngineSettings({...base,stageWindowScope:"context",execEndShort:3,tpEndWindows})
 assert.deepEqual(hydrate({tpEndWindows:JSON.stringify(tpEndWindows)}).tpEndWindows,tpEndWindows)
 for(const [tpStep,exec,live] of [[3,7,10],[4,10,5],[8,24,5],[12,28,25]]){
   assert.equal(endSamples(settings,{tpStep},"exec"),exec)
   assert.equal(endSamples(settings,{tpStep},"live"),live)
   assert.equal(endSamples({...settings,execEndWindow:0},{tpStep},"exec"),0)
 }
 for(const short of [-9,9,1.5,NaN,"3",null])assert.throws(()=>validateConfiguration({...DEFAULTS,tpEndWindows:{3:{exec:5,live:5,short}}}))
 assert.throws(()=>validateEngineSettings({...base,tpEndWindows:{3:{exec:250,live:1,short:-1}}}),/retained history/)
 const {engine}=liveOpened(settings)
 const trades=engine.retainedLiveCloses().filter(t=>t.executed)
 assert(trades.length)
 assert(trades.every(t=>t.executionProof?.endGate?.required===7))
 const restored=TradingEngine.fromSerialized(engine.serializeState())
 assert.deepEqual(restored.snapshot(),engine.snapshot())
})

test("dashboard Exec validation requires all End windows and reports own Live readiness per TP",()=>{
  const strict=liveOpened({...base,execEndWindow:250}).engine.snapshot()
  const exec=strict.stages.find(s=>s.stage==="exec")!
  assert.ok(exec.endValidation!.stageQualified>0)
  assert.equal(exec.endValidation?.qualified,0)
  assert.equal(exec.endValidation?.liveReady,0)
  assert.equal(exec.validatedWindow?.sets,0)
  assert.ok(strict.lanes.some(l=>l.stage==="exec"&&l.stageQualified&&!l.endQualified&&!l.validated))
  const full=liveOpened({...base,execEndWindow:3}).engine.snapshot()
  const stage=full.stages.find(s=>s.stage==="exec")!
  const end=stage.endValidation!
  assert.ok(end.qualified>0 && end.liveReady>0)
  assert.equal(stage.validatedWindow?.sets,end.qualified)
  assert.equal(full.lanes.filter(l=>l.stage==="exec"&&l.endQualified).length,end.qualified)
  assert.equal(full.lanes.filter(l=>l.stage==="exec"&&l.continuationQualified).length,end.liveReady)
  assert.ok(end.liveReady<=end.qualified&&end.qualified<=end.enoughSamples&&end.enoughSamples<=end.stageQualified)
  assert.equal(end.byTp.reduce((sum,row)=>sum+row.end.qualified,0),end.qualified)
  assert.ok(end.profitFactor>=end.minPF!)
})

test("a TP Live opt-out preserves mirrored scale-ins without borrowing an Exec check",()=>{
  const engine=new TradingEngine({...base,stageMinSamples:3,execEndWindow:3,tpEndWindows:{3:{exec:3,live:0}},
    coordinations:{...base.coordinations!,dca:{...DEFAULT_ENGINE_SETTINGS.coordinations.dca,enabled:true}}})
  const internals=engine as unknown as {state:EngineState;processingAllows:(lane:LaneState)=>boolean}
  let live:LaneState|undefined
  for(const bar of bars){
    engine.processCandles(symbol,[bar],{eventLimit:0})
    live=Object.values(internals.state.lanes).find(l=>l.stage==="live"&&l.coordination==="dca"&&l.open?.executed)
    if(live)break
  }
  assert.ok(live)
  const exec=internals.state.lanes[live.parentProof!.at(-1)!.laneId]
  live.samples=[-1,-1,-1]
  live.sampleTimes=undefined
  assert.ok(internals.processingAllows(exec)&&internals.processingAllows(live))
  live.open!.parentPositionId="wrong"
  assert.equal(internals.processingAllows(exec),false)
})
