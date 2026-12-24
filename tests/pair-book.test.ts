import assert from "node:assert/strict"
import { test } from "node:test"
import { generateEngineCatalog, generateStrategyCatalog } from "../core/catalog"
import { DEFAULT_WINNING_PAIRS } from "../core/default-selection"
import { DEFAULT_ENGINE_SETTINGS, NEW_RUNTIME_STAGES, STEP_ENGINE_CATALOG, TradingEngine, validateEngineSettings } from "../core/engine"
import { withDefaultExecProfile } from "../core/exec-profile"
import { applyFlatSettings } from "../core/flat-settings"
import { DEFAULT_HOLD_BY_TP } from "../core/min-hold"
import { completeBook, editSelection, pairSelection, SELECTION_KEYS } from "../core/pair-book"
import { configurationCount, DEFAULTS, flatEngineSettings, hydrate, validateConfiguration } from "../core/settings-schema"
import { TerminalRuntime } from "../core/runtime"
import { StateStore } from "../core/store"
import trend from "../research-data/exec-dca-trend-preset.json"
import tight from "../research-data/all-tight-steps.json"
import stepBook from "../research-data/step-book-20261224.json"
import cash from "../research-data/CTS-C-Cash-L5-S-1.json"
import { PORTED_CATALOG } from "../shared/cts-indications/catalog"
import { FAMILY_TACTIC_SOURCES, RELATE_SOURCES } from "../shared/cts-indications/family-catalog"
import { INVERSE_CONTINUATION_SOURCES } from "../shared/cts-indications/inverse-sources"
import { RESEARCH_TACTIC_SOURCES } from "../shared/cts-indications/research-sources"
import { REVERSAL_SOURCES } from "../shared/cts-reversal/reversal"

const control = { symbolCount: 1, historyCandles: 100 }
const ids = (settings: Record<string, unknown>) => generateStrategyCatalog("pairs", settings).map(config => config.id).sort()

