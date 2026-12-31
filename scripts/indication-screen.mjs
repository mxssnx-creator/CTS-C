/**
 * Every selectable indication on every legal TP x SL step, judged the way a Base Set trades it: one position per
 * symbol, side and pair, entry on the signal's closing minute, fixed exits, the engine's own hold time and cost.
 * Each close is filed under the number of losses its own Set had just taken in a row, so one run answers every
 * Relate start count (0 to 5) as well. No orders.
 *
 *   node --import tsx scripts/indication-screen.mjs <out.json> <workers> <group=candleDir>... [--btc group=file] [--ids regex]
 *
 * Symbols of a group are split by name order into halves A and B. <out.json>.rows holds one JSON
 * line per pair with, for some start count, a profit factor above 1 and at least 20 trades in every group; `sources`
 * in <out.json> keeps the unfiltered totals of every source, so nothing is hidden, and `steps` keeps the best
 * twelve pairs of every range and TP step by their weakest group, also where none of them earns its cost.
 */
import { closeSync, openSync, readFileSync, readdirSync, writeFileSync, writeSync } from "node:fs"
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads"
import { PORTED_CATALOG } from "../shared/cts-indications/catalog.ts"
import { RESEARCH_TACTIC_SOURCES, supportsTacticTimeframe } from "../shared/cts-indications/research-sources.ts"
import { INVERSE_CONTINUATION_SOURCES } from "../shared/cts-indications/inverse-sources.ts"
import { REVERSAL_SOURCES } from "../shared/cts-reversal/reversal.ts"
import { SIGNALS_CATALOG } from "../shared/cts-indications/signals-catalog.ts"
import { TREND_BREAKOUT_SOURCES } from "../shared/cts-trend-breakout/signals.mjs"
import { FAMILY_TACTIC_SOURCES, RELATE_SOURCES } from "../shared/cts-indications/family-catalog.ts"
import { LOW_RANGE_IDS } from "../shared/cts-indications/low-range-catalog.ts"
import { portedStates, sourceEntryAt } from "../shared/cts-indications/index.ts"
import { engineHoldMinutes } from "../core/catalog.ts"
import { STEP_DOMAIN, STEP_RANGES, checkStepSettings, stepDistances, stepGeometries } from "../core/step-geometry.ts"
import { resolveTradingCostPct } from "../core/metrics.ts"

const FRAMES = [1, 5, 15], BUCKETS = 6, FIELDS = BUCKETS * 3
const cost = resolveTradingCostPct({}), MAX_HOLD = 1440
const settings = checkStepSettings({
  strategyRangeTpSteps: Object.fromEntries(STEP_RANGES.map(range => [range, [...STEP_DOMAIN[range].tp]])),
  strategyRangeSlSteps: Object.fromEntries(STEP_RANGES.map(range => [range, [...STEP_DOMAIN[range].sl]])),
  strategyExitModes: ["fixed"], strategyMaxSlTpRatio: 2.5,
})
// Low-Range shares Micro's distances and hold, so its rows are Micro's.
const geometries = STEP_RANGES.filter(range => range !== "Low-Range").flatMap(range => stepGeometries(range, settings, ["fixed"], cost).map(geometry => {
  const { takeProfitPct, stopLossPct } = stepDistances(geometry, settings, cost)
  return { range, tp: geometry.tpStep, sl: geometry.slStep, takeProfitPct, stopLossPct, hold: engineHoldMinutes(range) }
}))
const distances = [...new Set(geometries.flatMap(g => [g.takeProfitPct, g.stopLossPct]))].sort((a, b) => a - b)

