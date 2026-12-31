import assert from "node:assert/strict"
import { test } from "node:test"
import { AUTO_PF_DEFAULTS, autoPfMinimum } from "../core/auto-pf"
import { generateStrategyCatalog } from "../core/catalog"
import { DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG, TradingEngine, windowMetrics } from "../core/engine"
import { DEFAULTS, flatEngineSettings, hydrate, validateConfiguration } from "../core/settings-schema"
import { stageMinimumPf } from "../core/stage-pf"
import { StateStore } from "../core/store"
import type { Candle, ClosedTrade } from "../core/types"

const catalog = {
  ...AUTO_PF_DEFAULTS, autoPfMinSamples:3, autoPfHistory:6, autoPfAdjustment:2, autoPfRecalcEvery:1,
  strategyTpSteps:[3], strategySlRatios:[1], strategyExitModes:["fixed"], strategyIndicationTypes:["Trend"], strategySignalPeriods:[10],
}

test("Auto PF raises an exact Set's floor from its own older dated returns", () => {
  const [config] = generateStrategyCatalog("test",catalog)
  const policy = config.autoPfPolicy!
  const evaluate = (samples:number[],timedSampleCount=samples.length) => windowMetrics({config,samples,closedCount:samples.length,timedSampleCount},2,1)
  const recent = [1.2,-1]
  const good = evaluate([...recent,1,1,-1])
  const weak = evaluate([...recent,.1,-1,-.5])
  assert.equal(good.minPF,policy.fallback)
  assert.equal(good.qualified,true)
  assert.equal(weak.minPF,policy.cap)
  assert.equal(weak.qualified,false)
  assert.equal(weak.profitFactor,good.profitFactor)
  assert.deepEqual(weak.autoPf,{mode:"set-history",samples:3,profit:.1,loss:1.5})
  assert.deepEqual(evaluate([...recent,.1,-1,-.5],4).autoPf,{mode:"fallback",samples:2})
  assert.equal(evaluate([1]).enoughSamples,false)
  assert.equal(evaluate([NaN,1,1,1,1]).qualified,false)
  assert.equal(windowMetrics({config,samples:recent,closedCount:2},2,1.4).minPF,1.4)
})

test("legacy TP-based settings and new Auto PF settings round trip independently", () => {
  const old:Record<string,unknown> = {...DEFAULTS,autoPfEnabled:true}
  for (const key of ["autoPfMode","autoPfFallback","autoPfMinSamples","autoPfHistory","autoPfAdjustment"]) delete old[key]
  assert.equal(validateConfiguration(old).autoPfMode,"tp-distance")
  assert.equal(hydrate({autoPfEnabled:"true",autoPfRatio:"0.5"}).autoPfMode,"tp-distance")
  assert.equal(hydrate({}).autoPfEnabled,true)
  assert.throws(()=>validateConfiguration({...DEFAULTS,autoPfMinSamples:9,autoPfHistory:8}),/Auto PF/)
  assert.throws(()=>validateConfiguration({...DEFAULTS,autoPfFallback:2,autoPfMax:1.5}),/Auto PF/)
  const legacyEngine = new TradingEngine({catalog:{autoPfEnabled:true,strategyTpSteps:[3],strategySlRatios:[1]}})
  assert.equal(flatEngineSettings(legacyEngine.settings,{historyCandles:4320,symbolCount:3}).autoPfMode,"tp-distance")
  assert.equal(legacyEngine.settings.catalog.autoPfMode,undefined)
})

