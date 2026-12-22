import assert from "node:assert/strict"
import { test } from "node:test"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine } from "../core/engine"
import { EXEC_PROFILES, PROFILE_DCA_SIZING } from "../core/exec-profile"
import { generateEngineCatalog } from "../core/catalog"
import { ParentBranches } from "../core/stage-branches"
import { DEFAULT_EXEC_WINDOWS, REQUESTED_EXEC_WINDOWS } from "../core/last-n-grid"
import { TerminalRuntime } from "../core/runtime"
import { StateStore } from "../core/store"
import type { Candle, ClosedTrade } from "../core/types"
import preset from "../research-data/exec-dca-trend-preset.json"
import reference from "../research-data/exec-trend-sar-reference.json"

const symbols = ["UP-USDT","DOWN-USDT"]
const [trend,sar] = EXEC_PROFILES
const configured = { ...DEFAULT_ENGINE_SETTINGS, symbols, stageGateMode:"exec-branches" as const,
  catalog:{...DEFAULT_ENGINE_SETTINGS.catalog,strategyEnabledRanges:["Minimal"],strategyIndicationTypes:["Trend"],
    strategyTpSteps:[6],strategySlRatios:[1],strategyExitModes:["fixed"],
    strategyExecWindows:{base:{long:[20],short:[8],last:[2]},main:{long:["inherit"],short:[8],last:[2]},
      real:{long:["inherit"],short:[8],last:[2]},exec:{long:["inherit"],short:[20],last:[2]}},
    strategyStageCoordinations:{main:["block"],real:["block"],exec:["block"]}},
  symbolFees:{"DOWN-USDT":{makerFeePct:.02,takerFeePct:.06}},
}

test("the narrow Trend and SAR reference saves and reloads the historical geometry and routing",()=>{
  const store = new StateStore(":memory:")
  const runtime = new TerminalRuntime("bingx-x02",store)
  try {
    runtime.saveFlatSettings(reference)
    const settings = runtime.engine.settings
    const geometries = generateEngineCatalog(settings)
    assert.deepEqual(geometries.map(config=>[
      config.execProfile??config.type,config.range,config.tpStep,config.slRatio,config.position_cost_step,config.indicationSourceId,
    ]),[
      ["Trend","Minimal",6,1,20,undefined],
      [trend.id,"Short",12,1.2,10,undefined],
      [sar.id,"Short",12,1.2,20,"parabolic-sar-0.01-0.15"],
      [sar.id,"Short",12,1.2,20,"sar-fast"],
    ])
    const plan = new ParentBranches(settings.catalog,true)
    assert.deepEqual(plan.baseChoices(geometries[0]),["normal","dca"])
    assert.deepEqual(plan.choices("exec","dca",geometries[0]),["normal"])
    assert.deepEqual(plan.choices("exec","normal",geometries[1]),["dca"])
    assert.equal(runtime.control.historyCandles,14_400)
    assert.equal(runtime.engine.settings.catalog.strategyExecSingleEntry,false)
    runtime.saveFlatSettings({strategyExecSingleEntry:false})
    assert.equal(TradingEngine.fromSerialized(runtime.engine.serializeState()).settings.catalog.strategyExecSingleEntry,false)
  } finally {
    runtime.shutdown()
    store.close()
  }
})

