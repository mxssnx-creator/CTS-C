import assert from "node:assert/strict"
import { test } from "node:test"
import { applyFlatSettings } from "../core/flat-settings"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine } from "../core/engine"
import { DEFAULTS, flatEngineSettings, validateConfiguration } from "../core/settings-schema"
import { progressiveStagePfFloors } from "../core/stage-pf"
import { DEFAULT_EXEC_WINDOWS } from "../core/last-n-grid"
import type { StrategyConfig } from "../core/types"

const config = { id: "tp3", connectionId: "test", createdAt: "1970-01-01T00:00:00.000Z", enabled: true,
  type: "Trend", position_cost_step: 10, takeprofit: .003, stoploss: .003, trailing: false, range: "Micro" as const,
  tpStep: 3, stepUnitPct: .1 } satisfies StrategyConfig

test("the TP-step floor uses market-price steps and grows by 20 percent of the prior excess PF", () => {
  const settings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, stepUnitPct: .1, tpStepMinPfMultiplier: 3, stageMinPfGrowthPct: 20 } }
  const floors = progressiveStagePfFloors(config, settings)
  assert.deepEqual(Object.keys(floors), ["base", "main", "real", "exec"])
  assert.ok(Math.abs(floors.base - 1.09) < 1e-12 && Math.abs(floors.main - 1.108) < 1e-12 && Math.abs(floors.real - 1.1296) < 1e-12 && Math.abs(floors.exec - 1.15552) < 1e-12)

  const elevated = progressiveStagePfFloors(config, { ...settings, stageMinPF: { base: 1.2, main: 1, real: 1 } })
  assert.ok(Math.abs(elevated.base - 1.2) < 1e-12 && Math.abs(elevated.main - 1.24) < 1e-12 && Math.abs(elevated.real - 1.288) < 1e-12 && Math.abs(elevated.exec - 1.3456) < 1e-12)
})

test("higher range floors feed forward, and PF policy settings round-trip into independent lane identities", () => {
  const settings = { ...DEFAULT_ENGINE_SETTINGS, rangeMinPF: { Micro: 1.3 }, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, stepUnitPct: .1, tpStepMinPfMultiplier: 3, stageMinPfGrowthPct: 20 } }
  const floors = progressiveStagePfFloors(config, settings)
  assert.ok(Math.abs(floors.base - 1.3) < 1e-12 && Math.abs(floors.main - 1.36) < 1e-12 && Math.abs(floors.real - 1.432) < 1e-12 && Math.abs(floors.exec - 1.5184) < 1e-12)

  const control = { symbolCount: 1, historyCandles: 100 }
  const base = { ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"], catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, strategyExecWindows: DEFAULT_EXEC_WINDOWS } }
  const applied = applyFlatSettings(base, { tpStepMinPfMultiplier: 7, stageMinPfGrowthPct: 35 }, control).settings
  assert.equal(applied.catalog.tpStepMinPfMultiplier, 7)
  assert.equal(flatEngineSettings(applied, control).stageMinPfGrowthPct, 35)
  assert.equal(DEFAULTS.tpStepMinPfMultiplier, 3)
  assert.equal(DEFAULTS.stageMinPfGrowthPct, 20)
  assert.equal(validateConfiguration({ ...DEFAULTS, tpStepMinPfMultiplier: 19 }).tpStepMinPfMultiplier, 19)
  assert.throws(() => validateConfiguration({ ...DEFAULTS, tpStepMinPfMultiplier: 20 }))

  const engine = new TradingEngine(base), ids = (engine as any).coordinationIds as Record<string, string>
  const before = ids.normal
  engine.updateSettings({ catalog: { ...engine.settings.catalog, stageMinPfGrowthPct: 10 } })
  assert.notEqual((engine as any).coordinationIds.normal, before, "changing PF growth starts a distinct evidence cohort")
})


test("legacy cost-ratio configs use their actual TP market-price move", () => {
  const legacy = { ...config, catalogVersion: 4, stepUnitPct: undefined, takeprofit: .004 }
  const settings = { ...DEFAULT_ENGINE_SETTINGS, stageMinPF: { base: 1, main: 1, real: 1 }, execMinPF: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, stepUnitPct: .1, tpStepMinPfMultiplier: 3, stageMinPfGrowthPct: 20 } }
  assert.ok(Math.abs(progressiveStagePfFloors(legacy, settings).base - 1.12) < 1e-12)
})
