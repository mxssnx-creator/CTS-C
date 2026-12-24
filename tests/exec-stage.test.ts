import assert from "node:assert/strict"
import { test } from "node:test"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine, windowMetrics } from "../core/engine"
import { researchWindows, LEGACY_MEASURED_WINDOWS, checkExecWindows, DEFAULT_EXEC_WINDOWS, PRIOR_DEFAULT_EXEC_WINDOWS, EXHAUSTIVE_EXEC_WINDOWS, REQUESTED_EXEC_WINDOWS, WIDE_COMPACT_EXEC_WINDOWS, execBlockPolicy, execPathCount } from "../core/last-n-grid"
import { StateStore } from "../core/store"
import type { Candle, EngineEvent, EngineSettings, ClosedTrade } from "../core/types"
import { blockPrefix, evaluateBlocks } from "../shared/cts-lastn/blocks"
import { BRANCH_COORDINATIONS, ParentBranches } from "../core/stage-branches"
import { generateStrategyCatalog } from "../core/catalog"
import { runExecProgressionReplay } from "../core/terminal-replay"
import { describeProfitFactor } from "../core/metrics"
import { DEFAULTS, hydrate, validateConfiguration } from "../core/settings-schema"

const symbol = "BTC-USDT"
const makeBar = (index: number): Candle => {
  const close = 100 * 1.006 ** index
  return { timestamp: 1790000000000 + index * 60_000, open: close, high: close, low: close, close, volume: 1 }
}
const bars = Array.from({ length: 202 }, (_, i) => makeBar(i))
const settings: Partial<EngineSettings> = {
  symbols: [symbol], stageGateMode: "exec-branches", stageMinSamples:1, execEndWindow: 0, baseNotional: 100, volumeFactor: 1,
  coordinations: {
    axis: { ...DEFAULT_ENGINE_SETTINGS.coordinations.axis, enabled: false },
    block: { ...DEFAULT_ENGINE_SETTINGS.coordinations.block, enabled: false },
    dca: { ...DEFAULT_ENGINE_SETTINGS.coordinations.dca, enabled: false },
  },
  catalog: {
    strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10],
    strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"],
    strategyExecWindows: {
      base: { long: [10,20], short: [4], last: [1] },
      main: { long: ["none","inherit"], short: [4], last: [1] },
      real: { long: ["none"], short: [4], last: [1] },
      exec: { long: ["none","inherit"], short: [4], last: [1] },
    },
  },
}

test("Exec policies use separate chronological blocks and reject an incomplete or failed block", () => {
  assert.equal(execPathCount(checkExecWindows(LEGACY_MEASURED_WINDOWS)), 704)
  assert.equal(checkExecWindows(DEFAULT_EXEC_WINDOWS).base.selected?.length, 6)
  assert.equal(execPathCount(checkExecWindows(DEFAULT_EXEC_WINDOWS)), 594)
  assert.equal(execPathCount(checkExecWindows(PRIOR_DEFAULT_EXEC_WINDOWS)), 232, "the former defaults stay selectable")
  assert.equal(execPathCount(checkExecWindows(WIDE_COMPACT_EXEC_WINDOWS)), 12 * 6 * 6 * 6)
  assert.equal(execPathCount(checkExecWindows(EXHAUSTIVE_EXEC_WINDOWS)), 11_520_000)
  assert.deepEqual(DEFAULT_EXEC_WINDOWS.base.lastOutcomes, ["positive","negative"])
  for (const stage of ["main", "exec"] as const) assert.deepEqual(DEFAULT_EXEC_WINDOWS[stage].lastOutcomes, ["positive","negative"])
  assert.throws(() => checkExecWindows({ real: { short: [] } }))
  const withLong = execBlockPolicy(10,4,2), short = execBlockPolicy(0,4,2)
  const samples = [1,1, 1,1,1,1, ...Array<number>(10).fill(-1)]
  const result = evaluateBlocks(blockPrefix(samples), withLong, 1.1)
  assert.deepEqual([result.long.offset,result.short.offset,result.minimal.offset],[6,2,0])
  assert.equal(result.long.state,"failed")
  assert.equal(result.short.state,"qualified")
  assert.equal(result.minimal.state,"qualified")
  assert.equal(evaluateBlocks(blockPrefix(samples),short,1.1).state,"qualified")
  assert.throws(()=>evaluateBlocks(blockPrefix(samples),{...short,lastRequiresPF:undefined},1.1),/Invalid disjoint/)
  assert.equal(evaluateBlocks(blockPrefix(samples.slice(0,5)),short,1.1).state,"insufficient")
  assert.equal(evaluateBlocks(blockPrefix([2,-1.9,1,1,1,1]),short,1.1).minimal.state,"failed")
  assert.equal(windowMetrics(undefined, 5, 1.1, short).qualified,false)
})

test("Base accepts the added 4-step negative Short windows while retaining prior choices", () => {
  assert.deepEqual(checkExecWindows({ base: { short: [4, 8] } }).base.short, [4, 8])
  assert.deepEqual(checkExecWindows({ base: { short: [4, 6, 8, 9, 12, 16] } }).base.short, [4, 6, 8, 9, 12, 15])
  assert.deepEqual(checkExecWindows({ base: { short: [9, 15] } }).base.short, [9, 15])
  assert.deepEqual(checkExecWindows(undefined).base.short, [0,4,8,12])
  assert.deepEqual(checkExecWindows(undefined).base.long, [0,30,40,50])
  assert.equal(checkExecWindows(undefined).base.selected?.length, 6)
  assert.throws(() => checkExecWindows({ base: { short: [7] } }))
})

test("the requested Last-N grid keeps Exec and Real identical and treats zero as a disabled block", () => {
  const windows = checkExecWindows(REQUESTED_EXEC_WINDOWS)
  assert.deepEqual(windows.real, windows.exec, "Exec evaluates the same window choices as Real")
  assert.deepEqual(windows.base.long, [10,20,30,40,50,60])
  assert.deepEqual(windows.base.short, [4,6,8,9,12,15])
  assert.deepEqual(windows.base.shortOutcomesByCount, {6:["negative"],9:["positive","negative"]})
  assert.deepEqual(windows.base.last, [1,2,3,4,5])
  for (const stage of ["main","real","exec"] as const) {
    assert.deepEqual(windows[stage].short, [0])
    assert.deepEqual(windows[stage].last, [0,1,2,3,4,5])
    assert.deepEqual(windows[stage].lastOutcomes, ["negative"])
  }
  assert.equal(execPathCount(windows),45_360)
  const plan = new ParentBranches({strategyExecWindows:windows},true)
  const geometry = generateStrategyCatalog("requested",settings.catalog)[0]
  const base = plan.variants(geometry,undefined,"base")
  assert.equal(base.length,210)
  assert.ok(base.every(config=>config.branch?.windows?.base && config.branch.windows.base.long>0))
  assert.ok(base.filter(config=>config.branch!.windows!.base!.short===6).every(config=>config.branch!.windows!.base!.shortPolarity==="negative"))
  assert.ok(base.some(config=>config.branch!.windows!.base!.short===9&&config.branch!.windows!.base!.shortPolarity==="positive"))
  assert.ok(base.some(config=>config.branch!.windows!.base!.short===9&&config.branch!.windows!.base!.shortPolarity==="negative"))
  assert.ok(base.filter(config=>config.branch!.windows!.base!.short>=12).every(config=>config.branch!.windows!.base!.shortPolarity==="positive"))
  const child = plan.variants(base[0],"normal","main")
  assert.equal(child.length,6)
  assert.ok(child.every(config=>plan.restore(config,geometry,()=>true)===config))

  const wideMain = checkExecWindows({...windows,main:{...windows.main,short:[0,10,15,20,25]}})
  assert.deepEqual(wideMain.main.short,[0,10,15,20,25])
  const wideExec = checkExecWindows({...windows,exec:{...windows.exec,short:[10,20,30,40]}})
  assert.deepEqual(wideExec.exec.short,[10,20,30,40])
  assert.throws(()=>checkExecWindows({...windows,main:{...windows.main,short:[30]}}),/distinct Exec window choices/)

  const empty = checkExecWindows({...windows,main:{...windows.main,short:[0],last:[0]}})
  assert.equal(execPathCount(empty),7560)
  assert.equal(new ParentBranches({strategyExecWindows:empty},true).variants(base[0],"normal","main").length,1)
})

