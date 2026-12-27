import assert from "node:assert/strict"
import { test } from "node:test"
import { TradingEngine, STEP_ENGINE_CATALOG, DEFAULT_ENGINE_SETTINGS, validateEngineSettings } from "../core/engine"
import { checkExecWindows, DEFAULT_EXEC_WINDOWS, EXEC_EVALUATION_STAGES, SPEC_EXEC_WINDOWS, signedWindow } from "../core/last-n-grid"
import { applyFlatSettings } from "../core/flat-settings"
import { flatEngineSettings, hydrate, validateConfiguration } from "../core/settings-schema"
import { ParentBranches } from "../core/stage-branches"
import { generateStrategyCatalog } from "../core/catalog"

const control = { symbolCount: 1, historyCandles: 57600 }
const flatStrings = (settings: ReturnType<typeof validateEngineSettings>) => Object.fromEntries(
  Object.entries(flatEngineSettings(settings, control)).map(([key, value]) => [key, typeof value === "object" ? JSON.stringify(value) : String(value)])
)

test("new runtime and settings round trip the stage shortlist, not the historical Stable-05 grid", () => {
  const expected = checkExecWindows(DEFAULT_EXEC_WINDOWS)
  const initial = validateEngineSettings({ stageGateMode: "exec-branches", catalog: STEP_ENGINE_CATALOG })
  const draft = hydrate(flatStrings(initial))
  assert.deepEqual(draft.strategyExecWindows, expected)
  assert.deepEqual(expected.main.short, [0,4,8,12])
  assert.deepEqual(expected.main.selected![2], { tpStep: 1, ...signedWindow(20,-4,2,3) })
  assert.deepEqual(expected.real.selected![2], { tpStep: 1, ...signedWindow(20,-8,-1,2) })
  assert.deepEqual(expected.exec.selected![2], { tpStep: 1, ...signedWindow(20,-4,-2,2) })
  assert.deepEqual(SPEC_EXEC_WINDOWS.main.short, [5,10,20])
  assert.deepEqual(checkExecWindows(undefined),expected)
  assert.deepEqual(checkExecWindows({}),expected)
  for(const raw of [undefined,{},DEFAULT_EXEC_WINDOWS]) {
    assert.throws(()=>checkExecWindows(raw,57),/retained samples/)
    assert.deepEqual(checkExecWindows(raw,58),expected)
  }

  // An unrelated setting save must not flatten exact windows or lose Pause.
  const saved = applyFlatSettings(initial, validateConfiguration({...draft, mainEvalPosCount: 7}), control).settings
  assert.deepEqual(checkExecWindows(saved.catalog.strategyExecWindows), expected)
  assert.deepEqual(hydrate(flatStrings(saved)).strategyExecWindows, expected)
})

test("signed Pause siblings retain distinct stage, parent, TP and Pause identities after settings save and restore", () => {
  const signed = [1,2,3,4,5].flatMap(pause => [4,-4].flatMap(short => [1,-1].map(last => signedWindow(10,short,last,pause))))
  const raw = Object.fromEntries(EXEC_EVALUATION_STAGES.map(stage => [stage, { selected: signed }]))
  const initial = validateEngineSettings({stageGateMode:"exec-branches",catalog:STEP_ENGINE_CATALOG})
  const saved = applyFlatSettings(initial, {strategyExecWindows:raw}, control).settings
  const windows = checkExecWindows(hydrate(flatStrings(saved)).strategyExecWindows)
  const plan = new ParentBranches({strategyExecWindows:windows},true)
  const restored = new ParentBranches({strategyExecWindows:windows},true)
  const geometry = generateStrategyCatalog("pause-contract", {strategyIndicationTypes:["MA_Cross"],strategySignalPeriods:[20],strategyTpSteps:[3],strategySlRatios:[1],strategyExitModes:["fixed"],strategyEnabledRanges:["Micro"]})[0]
  let parent = geometry
  for (const stage of EXEC_EVALUATION_STAGES) {
    const siblings = plan.variants(parent, stage === "base" ? undefined : "normal", stage)
    assert.equal(siblings.length,20,stage)
    assert.equal(new Set(siblings.map(c=>c.id)).size,20,stage)
    assert.deepEqual(new Set(siblings.map(c=>{
      const w=c.branch!.windows![stage]!
      return [w.shortPolarity,w.minimalPolarity,w.pause].join("/")
    })),new Set(signed.map(w=>[w.shortPolarity,w.minimalPolarity,w.pause].join("/"))))
    for (const sibling of siblings) assert.equal(restored.restore(sibling,geometry,()=>true)?.id,sibling.id)
    parent = siblings[0]
  }
})