function frameBars(candles, minutes) {
  // Same rule as the engine: a higher bar needs every one of its minutes.
  const rows = [], closing = []
  if (minutes === 1) return { rows: candles.map(bar => ({ ...bar, timestamp: bar.timestamp - 60_000 })), closing: candles.map((_, i) => i) }
  const span = minutes * 60_000
  for (let i = 0; i + minutes <= candles.length;) {
    const start = candles[i].timestamp - 60_000
    if (start % span) { i++; continue }
    const bar = { ...candles[i], timestamp: start }
    for (let j = i + 1; j < i + minutes; j++) {
      bar.high = Math.max(bar.high, candles[j].high); bar.low = Math.min(bar.low, candles[j].low); bar.volume += candles[j].volume
    }
    bar.close = candles[i + minutes - 1].close
    rows.push(bar); closing.push(i + minutes - 1)
    i += minutes
  }
  return { rows, closing }
}

/** Minutes until price first moves each distance up or down from every close; 0 when it does not within a day. */
function firstPassage(close) {
  const n = close.length, D = distances.length, up = new Uint16Array(n * D), down = new Uint16Array(n * D)
  for (let e = 0; e < n; e++) {
    const entry = close[e], end = Math.min(n - 1, e + MAX_HOLD)
    let u = 0, d = 0
    for (let j = e + 1; j <= end && (u < D || d < D); j++) {
      const move = (close[j] - entry) / entry * 100 + 1e-12
      while (u < D && move >= distances[u]) up[e * D + u++] = j - e
      const fall = 2e-12 - move
      while (d < D && fall >= distances[d]) down[e * D + d++] = j - e
    }
  }
  return { up, down }
}

function screen({ file, btcFile, ids, slot, shared, streaks, lock }) {
  const candles = JSON.parse(readFileSync(file, "utf8"))
  for (let i = 1; i < candles.length; i++) if (candles[i].timestamp - candles[i - 1].timestamp !== 60_000) throw new Error(`${file} has a gap`)
  const symbol = file.split("/").at(-1).replace(/(-\d+)?\.json$/, "")
  const btc = btcFile && symbol !== "BTC-USDT" ? JSON.parse(readFileSync(btcFile, "utf8")) : undefined
  const close = Float64Array.from(candles, bar => bar.close), D = distances.length, G = geometries.length
  const { up, down } = firstPassage(close)
  const at = value => distances.indexOf(value)
  const tpIndex = Uint8Array.from(geometries, g => at(g.takeProfitPct)), slIndex = Uint8Array.from(geometries, g => at(g.stopLossPct))
  const holds = Uint16Array.from(geometries, g => g.hold)
  const totals = new Float32Array(shared), longest = new Uint16Array(streaks), gate = new Int32Array(lock)
  const local = new Float32Array(G * FIELDS), worst = new Uint16Array(G)
  for (let f = 0; f < FRAMES.length; f++) {
    const minutes = FRAMES[f], { rows, closing } = frameBars(candles, minutes)
    const peers = btc ? [{ symbol: "BTC-USDT", bars: frameBars(btc, minutes).rows }] : []
    for (let from = 0; from < ids.length; from += 250) {
      const part = ids.slice(from, from + 250).filter(({ id, frames }) => frames.includes(minutes))
      if (!part.length) continue
      const { states, available } = portedStates(symbol, minutes, rows, part.map(item => item.id), peers)
      for (const { id, index } of part) {
        const state = states[id]
        if (!available[id] || !state) continue
        const entries = []
        for (let i = 1; i < state.length; i++) { const side = sourceEntryAt(id, state, i); if (side) entries.push(side > 0 ? closing[i] : -closing[i]) }
        if (!entries.length) continue
        local.fill(0); worst.fill(0)
        let any = false
        for (const sign of [1, -1]) {
          const mine = entries.filter(entry => entry * sign > 0).map(Math.abs)
          const target = sign > 0 ? up : down, stop = sign > 0 ? down : up, M = mine.length
          if (!M) continue
          // Columns of just these entries: every step below then reads a few kilobytes instead of the whole tape.
          const hits = new Uint16Array(M * D), cuts = new Uint16Array(M * D), at = Int32Array.from(mine)
          for (let d = 0; d < D; d++) for (let m = 0; m < M; m++) {
            hits[d * M + m] = (target[at[m] * D + d] || 65535); cuts[d * M + m] = (stop[at[m] * D + d] || 65535)
          }
          for (let g = 0; g < G; g++) {
            const tp = tpIndex[g] * M, sl = slIndex[g] * M, hold = holds[g]
            let free = -1, losses = 0
            for (let m = 0; m < M; m++) {
              const entry = at[m]
              if (entry <= free) continue
              const hit = hits[tp + m], cut = cuts[sl + m]
              let minutesOpen = hold
              if (hit < minutesOpen) minutesOpen = hit
              if (cut < minutesOpen) minutesOpen = cut
              const exit = entry + minutesOpen
              if (exit >= close.length) break
              const net = sign * (close[exit] - close[entry]) / close[entry] * 100 - cost
              const cell = g * FIELDS + Math.min(losses, BUCKETS - 1) * 3
              local[cell]++
              if (net >= 0) local[cell + 1] += net; else local[cell + 2] -= net
              if (net < 0) { if (++losses > worst[g]) worst[g] = losses } else losses = 0
              free = exit; any = true
            }
          }
        }
        if (!any) continue
        while (Atomics.compareExchange(gate, 0, 0, 1) !== 0) Atomics.wait(gate, 0, 1, 50)
        const base = ((slot * ids.at(-1).total + index) * FRAMES.length + f) * G
        for (let i = 0; i < local.length; i++) totals[base * FIELDS + i] += local[i]
        for (let g = 0; g < G; g++) if (worst[g] > longest[base + g]) longest[base + g] = worst[g]
        Atomics.store(gate, 0, 0); Atomics.notify(gate, 0)
      }
    }
  }
  return symbol
}