test("positive and negative outcomes make independent paths and preserve the full-window PF", () => {
  const outcomes = ["positive","negative"] as const
  const late = {long:["inherit"],short:[30],last:[1],shortOutcomes:outcomes,lastOutcomes:outcomes}
  const windows = checkExecWindows({base:{long:[10],short:[4,16],last:[1],shortOutcomes:outcomes,lastOutcomes:outcomes},
    main:{long:["none","inherit"],short:[4],last:[1],shortOutcomes:outcomes,lastOutcomes:outcomes},real:late,exec:late})
  const plan = new ParentBranches({strategyExecWindows:windows},true)
  const config = generateStrategyCatalog("test",settings.catalog)[0]
  const base = plan.variants(config,undefined,"base")
  assert.equal(base.length,8)
  assert.equal(new Set(base.map(lane=>lane.id)).size,8)
  assert.equal(base.filter(lane=>lane.branch?.windows?.base?.shortPolarity==="negative").length,4)
  const parent = base.find(lane=>lane.branch?.windows?.base?.minimalPolarity==="negative")!
  const next = plan.variants(parent,"normal","main")
  assert.equal(next.length,8)
  for (const child of next) assert.equal(plan.restore(child,config,()=>true),child)
  const real = plan.variants(next[0],"normal","real")
  assert.equal(real.length,4)
  const exec = real.flatMap(lane=>["normal","axis"].flatMap(coordination=>plan.variants(lane,coordination as "normal"|"axis","exec")))
  assert.equal(exec.length,32)
  assert.equal(new Set(exec.map(lane=>lane.id)).size,32)
  for (const lane of exec) {
    assert.equal(plan.restore(lane,config,()=>true),lane)
    assert.equal(lane.branch!.windows!.exec!.short,30)
  }
  const losses = blockPrefix([...Array<number>(31).fill(-.01),...Array<number>(10).fill(.05)])
  assert.equal(evaluateBlocks(losses,execBlockPolicy(10,30,1,"negative","negative"),1.1).state,"qualified")
  assert.equal(evaluateBlocks(losses,execBlockPolicy(0,30,1,"negative","negative"),1.1).state,"failed")
  const negative = execBlockPolicy(0,4,1,"positive","negative")
  assert.equal(evaluateBlocks(blockPrefix([-.2,.2,.2,.2,.2]),negative,1.1).state,"qualified")
  assert.equal(evaluateBlocks(blockPrefix([-1,.2,.2,.2,.2]),negative,1.1).state,"failed")
})

test("Base materializes geometry only when that window qualifies", () => {
  const initial=checkExecWindows(settings.catalog!.strategyExecWindows)
  const windows=checkExecWindows({...initial,base:{...initial.base,long:[10,50],shortOutcomes:["positive","negative"]}})
  const engine=new TradingEngine({...settings,catalog:{...settings.catalog,strategyExecWindows:windows}})
  const plan=(engine as unknown as {branches:ParentBranches}).branches
  engine.processCandles(symbol,bars.slice(0,45),{eventLimit:0})
  const observation=Object.values(engine.exportState().lanes).find(lane=>lane.baseObservation&&lane.direction==="long")!
  const templates=plan.baseWindows(observation.config)
  assert.ok(plan.baseConfig(observation.config,templates[0]))
  assert.equal(plan.baseConfig(observation.config,templates[1]),undefined,"the negative Short did not qualify")
  assert.equal(plan.baseConfig(observation.config,templates[2]),undefined,"the long window needs more closes")
  engine.processCandles(symbol,bars.slice(45),{eventLimit:0})
  assert.ok(plan.baseConfig(observation.config,templates[2]),"the longer Set is created once its own gate passes")
})

test("a restored Base Set progresses while its observation is still rebuilding history", () => {
  const engine = new TradingEngine(settings)
  const index = 130
  engine.processCandles(symbol,bars.slice(0,index),{eventLimit:0})
  const state = engine.exportState()
  const base = Object.values(state.lanes).find(lane=>lane.stage==="base"&&!lane.baseObservation&&lane.direction==="long")!
  assert.ok(base.samples.length>=15)
  for (const lane of Object.values(state.lanes)) if (lane.baseObservation) delete state.lanes[lane.id]
  const restored = TradingEngine.fromOwnedCheckpoint(state)
  const admitted = []
  for (const bar of bars.slice(index,index+6)) {
    admitted.push(...restored.processCandles(symbol,[bar]).filter(event=>event.type==="opened"))
  }
  assert.ok(admitted.some(event=>event.laneId===base.id))
  assert.ok(admitted.some(event=>event.stage==="live"))
  const probe = Object.values(restored.exportState().lanes).find(lane=>lane.baseObservation&&lane.direction==="long")!
  assert.ok(probe.samples.length<15)
})

test("additional signals reuse an unchanged Base observation", (t) => {
  const engine = new TradingEngine(settings)
  const rising = Array.from({length:20},(_,i)=>{
    const close = 100*1.00001**i
    return {...makeBar(i),open:close,high:close,low:close,close}
  })
  engine.processCandles(symbol,rising.slice(0,12))
  const before = Object.values(engine.exportState().lanes).find(lane=>lane.baseObservation)!
  assert.ok(before.open)
  const cache = t.mock.method(engine as unknown as {cacheLane:()=>void},"cacheLane")
  engine.processCandles(symbol,rising.slice(12))
  const after = engine.exportState().lanes[before.id]
  assert.equal(after.open!.id,before.open.id)
  assert.equal(cache.mock.callCount(),0,"no identity or registration work for the open probe")
})

test("every qualified Exec Set receives an independent Live continuation despite the legacy selector flag", () => {
  const legacyForm = {...DEFAULTS}
  delete legacyForm.strategyExecSingleEntry
  assert.equal(validateConfiguration(legacyForm).strategyExecSingleEntry,false)
  assert.equal(hydrate({}).strategyExecSingleEntry,false)
  assert.equal(hydrate({strategyExecSingleEntry:"false"}).strategyExecSingleEntry,false)
  assert.throws(()=>new TradingEngine({...settings,catalog:{...settings.catalog,strategyExecSingleEntry:"true"}}),/Exec single entry/)

  const all = new TradingEngine({...settings,catalog:{...settings.catalog,strategyExecSingleEntry:false}})
  const limited = new TradingEngine({...settings,catalog:{...settings.catalog,strategyExecSingleEntry:true}})
  const closing: Record<"all"|"limited",ClosedTrade[]> = {all:[],limited:[]}
  all.observeStageCloses(trade=>closing.all.push(trade))
  limited.observeStageCloses(trade=>closing.limited.push(trade))
  for (const engine of [all,limited]) engine.processCandles(symbol,bars.slice(0,166),{eventLimit:0})
  const reloaded = TradingEngine.fromSerialized(limited.serializeState())
  reloaded.observeStageCloses(trade=>closing.limited.push(trade))
  all.processCandles(symbol,bars.slice(166),{allowExecution:true,eventLimit:0})
  reloaded.processCandles(symbol,bars.slice(165),{allowExecution:true,eventLimit:0})
  const execBook = (book:ClosedTrade[])=>book.filter(trade=>trade.stage==="exec")
    .map(trade=>[trade.id,trade.openedAt,trade.closedAt,trade.netReturnPct,trade.netPnl,trade.admission])
  assert.deepEqual(execBook(closing.limited),execBook(closing.all),"all Exec Sets still maintain their own close and gate history")
  const allLive = closing.all.filter(trade=>trade.stage==="live")
  const legacyFlagLive = closing.limited.filter(trade=>trade.stage==="live")
  assert.ok(allLive.length>0)
  const liveBook = (book:ClosedTrade[])=>book.map(trade=>[trade.id,trade.parentPositionId,trade.executed,trade.openedAt,trade.closedAt,trade.netPnl,trade.admission])
  assert.deepEqual(liveBook(legacyFlagLive),liveBook(allLive),"legacy single-entry settings cannot suppress independent Live Sets")
  const funded = allLive.filter(trade=>trade.executed)
  assert.ok(funded.length>0)
  assert.ok(funded.length>new Set(funded.map(trade=>trade.openedAt)).size,"several qualified configs can enter Live on the same candle")
  for (const trade of funded) {
    const parent=closing.all.find(candidate=>candidate.stage==="exec"&&candidate.id===trade.parentPositionId)
    assert.ok(parent?.executionProof)
    assert.equal(parent?.netPnl,trade.netPnl)
    assert.deepEqual(trade.admission,[...parent!.admission!,parent!.executionProof])
  }
  const intents = reloaded.pendingIntents().filter(intent=>intent.kind==="entry")
  assert.ok(intents.length>0)
  assert.equal(intents.length,new Set(intents.map(intent=>intent.id)).size)
})

