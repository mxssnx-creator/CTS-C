import assert from "node:assert/strict"
import { test } from "node:test"
import { applyFlatSettings } from "../core/flat-settings"
import { DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG, TradingEngine } from "../core/engine"
import { DEFAULTS, flatEngineSettings, hydrate, validateConfiguration } from "../core/settings-schema"
import { DEFAULT_TP_STEP_STAGE_PF_FLOORS, progressiveStagePfFloors } from "../core/stage-pf"
import { DEFAULT_EXEC_WINDOWS } from "../core/last-n-grid"
import { ParentBranches } from "../core/stage-branches"
import type { StrategyConfig } from "../core/types"

const config = { id: "tp3", connectionId: "test", createdAt: "1970-01-01T00:00:00.000Z", enabled: true,
  type: "Trend", position_cost_step: 10, takeprofit: .003, stoploss: .003, trailing: false, range: "Micro" as const,
  tpStep: 3, stepUnitPct: .1 } satisfies StrategyConfig

test("each TP step has an above-neutral Base floor and progressive positive floors after Base", () => {
  const settings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, stepUnitPct: .1, tpStepMinPfMultiplier: 3, tpStepStagePfFloors: {}, stageMinPfGrowthFactor: 1 } }
  const floors = progressiveStagePfFloors(config, settings)
  assert.deepEqual(Object.keys(floors), ["base", "main", "real", "exec"])
  assert.ok(Math.abs(floors.base - 1.09) < 1e-12 && Math.abs(floors.main - 1.099) < 1e-12 && Math.abs(floors.real - 1.1089) < 1e-12 && Math.abs(floors.exec - 1.11979) < 1e-12)

  for (let step = 1; step <= 4; step++) {
    const each = progressiveStagePfFloors({ ...config, tpStep: step }, settings)
    assert.ok(Math.abs(each.base - (1 + step * .03)) < 1e-12, `TP${step} Base`)
    assert.ok(Math.abs(each.main - (1 + step * .03 + step * .003)) < 1e-12, `TP${step} Main`)
    assert.ok(each.base > 1 && each.main > each.base && each.real > each.main && each.exec > each.real)
  }
  const raised = progressiveStagePfFloors(config, { ...settings, stageMinPF: { base: 1.2, main: 1, real: 1 } })
  assert.ok(Math.abs(raised.base - 1.2) < 1e-12 && Math.abs(raised.main - 1.22) < 1e-12 && Math.abs(raised.real - 1.242) < 1e-12 && Math.abs(raised.exec - 1.2662) < 1e-12)
})

test("TP5+ Base floors are positive and range floors feed forward across stages", () => {
  const settings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, stepUnitPct: .1, tpStepMinPfMultiplier: 3, tpStepStagePfFloors: {}, stageMinPfGrowthFactor: 1 } }
  const tp5 = progressiveStagePfFloors({ ...config, tpStep: 5 }, settings)
  for(const [stage,expected] of Object.entries({base:1.15,main:1.165,real:1.1815,exec:1.19965}))
    assert.ok(Math.abs(tp5[stage as keyof typeof tp5]-expected)<1e-12,`TP5 ${stage}`)
  const raised = progressiveStagePfFloors(config, { ...settings, rangeMinPF: { Micro: 1.3 } })
  assert.ok(Math.abs(raised.base - 1.3) < 1e-12 && Math.abs(raised.main - 1.33) < 1e-12 && Math.abs(raised.real - 1.363) < 1e-12 && Math.abs(raised.exec - 1.3993) < 1e-12)
})

