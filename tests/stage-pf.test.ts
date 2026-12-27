import assert from "node:assert/strict"
import { test } from "node:test"
import { applyFlatSettings } from "../core/flat-settings"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine } from "../core/engine"
import { DEFAULTS, flatEngineSettings, hydrate, validateConfiguration } from "../core/settings-schema"
import { DEFAULT_TP_STEP_STAGE_PF_FLOORS, LEGACY_DEFAULT_TP_STEP_STAGE_PF_FLOORS, progressiveStagePfFloors } from "../core/stage-pf"
import { DEFAULT_EXEC_WINDOWS } from "../core/last-n-grid"
import type { StrategyConfig } from "../core/types"

const config = { id: "tp3", connectionId: "test", createdAt: "1970-01-01T00:00:00.000Z", enabled: true,
  type: "Trend", position_cost_step: 10, takeprofit: .003, stoploss: .003, trailing: false, range: "Micro" as const,
  tpStep: 3, stepUnitPct: .1 } satisfies StrategyConfig

test("the TP-relative PF Factor defaults to 3, uses 0.2 steps and grows by 10% of prior excess PF", () => {
  const settings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, tpStepStagePfFloors:{}, stepUnitPct: .1, tpStepMinPfMultiplier: 3, stageMinPfGrowthFactor: 1 } }
  const floors = progressiveStagePfFloors(config, settings)
  assert.deepEqual(Object.keys(floors), ["base", "main", "real", "exec"])
  assert.ok(Math.abs(floors.base - .89) < 1e-12 && Math.abs(floors.main - 1.09) < 1e-12 && Math.abs(floors.real - 1.099) < 1e-12 && Math.abs(floors.exec - 1.1089) < 1e-12)

  const elevated = progressiveStagePfFloors(config, { ...settings, rangeMinPF:{Micro:1.2} })
  assert.ok(Math.abs(elevated.base - 1.2) < 1e-12 && Math.abs(elevated.main - 1.22) < 1e-12 && Math.abs(elevated.real - 1.242) < 1e-12 && Math.abs(elevated.exec - 1.2662) < 1e-12)
  const strongerBase = progressiveStagePfFloors(config, { ...settings, stageMinPF:{base:1.2,main:1,real:1} })
  assert.ok(Math.abs(strongerBase.base-1.2)<1e-12&&Math.abs(strongerBase.main-1.22)<1e-12)
})

test("every selectable PF Factor maps monotonically to the minimum PF for each TP step",()=>{
  for(let i=0;i<=45;i++){
    const factor=Math.round((1+i*.2)*10)/10
    for(let tp=1;tp<=4;tp++){
      const floors=progressiveStagePfFloors({...config,tpStep:tp},{...DEFAULT_ENGINE_SETTINGS,stageMinPF:{base:1,main:1,real:1},execMinPF:1,
        catalog:{...DEFAULT_ENGINE_SETTINGS.catalog,tpStepMinPfMultiplier:factor,tpStepStagePfFloors:{},stageMinPfGrowthFactor:1}})
      assert.ok(Math.abs(floors.base-(.8+tp*.1*factor/10))<1e-12,`TP${tp} Base Factor ${factor}`)
      assert.ok(Math.abs(floors.main-(1+tp*.1*factor/10))<1e-12,`TP${tp} Main Factor ${factor}`)
      assert.ok(floors.main>1,`TP${tp} Main must remain above neutral at Factor ${factor}`)
      assert.ok(floors.main>=floors.base&&floors.real>=floors.main&&floors.exec>=floors.real)
    }
  }
})