test("a legacy checkpoint keeps every funded Live sibling after selector migration", () => {
  const old = new TradingEngine({...settings,catalog:{...settings.catalog,strategyExecSingleEntry:true}})
  old.processCandles(symbol,bars.slice(0,110),{eventLimit:0})
  let cursor = 110
  let open = old.snapshot({positionStage:"live"}).positions
  while (open.length<2 && cursor<bars.length-1) {
    old.processCandles(symbol,[bars[cursor++]],{allowExecution:true,eventLimit:0})
    open = old.snapshot({positionStage:"live"}).positions
  }
  assert.ok(open.length>=2)
  const checkpoint = old.exportState()
  delete checkpoint.settings.catalog.strategyExecSingleEntry
  const upgraded = TradingEngine.fromOwnedCheckpoint(checkpoint)
  assert.equal(upgraded.settings.catalog.strategyExecSingleEntry,false)
  assert.deepEqual(upgraded.snapshot({positionStage:"live"}).positions,open)

  const closes:ClosedTrade[] = []
  upgraded.observeLiveCloses(trade=>closes.push(trade))
  upgraded.processCandles(symbol,[bars[cursor]],{allowExecution:true,eventLimit:0})
  assert.deepEqual(new Set(closes.map(trade=>trade.id)),new Set(open.map(position=>position.id)))
})

test("post-stage cash PF uses funded settled P&L and preserves legacy coverage", () => {
  const other = "ETH-USDT"
  const engine = new TradingEngine({...settings,symbols:[symbol,other],catalog:{
    ...settings.catalog,relationalVolumeRatios:{symbols:{[other]:4}},
  }})
  const trades:ClosedTrade[] = []
  engine.observeStageCloses(trade=>trades.push(trade))
  let index = 110
  for (const asset of [symbol,other]) engine.processCandles(asset,bars.slice(0,index),{eventLimit:0})
  let open = engine.snapshot({positionStage:"exec"}).positions.filter(position=>position.executed)
  while (!open.length && index<bars.length) {
    for (const asset of [symbol,other]) engine.processCandles(asset,[bars[index]],{eventLimit:0})
    index++
    open = engine.snapshot({positionStage:"exec"}).positions.filter(position=>position.executed)
  }
  const legacy = engine.exportState()
  for (const lane of Object.values(legacy.lanes)) for (const cohort of [lane.executed,lane.postStage]) {
    if (!cohort) continue
    delete cohort.cashClosed
    delete cohort.cashProfit
    delete cohort.cashLoss
  }
  const restored = TradingEngine.fromOwnedCheckpoint(legacy)
  const exec = (candidate:TradingEngine) => candidate.snapshot({laneLimit:0,positionLimit:0}).stages.find(row=>row.stage==="exec")!.executed!
  assert.ok(exec(restored).closed>0)
  assert.deepEqual(exec(restored).cashPF,{samples:0,profitFactor:null,pfState:"unknown"})
  const newCloses:ClosedTrade[] = []
  restored.observeStageCloses(trade=>newCloses.push(trade))
  for (const [asset,move] of [[symbol,1.012],[other,.988]] as const) {
    const position = open.find(row=>row.symbol===asset)!
    const tick = position.entryPrice*move, time = bars[index-1].timestamp+1_000
    for (const candidate of [engine,restored]) candidate.processTick(asset,tick,time)
  }
  const cash = (rows:ClosedTrade[]) => {
    const accepted = rows.filter(trade=>trade.stage==="live"&&trade.executed)
    const gains = accepted.reduce((total,trade)=>total+Math.max(0,trade.netPnl),0)
    const losses = accepted.reduce((total,trade)=>total+Math.max(0,-trade.netPnl),0)
    assert.ok(gains>0&&losses>0)
    return {samples:accepted.length,...describeProfitFactor(gains,losses,accepted.length)}
  }
  const total = exec(engine)
  assert.equal(total.cashPF!.samples,total.closed)
  assert.ok(Math.abs(total.cashPF!.profitFactor!-cash(trades).profitFactor)<1e-10)
  assert.notEqual(total.profitFactor,total.cashPF!.profitFactor)
  const mixed = exec(restored)
  assert.equal(mixed.cashPF!.samples,cash(newCloses).samples)
  assert.equal(mixed.cashPF!.profitFactor,null)
  assert.equal(mixed.cashPF!.pfState,"unknown")
  assert.ok(Math.abs(mixed.observedCashPF!.profitFactor!-cash(newCloses).profitFactor)<1e-10)
  assert.equal(mixed.closed,total.closed)
  assert.deepEqual(exec(TradingEngine.fromSerialized(restored.serializeState())),mixed)
})

test("compact Last-N report totals match the full per-lane view without allocating its lane rows",()=>{
  const engine=new TradingEngine(settings)
  engine.processCandles(symbol,bars,{eventLimit:0,allowExecution:true})
  const full=engine.snapshot({laneLimit:100_000,positionLimit:0})
  const compact=engine.snapshot({laneLimit:0,positionLimit:0,includeLastNPolicies:true})
  assert.ok(full.lanes.length>0)
  assert.equal(compact.lanes.length,0)
  const groupKey=(stage:string,policy:any)=>JSON.stringify([stage,policy.long,policy.short,policy.minimal,policy.shortPolarity,policy.minimalPolarity,policy.shortMinWins??0,policy.pause??0])
  const grouped=new Map<string,any>()
  const source=(engine as any).state.lanes as Record<string,any>
  for(const metric of full.lanes){
    const lane=source[metric.id],policy=lane?.config.branch?.windows?.[lane.stage]
    if(!policy)continue
    const key=groupKey(lane.stage,policy)
    let row=grouped.get(key)
    if(!row){row={stage:lane.stage,long:policy.long,short:policy.short,minimal:policy.minimal,shortPolarity:policy.shortPolarity,minimalPolarity:policy.minimalPolarity,...(policy.shortMinWins?{shortMinWins:policy.shortMinWins}:{}),lanes:0,closed:0,wins:0,profit:0,loss:0,netPnl:0,qualifiedLanes:0,gateSamples:0,gateProfit:0,gateLoss:0,gateUnknownLanes:0,postClosed:0,postProfit:0,postLoss:0,postNetPnl:0,postCashClosed:0,postCashProfit:0,postCashLoss:0};grouped.set(key,row)}
    row.lanes++;row.closed+=lane.closedCount;row.wins+=lane.wins;row.profit+=lane.grossProfit;row.loss+=lane.grossLoss;row.netPnl+=lane.netPnl
    row.qualifiedLanes+=Number(metric.qualified);row.gateSamples+=metric.count;row.gateUnknownLanes+=Number(metric.pfState==="unknown")
    if(metric.pfState!=="unknown"){row.gateProfit+=metric.profit??0;row.gateLoss+=metric.loss??0}
    const forward=lane.postStage
    if(forward){row.postClosed+=forward.closed;row.postProfit+=forward.profit;row.postLoss+=forward.loss;row.postNetPnl+=forward.netPnl
              row.postCashClosed+=forward.cashClosed??0
              row.postCashProfit+=forward.cashProfit??0
              row.postCashLoss+=forward.cashLoss??0
            }
  }
  const order=(rows:any[])=>rows.sort((a,b)=>groupKey(a.stage,a).localeCompare(groupKey(b.stage,b)))
  const groupedOrder=order([...grouped.values()])
  const compactOrder=order(compact.lastNPolicies!)
  assert.equal(compactOrder.length,groupedOrder.length)
  for(const [index,expected] of groupedOrder.entries()){
    const actual=compactOrder[index]
    for(const key of ["lanes","closed","wins","profit","loss","netPnl","qualifiedLanes","postClosed","postProfit","postLoss","postNetPnl","postCashClosed","postCashProfit","postCashLoss"]){
      assert.equal(actual[key],expected[key],`${key} for ${groupKey(expected.stage,expected)}`)
    }
    const valid=full.lanes.filter(metric=>{
      const lane=source[metric.id]
      return metric.validated&&lane?.stage===expected.stage&&groupKey(lane.stage,lane.config.branch!.windows![lane.stage])===groupKey(expected.stage,expected)
    })
    const validProfit=valid.reduce((sum,metric)=>sum+(metric.profit??0),0)
    const validLoss=valid.reduce((sum,metric)=>sum+(metric.loss??0),0)
    const validSamples=valid.reduce((sum,metric)=>sum+(metric.pfSampleCount??metric.count),0)
    const validPf=describeProfitFactor(validProfit,validLoss,validSamples)
    assert.equal(actual.validSets,valid.length)
    assert.equal(actual.gateSamples,validSamples)
    assert.equal(actual.meetsMinPF,valid.length?true:null)
    assert.ok(Math.abs((actual.gateProfitFactor??0)-(validPf.pfState==="finite"?validPf.profitFactor:0))<1e-10)
    if(valid.length){
      assert.equal(actual.minPF,Math.min(...valid.map(metric=>metric.minPF)))
      assert.equal(actual.maxPF,Math.max(...valid.map(metric=>metric.minPF)))
      const finite=valid.filter(metric=>metric.pfState==="finite").map(metric=>metric.profitFactor!)
      assert.equal(actual.minSetPF,finite.length?Math.min(...finite):null)
      assert.equal(actual.maxSetPF,finite.length===valid.length?Math.max(...finite):null)
      assert.ok(valid.every(metric=>metric.profitFactor!>=metric.minPF))
    }
  }
})