test("a full save of a fresh connection keeps the default pair book", () => {
  const fresh = new TradingEngine(withDefaultExecProfile({ ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"], stageGateMode: "exec-branches", catalog: structuredClone(STEP_ENGINE_CATALOG) })).exportState().settings
  const shown = flatEngineSettings(fresh, control)
  assert.equal((shown.strategyWinningPairs as string[]).length, DEFAULT_WINNING_PAIRS.length)
  const saved = applyFlatSettings(fresh, validateConfiguration(shown), control).settings
  assert.deepEqual(generateEngineCatalog(saved).map(config => config.id).sort(), generateEngineCatalog(fresh).map(config => config.id).sort())
  // Clearing the list is the explicit way back to the grid.
  const grid = applyFlatSettings(saved, { strategyWinningPairs: [] }, control).settings
  assert.notEqual(generateEngineCatalog(grid).length, generateEngineCatalog(saved).length)
  // A saved grid selection stays a grid.
  const chosen = validateEngineSettings({ ...fresh, catalog: { ...STEP_ENGINE_CATALOG, strategyEnabledRanges: ["Micro"] } })
  assert.deepEqual(flatEngineSettings(chosen, control).strategyWinningPairs, [])
})

test("pairs alone describe a complete selection, and a pinned timeframe trades only there", () => {
  const plain = ["flow-retest-20|Normal|14|10", "trend-ema|Wide|32|30"], pinned = ["flow-retest-20|Normal|14|10|5", "trend-ema|Wide|32|30"]
  assert.deepEqual(ids({ strategyWinningPairs: plain }), ids(pairSelection(plain)))
  const frames = (settings: Record<string, unknown>, source: string) => [...new Set(generateStrategyCatalog("pairs", settings).filter(config => config.indicationSourceId === source).map(config => config.signalTimeframeMinutes))]
  assert.deepEqual(frames({ strategyWinningPairs: plain }, "flow-retest-20"), [1])
  assert.deepEqual(frames({ strategyWinningPairs: pinned }, "flow-retest-20"), [5])
  assert.deepEqual(frames({ strategyWinningPairs: pinned }, "trend-ema"), [1], "a pinned sibling does not add timeframes to the others")
  assert.deepEqual(frames({ strategyWinningPairs: pinned, strategySignalTimeframes: [1, 15] }, "trend-ema"), [1, 15])
  for (const pairs of [plain, pinned]) {
    const values = { ...DEFAULTS, strategyGeometry: "steps", ...pairSelection(pairs) }
    assert.equal(configurationCount(values), generateStrategyCatalog("pairs", values).length)
    assert.deepEqual(validateConfiguration({ strategyWinningPairs: pairs }, { partial: true }).strategyWinningPairs, pairs)
  }
  for (const bad of ["trend-ema|Wide|32|30|7", "trend-ema|Wide|32|30|5|1", "nope|Wide|32|30"]) assert.throws(() => validateConfiguration({ strategyWinningPairs: [bad] }, { partial: true }))
  assert.equal(SELECTION_KEYS.length, 8)
})

test("every source kind maps to the type that trades it", () => {
  const names: Record<string, string> = { tactic: "Tactic", inverse: "Inverse", "trend-reversal": "Trend-Reversal", relate: "Relate" }
  for (const { id, kind } of [...PORTED_CATALOG, ...RESEARCH_TACTIC_SOURCES, ...INVERSE_CONTINUATION_SOURCES, ...REVERSAL_SOURCES, ...RELATE_SOURCES, ...FAMILY_TACTIC_SOURCES]) {
    assert.deepEqual(pairSelection([`${id}|Wide|32|30`]).strategyIndicationTypes, [names[kind]], id)
  }
})

test("an edit keeps the book while it only narrows it, and otherwise asks for the grid", () => {
  const fresh = new TradingEngine(withDefaultExecProfile({ ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"], ...NEW_RUNTIME_STAGES, catalog: structuredClone(STEP_ENGINE_CATALOG) })).exportState().settings
  const draft = flatEngineSettings(fresh, control), sources = draft.strategyIndicationSources as string[], pairs = draft.strategyWinningPairs as string[]
  const kept = (edit: Record<string, unknown>) => (editSelection(draft, { ...draft, ...edit }).strategyWinningPairs as string[]).length
  assert.equal(kept({ baseNotional: 5 }), pairs.length)
  assert.equal(kept({ strategyIndicationSources: sources.slice(1) }), pairs.length)
  assert.equal(kept({ strategyIndicationSources: [...sources, "flow-slope-80"] }), 0, "an added source is outside the book and would never trade")
  assert.equal(kept({ strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"] }), 0, "a preset")
  assert.equal(kept({ strategyWinningPairs: pairs.slice(0, 3) }), 3)
  const added = applyFlatSettings(fresh, validateConfiguration(editSelection(draft, { ...draft, strategyIndicationSources: [...sources, "flow-slope-80"] })), control).settings
  assert.ok(generateEngineCatalog(added).some(config => config.indicationSourceId === "flow-slope-80"))
  const saved = applyFlatSettings(fresh, { strategyWinningPairs: pairs }, control).settings
  assert.ok(generateEngineCatalog(applyFlatSettings(saved, { strategyIndicationTypes: ["Trend"], strategyEnabledRanges: ["Minimal"] }, control).settings).length > 0, "a partial save on a saved book")
})

test("a book from research-data runs exactly its own pairs on a fresh connection", () => {
  const fresh = new TerminalRuntime("bingx-x02", new StateStore(":memory:")).engine.settings
  const input = validateConfiguration(stepBook, { partial: true }), pairs = input.strategyWinningPairs as string[]
  const configs = generateEngineCatalog(applyFlatSettings(fresh, input, control).settings).filter(config => !config.execProfile && config.exitMode === "fixed")
  assert.equal(configs.length, pairs.length)
  assert.deepEqual([...new Set(configs.map(config => `${config.range}:${config.tpStep}`))].sort(), [...new Set(pairs.map(pair => pair.split("|").slice(1, 3).join(":")))].sort())
  assert.equal(completeBook(input).strategyWinningPairs, input.strategyWinningPairs)
  const lists = { strategyWinningPairs: pairs, strategyEnabledRanges: ["Wide"] }
  assert.equal(completeBook(lists), lists, "named lists stay as they are")
})

test("a new runtime shares stage evidence and chooses short maximum holds per Set, a saved one keeps what it ran with", () => {
  const db = new StateStore(":memory:"), settings = new TerminalRuntime("bingx-x02", db).engine.settings
  assert.equal(settings.stageWindowScope, "shared")
  assert.deepEqual(settings.catalog.holdByTp, DEFAULT_HOLD_BY_TP)
  const configs = generateEngineCatalog(settings)
  assert.deepEqual([...new Set(configs.filter(config => config.autoMaxHold).map(config => config.range))].sort(), ["Low-Range", "Micro", "Minimal", "Short"])
  const { holdByTp: _hold, ...catalog } = STEP_ENGINE_CATALOG
  const old = validateEngineSettings({ symbols: ["BTC-USDT"], stageGateMode: "exec-branches", catalog })
  const shown = flatEngineSettings(old, control)
  assert.deepEqual([shown.stageWindowScope, shown.holdByTp], ["context", {}])
  assert.deepEqual([hydrate({ holdTimeFactor: "1" }).stageWindowScope, hydrate({ holdTimeFactor: "1" }).holdByTp], ["context", {}])
  const resaved = applyFlatSettings(old, validateConfiguration(shown), control).settings
  assert.ok(generateEngineCatalog(resaved).every(config => !config.autoMaxHold))
  for (const preset of [trend, tight, cash]) {
    const applied = applyFlatSettings(settings, preset, control).settings
    assert.deepEqual([applied.stageWindowScope, applied.catalog.holdByTp], ["context", {}], "an archived preset runs as it was measured")
  }
})