test("recovery profiles retain signed Last-N branches across saved settings and use their own geometry",()=>{
  const profile = EXEC_PROFILES.find(profile=>profile.id==="trend-recovery-dca-v1")!
  const store=new StateStore(":memory:")
  const runtime=new TerminalRuntime("bingx-x02",store)
  let restored:TerminalRuntime|undefined
  try {
    runtime.saveFlatSettings({[profile.setting]:true})
    const settings=runtime.engine.settings
    const geometries=generateEngineCatalog(settings).filter(config=>config.execProfile===profile.id)
    assert.deepEqual(geometries.map(config=>[config.type,config.position_cost_step,config.tpStep,config.slStep]),[["Trend_Efficiency",10,8,6]],"the research Minimal TP 8 / SL 0.8 x TP as static steps")
    const plan=new ParentBranches(settings.catalog,true)
    const roots=plan.variants(geometries[0],undefined,"base")
    assert.equal(roots.length,6,"every profile inherits the validated Base windows")
    assert.deepEqual(new Set(roots.map(config=>config.branch!.windows!.base!.long)),new Set([0,30,40,50]))
    assert.ok(roots.some(config=>config.branch!.windows!.base!.short===12&&config.branch!.windows!.base!.shortPolarity==="positive"&&config.branch!.windows!.base!.minimalPolarity==="negative"))
    assert.ok(roots.some(config=>config.branch!.windows!.base!.short===4&&config.branch!.windows!.base!.shortPolarity==="negative"))
    assert.ok(roots.some(config=>config.branch!.windows!.base!.pause===1&&config.branch!.windows!.base!.shortPolarity==="negative"))
    const negative=roots.find(config=>config.branch!.windows!.base!.shortPolarity==="negative")!
    const main=plan.variants(negative,"dca","main"),real=plan.variants(main[0],"dca","real")
    const exec=plan.variants(real[0],"dca","exec")
    assert.equal(exec.length,3)
    assert.ok(exec.every(branch=>plan.restore(branch,geometries[0],coordination=>coordination==="dca")===branch))
    const sibling=generateEngineCatalog(settings).find(config=>config.execProfile===trend.id)!
    assert.ok(exec.every(branch=>plan.restore(branch,sibling,()=>true)===undefined))
    runtime.shutdown()
    restored=new TerminalRuntime("bingx-x02",store)
    assert.equal(restored.engine.settings.catalog[profile.setting],true)
    restored.saveFlatSettings({[profile.setting]:false})
    assert.ok(generateEngineCatalog(restored.engine.settings).every(config=>config.execProfile!==profile.id))
  } finally {restored?.shutdown();runtime.shutdown();store.close()}
})

test("the shared Base grid applies to profile strategies while researched child windows remain intact",()=>{
  const profileSettings={...configured,catalog:{...configured.catalog,strategyTrendDcaEnabled:true,strategyExecWindows:DEFAULT_EXEC_WINDOWS}}
  const geometry=generateEngineCatalog(profileSettings).find(config=>config.execProfile===trend.id)!
  const defaultPlan=new ParentBranches({strategyExecWindows:DEFAULT_EXEC_WINDOWS},true)
  assert.equal(defaultPlan.baseWindows(geometry).length,6,"the validated Base windows are shared by ordinary and profile configurations")
  const plan=new ParentBranches({strategyExecWindows:REQUESTED_EXEC_WINDOWS},true)
  const base=plan.variants(geometry,undefined,"base")
  assert.equal(base.length,210,"the explicit expanded Base grid reaches every profile strategy")
  const main=plan.variants(base[0],"dca","main")
  const real=plan.variants(main[0],"dca","real")
  const exec=plan.variants(real[0],"dca","exec")
  assert.equal(main.length,6);assert.equal(real.length,6);assert.equal(exec.length,6)
  const fields=(config:any,stage:"real"|"exec")=>{
    const policy=config.branch.windows[stage]
    return [policy.long,policy.short,policy.minimal,policy.shortPolarity,policy.minimalPolarity]
  }
  assert.deepEqual(real.map(config=>fields(config,"real")),exec.map(config=>fields(config,"exec")))
})

function tape(sign:number): Candle[] {
  let price=100
  return Array.from({length:520},(_,index)=>{
    price *= 1+sign*(index%7===5?-.0035:.010)
    return {timestamp:1790000040000+60_000*index,open:price,high:price,low:price,close:price,volume:100}
  })
}