test("event observer streams events without retaining the event array",()=>{
  const buffered=new TradingEngine(settings),streamed=new TradingEngine(settings)
  const expected=buffered.processCandles(symbol,bars,{allowExecution:true})
  const observed:EngineEvent[]=[]
  const returned=streamed.processCandles(symbol,bars,{allowExecution:true,eventLimit:0,eventObserver:event=>observed.push(event)})
  assert.deepEqual(returned,[])
  assert.deepEqual(observed,expected)
  const withoutStart=(candidate:TradingEngine)=>{const state=candidate.exportState();delete (state as any).startedAt;return state}
  assert.deepEqual(withoutStart(streamed),withoutStart(buffered))
})

test("dashboard reuses stage totals for marks and refreshes them on settlement and settings changes", (t) => {
  const engine=new TradingEngine(settings)
  let end=130
  engine.processCandles(symbol,bars.slice(0,end),{eventLimit:0,allowExecution:true})
  while(!engine.snapshot().positions.some(position=>position.stage==="live")&&end<bars.length){
    engine.processCandles(symbol,[bars[end++]],{eventLimit:0,allowExecution:true})
  }
  const display={laneLimit:100,positionLimit:100,positionStage:"live" as const}
  const mock=t.mock.method(engine as unknown as {stageWindow:()=>unknown},"stageWindow")
  const read=()=>engine.snapshot({...display,includeCoordinationStats:true})
  const first=read()
  const calls=mock.mock.callCount()
  assert.ok(calls>0)
  const live=first.positions[0]
  assert.ok(live)
  engine.processTick(symbol,live.entryPrice*1.00001,bars[end-1].timestamp+1000)
  const marked=read()
  assert.equal(mock.mock.callCount(),calls,"price-only marks do not rescan stage books")
  assert.deepEqual(marked.stages,first.stages)
  assert.ok(marked.positions.find(position=>position.id===live.id)!.peak>live.peak)
  marked.stages[0].closed=-1
  assert.deepEqual(read().stages,first.stages,"returned reports cannot mutate the cache")

  engine.processTick(symbol,live.entryPrice*1.1,bars[end-1].timestamp+2000)
  const settled=read()
  assert.ok(mock.mock.callCount()>calls)
  assert.ok(settled.stages.find(stage=>stage.stage==="live")!.closed>first.stages.find(stage=>stage.stage==="live")!.closed)
  const {coordinationStats,...standard}=settled
  assert.deepEqual(standard,engine.snapshot(display))
  assert.deepEqual(coordinationStats,engine.coordinationStats())
  engine.updateSettings({stageMinPF:{base:1.5,main:1.5,real:1.5}})
  const {coordinationStats:reported,...updated}=read()
  assert.deepEqual(updated,engine.snapshot(display))
  assert.deepEqual(reported,engine.coordinationStats())
})

test("bounded recent closes keep exact newest-first order through a rollover and restart",()=>{
  const engine=new TradingEngine(settings)
  const reference:string[]=[]
  engine.observeStageCloses(trade=>reference.push(trade.id))
  engine.processCandles(symbol,Array.from({length:360},(_,i)=>makeBar(i)),{eventLimit:0})
  assert.ok(reference.length>1000)
  assert.deepEqual(engine.snapshot({laneLimit:0}).trades.map(trade=>trade.id),reference.slice(-1000).reverse())

  const restored=TradingEngine.fromSerialized(engine.serializeState())
  restored.observeStageCloses(trade=>reference.push(trade.id))
  restored.processCandles(symbol,Array.from({length:12},(_,i)=>makeBar(360+i)),{eventLimit:0})
  assert.deepEqual(restored.snapshot({laneLimit:0}).trades.map(trade=>trade.id),reference.slice(-1000).reverse())
})

test("fresh parent entries fund independent child Sets and Exec mirrors without a Live window", () => {
  const engine = new TradingEngine(settings)
  engine.processCandles(symbol,bars.slice(0,39))
  assert.ok(Object.values(engine.exportState().lanes).every(lane=>lane.stage==="base"&&lane.baseObservation))
  assert.deepEqual(engine.snapshot().stages[0].baseCandidates,{observed:2,enoughSamples:0})
  const observed = new Map<string, ClosedTrade>()
  engine.observeStageCloses(trade=>observed.set(trade.id,trade))
  engine.processCandles(symbol,bars.slice(39,-2),{eventLimit:0})
  const db = new StateStore(":memory:")
  try {
    db.migrateLaneCheckpoint(engine.checkpointMetadata(),engine.checkpointLanes(true),[],engine.settings,()=>{})
    const restarted = TradingEngine.fromOwnedCheckpoint(db.loadEngineState()!)
    const checkpoint = engine.snapshot()
    assert.deepEqual(restarted.snapshot(),checkpoint)
    const book = engine.exportState().lanes
    const lanes = Object.values(book), exec = lanes.filter(lane=>lane.stage==="exec")
    assert.equal(exec.length, 8, "each Real Set has an Exec child with and without the originating Base Long")
    const byStage = checkpoint.stages.find(row=>row.stage==="exec")!
    assert.ok(byStage.executed!.closed>0)
    assert.ok(byStage.closed>byStage.executed!.closed,"Exec warming closes are excluded from Executed PF")
    assert.equal(checkpoint.stages.find(row=>row.stage==="live")!.closed,byStage.postStage!.closed)
    assert.ok(byStage.postStage!.closed>=byStage.executed!.closed)
    for (const row of checkpoint.stages.slice(0,3)) {
      const parentIds = new Set([...observed.values()].filter(trade=>trade.admission?.at(-1)?.stage===row.stage).map(trade=>trade.parentPositionId))
      const parents = [...observed.values()].filter(trade=>trade.stage===row.stage&&trade.progressionProof)
      assert.ok(parents.length>0)
      assert.ok(parents.every(trade=>parentIds.has(trade.id)))
      assert.equal(row.postStage!.closed,parents.length,"one settled parent counts once across all sibling admissions")
      assert.equal(row.postStage!.pfState,"no-losses")
    }
    for (const lane of lanes.filter(lane=>lane.stage!=="base")) {
      const parent = book[lane.parentProof!.at(-1)!.laneId]
      const windows = lane.config.branch!.windows!
      assert.equal(lane.config.branch!.geometryId,parent.config.branch!.geometryId)
      if (lane.stage === "live") {
        assert.equal(parent.stage,"exec")
        const policy=windows.exec!
        const long=typeof policy.long==='number'?policy.long:policy.long==='inherit'?windows.base!.long:0
        const auto=lane.config.autoPfPolicy
        const retained=Math.max(long+policy.short+policy.minimal,settings.execEndWindow??20)+(auto?auto.history+(auto.recalcEvery??1)-1:0)+1
        assert.ok(lane.samples.length>0&&lane.samples.length<=retained,"Live retains a bounded Exec continuation window and Auto-PF history")
        assert.equal(lane.sampleTimes?.length,lane.samples.length)
        assert.equal(lane.closedCount,parent.postStage!.closed)
        assert.equal(lane.executed?.closed??0,parent.executed?.closed??0)
      } else {
        const policy = windows[lane.stage]!
        assert.ok(policy.long===0||policy.long===windows.base!.long)
        assert.ok(lane.samples.length<=policy.long+policy.short+policy.minimal+1)
      }
    }
    for (const trade of observed.values()) {
      if (trade.stage === "base") continue
      const parentTrade = observed.get(trade.parentPositionId!)
      if (parentTrade) assert.equal(parentTrade.openedAt,trade.openedAt)
      assert.ok(trade.admission!.every(proof=>proof.qualified&&proof.checkedAt===trade.openedAt&&proof.count===proof.required))
      if (trade.stage==="live" && parentTrade) {
        assert.equal(parentTrade.stage,"exec")
        assert.deepEqual(parentTrade.executionProof,trade.admission!.at(-1))
        assert.equal(trade.netReturnPct,parentTrade.netReturnPct)
        assert.equal(trade.cost,parentTrade.cost)
      }
    }
    for (const bar of bars.slice(-2)) assert.deepEqual(restarted.processCandles(symbol,[bar],{allowExecution:true}),engine.processCandles(symbol,[bar],{allowExecution:true}))
    const intents = engine.pendingIntents().filter(intent=>intent.kind==="entry")
    assert.ok(intents.length)
    for (const intent of intents) {
      assert.equal(intent.source,"exec-qualified")
      assert.ok(intent.execPositionId)
      assert.ok(Math.abs(intent.notional-20)<1e-9)
    }
    assert.deepEqual(restarted.pendingIntents(),engine.pendingIntents())
  } finally { db.close() }
})