test("Main, Real and Exec consume Pause independently and retain the same lane IDs on checkpoint restore", () => {
  const base = {selected:[signedWindow(0,0,0)]}
  const children = {selected:[signedWindow(0,0,0),signedWindow(0,0,1,1),signedWindow(0,0,1,5)]}
  const engine = new TradingEngine({
    ...DEFAULT_ENGINE_SETTINGS, symbols:["BTC-USDT"], stageGateMode:"exec-branches",
    stageWindowScope:"context", execEndWindow:0, stageMinPF:{base:1,main:1,real:1},
    coordinations:{axis:{...DEFAULT_ENGINE_SETTINGS.coordinations.axis,enabled:false},
      block:{...DEFAULT_ENGINE_SETTINGS.coordinations.block,enabled:false},
      dca:{...DEFAULT_ENGINE_SETTINGS.coordinations.dca,enabled:false},
      relate:{...DEFAULT_ENGINE_SETTINGS.coordinations.relate!,enabled:false}},
    catalog:{...DEFAULT_ENGINE_SETTINGS.catalog, strategyEnabledRanges:["Micro"],strategyIndicationTypes:["Trend"],
      strategySignalPeriods:[10],strategyTpSteps:[3],strategySlRatios:[1],strategyExitModes:["fixed"],autoPfEnabled:false,
      strategyExecWindows:checkExecWindows({base,main:children,real:children,exec:children})}
  })
  const pauses = new Map<string,number>()
  engine.observeStageDecisions(({stage,configId,reason})=>{
    if(reason==="pause") {
      const key=stage+"/"+configId
      pauses.set(key,(pauses.get(key)??0)+1)
    }
  })
  engine.processCandles("BTC-USDT",Array.from({length:220},(_,i)=>{
    const close=100*1.006**i
    return {timestamp:1790000000000+i*60000,open:close,high:close,low:close,close,volume:1}
  }),{eventLimit:0,allowExecution:false})
  const state=engine.exportState()
  for (const stage of ["main","real","exec"] as const) {
    const lanes=Object.values(state.lanes).filter(l=>l.stage===stage && l.direction==="long" && l.config.branch)
    for (const pause of [1,5]) {
      const own=lanes.filter(l=>l.config.branch!.windows![stage]!.pause===pause)
      assert.ok(own.some(l=>l.closedCount>0 && pauses.get(stage+"/"+l.config.id)===pause),stage+" Pause "+pause)
    }
    const direct=lanes.filter(l=>!l.config.branch!.windows![stage]!.pause)
    assert.ok(direct.some(l=>l.closedCount>0))
    assert.ok(direct.every(l=>!pauses.has(stage+"/"+l.config.id)))
  }
  const restored=TradingEngine.fromSerialized(engine.serializeState()).exportState()
  assert.deepEqual(Object.keys(restored.lanes).sort(),Object.keys(state.lanes).sort())
  for(const [id,lane] of Object.entries(state.lanes)) {
    assert.equal(restored.lanes[id].pauseLeft,lane.pauseLeft)
    assert.equal(restored.lanes[id].pauseRun,lane.pauseRun)
  }
})

test("negative Last pause siblings consume their own skips through Main, Real and Exec", () => {
  const base = {selected:[signedWindow(0,0,0)]}
  const children = {selected:[signedWindow(0,0,0),signedWindow(10,0,-1,1),signedWindow(10,0,-1,5)]}
  const engine = new TradingEngine({
    ...DEFAULT_ENGINE_SETTINGS, symbols:["BTC-USDT"], stageGateMode:"exec-branches", stageWindowScope:"context",
    execEndWindow:0, stageMinPF:{base:1,main:1,real:1},
    coordinations:{axis:{...DEFAULT_ENGINE_SETTINGS.coordinations.axis,enabled:false},
      block:{...DEFAULT_ENGINE_SETTINGS.coordinations.block,enabled:false},
      dca:{...DEFAULT_ENGINE_SETTINGS.coordinations.dca,enabled:false},
      relate:{...DEFAULT_ENGINE_SETTINGS.coordinations.relate!,enabled:false}},
    catalog:{...DEFAULT_ENGINE_SETTINGS.catalog,strategyEnabledRanges:["Micro"],strategyIndicationTypes:["Trend"],
      strategySignalPeriods:[10],strategyTpSteps:[3],strategySlRatios:[1],strategyExitModes:["fixed"],autoPfEnabled:false,
      strategyExecWindows:checkExecWindows({base,main:children,real:children,exec:children})}
  })
  const observed=new Map<string,number>()
  engine.observeStageDecisions(({stage,configId,reason})=>{
    if(reason==="pause") {
      const key=stage+"/"+configId
      observed.set(key,(observed.get(key)??0)+1)
    }
  })
  for(let i=0;i<180;i++){
    const close=100*1.004**i,timestamp=1790000000000+i*60000
    engine.processCandles("BTC-USDT",[{timestamp,open:close,high:close,low:close,close,volume:1}],{eventLimit:0,allowExecution:false})
    // Deterministic isolated loss after many wins; enough earlier positive
    // disjoint Long closes must remain for the complete signed PF gate.
    engine.processTick("BTC-USDT",close*(i%25===24?.98:1.02),timestamp+1000)
  }
  for(const stage of ["main","real","exec"] as const) {
    const lanes=Object.values(engine.exportState().lanes).filter(l=>l.stage===stage && l.direction==="long" && l.config.branch)
    for(const pause of [1,5]) {
      const children=lanes.filter(l=>l.config.branch!.windows![stage]!.pause===pause)
      assert.ok(children.some(l=>l.closedCount>0 && (observed.get(stage+"/"+l.config.id)??0)>=pause),stage+" Negative Pause "+pause)
    }
  }
})

test("fixed grids become editable rows without expanding a direct Base or inherited Longs", async ()=>{
  const {editableGridRows}=await import("../core/last-n-grid")
  const book=checkExecWindows({base:{long:[0,10],short:[0,4],last:[0,1],lastOutcomes:["positive","negative"]},
    main:{long:["inherit"],short:[4],last:[1]},real:{long:["none"],short:[0,4],last:[0,1],lastOutcomes:["positive","negative"]}})
  const base=editableGridRows(book,"base")!
  assert.equal(base.length,7)
  assert.deepEqual(base.filter(row=>row.long===0),[signedWindow(0,0,0)])
  assert.equal(editableGridRows(book,"main"),undefined)
  const real=editableGridRows(book,"real")!
  assert.equal(real.length,6)
  assert.deepEqual(checkExecWindows({...book,base:{selected:base},real:{selected:real}}).real.selected,real)
})
