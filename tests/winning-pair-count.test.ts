import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { generateStrategyCatalog } from "../core/catalog"
import { DEFAULT_WINNING_PAIRS } from "../core/default-selection"
import { configurationCount, DEFAULTS, INDICATIONS } from "../core/settings-schema"
import { STEP_RANGES } from "../core/step-geometry"

const rows = DEFAULT_WINNING_PAIRS.map(pair => pair.split("|"))
const steps = (column: number) => Object.fromEntries(STEP_RANGES.map(range => [range, [...new Set(rows.filter(row => row[1] === range).map(row => Number(row[column])))].sort((a, b) => a - b)]))
const catalog = generateStrategyCatalog("book")
const sources = (type: string) => [...new Set(catalog.filter(config => config.type === type).map(config => config.indicationSourceId!))]
const book = { ...DEFAULTS, strategyGeometry: "steps", strategyEnabledRanges: [...STEP_RANGES], strategyIndicationTypes: ["Tactic", "Signals", "Low-Range"],
  strategyIndicationSources: sources("Tactic"), strategySignalsSources: sources("Signals"), strategyLowRangeSources: sources("Low-Range"),
  strategyRangeTpSteps: steps(2), strategyRangeSlSteps: steps(3), strategyWinningPairs: [...DEFAULT_WINNING_PAIRS] } as Record<string, unknown>

test("the editor counts a list of exact pairs as the catalog builds it", () => {
  assert.equal(configurationCount(book), catalog.length)
  const variants: Record<string, unknown>[] = [
    { strategyExitModes: ["fixed"] }, { strategyEnabledRanges: ["Micro", "Wide"] }, { strategyIndicationTypes: ["Tactic"] }, { strategyIndicationTypes: ["Low-Range"] },
    { strategyIndicationTypes: ["Tactic", "MA_Cross"] }, { strategySignalTimeframes: [1, 5, 15] }, { strategySignalPeriods: [10, 20] }, { strategyMaxSlTpRatio: 1 },
    { strategyTrailRatios: [.3, .5], strategyTrailStartSteps: [1, 2] }, { strategyTrailingEnabled: false }, { strategyWinningPairs: DEFAULT_WINNING_PAIRS.slice(0, 40) },
  ]
  for (const change of variants) {
    const values = { ...book, ...change }
    assert.equal(configurationCount(values), generateStrategyCatalog("count", values).length, JSON.stringify(change).slice(0, 90))
  }
  assert.ok(INDICATIONS.includes("Relate"))
})

test("the settings schema stays usable in the browser: it does not import the catalog", () => {
  assert.doesNotMatch(readFileSync(new URL("../core/settings-schema.ts", import.meta.url), "utf8"), /from "\.\/catalog"/)
})