if (!isMainThread) {
  parentPort.on("message", job => { if (!job) process.exit(0); parentPort.postMessage(screen(job)) })
} else {
  const [out, workerText, ...rest] = process.argv.slice(2)
  const option = name => rest.flatMap((value, i) => value === name ? [rest[i + 1]] : [])
  const pairs = rest.filter((value, i) => !value.startsWith("--") && !rest[i - 1]?.startsWith("--")).map(value => value.split("="))
  const btc = Object.fromEntries(option("--btc").map(value => value.split("="))), wanted = new RegExp(option("--ids")[0] ?? ".")
  const kinds = new Map()
  for (const source of [...PORTED_CATALOG, ...RESEARCH_TACTIC_SOURCES, ...INVERSE_CONTINUATION_SOURCES, ...REVERSAL_SOURCES, ...TREND_BREAKOUT_SOURCES, ...RELATE_SOURCES, ...FAMILY_TACTIC_SOURCES]) kinds.set(source.id, source.kind)
  for (const id of LOW_RANGE_IDS) kinds.set(id, "low-range")
  for (const { id } of SIGNALS_CATALOG) if (!id.startsWith("sig-coord-")) kinds.set(id, "signals")
  // An equal-weight market needs the whole universe on one clock; these cannot be judged one symbol at a time.
  const untested = [...kinds.keys()].filter(id => /market-|pair-eth/.test(id))
  const ids = [...kinds].filter(([id]) => wanted.test(id) && !untested.includes(id))
    .map(([id, kind]) => ({ id, kind, frames: kind === "low-range" || kind === "relate" ? [1] : FRAMES.filter(tf => kind === "tactic" ? supportsTacticTimeframe(id, tf) : true) }))
  const groups = pairs.flatMap(([name, dir]) => {
    const files = readdirSync(dir).filter(file => file.endsWith(".json")).sort().map(file => `${dir}/${file}`)
    return ["A", "B"].map((half, h) => ({ name: `${name}-${half}`, btc: btc[name], files: files.filter((_, i) => i % 2 === h) }))
  })
  const G = geometries.length, PASS = 700, STEP_ROWS = 12, sources = [], steps = {}, started = performance.now()
  const file = openSync(`${out}.rows`, "w")
  let kept = 0, lines = []
  const flush = () => { if (lines.length) writeSync(file, lines.join("\n") + "\n"); kept += lines.length; lines = [] }
  const workers = Array.from({ length: Number(workerText) }, () => new Worker(new URL(import.meta.url), { execArgv: process.execArgv }))
  for (let from = 0; from < ids.length; from += PASS) {
    const part = ids.slice(from, from + PASS).map((item, index, all) => ({ id: item.id, frames: item.frames, index, total: all.length }))
    const cells = groups.length * part.length * FRAMES.length * G
    const shared = new SharedArrayBuffer(cells * FIELDS * 4), streaks = new SharedArrayBuffer(cells * 2), lock = new SharedArrayBuffer(4)
    const jobs = groups.flatMap((group, slot) => group.files.map(file => ({ file, btcFile: group.btc, ids: part, slot, shared, streaks, lock })))
    await Promise.all(workers.map(worker => new Promise((resolve, reject) => {
      const next = () => { const job = jobs.shift(); if (!job) { worker.off("message", next); worker.off("error", reject); return resolve() } worker.postMessage(job) }
      worker.on("message", next); worker.on("error", reject); next()
    })))
    const totals = new Float32Array(shared), longest = new Uint16Array(streaks)
    for (const { id, index } of part) for (let f = 0; f < FRAMES.length; f++) {
      const sums = groups.map(() => [0, 0, 0])
      for (let g = 0; g < G; g++) {
        const cell = groups.map((_, slot) => ((slot * part.length + index) * FRAMES.length + f) * G + g)
        const starts = Array.from({ length: BUCKETS }, (_, start) => cell.map(base => {
          let n = 0, profit = 0, loss = 0
          for (let b = start; b < BUCKETS; b++) { n += totals[(base * FIELDS) + b * 3]; profit += totals[base * FIELDS + b * 3 + 1]; loss += totals[base * FIELDS + b * 3 + 2] }
          return [n, profit, loss]
        }))
        starts[0].forEach((row, slot) => row.forEach((value, i) => { sums[slot][i] += value }))
        if (starts[0].every(([n]) => n >= 40)) {
          const { range, tp, sl } = geometries[g], best = steps[`${range}|${tp}`] ??= []
          const weakest = Math.min(...starts[0].map(([, profit, loss]) => loss ? profit / loss : 999))
          if (best.length < STEP_ROWS || weakest > best.at(-1).weakest) {
            best.push({ id, tf: FRAMES[f], sl, weakest: Math.round(weakest * 1000) / 1000, groups: starts[0].map(row => row.map(value => Math.round(value * 100) / 100)) })
            best.sort((a, b) => b.weakest - a.weakest)
            if (best.length > STEP_ROWS) best.length = STEP_ROWS
          }
        }
        if (!starts.some(all => all.every(([n, profit, loss]) => n >= 20 && profit > loss))) continue
        const { range, tp, sl } = geometries[g]
        lines.push(JSON.stringify({ id, tf: FRAMES[f], range, tp, sl, streak: cell.map(base => longest[base]), starts: starts.map(all => all.map(row => row.map(value => Math.round(value * 1000) / 1000))) }))
        if (lines.length >= 5000) flush()
      }
      if (sums.some(([n]) => n)) sources.push({ id, kind: kinds.get(id), tf: FRAMES[f], groups: sums.map(row => row.map(value => Math.round(value))) })
    }
    flush()
    process.stderr.write(`${Math.min(ids.length, from + PASS)}/${ids.length} sources, ${kept} rows, ${Math.round((performance.now() - started) / 1000)} s, ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB\n`)
  }
  for (const worker of workers) worker.postMessage(null)
  closeSync(file)
  writeFileSync(out, JSON.stringify({ cost, groups: groups.map(({ name, files }) => ({ name, symbols: files.length })), geometries: G, tested: ids.length, untested, kept, sources, steps }))
}