test("new and old Exec connections enable validated profiles and save independent opt-outs",()=>{
  const store=new StateStore(":memory:")
  const fresh=new TerminalRuntime("bingx-x02",store)
  const defaults=fresh.snapshot().settings
  assert.equal(defaults.strategyExecSingleEntry,"false")
  for(const profile of EXEC_PROFILES)assert.equal(defaults[profile.setting],String(profile.enabledByDefault))
  assert.equal(fresh.engine.snapshot({laneLimit:0}).catalogCount,507,'498 lean default configurations (six sources x Micro, Minimal, Short; the 2.5 stop limit drops Micro TP 2 / SL 8) plus the nine Exec profile geometries')
  const sarGeometries=generateEngineCatalog(fresh.engine.settings).filter(config=>config.execProfile===sar.id)
  assert.deepEqual(sarGeometries.map(config=>config.indicationSourceId),[...sar.catalogs[0].strategyIndicationSources])
  assert.equal(new Set(sarGeometries.map(config=>config.id)).size,2)
  assert.equal(fresh.control.running,false)
  fresh.shutdown()
  const before=new TradingEngine(configured)
  const legacy=before.exportState()
  delete legacy.settings.catalog.strategyExecSingleEntry
  store.saveEngineJSON(JSON.stringify(legacy),[],legacy.settings)
  const upgraded=new TerminalRuntime("bingx-x02",store)
  assert.equal(upgraded.snapshot().settings.strategyTrendDcaEnabled,"true")
  assert.equal(upgraded.snapshot().settings.strategyExecSingleEntry,"false")
  assert.deepEqual(upgraded.engine.settings.catalog.strategyExecWindows,configured.catalog.strategyExecWindows)
  assert.equal(upgraded.engine.settings.coordinations.dca.multiplier,2)
  upgraded.saveFlatSettings({strategyTrendDcaEnabled:false,strategyExecSingleEntry:false})
  upgraded.shutdown()
  const reopened=new TerminalRuntime("bingx-x02",store)
  assert.equal(reopened.snapshot().settings.strategyTrendDcaEnabled,"false")
  assert.equal(reopened.snapshot().settings.strategyExecSingleEntry,"false")
  assert.equal(reopened.engine.snapshot({laneLimit:0}).catalogCount,before.snapshot({laneLimit:0}).catalogCount+8)
  reopened.saveFlatSettings({strategyTrendDcaEnabled:true,variantDcaEnabled:false})
  assert.equal(reopened.engine.snapshot({laneLimit:0}).catalogCount,before.snapshot({laneLimit:0}).catalogCount)
  reopened.saveFlatSettings({variantDcaEnabled:true})
  assert.equal(reopened.engine.snapshot({laneLimit:0}).catalogCount,before.snapshot({laneLimit:0}).catalogCount+9)
  reopened.saveFlatSettings({strategyInverseRecoveryDcaEnabled:true})
  const inverse=generateEngineCatalog(reopened.engine.settings).filter(config=>config.execProfile==="inverse-recovery-dca-v1")
  assert.equal(inverse.length,4)
  assert.deepEqual(new Set(inverse.map(config=>config.indicationSourceId)),new Set(["inverse-rsi2-turn-10","inverse-follow-sar-std"]))
  assert.equal(reopened.engine.snapshot({laneLimit:0}).catalogCount,before.snapshot({laneLimit:0}).catalogCount+13)
  reopened.saveFlatSettings({strategyActivityMomentumDcaEnabled:true})
  const activity=generateEngineCatalog(reopened.engine.settings).filter(config=>config.execProfile==="activity-momentum-dca-v1")
  assert.deepEqual(activity.map(config=>[config.indicationSourceId,config.range,config.tpStep,config.slRatio]),[["act-hf-8","Minimal",8,.8]])
  assert.equal(reopened.engine.snapshot({laneLimit:0}).catalogCount,before.snapshot({laneLimit:0}).catalogCount+14)
  reopened.shutdown();store.close()
})

