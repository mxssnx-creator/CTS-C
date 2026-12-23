/**
 * Paper screen of the take-profit steps the half-stop screen cannot represent.
 * Fixed exits only. No orders. One symbol per worker.
 *
 * A half stop (SL distance <= 0.5 x TP distance, costs included) does not exist
 * for Micro/Low-Range steps 1-3, Minimal 5-7, Short 8-9, Normal 12, Long 20 or
 * Wide 30. Step 1 was previously scored only as stop step 2. This run scores
 * every other legal stop under the 2.5 cap for those steps, and the remaining
 * step-1 stops.
 *
 *   node --import tsx scripts/relate-missing-tp-screen.mjs [days] [workers]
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
const OUT = ".data/reports/relate-screen/missing-tp.json"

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

const domain = {
  strategyRangeTpSteps: Object.fromEntries(STEP_RANGES.map(range => [range, [...STEP_DOMAIN[range].tp]])),
  strategyRangeSlSteps: Object.fromEntries(STEP_RANGES.map(range => [range, [...STEP_DOMAIN[range].sl]])),
  strategyExitModes: ["fixed"],
}
const cost = resolveTradingCostPct({})
const half = checkStepSettings({ ...domain, strategyMaxSlTpRatio: 0.5 })
const wide = checkStepSettings({ ...domain, strategyMaxSlTpRatio: 2.5 })
const halfTp = new Set(STEP_RANGES.flatMap(range => stepGeometries(range, half, ["fixed"], cost)).map(geometry => `${geometry.range}|${geometry.tpStep}`))
const listed = geometry => {
  const distance = stepDistances(geometry, wide, cost)
  return { range: geometry.range, tpStep: geometry.tpStep, slStep: geometry.slStep, tp: distance.takeProfitPct, sl: distance.stopLossPct, hold: holdMinutesFor(geometry.range, geometry.tpStep) }
}
const geometries = STEP_RANGES.flatMap(range => stepGeometries(range, wide, ["fixed"], cost))
  .filter(geometry => {
    const key = `${geometry.range}|${geometry.tpStep}`
    if (!halfTp.has(key)) return true
    return (geometry.range === "Micro" || geometry.range === "Low-Range") && geometry.tpStep === 1 && geometry.slStep !== 2
  })
  .map(listed)
const levelIndex = values => {
  const uniq = [...new Set(values)].sort((a, b) => a - b)
  return { uniq, at: new Map(uniq.map((value, index) => [value, index])) }
}
const tpLevels = levelIndex(geometries.map(geometry => geometry.tp))
const slLevels = levelIndex(geometries.map(geometry => geometry.sl))
const geometryMeta = geometries.map(geometry => ({ tpI: tpLevels.at.get(geometry.tp), slI: slLevels.at.get(geometry.sl), hold: geometry.hold }))
const maxHold = Math.max(...geometries.map(geometry => geometry.hold))

function screenSymbol(file) {
  const symbol = file.split("/").at(-1).replace(/-\d+\.json$/, "")
  const all = JSON.parse(readFileSync(file, "utf8"))
  const candles = all.slice(-DAYS * 1440)
  const closes = Float64Array.from(candles, candle => candle.close)
  const { states } = portedStates(symbol, 1, candles, sources)
  const width = geometries.length
  const n = new Int32Array(sources.length * width)
  const profit = new Float64Array(sources.length * width)
  const loss = new Float64Array(sources.length * width)
  const maxLoss = new Int16Array(sources.length * width)
  const tpHit = new Int32Array(tpLevels.uniq.length)
  const slHit = new Int32Array(slLevels.uniq.length)
  const tpVals = tpLevels.uniq
  const slVals = slLevels.uniq
  for (let s = 0; s < sources.length; s++) {
    const state = states[sources[s]]
    if (!state) continue
    const entries = []
    for (let i = 1; i < state.length - 1; i++) if (state[i] !== 0 && state[i] !== state[i - 1]) entries.push(i)
    if (!entries.length) continue
    const won = new Float64Array(width)
    const lost = new Float64Array(width)
    const count = new Int32Array(width)
    const worst = new Int16Array(width)
    const streak = new Int16Array(width)
    for (const entry of entries) {
      const sign = state[entry] > 0 ? 1 : -1
      const price = closes[entry]
      const end = Math.min(closes.length - 1, entry + maxHold)
      tpHit.fill(-1)
      slHit.fill(-1)
      let tpPtr = 0, slPtr = 0
      for (let j = entry + 1; j <= end; j++) {
        const move = sign * (closes[j] - price) / price * 100
        while (tpPtr < tpVals.length && move >= tpVals[tpPtr]) tpHit[tpPtr++] = j
        while (slPtr < slVals.length && move <= -slVals[slPtr]) slHit[slPtr++] = j
        if (tpPtr === tpVals.length && slPtr === slVals.length) break
      }
      for (let g = 0; g < width; g++) {
        const meta = geometryMeta[g]
        const limit = Math.min(closes.length - 1, entry + meta.hold)
        const tpAt = tpHit[meta.tpI]
        const slAt = slHit[meta.slI]
        let exit = limit
        if (tpAt !== -1 && tpAt <= limit && (slAt === -1 || tpAt <= slAt)) exit = tpAt
        else if (slAt !== -1 && slAt <= limit) exit = slAt
        const net = sign * (closes[exit] - price) / price * 100 - cost
        count[g]++
        if (net >= 0) { won[g] += net; streak[g] = 0 } else { lost[g] -= net; streak[g]++; if (streak[g] > worst[g]) worst[g] = streak[g] }
      }
    }
    for (let g = 0; g < width; g++) {
      if (!count[g]) continue
      const at = s * width + g
      n[at] = count[g]
      profit[at] = won[g]
      loss[at] = lost[g]
      maxLoss[at] = worst[g]
    }
  }
  return { symbol, n, profit, loss, maxLoss }
}

if (!isMainThread) parentPort.postMessage(screenSymbol(workerData.file))
else {
  const symbols = JSON.parse(readFileSync(`${CANDLE_DIR}/../symbols.json`, "utf8")).symbols
  const files = symbols.map(symbol => `${CANDLE_DIR}/${symbol}-${BARS}.json`)
  mkdirSync(".data/reports/relate-screen", { recursive: true })
  process.stderr.write(`geometries ${geometries.length} sources ${sources.length} symbols ${files.length}\n`)
  const jobs = files.map(file => ({ file }))
  const width = geometries.length
  const n = new Float64Array(sources.length * width)
  const profit = new Float64Array(sources.length * width)
  const loss = new Float64Array(sources.length * width)
  const maxLoss = new Int16Array(sources.length * width)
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
      for (let i = 0; i < n.length; i++) {
        n[i] += part.n[i]
        profit[i] += part.profit[i]
        loss[i] += part.loss[i]
        if (part.maxLoss[i] > maxLoss[i]) maxLoss[i] = part.maxLoss[i]
      }
      done++
      process.stderr.write(`${done}/${files.length} ${part.symbol} ${Math.round((performance.now() - started) / 1000)}s\n`)
    }
  }))
  const rows = []
  for (let s = 0; s < sources.length; s++) for (let g = 0; g < width; g++) {
    const at = s * width + g
    if (n[at] < 20) continue
    const geometry = geometries[g]
    const id = sources[s]
    rows.push({ id, kind: kinds.get(id), range: geometry.range, tpStep: geometry.tpStep, slStep: geometry.slStep, n: n[at], profit: profit[at], loss: loss[at], maxLoss: maxLoss[at], pf: loss[at] > 0 ? profit[at] / loss[at] : profit[at] > 0 ? 99 : 0 })
  }
  rows.sort((a, b) => b.pf - a.pf || a.maxLoss - b.maxLoss || b.n - a.n)
  writeFileSync(OUT, JSON.stringify({ days: DAYS, symbols, geometries, sources: sources.length, rows }))
  const keep = rows.filter(row => row.n >= 200 && row.pf >= 1.05 && row.maxLoss <= 5)
  process.stderr.write(`pairs ${rows.length} kept PF>=1.05 n>=200 maxLoss<=5: ${keep.length}\n`)
  for (const row of keep) process.stderr.write(`${String(row.range).padEnd(10)} tp${String(row.tpStep).padStart(2)} sl${String(row.slStep).padStart(2)} ${String(row.kind).padEnd(12)} ${row.id.padEnd(48)} PF ${row.pf.toFixed(3)} n ${String(row.n).padStart(6)} maxLoss ${row.maxLoss}\n`)
  const best = new Map()
  for (const row of rows) {
    if (row.n < 200) continue
    const key = `${row.range}|${row.tpStep}|${row.slStep}`
    const prev = best.get(key)
    if (!prev || row.pf > prev.pf) best.set(key, row)
  }
  process.stderr.write(`best n>=200 per geometry: ${best.size}\n`)
  for (const row of [...best.values()].sort((a, b) => b.pf - a.pf).slice(0, 30)) {
    process.stderr.write(`best ${String(row.range).padEnd(10)} tp${String(row.tpStep).padStart(2)} sl${String(row.slStep).padStart(2)} ${String(row.kind).padEnd(12)} ${row.id.padEnd(48)} PF ${row.pf.toFixed(3)} n ${String(row.n).padStart(6)} maxLoss ${row.maxLoss}\n`)
  }
}