test("higher range floors feed forward, and PF policy settings round-trip into independent lane identities", () => {
  const settings = { ...DEFAULT_ENGINE_SETTINGS, rangeMinPF: { Micro: 1.3 }, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, stepUnitPct: .1, tpStepMinPfMultiplier: 2, stageMinPfGrowthFactor: 1 } }
  const floors = progressiveStagePfFloors(config, settings)
  assert.ok(Math.abs(floors.base - 1.3) < 1e-12 && Math.abs(floors.main - 1.33) < 1e-12 && Math.abs(floors.real - 1.363) < 1e-12 && Math.abs(floors.exec - 1.3993) < 1e-12)

  const control = { symbolCount: 1, historyCandles: 100 }
  const base = { ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"], catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, strategyExecWindows: DEFAULT_EXEC_WINDOWS } }
  const applied = applyFlatSettings(base, { tpStepMinPfMultiplier: 7, stageMinPfGrowthPct: 35 }, control).settings
  assert.equal(applied.catalog.tpStepMinPfMultiplier, 7)
  assert.equal(flatEngineSettings(applied, control).stageMinPfGrowthFactor, 3.5)
  assert.equal(DEFAULTS.tpStepMinPfMultiplier, 3)
  assert.equal(DEFAULTS.stageMinPfGrowthFactor, 1)
  const migrated=hydrate({tpStepMinPfMultiplier:"2",tpStepStagePfFloors:JSON.stringify(LEGACY_DEFAULT_TP_STEP_STAGE_PF_FLOORS)})
  assert.equal(migrated.tpStepMinPfMultiplier,3)
  assert.deepEqual(migrated.tpStepStagePfFloors,{})
  assert.equal(hydrate({tpStepMinPfMultiplier:"1.2"}).tpStepMinPfMultiplier,1.2,"an explicit non-default Factor remains selected")
  assert.equal(hydrate({tpStepMinPfMultiplier:"1.5"}).tpStepMinPfMultiplier,1.6,"old half-step values migrate onto the current 0.2 grid")
  assert.deepEqual(hydrate({tpStepPfMultipliers:JSON.stringify({"3":3.5})}).tpStepPfMultipliers,{"3":3.6})
  assert.equal(validateConfiguration({ ...DEFAULTS, tpStepMinPfMultiplier: 10 }).tpStepMinPfMultiplier, 10)
  assert.equal(validateConfiguration({ ...DEFAULTS, tpStepMinPfMultiplier: 1.2 }).tpStepMinPfMultiplier, 1.2)
  assert.throws(() => validateConfiguration({ ...DEFAULTS, tpStepMinPfMultiplier: 1.3 }))
  assert.equal(validateConfiguration({ ...DEFAULTS, stageMinPfGrowthFactor: 1.5 }).stageMinPfGrowthFactor, 1.5)
  assert.equal(hydrate({ stageMinPfGrowthPct: "20" }).stageMinPfGrowthFactor, 2, "old saved percentage values migrate to the equivalent slider factor")

  const engine = new TradingEngine(base), ids = (engine as any).coordinationIds as Record<string, string>
  const before = ids.normal
  engine.updateSettings({ catalog: { ...engine.settings.catalog, stageMinPfGrowthFactor: 1.5 } })
  assert.notEqual((engine as any).coordinationIds.normal, before, "changing PF growth starts a distinct evidence cohort")
})


test("legacy cost-ratio configs use their actual TP market-price move", () => {
  const legacy = { ...config, catalogVersion: 4, stepUnitPct: undefined, takeprofit: .004 }
  const settings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, tpStepStagePfFloors:{}, stepUnitPct: .1, tpStepMinPfMultiplier: 2, stageMinPfGrowthFactor: 1 } }
  const floors=progressiveStagePfFloors(legacy, settings)
  assert.ok(Math.abs(floors.base - .88) < 1e-12)
  assert.ok(Math.abs(floors.main - 1.08) < 1e-12)
})

test("older engine catalogs that stored stage growth as a percentage keep their effective setting", () => {
  const legacySettings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { stepUnitPct: .1, tpStepMinPfMultiplier: 2, stageMinPfGrowthPct: 20 } }
  const floors=progressiveStagePfFloors(config, legacySettings)
  assert.equal(floors.main,1.06)
  assert.ok(Math.abs(floors.real-1.072)<1e-12)
})

test("TP Factors round-trip across the full domain, isolate sibling steps and preserve stronger range floors",()=>{
  const base={...DEFAULT_ENGINE_SETTINGS,symbols:["BTC-USDT"],catalog:{...DEFAULT_ENGINE_SETTINGS.catalog,tpStepStagePfFloors:{}}}
  const overrides={"3":3.6,"8":1.4}
  const control={symbolCount:1,historyCandles:3000}
  const changed=applyFlatSettings(base,{tpStepPfMultipliers:overrides},control).settings
  assert.deepEqual(flatEngineSettings(changed,control).tpStepPfMultipliers,overrides)
  assert.deepEqual(hydrate({tpStepPfMultipliers:JSON.stringify(overrides)}).tpStepPfMultipliers,overrides)
  assert.equal(progressiveStagePfFloors(config,changed).base,.908)
  assert.equal(progressiveStagePfFloors({...config,tpStep:4},changed).base,.92)
  assert.equal(progressiveStagePfFloors({...config,tpStep:8},changed).base,1.112)
  assert.equal(progressiveStagePfFloors(config,{...changed,rangeMinPF:{Micro:1.25}}).base,1.25)
  for(const bad of [{0:1},{3:2.25},{41:2},{3:"2"},[]])
    assert.throws(()=>applyFlatSettings(base,{tpStepPfMultipliers:bad},control))
  for(const factor of Array.from({length:46},(_,i)=>1+i*.2))
    assert.equal((validateConfiguration({...DEFAULTS,tpStepPfMultipliers:{"3":Math.round(factor*10)/10}}).tpStepPfMultipliers as Record<string,number>)["3"],Math.round(factor*10)/10)
})

