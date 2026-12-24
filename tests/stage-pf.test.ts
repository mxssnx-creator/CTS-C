import assert from "node:assert/strict"
import { test } from "node:test"
import { applyFlatSettings } from "../core/flat-settings"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine } from "../core/engine"
import { DEFAULTS, flatEngineSettings, hydrate, validateConfiguration } from "../core/settings-schema"
import { progressiveStagePfFloors } from "../core/stage-pf"
import { DEFAULT_EXEC_WINDOWS } from "../core/last-n-grid"
import type { StrategyConfig } from "../core/types"

const config = { id: "tp3", connectionId: "test", createdAt: "1970-01-01T00:00:00.000Z", enabled: true,
  type: "Trend", position_cost_step: 10, takeprofit: .003, stoploss: .003, trailing: false, range: "Micro" as const,
  tpStep: 3, stepUnitPct: .1 } satisfies StrategyConfig

test("the TP-step floor uses the 20% slider default and grows by 10% of the prior excess PF", () => {
  const settings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, stepUnitPct: .1, tpStepMinPfMultiplier: 2, stageMinPfGrowthFactor: 1 } }
  const floors = progressiveStagePfFloors(config, settings)
  assert.deepEqual(Object.keys(floors), ["base", "main", "real", "exec"])
  assert.ok(Math.abs(floors.base - 1.06) < 1e-12 && Math.abs(floors.main - 1.066) < 1e-12 && Math.abs(floors.real - 1.0726) < 1e-12 && Math.abs(floors.exec - 1.07986) < 1e-12)

  const elevated = progressiveStagePfFloors(config, { ...settings, stageMinPF: { base: 1.2, main: 1, real: 1 } })
  assert.ok(Math.abs(elevated.base - 1.2) < 1e-12 && Math.abs(elevated.main - 1.22) < 1e-12 && Math.abs(elevated.real - 1.242) < 1e-12 && Math.abs(elevated.exec - 1.2662) < 1e-12)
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
  assert.equal(DEFAULTS.tpStepMinPfMultiplier, .5, "a new runtime adds 5% of the TP move")
  assert.equal(DEFAULTS.autoPfAdjustment, .5)
  const saved = hydrate({ baseProfitFactor: "1" })
  assert.deepEqual([saved.tpStepMinPfMultiplier, saved.autoPfAdjustment], [2, .75], "settings saved before the lower defaults keep their floors")
  const older = { ...base, catalog: { ...base.catalog, tpStepMinPfMultiplier: undefined } }
  assert.equal(flatEngineSettings(older, control).tpStepMinPfMultiplier, 2)
  assert.ok(Math.abs(progressiveStagePfFloors(config, older).base - 1.06) < 1e-12)
  assert.equal(validateConfiguration({ ...DEFAULTS, tpStepMinPfMultiplier: 0, tpStepPfMultipliers: { 8: 0 } }).tpStepMinPfMultiplier, 0, "0 removes the TP part of the floor")
  assert.equal(DEFAULTS.stageMinPfGrowthFactor, 1)
  assert.equal(validateConfiguration({ ...DEFAULTS, tpStepMinPfMultiplier: 10 }).tpStepMinPfMultiplier, 10)
  assert.equal(validateConfiguration({ ...DEFAULTS, tpStepMinPfMultiplier: 1.5 }).tpStepMinPfMultiplier, 1.5)
  assert.throws(() => validateConfiguration({ ...DEFAULTS, tpStepMinPfMultiplier: 1.25 }))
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
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, stepUnitPct: .1, tpStepMinPfMultiplier: 2, stageMinPfGrowthFactor: 1 } }
  assert.ok(Math.abs(progressiveStagePfFloors(legacy, settings).base - 1.08) < 1e-12)
})

test("older engine catalogs that stored stage growth as a percentage keep their effective setting", () => {
  const legacySettings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { stepUnitPct: .1, tpStepMinPfMultiplier: 2, stageMinPfGrowthPct: 20 } }
  assert.equal(progressiveStagePfFloors(config, legacySettings).main, 1.072)
})

test("TP slopes round-trip, isolate sibling steps and preserve stronger range floors",()=>{
  const base={...DEFAULT_ENGINE_SETTINGS,symbols:["BTC-USDT"],catalog:{...DEFAULT_ENGINE_SETTINGS.catalog,tpStepMinPfMultiplier:2}}
  const overrides={"3":3.5,"8":1.5}
  const control={symbolCount:1,historyCandles:3000}
  const changed=applyFlatSettings(base,{tpStepPfMultipliers:overrides},control).settings
  assert.deepEqual(flatEngineSettings(changed,control).tpStepPfMultipliers,overrides)
  assert.deepEqual(hydrate({tpStepPfMultipliers:JSON.stringify(overrides)}).tpStepPfMultipliers,overrides)
  assert.equal(progressiveStagePfFloors(config,changed).base,1.105)
  assert.equal(progressiveStagePfFloors({...config,tpStep:4},changed).base,1.08)
  assert.equal(progressiveStagePfFloors({...config,tpStep:8},changed).base,1.12)
  assert.equal(progressiveStagePfFloors(config,{...changed,rangeMinPF:{Micro:1.25}}).base,1.25)
  for(const bad of [{0:1},{3:2.25},{41:2},{3:"2"},[]])
    assert.throws(()=>applyFlatSettings(base,{tpStepPfMultipliers:bad},control))
})

test("a very wide TP step uses the CTS-K-N ceiling instead of an unreachable floor", () => {
  const wide = { ...config, tpStep: 500 }
  const settings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, stepUnitPct: .1, tpStepMinPfMultiplier: 2, stageMinPfGrowthFactor: 1 } }
  const floors = progressiveStagePfFloors(wide, settings)
  assert.equal(floors.base, 10)
  assert.equal(floors.exec, 10)
})