test("Real and Exec can select Short up to 30 and each width uses its own complete window", () => {
  const initial = checkExecWindows(settings.catalog!.strategyExecWindows)
  const exec = {...initial.exec,short:[30,20,28,24]}
  const windows = checkExecWindows({...initial,real:{...initial.real,short:[30]},exec})
  assert.deepEqual(windows.real.short,[30])
  assert.deepEqual(windows.exec.short,[20,24,28,30])
  assert.deepEqual(checkExecWindows({real:{short:[30]}}).real.short,[30])
  assert.throws(()=>checkExecWindows({main:{short:[30]}}),/distinct Exec window choices/)
  assert.throws(()=>checkExecWindows({...initial,exec:{...exec,short:[31]}}),/distinct Exec window choices/)
  assert.throws(()=>checkExecWindows({...initial,exec},50),/exceed retained/)
  const minimal = {long:["none"],short:[4,30],last:[1],shortOutcomes:["negative"]}
  const minimalExec = {...initial,base:{long:[10],short:[6],last:[1]},
    main:{long:["none"],short:[4],last:[1]},real:{long:["none"],short:[4],last:[1]},exec:minimal}
  assert.throws(()=>checkExecWindows(minimalExec,25),/Exec exec windows exceed retained samples/)
  assert.doesNotThrow(()=>checkExecWindows(minimalExec,31))
  const engine = new TradingEngine({...settings,catalog:{...settings.catalog,strategyExecWindows:windows,strategyExecSingleEntry:false}})
  const traded:ClosedTrade[]=[]
  engine.observeStageCloses(trade=>{if(trade.stage==="live") traded.push(trade)})
  engine.processCandles(symbol,bars,{allowExecution:true,eventLimit:0})
  const closings = [...new Set(traded.map(trade=>trade.admission?.at(-1)?.required))].sort((a,b)=>a!-b!)
  assert.ok(closings.includes(31),"30 Short closes plus one Last close are needed for the no-Long variant")
  assert.ok(closings.includes(41),"the inherited Base Long contributes ten more disjoint closes")
  assert.ok(traded.every(trade=>trade.admission!.at(-1)!.count===trade.admission!.at(-1)!.required))
  assert.ok(traded.every(trade=>trade.admission?.some(proof=>proof.stage==="real"&&proof.required===31&&proof.count===31)))
})

test("wide signed Real and Exec Sets keep their own parent, inherited Long and exact window", () => {
  const signed = {long:["none","inherit"],short:[30],last:[1],shortOutcomes:["positive","negative"],lastOutcomes:["positive","negative"]}
  const windows = checkExecWindows({base:{long:[10],short:[4],last:[1]},main:{long:["none"],short:[4],last:[1]},real:signed,exec:signed})
  const catalog = {strategyExecWindows:windows}
  const plan = new ParentBranches(catalog,true)
  const geometry = generateStrategyCatalog("test",settings.catalog)[0]
  const [base] = plan.variants(geometry,undefined,"base")
  const [main] = plan.variants(base,"normal","main")
  const real = plan.variants(main,"normal","real")
  const exec = real.flatMap(parent=>plan.variants(parent,"normal","exec"))
  assert.equal(real.length,8)
  assert.equal(new Set(exec.map(config=>config.id)).size,64)
  assert.equal(exec.length,execPathCount(windows))
  const restoredPlan=new ParentBranches(catalog,true)
  assert.deepEqual(exec.map(config=>restoredPlan.restore(config,geometry,()=>true)),exec)

  const returns = [-.05,...Array<number>(30).fill(-.02),...Array<number>(10).fill(.2)]
  for(const stage of ["real","exec"] as const){
    const configs=stage==="real"?real:plan.variants(real[0],"normal","exec")
    const qualified=configs.filter(config=>evaluateBlocks(blockPrefix(returns),config.branch!.windows![stage]!,1.1).state==="qualified")
    assert.equal(qualified.length,1)
    const policy=qualified[0].branch!.windows![stage]!
    assert.deepEqual(policy,execBlockPolicy(10,30,1,"negative","negative"))
    assert.equal(evaluateBlocks(blockPrefix(returns.slice(0,-1)),policy,1.1).state,"insufficient")
    assert.equal(evaluateBlocks(blockPrefix(returns),policy,4).state,"failed")
  }
})

test("both negative outcomes reach Exec through owned positions and complete gates at every stage", () => {
  const outcomes = ["positive","negative"]
  const next = {long:["inherit"],short:[4],last:[1],shortOutcomes:outcomes,lastOutcomes:outcomes}
  const windows = checkExecWindows({base:{...next,long:[10]},main:next,real:next,exec:next})
  const engine = new TradingEngine({...settings,catalog:{...settings.catalog,strategyExecWindows:windows,strategyExecSingleEntry:false}})
  const support = new Map<string,Set<string>>()
  engine.observeStageCloses(trade=>{
    if (trade.stage!=="live") return
    const gates = trade.admission!
    assert.deepEqual(gates.map(gate=>gate.stage),["base","main","real","exec"])
    assert.equal(new Set(gates.map(gate=>gate.laneId)).size,4)
    for (const gate of gates) {
      const [,long,short,last,shortOutcome,lastOutcome] = JSON.parse(gate.blockPolicyKey!)
      assert.deepEqual([long,short,last,gate.required,gate.count],[10,4,1,15,15])
      assert.equal(gate.checkedAt,trade.openedAt)
      assert.ok(gate.qualified&&gate.profitFactor!>=gate.minPF)
      const pairs = support.get(gate.stage) ?? new Set<string>()
      pairs.add(`${shortOutcome}/${lastOutcome}`)
      support.set(gate.stage,pairs)
    }
  })
  let seed = 113
  for (let i=0; i<1_800; i++) {
    seed = (Math.imul(seed,1_664_525)+1_013_904_223)>>>0
    const close = 100*1.003**i, timestamp = 1_790_000_040_000+i*60_000
    engine.processCandles(symbol,[{timestamp,open:close,high:close,low:close,close,volume:100}],{eventLimit:0})
    engine.processTick(symbol,close*(seed/2**32<.35?.996:1.01),timestamp+1_000)
  }
  for (const stage of ["base","main","real","exec"]) {
    assert.ok([...support.get(stage)!].some(pair=>pair.startsWith("negative/")),stage)
    assert.ok([...support.get(stage)!].some(pair=>pair.endsWith("/negative")),stage)
  }
  assert.ok(support.get("exec")!.has("negative/negative"))
  const {stages} = engine.snapshot({laneLimit:0,positionLimit:0})
  assert.equal(stages.find(stage=>stage.stage==="exec")!.postStage!.closed,stages.find(stage=>stage.stage==="live")!.closed)
})

