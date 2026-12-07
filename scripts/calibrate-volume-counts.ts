/** Fit bounded count-balancing weights from settled Exec positions and score the next slice without refitting. */
import { readFileSync } from "node:fs"
import { generateEngineCatalog } from "../core/catalog"
import { TradingEngine } from "../core/engine"
import { describeProfitFactor } from "../core/metrics"
import { relationalVolumeSettings } from "../shared/cts-volume/ratios"
import type { EngineSettings } from "../core/types"

type Cash = { closes: number; cashProfit: number; cashLoss: number }
type Cohort = { fit: Cash; holdout: Cash }
type Scope = "indicationTypes" | "indications" | "configurations" | "ranges"
const scopes: Scope[] = ["indicationTypes", "indications", "configurations", "ranges"]
const path = process.argv[2]
if (!path) throw new Error("Usage: calibrate-volume-counts <replay-exec-stages output.json>")
const replay = JSON.parse(readFileSync(path, "utf8")) as {
  settings: EngineSettings; results: { variants: Record<string, Cohort> }[]
}
const configs = new Map(generateEngineCatalog(new TradingEngine(replay.settings).settings).map(config => [config.id, config]))
const rows = replay.results.flatMap(result => Object.entries(result.variants).map(([path, cohort]) => {
  const config = configs.get(path.split(".branch2", 1)[0])
  if (!config) throw new Error(`Missing exact configuration for ${path}`)
  return { cohort, keys: { indicationTypes: config.type, indications: config.indicationSourceId ?? config.type, configurations: config.id, ranges: config.range ?? "Unspecified" } }
}))

function score(scope: Scope, weights: Record<string, number>, period: keyof Cohort) {
  let profit = 0, loss = 0, payouts = 0, closes = 0
  for (const { cohort, keys } of rows) {
    const row = cohort[period], weight = weights[keys[scope].toLowerCase()] ?? 1
    closes += row.closes
    payouts += row.closes * weight
    profit += row.cashProfit * weight
    loss += row.cashLoss * weight
  }
  const pf = describeProfitFactor(profit, loss, closes)
  return { closes, relativeVolume: closes ? payouts / closes : null, cashProfitFactor: pf.pfState === "finite" ? pf.profitFactor : null, pfState: pf.pfState, net: profit - loss }
}

const comparisons = scopes.map(scope => {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const key = row.keys[scope].toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + row.cohort.fit.closes)
  }
  const supported = [...counts].filter(([, count]) => count >= 20).sort((a, b) => a[1] - b[1])
  const middle = supported.length >> 1
  const target = supported.length % 2 ? supported[middle][1] :
    supported.length ? (supported[middle - 1][1] + supported[middle][1]) / 2 : 1
  const weights = Object.fromEntries(supported.map(([key, count]) => [
    key, Math.round(10 * Math.min(2, Math.max(.5, Math.sqrt(target / count)))) / 10,
  ]).filter(([, weight]) => weight !== 1))
  const settings = relationalVolumeSettings({ [scope]: weights }, true)
  return { scope, fitCloses: Object.fromEntries(counts), weights, settings,
    fit: score(scope, weights, "fit"), holdout: score(scope, weights, "holdout"),
    neutralHoldout: score(scope, {}, "holdout") }
})

console.log(JSON.stringify({ minimumFitCloses: 20, comparisons }, null, 2))