test("per-TP maximum window drawdown limits round-trip through flat settings",()=>{
  const base={...DEFAULT_ENGINE_SETTINGS,symbols:["BTC-USDT"]}
  const control={symbolCount:1,historyCandles:3000}
  const limits={"2":3,"3":2.5,"4":2}
  const changed=applyFlatSettings(base,{tpStepMaxWindowDrawdownPct:limits},control).settings
  assert.deepEqual(flatEngineSettings(changed,control).tpStepMaxWindowDrawdownPct,limits)
  assert.deepEqual(hydrate({tpStepMaxWindowDrawdownPct:JSON.stringify(limits)}).tpStepMaxWindowDrawdownPct,limits)
  assert.deepEqual(validateConfiguration({...DEFAULTS,tpStepMaxWindowDrawdownPct:limits}).tpStepMaxWindowDrawdownPct,limits)
  for(const bad of [{0:3},{41:3},{2:-1},{3:51},{4:"2"},[]])
    assert.throws(()=>applyFlatSettings(base,{tpStepMaxWindowDrawdownPct:bad},control))
})

test("per-TP stage PF overrides remain explicit while defaults derive from the TP Factor",()=>{
  const control={symbolCount:1,historyCandles:3000}
  const floors={"1":{base:.81,main:.86,real:.91},"2":{base:.83,main:.88,real:.93},"3":{base:.86,main:.91,real:.96},"4":{base:.91,main:.96,real:1.01}}
  assert.deepEqual(DEFAULT_TP_STEP_STAGE_PF_FLOORS,{})
  assert.deepEqual(validateConfiguration({...DEFAULTS}).tpStepStagePfFloors,{})
  const base={...DEFAULT_ENGINE_SETTINGS,symbols:["BTC-USDT"],stageMinPF:{base:1.25,main:1.35,real:1.45},catalog:{...DEFAULT_ENGINE_SETTINGS.catalog,tpStepStagePfFloors:floors}}
  const changed=applyFlatSettings(base,{tpStepStagePfFloors:floors},control).settings
  assert.deepEqual(flatEngineSettings(changed,control).tpStepStagePfFloors,floors)
  assert.deepEqual(hydrate({tpStepStagePfFloors:JSON.stringify(floors)}).tpStepStagePfFloors,floors)
  assert.deepEqual(validateConfiguration({...DEFAULTS,tpStepStagePfFloors:floors}).tpStepStagePfFloors,floors)
  for(const [step,expected] of [[1,[.81,1.03,1.033]],[2,[.83,1.06,1.066]],[3,[.86,1.09,1.099]],[4,[.91,1.12,1.132]]] as const){
    const stepConfig={...config,id:`tp${step}`,tpStep:step}
    const effective=progressiveStagePfFloors(stepConfig,changed)
    assert.ok([effective.base,effective.main,effective.real].every((value,index)=>Math.abs(value-expected[index])<1e-12))
    assert.ok(effective.exec>=effective.real)
  }
  for(const [step,baseFloor] of [[1,.83],[2,.86],[3,.89],[4,.92]] as const)
    assert.ok(Math.abs(progressiveStagePfFloors({...config,tpStep:step},{...DEFAULT_ENGINE_SETTINGS,catalog:{...DEFAULT_ENGINE_SETTINGS.catalog,tpStepStagePfFloors:{},tpStepMinPfMultiplier:3}}).base-baseFloor)<1e-12)
  const other=progressiveStagePfFloors({...config,tpStep:5},{...changed,catalog:{...changed.catalog,tpStepStagePfFloors:floors}})
  assert.ok(other.base>=1)
  for(const bad of [{"0":{base:.8}},{"1":{exec:.8}},{"2":{base:.49}},{"41":{real:.9}}])
    assert.throws(()=>applyFlatSettings(base,{tpStepStagePfFloors:bad},control))
})

test("a very wide TP step uses the CTS-K-N ceiling instead of an unreachable floor", () => {
  const wide = { ...config, tpStep: 500 }
  const settings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, stepUnitPct: .1, tpStepMinPfMultiplier: 2, stageMinPfGrowthFactor: 1 } }
  const floors = progressiveStagePfFloors(wide, settings)
  assert.equal(floors.base, 10)
  assert.equal(floors.exec, 10)
})

test("the automatic ceiling never reduces a configured range or stage floor",()=>{
  const settings={...DEFAULT_ENGINE_SETTINGS,rangeMinPF:{Micro:12},stageMinPF:{base:1,main:14,real:1},execMinPF:16,catalog:{...DEFAULT_ENGINE_SETTINGS.catalog,tpStepStagePfFloors:{}}}
  assert.deepEqual(progressiveStagePfFloors(config,settings),{base:12,main:14,real:14,exec:16})
})
