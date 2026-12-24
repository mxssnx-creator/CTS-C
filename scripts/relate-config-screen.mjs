/**
 * Paper screen of selectable indication configs on the Relate low-stop grid.
 * Fixed exits only. No orders. One symbol per worker.
 *
 *   node --import tsx scripts/relate-config-screen.mjs [days] [workers]
 */
import { availableParallelism } from "node:os"
import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads"
import { PORTED_CATALOG } from "../shared/cts-indications/catalog.ts"
import { RESEARCH_TACTIC_SOURCES } from "../shared/cts-indications/research-sources.ts"
import { INVERSE_CONTINUATION_SOURCES } from "../shared/cts-indications/inverse-sources.ts"
import { REVERSAL_SOURCES } from "../shared/cts-reversal/reversal.ts"
import { SIGNALS_CATALOG } from "../shared/cts-indications/signals-catalog.ts"
import { STRUCTURE_SOURCES } from "../shared/cts-indications/structure-sources.ts"
import { TREND_BREAKOUT_SOURCES } from "../shared/cts-trend-breakout/signals.mjs"
import { FAMILY_TACTIC_SOURCES, RELATE_SOURCES } from "../shared/cts-indications/family-catalog.ts"
import { LOW_RANGE_IDS } from "../shared/cts-indications/low-range-catalog.ts"
import { portedStates } from "../shared/cts-indications/index.ts"
import { holdMinutesFor } from "../core/catalog.ts"
import { STEP_DOMAIN, STEP_RANGES, checkStepSettings, stepDistances, stepGeometries } from "../core/step-geometry.ts"
import { resolveTradingCostPct } from "../core/metrics.ts"

const DAYS = Number(process.argv[2] ?? 60)
const WORKERS = Math.min(Number(process.argv[3] ?? 2), availableParallelism())
const CANDLE_DIR = process.argv[4] ?? ".data/reports/long-book/candles"
const BARS = Number(process.argv[5] ?? DAYS * 1440)
const OUT = ".data/reports/relate-screen/screen.json"

const kinds = new Map()
for (const source of [...PORTED_CATALOG, ...RESEARCH_TACTIC_SOURCES, ...INVERSE_CONTINUATION_SOURCES, ...REVERSAL_SOURCES, ...STRUCTURE_SOURCES, ...TREND_BREAKOUT_SOURCES, ...RELATE_SOURCES, ...FAMILY_TACTIC_SOURCES]) {
  kinds.set(source.id, source.kind)
}
for (const id of LOW_RANGE_IDS) kinds.set(id, "low-range")
for (const source of SIGNALS_CATALOG) {
  if (source.id.startsWith("sig-coord-")) continue
  kinds.set(source.id, "signals")
}
const sources = [...kinds.keys()]

const halfStop = checkStepSettings({
  strategyRangeTpSteps: Object.fromEntries(STEP_RANGES.map(range => [range, [...STEP_DOMAIN[range].tp]])),
  strategyRangeSlSteps: Object.fromEntries(STEP_RANGES.map(range => [range, [...STEP_DOMAIN[range].sl]])),
  strategyExitModes: ["fixed"],
  strategyMaxSlTpRatio: 0.5,
})
const stepOne = checkStepSettings({
  strategyRangeTpSteps: { Micro: [1], "Low-Range": [1] },
  strategyRangeSlSteps: { Micro: [2], "Low-Range": [2] },
  strategyExitModes: ["fixed"],
  strategyMaxSlTpRatio: 2.5,
})
const cost = resolveTradingCostPct({})
const listed = (range, settings) => stepGeometries(range, settings, ["fixed"], cost).map(geometry => {
  const distance = stepDistances(geometry, settings, cost)
  return { range, tpStep: geometry.tpStep, slStep: geometry.slStep, tp: distance.takeProfitPct, sl: distance.stopLossPct, hold: holdMinutesFor(range, geometry.tpStep) }
})
const geometries = [
  ...STEP_RANGES.flatMap(range => listed(range, halfStop)),
  ...listed("Micro", stepOne),
  ...listed("Low-Range", stepOne),
]