test("terminal holdout reports only the settled positions that fed a child", async () => {
  const windows = checkExecWindows(settings.catalog!.strategyExecWindows)
  const engine = new TradingEngine({...settings,catalog:{...settings.catalog,strategyExecWindows:{...windows,exec:{...windows.exec,short:[4,30]}}}})
  const input = bars.map(({timestamp,...candle})=>({...candle,time:timestamp/1000-60}))
  const holdout = await runExecProgressionReplay(symbol,input,engine.settings)
  const byStage = Object.fromEntries(holdout.map(row=>[row.stage,row]))
  assert.ok(byStage.base.postStage!.closed>0)
  assert.ok(byStage.real.postStage!.closed>0)
  assert.ok(byStage.exec.postStage!.closed>0)
  assert.ok(byStage.exec.postStage!.closed<byStage.exec.closed)
  assert.equal(byStage.exec.postStage!.closed,byStage.live.closed)
  assert.equal(byStage.exec.postStage!.profitFactor,byStage.live.profitFactor)
  assert.equal(byStage.live.postStage,undefined)
  const [trend] = byStage.executed.indications!
  assert.equal(trend.source,"Trend")
  assert.equal(trend.execCloses,byStage.exec.closed)
  assert.equal(trend.closed,byStage.executed.closed)
  assert.equal(trend.profitFactor,byStage.executed.profitFactor)
})

test("Exec eligibility verifies the complete opening receipt restored with the matching Exec position", () => {
  const engine = new TradingEngine(settings)
  engine.processCandles(symbol,bars.slice(0,-1),{allowExecution:true,eventLimit:0})
  const state = engine.exportState()
  const live = Object.values(state.lanes).find(lane=>lane.stage==="live"&&lane.open?.executionEligible)!
  assert.ok(live)
  assert.ok(TradingEngine.fromOwnedCheckpoint(structuredClone(state)).isLiveIntentEligible(live.open!.id))
  const stale = structuredClone(state)
  stale.lanes[live.id].open!.admission![0].checkedAt -= 60_000
  assert.equal(TradingEngine.fromOwnedCheckpoint(stale).isLiveIntentEligible(live.open!.id),false)
  const invalid = live.open!.admission!.at(-1)!
  invalid.profitFactor = invalid.minPF-.01
  state.lanes[invalid.laneId].open!.executionProof = {...invalid}
  assert.equal(TradingEngine.fromOwnedCheckpoint(state).isLiveIntentEligible(live.open!.id),false)
})

test("cross-coordination stages retain the exact Base origin and their own step results", () => {
  const defaults = DEFAULT_ENGINE_SETTINGS.coordinations
  const setup:Partial<EngineSettings> = {...settings,
    coordinations:{...defaults,axis:{...defaults.axis,previous:4,last:1,reference:"same-stage"}},
    catalog:{...settings.catalog,strategyStageCoordinations:{main:["axis"],real:["block"],exec:["dca"]},strategyExecWindows:{
      base:{long:[10],short:[4],last:[1]},main:{long:["none"],short:[4],last:[1]},real:{long:["none"],short:[4],last:[1]},exec:{long:["none"],short:[4],last:[1]},
    }},
  }
  const engine = new TradingEngine(setup)
  const settled:ClosedTrade[]=[]
  engine.observeStageCloses(trade=>settled.push(trade))
  engine.processCandles(symbol,bars,{eventLimit:0})
  const state = engine.exportState()
  const executed = settled.filter(trade=>trade.executed)
  assert.ok(executed.length>0)
  for (const trade of executed) {
    const owners=trade.admission!.map(proof=>state.lanes[proof.laneId])
    assert.equal(owners[1].coordination,"axis")
    assert.equal(owners[2].coordination,"block")
    assert.equal(trade.coordination,"dca")
    assert.ok(owners.every(owner=>owner.symbol===trade.symbol&&owner.direction===trade.direction))
    assert.ok(owners.every(owner=>owner.config.branch!.geometryId===state.lanes[trade.laneId].config.branch!.geometryId))
    assert.ok(trade.admission!.every(proof=>proof.checkedAt===trade.openedAt))
  }
  assert.deepEqual(TradingEngine.fromOwnedCheckpoint(state).snapshot(),engine.snapshot())
})

test("Base coordinator selection keeps the hidden Axis probe and retires excluded origins", () => {
  const defaults = DEFAULT_ENGINE_SETTINGS.coordinations
  const selections = {base:["axis"],main:["normal"],real:["normal"],exec:["normal"]}
  const next = {long:["none"],short:[4],last:[1]}
  const engine = new TradingEngine({...settings,coordinations:{
    ...settings.coordinations!,
    axis:{...defaults.axis,enabled:true,previous:4,last:1,reference:"base"},
  },catalog:{...settings.catalog,strategyStageCoordinations:selections,strategyExecWindows:{
    base:{...next,long:[10]},main:next,real:next,exec:next,
  }}})
  const accepted:ClosedTrade[] = []
  engine.observeStageCloses(trade=>{if(trade.executed)accepted.push(trade)})
  engine.processCandles(symbol,bars,{eventLimit:0})
  assert.ok(accepted.length>0)
  const state = engine.exportState(), base = Object.values(state.lanes).filter(lane=>lane.stage==="base")
  assert.ok(base.some(lane=>lane.coordination==="normal"&&lane.baseObservation&&lane.calculationOnly))
  assert.ok(base.every(lane=>lane.baseObservation||lane.coordination==="axis"))
  assert.deepEqual(engine.snapshot().stages[0].baseCandidates,{observed:1,enoughSamples:1})
  assert.ok(accepted.every(trade=>state.lanes[trade.admission![0].laneId].coordination==="axis"))
  const restored = TradingEngine.fromOwnedCheckpoint(state)
  assert.deepEqual(restored.snapshot(),engine.snapshot())
  const catalog = restored.settings.catalog
  restored.updateSettings({catalog:{...catalog,strategyStageCoordinations:{...selections,base:["normal"]}}})
  assert.ok(restored.snapshot({laneLimit:Infinity}).lanes.every(lane=>!lane.current))
  const timestamp = bars.at(-1)!.timestamp + 60_000
  restored.processCandles(symbol,[{...makeBar(202),timestamp}],{allowExecution:true})
  assert.equal(restored.pendingIntents().length,0,"a retired Axis branch cannot emit a new exchange intent")
})

test("each enabled coordination and chosen Short size forms a separately qualified Exec path", () => {
  const windows = checkExecWindows({
    base:{long:[10],short:[4],last:[1]},main:{long:["none"],short:[4],last:[1]},
    real:{long:["none"],short:[4],last:[1]},exec:{long:["none"],short:[4,8],last:[1]},
  })
  const defaults = DEFAULT_ENGINE_SETTINGS.coordinations
  const engine = new TradingEngine({...settings,catalog:{...settings.catalog,strategyExecWindows:windows,strategyExecSingleEntry:false},
    coordinations:{...defaults,axis:{...defaults.axis,previous:4,last:1,reference:"same-stage"},relate:{...defaults.relate!,enabled:true}}})
  const routes = new Set<string>()
  engine.observeStageCloses(trade=>{
    if (trade.stage!=="live" || routes.has(trade.laneId)) return
    const proofs = trade.admission!
    assert.deepEqual(proofs.map(proof=>proof.stage),["base","main","real","exec"])
    assert.ok(proofs.every(proof=>proof.qualified&&proof.checkedAt===trade.openedAt&&proof.count===proof.required&&proof.profitFactor!>=proof.minPF))
    routes.add(trade.laneId)
  })
  engine.processCandles(symbol,bars.slice(0,125),{eventLimit:0})
  const {lanes} = engine.exportState()
  const coordinates = new Set<string>()
  for (const id of routes) {
    const lane = lanes[id]
    const {ancestors,windows:blocks} = lane.config.branch!
    coordinates.add([...ancestors.map(parent=>parent.coordination),lane.coordination,blocks!.exec!.short].join("/"))
  }
  assert.equal(coordinates.size,BRANCH_COORDINATIONS.length**4 * windows.exec.short.length)
  assert.equal(coordinates.size,routes.size,"one independent Set for every window and coordination path")
})