test("Auto PF provenance survives checkpoint restart and children need fresh proofs after a parent dip", () => {
  const symbol = "BTC-USDT"
  const engine = new TradingEngine({
    symbols:[symbol],stageGateMode:"exec-branches",stageMinSamples:1,execEndWindow:0,execMinPF:1.15,
    catalog:{...catalog,strategyExecWindows:{base:{long:[10],short:[4],last:[1]},
      main:{long:["none"],short:[4],last:[1]},real:{long:["none"],short:[4],last:[1]},exec:{long:["none"],short:[4],last:[1]}}},
    coordinations:{
      axis:{...DEFAULT_ENGINE_SETTINGS.coordinations.axis,enabled:false},
      block:{...DEFAULT_ENGINE_SETTINGS.coordinations.block,enabled:false},
      dca:{...DEFAULT_ENGINE_SETTINGS.coordinations.dca,enabled:false},
    },
  })
  const bar = (index:number,close:number):Candle => ({timestamp:1790000040000+index*60_000,open:close,high:close,low:close,close,volume:1})
  const closes:ClosedTrade[] = []
  engine.observeStageCloses(trade=>closes.push(trade))
  const run = Array.from({length:111},(_,i)=>bar(i,100*1.006**i))
  engine.processCandles(symbol,run,{eventLimit:0})
  const executed = closes.filter(trade=>trade.executed)
  assert.ok(executed.length>10)
  assert.ok(executed.some(trade=>trade.executionProof?.autoPf?.mode === "fallback"))
  assert.ok(executed.every(trade=>trade.executionProof?.stage==="exec"&&trade.executionProof.checkedAt===trade.openedAt&&trade.executionProof.minPF>=1.15))
  for (const [index,stage] of (["base","main","real"] as const).entries()) {
    const proof = executed.find(trade=>trade.admission?.[index].autoPf?.mode==="set-history")!.admission![index]
    const lane = engine.snapshot().lanes.find(lane=>lane.id===proof.laneId)!
    assert.ok(lane.autoPf)
    const config=generateStrategyCatalog("test",catalog)[0]
    assert.equal(proof.minPF,Math.max(stageMinimumPf(config,stage,engine.settings),autoPfMinimum(config.autoPfPolicy,proof.autoPf)))
  }
  const store = new StateStore(":memory:")
  try {
    store.migrateLaneCheckpoint(engine.checkpointMetadata(),engine.checkpointLanes(true),[],engine.settings,()=>{})
    const restored = TradingEngine.fromOwnedCheckpoint(store.loadEngineState()!)
    assert.deepEqual(restored.snapshot(),engine.snapshot())
    const dip = run.at(-1)!.close*.982
    const originalOpen = new Set(engine.snapshot().positions.filter(position=>position.executed).map(position=>position.id))
    assert.ok(originalOpen.size)
    const observed = engine.processTick(symbol,dip,run.at(-1)!.timestamp+10000)
    const actual = observed.find(event=>event.trade?.executed)!.trade!
    assert.ok(originalOpen.has(actual.id))
    assert.ok(actual.netReturnPct<0)
    assert.deepEqual(restored.processTick(symbol,dip,run.at(-1)!.timestamp+10000),observed)
    const afterDip = bar(111,dip*1.004)
    const events = engine.processCandles(symbol,[afterDip])
    assert.deepEqual(restored.processCandles(symbol,[afterDip]),events)
    assert.ok(events.some(event=>event.type==="opened"&&event.stage==="base"))
    assert.ok(!events.some(event=>event.type==="opened"&&event.stage!=="base"))
  } finally { store.close() }
})

test("the Auto PF calibration of a Set is made once per pause of closes and does not depend on how it is reached", async () => {
  const { autoPfEvidence, autoPfPolicy } = await import("../core/auto-pf")
  const policy = autoPfPolicy({ ...AUTO_PF_DEFAULTS, autoPfMinSamples: 3, autoPfHistory: 6, autoPfRecalcEvery: 4 })!
  assert.equal(policy.recalcEvery, 4)
  const closes = Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? -1 : 1) * (1 + i / 10))
  const at = (count: number) => {
    const returns = closes.slice(0, count).reverse() // newest first
    return autoPfEvidence(policy, returns, 2, count, { closedCount: count })
  }
  for (let count = 12; count <= 29; count++) {
    const boundary = count - count % 4
    assert.deepEqual(at(count), at(boundary), `${count} closes use the calculation made at ${boundary}`)
  }
  const every = autoPfPolicy({ ...AUTO_PF_DEFAULTS, autoPfMinSamples: 3, autoPfHistory: 6, autoPfRecalcEvery: 1 })!
  const fresh = (count: number) => autoPfEvidence(every, closes.slice(0, count).reverse(), 2, count, { closedCount: count })
  assert.notDeepEqual(fresh(13), fresh(12), "a pause of 1 recalculates at every close")
  assert.throws(() => autoPfPolicy({ ...AUTO_PF_DEFAULTS, autoPfRecalcEvery: 0 }), /autoPfRecalcEvery/)
})