function screenSymbol(file, ids) {
  const symbol = file.split("/").at(-1).replace(/-\d+\.json$/, "")
  const all = JSON.parse(readFileSync(file, "utf8"))
  const candles = all.slice(-DAYS * 1440)
  const closes = Float64Array.from(candles, candle => candle.close)
  const { states } = portedStates(symbol, 1, candles, ids)
  const rows = []
  for (const id of ids) {
    const state = states[id]
    if (!state) continue
    const entries = []
    for (let i = 1; i < state.length - 1; i++) if (state[i] !== 0 && state[i] !== state[i - 1]) entries.push(i)
    if (!entries.length) continue
    for (const geometry of geometries) {
      let n = 0, profit = 0, loss = 0, maxLoss = 0, streak = 0
      for (const entry of entries) {
        const sign = state[entry] > 0 ? 1 : -1
        const price = closes[entry]
        const last = Math.min(closes.length - 1, entry + geometry.hold)
        let net
        for (let j = entry + 1; j <= last; j++) {
          const move = sign * (closes[j] - price) / price * 100
          if (move >= geometry.tp || move <= -geometry.sl || j === last) { net = move - cost; break }
        }
        if (net === undefined) continue
        n++
        if (net >= 0) { profit += net; streak = 0 } else { loss -= net; streak++; if (streak > maxLoss) maxLoss = streak }
      }
      if (n) rows.push({ id, kind: kinds.get(id), range: geometry.range, tpStep: geometry.tpStep, slStep: geometry.slStep, n, profit, loss, maxLoss })
    }
  }
  return { symbol, rows }
}

if (!isMainThread) parentPort.postMessage(screenSymbol(workerData.file, workerData.ids))
else {
  const symbols = JSON.parse(readFileSync(`${CANDLE_DIR}/../symbols.json`, "utf8")).symbols
  const files = symbols.map(symbol => `${CANDLE_DIR}/${symbol}-${BARS}.json`)
  mkdirSync(".data/reports/relate-screen", { recursive: true })
  const jobs = files.map(file => ({ file, ids: sources }))
  const parts = []
  const started = performance.now()
  let done = 0
  await Promise.all(Array.from({ length: Math.min(WORKERS, jobs.length) }, async () => {
    while (jobs.length) {
      const job = jobs.shift()
      const part = await new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: job })
        let out
        worker.once("message", row => { out = row })
        worker.once("error", reject)
        worker.once("exit", code => code === 0 && out ? resolve(out) : reject(new Error(`worker exit ${code}`)))
      })
      parts.push(part)
      done++
      process.stderr.write(`${done}/${files.length} ${part.symbol} ${Math.round((performance.now() - started) / 1000)}s\n`)
    }
  }))
  const pooled = new Map()
  for (const part of parts) for (const row of part.rows) {
    const key = `${row.id}|${row.range}|${row.tpStep}|${row.slStep}`
    const acc = pooled.get(key) ?? { id: row.id, kind: row.kind, range: row.range, tpStep: row.tpStep, slStep: row.slStep, n: 0, profit: 0, loss: 0, maxLoss: 0 }
    acc.n += row.n; acc.profit += row.profit; acc.loss += row.loss; acc.maxLoss = Math.max(acc.maxLoss, row.maxLoss)
    pooled.set(key, acc)
  }
  const rows = [...pooled.values()].map(row => ({ ...row, pf: row.loss > 0 ? row.profit / row.loss : row.profit > 0 ? 99 : 0 }))
    .sort((a, b) => b.pf - a.pf || a.maxLoss - b.maxLoss || b.n - a.n)
  writeFileSync(OUT, JSON.stringify({ days: DAYS, symbols, geometries, sources: sources.length, rows }))
  const keep = rows.filter(row => row.n >= 80 && row.pf >= 1.05 && row.maxLoss <= 5)
  process.stderr.write(`pairs ${rows.length} kept PF>=1.05 n>=80 maxLoss<=5: ${keep.length}\n`)
  for (const row of keep.slice(0, 40)) process.stderr.write(`${String(row.range).padEnd(10)} tp${String(row.tpStep).padStart(2)} sl${String(row.slStep).padStart(2)} ${String(row.kind).padEnd(12)} ${row.id.padEnd(48)} PF ${row.pf.toFixed(3)} n ${String(row.n).padStart(6)} maxLoss ${row.maxLoss}\n`)
}