test("each stage's own PF can independently stop the next stage entry", () => {
  const stages = ["base","main","real","exec","live"] as const
  const short = {long:["none"],short:[4],last:[1]}
  const windows = checkExecWindows({base:{long:[10],short:[6],last:[1]},main:short,real:short,exec:short})
  const engine = new TradingEngine({...settings,catalog:{...settings.catalog,strategyExecWindows:windows}})
  let index = 110
  engine.processCandles(symbol,bars.slice(0,index))
  if (engine.hasOpenPositions()) engine.processCandles(symbol,[bars[index++]])
  assert.equal(engine.hasOpenPositions(),false)
  const state = engine.exportState()
  const openedStages = (candidate:TradingEngine) => candidate.processCandles(symbol,[bars[index]],{allowExecution:true})
    .filter(event=>event.type==="opened").map(event=>event.stage)
  assert.deepEqual(openedStages(engine),stages)
  for (const [depth,stage] of stages.slice(0,-1).entries()) {
    const partial = structuredClone(state)
    for (const lane of Object.values(partial.lanes).filter(lane=>lane.stage===stage)) {
      // The six-close Short block stays below its PF floor.
      lane.samples = lane.samples.map((_,i)=>[.1,1.03,-1.3,.01,.01,-.1][i]??.2)
    }
    assert.deepEqual(openedStages(TradingEngine.fromOwnedCheckpoint(partial)),stages.slice(0,depth+1),stage)
  }
})

test("selected windows validate their own widths and restore only the original signed policy",()=>{
  const base={selected:[{long:60,short:0,last:0},{long:10,short:12,last:1,pause:2}]}
  const child={selected:[{long:0,short:10,last:1,pause:2,minimalPolarity:"negative"}]}
  const windows=checkExecWindows({base,main:child,real:child,exec:child},60)
  assert.throws(()=>checkExecWindows({base,main:child,real:child,exec:child},59))
  assert.throws(()=>checkExecWindows({main:{selected:[{long:0,short:0,last:0,pause:1}]}}))
  const plan=new ParentBranches({strategyExecWindows:windows},true)
  const geometry=generateStrategyCatalog("test",settings.catalog)[0]
  const root=plan.variants(geometry,undefined,"base")[0]
  const main=plan.variants(root,"normal","main")[0]
  const real=plan.variants(main,"normal","real")[0]
  const exec=plan.variants(real,"normal","exec")[0]
  assert.equal(plan.restore(exec,geometry,()=>true),exec)
  const changed=structuredClone(exec)
  delete changed.branch!.windows!.exec!.shortMinWins
  assert.equal(plan.restore(changed,geometry,()=>true),undefined)
})

test("signed grids retain independent child Long counts and every distinct Pause policy",()=>{
  for(const stage of ["base","main","real","exec"] as const){
    const selected=researchWindows(stage,true)
    assert.equal(researchWindows(stage).length,stage==="base"?271:162)
    assert.equal(selected.length,stage==="base"?1471:882)
    const raw={base:{selected:[{long:10,short:0,last:1}]},[stage]:{selected}}
    const max = stage==="base"?67:37
    if(stage!=="base")assert.deepEqual([...new Set(selected.map(w=>w.long))],[0,10,20])
    assert.deepEqual(checkExecWindows(raw,max)[stage].selected,selected)
    assert.throws(()=>checkExecWindows(raw,max-1),/retained samples/)
  }
})

test("TP-specific stage defaults preserve shared windows and never mix sibling steps",()=>{
 const windows=checkExecWindows(DEFAULT_EXEC_WINDOWS)
 const plan=new ParentBranches({strategyExecWindows:windows},true)
 const source=generateStrategyCatalog("test",settings.catalog!)[0]
 for(const [tpStep,expected] of [[1,288],[6,144],[8,162],[10,288],[14,144],[3,108]]){
  assert.equal(execPathCount(windows,tpStep),expected)
  const geometry={...source,id:"tp"+tpStep,tpStep,stepUnitPct:.1}
  let lanes=plan.variants(geometry,undefined,"base")
  for(const stage of ["main","real","exec"] as const){
   lanes=lanes.flatMap(parent=>plan.variants(parent,"normal",stage))
   for(const lane of lanes){
    const w=lane.branch!.windows![stage]!
    assert.ok(windows[stage].selected!.some(item=>(!item.tpStep||item.tpStep===tpStep)&&
      item.long===w.long&&item.short===w.short&&item.last===w.minimal&&item.pause===w.pause))
   }
  }
  assert.equal(lanes.length,expected)
 }
})

test("TP tags survive settings round trips and cannot duplicate an untagged lane",()=>{
 const main=DEFAULT_EXEC_WINDOWS.main.selected!
 const first=main[0]
 const selected=[{...first,tpStep:1},...main]
 const checked=checkExecWindows({main:{selected}})
 assert.deepEqual(checked.main.selected,main)
 assert.throws(()=>checkExecWindows({base:{selected:[{...first,long:10,tpStep:1}]}}),/TP step/)
 assert.throws(()=>checkExecWindows({exec:{selected:[{...first,tpStep:0}]}}),/TP step/)
 const validated=validateConfiguration({...DEFAULTS,strategyExecWindows:DEFAULT_EXEC_WINDOWS})
 assert.deepEqual(checkExecWindows(validated.strategyExecWindows).main.selected,main)
})

test("optional Base TP preference replaces only tagged geometries and restores only eligible parent paths",()=>{
 const shared=[{long:0,short:0,last:0},{long:20,short:4,last:1}]
 const tagged=[{...shared[0],tpStep:3},{long:10,short:4,last:1,tpStep:4,pause:2}]
 const direct={selected:[shared[0]]}
 const raw={base:{selected:[...shared,...tagged],preferTpWindows:true},main:direct,real:direct,exec:direct}
 const windows=checkExecWindows(raw)
 assert.equal(windows.base.preferTpWindows,true)
 assert.equal(windows.base.selected!.length,4,"a tagged copy of a shared fallback is meaningful in preferred mode")
 assert.equal(checkExecWindows(validateConfiguration({...DEFAULTS,strategyExecWindows:raw}).strategyExecWindows).base.selected!.length,4)
 assert.throws(()=>checkExecWindows({...raw,base:{selected:tagged,preferTpWindows:true}}),/shared Base/)
 assert.throws(()=>checkExecWindows({...raw,main:{...direct,preferTpWindows:true}}),/Invalid Exec window block/)
 const plan=new ParentBranches({strategyExecWindows:windows},true)
 const old=new ParentBranches({strategyExecWindows:{...raw,base:{selected:[...shared,...tagged]}}},true)
 const source=generateStrategyCatalog("test",settings.catalog!)[0]
 for(const [tpStep,expected] of [[3,1],[4,1],[5,2]]){
  const geometry={...source,id:`preferred-tp${tpStep}`,stepUnitPct:.1,tpStep}
  const roots=plan.variants(geometry,undefined,"base")
  assert.equal(roots.length,expected)
  assert.equal(execPathCount(windows,tpStep),expected)
  for(const root of roots){
   const child=plan.variants(root,"normal","main")[0]
   assert.equal(plan.restore(child,geometry,()=>true)?.id,child.id)
  }
  for(const root of old.variants(geometry,undefined,"base")){
   const child=old.variants(root,"normal","main")[0]
   const allowed=roots.some(r=>r.id===root.id)
   assert.equal(Boolean(plan.restore(child,geometry,()=>true)),allowed,"an omitted shared branch cannot restore its descendants")
  }
 }
})

test("inherited zero and omitted long share one direct lane even with both outcomes",()=>{
  const child={long:["none","inherit"],short:[0],last:[0],lastOutcomes:["positive","negative"]}
  const windows=checkExecWindows({base:{long:[0],short:[4],last:[1]},main:child,real:child,exec:child})
  assert.equal(execPathCount(windows),1)
  const plan=new ParentBranches({strategyExecWindows:windows},true)
  const geometry=generateStrategyCatalog("direct",settings.catalog!)[0]
  let lanes=plan.variants(geometry,undefined,"base")
  for(const stage of ["main","real","exec"] as const){
    lanes=lanes.flatMap(parent=>plan.variants(parent,"normal",stage))
    assert.equal(lanes.length,1)
    assert.equal(plan.restore(lanes[0],geometry,()=>true),lanes[0])
  }
})