test("per-TP stage overrides round-trip and remain monotonic with independent set identities", () => {
  const base = { ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"], catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, strategyExecWindows: DEFAULT_EXEC_WINDOWS } }
  const control = { symbolCount: 1, historyCandles: 3000 }
  const overrides = { "3": { base: 1, main: 1.2, real: 1.3, exec: 1.4 } }
  const changed = applyFlatSettings(base, { tpStepStagePfFloors: overrides }, control).settings
  assert.deepEqual(flatEngineSettings(changed, control).tpStepStagePfFloors, overrides)
  assert.deepEqual(hydrate({ tpStepStagePfFloors: JSON.stringify(overrides) }).tpStepStagePfFloors, overrides)
  assert.deepEqual(DEFAULT_TP_STEP_STAGE_PF_FLOORS, {})
  assert.deepEqual(progressiveStagePfFloors(config, changed), { base: 1, main: 1.2, real: 1.3, exec: 1.4 })
  for (const bad of [{ "0": { base: 1 } }, { "41": { base: 1 } }, { "3": { live: 1 } }, { "3": {} }, { "3": { base: .49 } }, []])
    assert.throws(() => applyFlatSettings(base, { tpStepStagePfFloors: bad }, control))

  const engine = new TradingEngine(base), ids = (engine as any).coordinationIds as Record<string, string>
  const before = ids.normal
  engine.updateSettings({ catalog: { ...engine.settings.catalog, tpStepStagePfFloors: overrides } })
  assert.notEqual((engine as any).coordinationIds.normal, before, "changing a TP-stage threshold starts a distinct evidence cohort")
})

test("TP slopes round-trip on the 0.2 grid and affect only the exact TP step", () => {
  const base = { ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"] }
  const overrides = { "3": 3.6, "8": 1.6 }
  const control = { symbolCount: 1, historyCandles: 3000 }
  const changed = applyFlatSettings(base, { tpStepMinPfMultiplier: 3, tpStepPfMultipliers: overrides }, control).settings
  assert.deepEqual(flatEngineSettings(changed, control).tpStepPfMultipliers, overrides)
  assert.deepEqual(hydrate({ tpStepPfMultipliers: JSON.stringify(overrides) }).tpStepPfMultipliers, overrides)
  assert.equal(progressiveStagePfFloors(config, changed).base, 1.108)
  assert.equal(progressiveStagePfFloors({ ...config, tpStep: 4 }, changed).base, 1.12)
  assert.ok(Math.abs(progressiveStagePfFloors({ ...config, tpStep: 8 }, changed).base-1.128)<1e-12)
  assert.equal(progressiveStagePfFloors(config, { ...changed, rangeMinPF: { Micro: 1.25 } }).base, 1.25)
  assert.equal(DEFAULTS.tpStepMinPfMultiplier, 2)
  assert.equal(validateConfiguration({ ...DEFAULTS, tpStepMinPfMultiplier: 1.2 }).tpStepMinPfMultiplier, 1.2)
  assert.equal(validateConfiguration({ ...DEFAULTS, tpStepMinPfMultiplier: 1.5 }).tpStepMinPfMultiplier, 1.6)
  assert.deepEqual(validateConfiguration({ ...DEFAULTS, tpStepPfMultipliers: { "3": 3.5 } }).tpStepPfMultipliers, { "3": 3.6 })
  assert.throws(() => validateConfiguration({ ...DEFAULTS, tpStepMinPfMultiplier: 1.3 }))
  for (const bad of [{ 0: 1 }, { 3: 2.25 }, { 41: 2 }, { 3: "2" }, []])
    assert.throws(() => applyFlatSettings(base, { tpStepPfMultipliers: bad }, control))
})

test("every TP step has its own bounded nondecreasing stage floors", () => {
  const settings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, tpStepMinPfMultiplier: 3, stageMinPfGrowthFactor: 1, tpStepPfMultipliers: { "3": 3.6, "8": 1.6 }, tpStepStagePfFloors: {} } }
  for (let step = 1; step <= 40; step++) {
    const floors = progressiveStagePfFloors({ ...config, tpStep: step }, settings)
    assert.ok(floors.base <= floors.main && floors.main <= floors.real && floors.real <= floors.exec, `TP ${step} floors must not fall between stages`)
    assert.ok(Object.values(floors).every(value => Number.isFinite(value) && value >= 1 && value <= 10), `TP ${step} floors are bounded`)
  }
  assert.equal(progressiveStagePfFloors({ ...config, tpStep: 3 }, settings).base, 1.108)
  assert.equal(progressiveStagePfFloors({ ...config, tpStep: 4 }, settings).base, 1.12)
  assert.ok(Math.abs(progressiveStagePfFloors({ ...config, tpStep: 8 }, settings).base-1.128)<1e-12)
})

test("general processing keeps Normal, Axis and Block as separate concurrent children", () => {
  const catalog = { ...STEP_ENGINE_CATALOG, strategyExecWindows: DEFAULT_EXEC_WINDOWS }
  const branches = new ParentBranches(catalog, true)
  assert.deepEqual(branches.baseChoices(config), ["normal", "axis", "block", "dca", "relate"])
  assert.deepEqual(branches.choices("main", "normal", config), ["normal", "axis", "block", "dca", "relate"])
  assert.equal(DEFAULT_ENGINE_SETTINGS.coordinations.axis.enabled, true)
  assert.equal(DEFAULT_ENGINE_SETTINGS.coordinations.block.enabled, true)
})

test("stage policy defaults retain cost-ratio compatibility and independent Block Auto samples", () => {
  const legacy = { ...config, catalogVersion: 4, stepUnitPct: undefined, takeprofit: .004 }
  const legacySettings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { stepUnitPct: .1, tpStepMinPfMultiplier: 2, stageMinPfGrowthPct: 20 } }
  assert.equal(progressiveStagePfFloors(legacy, legacySettings).base, 1.08)
  assert.equal(progressiveStagePfFloors(config, legacySettings).main, 1.072)
  assert.equal(hydrate({ stageMinPfGrowthPct: "20" }).stageMinPfGrowthFactor, 2)
  assert.equal(DEFAULT_ENGINE_SETTINGS.coordinations.axis.outcome, "positive")
  assert.deepEqual(DEFAULT_ENGINE_SETTINGS.coordinations.block.auto, { enabled: true, lastN: 8, minSamples: 4, minPF: 1.1 })
  assert.deepEqual([DEFAULTS.blockAutoEnabled, DEFAULTS.blockAutoLastN, DEFAULTS.blockAutoMinSamples, DEFAULTS.blockAutoMinPF], [true, 8, 4, 1.1])
  assert.equal(DEFAULTS.cashPfGates, true)
  assert.equal(STEP_ENGINE_CATALOG.cashPfGates, true)
})

test("a very wide TP step respects the maximum stage PF ceiling", () => {
  const wide = { ...config, tpStep: 500 }
  const settings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, stepUnitPct: .1, tpStepMinPfMultiplier: 3, stageMinPfGrowthFactor: 1 } }
  const floors = progressiveStagePfFloors(wide, settings)
  assert.equal(floors.base, 10)
  assert.equal(floors.exec, 10)
})