test("default Trend + DCA reproduces the isolated profile across sides, fees and restart",()=>{
  const actual=new TradingEngine({...configured,catalog:{...configured.catalog,strategyExecWindows:preset.strategyExecWindows,strategyTrendDcaEnabled:true}})
  const db=new StateStore(":memory:")
  const isolated=new TerminalRuntime("bingx-x02",db)
  // The archived preset stored a flat 1.10. Compare the same policy on both paths.
  isolated.saveFlatSettings({...preset,autoPfFallback:DEFAULT_ENGINE_SETTINGS.catalog.autoPfFallback,autoPfAdjustment:DEFAULT_ENGINE_SETTINGS.catalog.autoPfAdjustment,
    tpStepMinPfMultiplier:DEFAULT_ENGINE_SETTINGS.catalog.tpStepMinPfMultiplier,
    baseProfitFactor:configured.stageMinPF.base,mainProfitFactor:configured.stageMinPF.main,
    realProfitFactor:configured.stageMinPF.real,execMinPF:configured.execMinPF??1})
  const profile=generateEngineCatalog(actual.settings).find(c=>c.execProfile===trend.id)!
  assert.equal(profile.autoPfPolicy?.fallback,1)
  isolated.engine.updateSettings({symbols,symbolFees:configured.symbolFees})
  const expected:ClosedTrade[]=[], received:ClosedTrade[]=[]
  isolated.engine.observeStageCloses(trade=>expected.push(trade))
  actual.observeStageCloses(trade=>{if(trade.configId.includes(trend.id))received.push(trade)})
  for(const [i,symbol] of symbols.entries()){
    const rows=tape(i===0?1:-1)
    isolated.engine.processCandles(symbol,rows,{eventLimit:0})
    actual.processCandles(symbol,rows,{eventLimit:0,allowExecution:true})
  }
  const accepting=actual.snapshot().positions.find(p=>p.executed&&p.configId.includes(trend.id)&&p.addedSteps===0)!
  assert.ok(accepting)
  const direction=accepting.direction==="long"?1:-1
  const at=actual.lastProcessedAt(accepting.symbol)!+5000
  for (const engine of [actual,isolated.engine]) {
    engine.processTick(accepting.symbol,accepting.lastAddPrice*(1-direction*.0035),at)
    engine.processTick(accepting.symbol,accepting.lastAddPrice*(1+direction*.025),at+5000)
  }
  const result=(t:ClosedTrade)=>[t.configId.replace(`.${trend.id}`,""),t.symbol,t.stage,t.coordination,t.direction,
    t.openedAt,t.closedAt,t.entryPrice,t.exitPrice,t.quantity,t.cost,t.netReturnPct,t.fills,t.executed,Boolean(t.progressionProof)]
  assert.equal(received.length,expected.length)
  for(const [i,t] of received.entries())assert.deepEqual(result(t),result(expected[i]),"trade "+i)
  const accepted=received.filter(t=>t.stage==="live"&&t.executed)
  assert.ok(accepted.some(t=>t.direction==="long")&&accepted.some(t=>t.direction==="short"))
  assert.ok(accepted.some(t=>t.fills.some(fill=>fill.kind==="dca")))
  assert.ok(accepted.length<=received.filter(t=>t.stage==="live").length)
  assert.equal(actual.snapshot().stages.find(s=>s.stage==="exec")!.execProfiles![trend.id]!.closed,accepted.length)
  const profileLanes=actual.snapshot().lanes.filter(lane=>lane.configId.includes(trend.id))
  assert.ok(profileLanes.filter(lane=>lane.stage!=="base").every(lane=>lane.coordination==="dca"))
  assert.ok(Object.values(actual.exportState().lanes).some(lane=>!lane.configId.includes(trend.id)))
  for(const lane of Object.values(actual.exportState().lanes).filter(lane=>lane.stage==="live"&&lane.config.execProfile===trend.id)){
    const policy=lane.config.autoPfPolicy!
    const continuationHistory=(actual.settings.execEndWindow??20)+policy.history+(policy.recalcEvery??1)-1
    assert.ok(lane.samples.length>=Math.min(lane.closedCount,continuationHistory+1),"Live continuation retains enough closes to rebuild paused Auto PF")
  }
  const restored=TradingEngine.fromSerialized(actual.serializeState())
  assert.deepEqual(restored.snapshot(),actual.snapshot())
  const ids=profileLanes.map(lane=>lane.id)
  restored.updateSettings({coordinations:{...configured.coordinations,dca:{...configured.coordinations.dca,distancePct:2,multiplier:3}}})
  assert.ok(restored.snapshot().lanes.filter(lane=>ids.includes(lane.id)).every(lane=>lane.current))
  assert.ok(restored.snapshot().positions.filter(p=>p.configId.includes(trend.id)).every(p=>p.sizing!.dca.distancePct===PROFILE_DCA_SIZING.distancePct))
  const disable={...restored.settings.catalog,strategyTrendDcaEnabled:false}
  restored.updateSettings({catalog:disable})
  assert.ok(restored.snapshot().lanes.filter(lane=>ids.includes(lane.id)).every(lane=>!lane.current))
  for (const position of restored.snapshot().positions.filter(p=>p.configId.includes(trend.id))) {
    assert.equal(restored.isLiveIntentEligible(position.id),false)
  }
  isolated.shutdown();db.close()
})