test("TP summaries preserve independent floors, qualified sets, promotion and funding across restore",()=>{
  const engine=new TradingEngine({...settings,catalog:{...settings.catalog,strategyTpSteps:[2,3,5],
    autoPfEnabled:true,autoPfMode:"set-history",autoPfMinSamples:3,autoPfHistory:10,autoPfRecalcEvery:2}})
  engine.processCandles(symbol,bars)
  const snapshot=engine.snapshot({laneLimit:100000})
  for(const s of snapshot.stages){
    const rows=s.tpPf!
    assert.deepEqual(rows.map(r=>r.tpStep),[2,3,5])
    assert.equal(rows.reduce((a,r)=>a+r.sets,0),s.validatedWindow!.sets)
    assert.equal(rows.reduce((a,r)=>a+r.later.closed,0),s.postStage?.closed??s.continuation?.closed??0)
    assert.equal(rows.reduce((a,r)=>a+r.executed.closed,0),s.executed?.closed??s.fundedLive?.closed??0)
    for(const r of rows){
      const ids=new Set(Object.values(engine.exportState().lanes).filter(l=>l.config.tpStep===r.tpStep).map(l=>l.id))
      const valid=snapshot.lanes.filter(l=>l.stage===s.stage&&l.validated&&ids.has(l.id))
      assert.ok(valid.length)
      assert.equal(r.sets,valid.length)
      assert.ok(Math.abs(r.effectiveMean!-valid.reduce((sum,l)=>sum+l.minPF,0)/valid.length)<1e-10)
      assert.ok(r.effectiveMean!>=r.defaultMean!-1e-10)
      assert.equal(r.lossWeightedFloor,null)
      assert.equal(r.pfState,"no-losses")
    }
  }
  assert.deepEqual(TradingEngine.fromSerialized(engine.serializeState()).snapshot().stages,snapshot.stages)
})

test("direct siblings accept immediately and measured siblings reuse each parent Set with earlier closes",()=>{
  const child={long:["none"],short:[0,4],last:[0]}
  const strategyExecWindows={base:{long:[0],short:[0],last:[0]},main:child,real:child,exec:child}
  for(const scope of ["context","config","both"] as const){
    const engine=new TradingEngine({...settings,stageWindowScope:scope,catalog:{...settings.catalog,strategyExecWindows}})
    const closed:ClosedTrade[]=[]
    engine.observeStageCloses(t=>closed.push(t))
    engine.processCandles(symbol,bars.slice(0,100))
    const ids=Object.keys(engine.exportState().lanes).sort()
    assert.ok(Object.values(engine.exportState().lanes).every(l=>!l.baseObservation))
    engine.processCandles(symbol,bars.slice(100))
    const book=engine.exportState().lanes
    assert.ok(ids.every(id=>book[id]),"every initially materialized Set remains present")
    assert.equal(new Set(Object.keys(book)).size,Object.keys(book).length,"each new stage Set has one stable lane identity")
    const byId=new Map(closed.map(t=>[t.id,t]))
    const counts=new Map<string,number[]>()
    for(const t of closed){
      const tape=counts.get(t.laneId)??[]
      tape.push(t.closedAt)
      counts.set(t.laneId,tape)
    }
    for(const stage of ["base","main","real","exec","live"] as const){
      const lanes=Object.values(book).filter(l=>l.stage===stage&&!l.baseObservation)
      assert.equal(lanes.length,({base:1,main:2,real:4,exec:8,live:8})[stage])
      for(const lane of lanes){
        assert.ok(lane.closedCount>10)
        assert.equal(lane.closedCount,counts.get(lane.id)?.length)
      }
    }
    for(const stage of ["main","real","exec"] as const){
      const first=new Map<string,number>()
      for(const t of closed)for(const proof of t.admission??[]){
        if(proof.stage===stage&&!first.has(proof.laneId))first.set(proof.laneId,proof.count)
      }
      assert.deepEqual([...new Set(first.values())].sort(),[1,4])
    }
    for(const t of closed){
      if(t.stage==="base")continue
      const parent=byId.get(t.parentPositionId!)!
      assert.equal(parent.openedAt,t.openedAt)
      assert.equal(parent.laneId,t.admission!.at(-1)!.laneId)
      for(const proof of t.admission!){
        const source=book[proof.laneId]
        assert.ok(proof.stage!=="live")
        const width=source.config.branch!.windows![proof.stage]!.short
        const prior=counts.get(proof.laneId)!.filter(at=>at<t.openedAt).length
        assert.equal(proof.directAdmission,undefined)
        assert.ok(proof.profitFactor!==null&&proof.profitFactor>=proof.minPF)
        assert.ok(proof.qualified&&proof.count===proof.required)
        assert.equal(proof.required,width===0?Math.min(20,prior):4)
        assert.ok(proof.required>0)
        assert.equal(proof.checkedAt,t.openedAt)
        assert.ok(counts.get(proof.laneId)![proof.required-1]<t.openedAt)
      }
    }
  }
})

test("direct receivers collect the first eligible entry but cannot relay an unqualified parent or restore its bypass",()=>{
  const direct={selected:[{long:0,short:0,last:0}]}
  const engine=new TradingEngine({...settings,catalog:{...settings.catalog,strategyExecWindows:
    {base:direct,main:direct,real:direct,exec:direct}}})
  let firstMain=-1
  for(const [i,bar] of bars.entries()){
    engine.processCandles(symbol,[bar])
    const lanes=Object.values(engine.exportState().lanes)
    const main=lanes.find(l=>l.stage==="main")
    if(!main)continue
    firstMain=i
    assert.ok(main.open)
    assert.equal(main.closedCount,0)
    const parent=lanes.find(l=>l.open?.id===main.open!.parentPositionId)!
    assert.equal(parent.stage,"base")
    assert.equal(parent.open!.openedAt,main.open.openedAt)
    assert.equal(main.open.admission![0].qualified,true)
    assert.equal(main.open.admission![0].count,1,"this mechanics fixture explicitly sets the evidence minimum to one")
    assert.ok(!lanes.some(l=>l.stage==="real"))
    break
  }
  assert.ok(firstMain>0)
  const checkpoint=engine.exportState()
  const main=Object.values(checkpoint.lanes).find(l=>l.stage==="main")!
  main.parentProof=[{...main.parentProof![0],directAdmission:true,qualified:false,count:0,required:0,profitFactor:null,pfState:"empty"}]
  const restored=TradingEngine.fromOwnedCheckpoint(checkpoint)
  restored.processCandles(symbol,bars.slice(firstMain+1))
  assert.ok(!Object.values(restored.exportState().lanes).some(l=>l.stage==="real"))
  assert.ok(!restored.exportState().lanes[main.id].open,"the former entry still settles")
  engine.processCandles(symbol,bars.slice(firstMain+1))
  assert.ok(engine.snapshot().stages.find(s=>s.stage==="live")!.closed>0)
})

test("TP-specific Base windows are isolated through plan counts, children and restoration",()=>{
  const direct={long:0,short:0,last:0}
  const tagged={long:30,short:12,last:4,pause:2,tpStep:6}
  const child={selected:[direct]}
  const windows=checkExecWindows({base:{selected:[direct,tagged]},main:child,real:child,exec:child})
  const plan=new ParentBranches({strategyExecWindows:windows},true)
  const base=generateStrategyCatalog("trial",settings.catalog!)[0]
  const matched={...base,id:"six",tpStep:6,stepUnitPct:.1}
  const other={...base,id:"eight",tpStep:8,stepUnitPct:.1}
  assert.deepEqual(plan.baseSampleCounts(matched),[0,46])
  assert.deepEqual(plan.baseSampleCounts(other),[0])
  assert.deepEqual([execPathCount(windows,6),execPathCount(windows,8)],[2,1])
  const roots=plan.variants(matched,undefined,"base")
  assert.equal(roots.length,2)
  assert.equal(plan.variants(other,undefined,"base").length,1)
  assert.equal(plan.restore(roots[1],matched,()=>true)?.id,roots[1].id)
  assert.equal(plan.restore(roots[1],{...matched,tpStep:8},()=>true),undefined)
})