test("immutable histories do not share Auto PF across different close-count boundaries", () => {
  const [config] = generateStrategyCatalog("test",{...catalog,autoPfRecalcEvery:4})
  const samples = Object.freeze([1,1,-1,-1,-1,1,1,1,1]) as unknown as number[]
  const blocks = Object.freeze({long:0,short:2,minimal:0,shortPolarity:"positive" as const,minimalPolarity:"positive" as const,lastRequiresPF:true})
  const cohort=(closedCount:number,history=samples)=>({config,samples:history,closedCount,timedSampleCount:history.length})
  const a=windowMetrics(cohort(8),2,1,blocks)
  const b=windowMetrics(cohort(11),2,1,blocks)
  const expected=windowMetrics(cohort(11,[...samples]),2,1,blocks)
  assert.deepEqual(b,expected)
  assert.notDeepEqual(a.autoPf,b.autoPf)
})

test("a same-clock close cannot advance the causal Auto PF recalculation boundary", () => {
  const [config]=generateStrategyCatalog("test",{...catalog,autoPfRecalcEvery:4})
  const engine=new TradingEngine()
  const lane={config,samples:[2,1,-1,-1,-1,1,1,1],closedCount:8,sampleTimes:[800,700,600,500,400,300,200,100]}
  const causal=(engine as unknown as {contextEvidence:(input:typeof lane,before:number)=>{samples:number[],closedCount:number,timedSampleCount:number}}).contextEvidence(lane,800)
  assert.equal(causal.closedCount,7)
  assert.deepEqual(causal.samples,lane.samples.slice(1))
  assert.equal(causal.timedSampleCount,7)
})

test("each range and TP step resolves its own Auto PF policy without changing its siblings", () => {
  const steps = { ...STEP_ENGINE_CATALOG, strategyEnabledRanges: ["Micro", "Short"], strategyIndicationTypes: ["Trend"], strategyExitModes: ["fixed"] }
  const configs = (autoPfByTp?: unknown) => generateStrategyCatalog("test", { ...steps, ...(autoPfByTp ? { autoPfByTp } : {}) })
  const plain = configs(), [first] = plain.filter(config => config.range === "Short"), step = first.tpStep!
  const tuned = configs({ Short: { adjustment: .25 }, [`Short:${step}`]: { fallback: 1.2, history: 20 } })
  assert.equal(tuned.length, plain.length)
  for (const [index, config] of tuned.entries()) {
    const before = plain[index], { adjustment, fallback, history, minSamples } = config.autoPfPolicy!
    assert.deepEqual([config.range, config.tpStep, config.slStep], [before.range, before.tpStep, before.slStep])
    if (config.range === "Micro") { assert.equal(config.id, before.id); assert.deepEqual(config.autoPfPolicy, before.autoPfPolicy); continue }
    assert.notEqual(config.id, before.id, "a new policy starts its own evidence")
    assert.deepEqual([adjustment, fallback, history, minSamples], config.tpStep === step ? [.25, 1.2, 20, 16] : [.25, 1, 40, 16])
  }
  assert.deepEqual(configs({ [`Short:${step}`]: { adjustment: .1 } }).filter((config, index) => config.id !== plain[index].id).map(config => config.tpStep),
    plain.filter(config => config.range === "Short" && config.tpStep === step).map(() => step), "only the listed step changes")
  assert.throws(() => configs({ Short: { minSamples: 30 }, [`Short:${step}`]: { history: 20 } }), /autoPfMinSamples/, "range and step values must be valid together")
})
