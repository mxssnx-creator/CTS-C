/**
 * Screens every selectable indication type and source (tactic, inverse, signal, reversal, breakout, low-range) on 1, 5 and 15 minute
 * bars over a compact fixed / trailing geometry set of every range, Micro through Wide. Signals come from the engine's own
 * `historicalPortedSignals` and `strategySignalTrace`, exits from its `observedExitInto`, and a side holds one position at a time, so
 * a row here is what a direct (0/0/0) Base lane of that configuration closes. No gate is applied. Sources that need another market
 * (pair-, market-) are left out and counted.
 *
 * The period is cut into folds (default 50 / 25 / 25 %): choose on the first, confirm on the others. One process per symbol:
 *   node --import tsx scripts/all-source-screen.ts --data <dir> --symbol BTC-USDT --out btc.tsv [--folds 0.5,0.75] [--frames 1,5,15]
 * `--only ids.json` limits the run to a JSON list of source ids (the built-in types always run).
 * Row: source, minutes, side, range, tp, sl, mode, then trades / wins / gains % / losses % per fold.
 */
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {generateStrategyCatalog} from '../core/catalog'
import {observedExitInto} from '../core/exits'
import {INDICATIONS} from '../core/indications'
import {historicalPortedSignals, newSignalState, strategySignalTrace} from '../core/replay'
import {PORTED_CATALOG} from '../shared/cts-indications/catalog.ts'
import {SIGNALS_CATALOG} from '../shared/cts-indications/signals-catalog'
import {RESEARCH_TACTIC_SOURCES, supportsTacticTimeframe} from '../shared/cts-indications/research-sources'
import {INVERSE_CONTINUATION_SOURCES} from '../shared/cts-indications/inverse-sources'
import {LOW_RANGE_IDS, LOW_RANGE_TIMEFRAMES} from '../shared/cts-indications/low-range-catalog.ts'
import {REVERSAL_SOURCES} from '../shared/cts-reversal/reversal.ts'
import {TREND_BREAKOUT_SOURCES} from '../shared/cts-trend-breakout/signals.mjs'
import type {Candle, StrategyConfig} from '../core/types'

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : fallback }
const symbol = arg('--symbol', 'BTC-USDT'), frames = arg('--frames', '1,5,15').split(',').map(Number)
const cuts = arg('--folds', '0.5,0.75').split(',').map(Number), F = cuts.length + 1
const bars = JSON.parse(readFileSync(join(arg('--data', 'candles'), `${symbol}.json`), 'utf8')) as Candle[], N = bars.length
const px = Float64Array.from(bars, b => b.close), at = Float64Array.from(bars, b => b.timestamp)
const index = new Map(bars.map((b, i) => [b.timestamp, i])), fold = Uint8Array.from(bars, (_, i) => cuts.filter(c => i >= c * N).length)
const ranges = ['Micro', 'Minimal', 'Short', 'Normal', 'Long', 'Wide']
const make = (extra: object) => generateStrategyCatalog('screen', {strategyGeometry: 'steps', strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ranges, ...extra} as never)
const configs: StrategyConfig[] = [
  ...make({strategyExitModes: ['fixed'], strategyRangeTpSteps: {Micro: [3, 6], Minimal: [8], Short: [12], Normal: [18], Long: [26], Wide: [36]},
    strategyRangeSlSteps: {Micro: [4, 8], Minimal: [6, 12], Short: [9, 15], Normal: [10, 22], Long: [16, 30], Wide: [20, 45]}}),
  ...make({strategyExitModes: ['bracket-trail-dynamic'], strategyTrailBaseSteps: [8], strategyTrailStartSteps: [8], strategyEnabledRanges: ranges.slice(3),
    strategyRangeTpSteps: {Normal: [18], Long: [26], Wide: [36]}, strategyRangeSlSteps: {Normal: [10], Long: [16], Wide: [20]}})]

// One outcome per geometry, side and entry bar, shared by every source: exit bar (0 = not computed, -1 = open at the end) and net return.
const exitAt = configs.map(() => [new Int32Array(N), new Int32Array(N)]), net = configs.map(() => [new Float32Array(N), new Float32Array(N)])
const input: any = {}, res: any = {peak: 0, stop: 0, trailingActive: false, reason: undefined, anchor: 0}
function outcome(c: number, side: 0 | 1, i: number): number {
  const known = exitAt[c][side][i]
  if (known) return known
  const cfg = configs[c]
  Object.assign(input, {takeProfitPct: cfg.takeprofit * 100, stopLossPct: cfg.stoploss * 100, trailDistancePct: cfg.trailDistancePct, trailStartPct: cfg.trailStartPct, trailRatio: cfg.trailRatio,
    exitMode: cfg.exitMode, exitPolicyVersion: 5, maxHoldMinutes: cfg.maxHoldMinutes, direction: side ? 'short' : 'long', entryPrice: px[i], openedAt: at[i], peak: px[i], trailingActive: false, trailingStopPrice: undefined, trailingAnchor: 0})
  let j = i + 1
  for (; j < N; j++) {
    observedExitInto(res, input, px[j], at[j], cfg.exitMode !== 'fixed', 'peak')
    input.peak = res.peak; input.trailingActive = res.trailingActive; input.trailingStopPrice = res.stop; input.trailingAnchor = res.anchor
    if (res.reason) break
  }
  if (j < N) net[c][side][i] = (side ? -1 : 1) * (px[j] - px[i]) / px[i] * 100 - cfg.roundTripCostPct!
  return exitAt[c][side][i] = j < N ? j : -1
}
const rows: string[] = [], seen = new Map<string, string>()
let signalCount = 0, duplicates = 0
function score(source: string, minutes: number, entries: [number[], number[]]) {
  for (const side of [0, 1] as const) {
    const list = entries[side]
    if (list.length < 8) continue
    // Two ids with the same entries are the same lane under two names: keep the first.
    const print = `${side}:${list.length}:${list.join(',')}`
    if (seen.has(print)) { duplicates++; continue }
    seen.set(print, source); signalCount += list.length
    for (let c = 0; c < configs.length; c++) {
      const sum = new Float64Array(4 * F)
      let free = -1
      for (const i of list) {
        if (i <= free) continue
        const j = outcome(c, side, i)
        if (j < 0) break
        free = j
        const r = net[c][side][i], k = 4 * fold[i]
        sum[k]++
        if (r > 0) { sum[k + 1]++; sum[k + 2] += r } else sum[k + 3] -= r
      }
      const g = configs[c]
      rows.push([source, minutes, side ? 'short' : 'long', g.range, g.tpStep, g.slStep, g.exitMode === 'fixed' ? 'fixed' : 'trail', ...Array.from(sum, v => +v.toFixed(4))].join('\t'))
    }
  }
}
const t0 = performance.now()
const only = arg('--only', '')
const all = [...new Set(only ? (JSON.parse(readFileSync(only, 'utf8')) as string[]) : [...PORTED_CATALOG.map(s => s.id), ...SIGNALS_CATALOG.map(s => s.id), ...RESEARCH_TACTIC_SOURCES.map(s => s.id), ...INVERSE_CONTINUATION_SOURCES.map(s => s.id),
  ...REVERSAL_SOURCES.map((s: {id: string}) => s.id), ...TREND_BREAKOUT_SOURCES.map((s: {id: string}) => s.id), ...LOW_RANGE_IDS])]
const local = all.filter(id => !/pair-|market-/.test(id)), low = new Set<string>(LOW_RANGE_IDS)
const kinds = new Map(PORTED_CATALOG.map(s => [s.id, s.kind]))
const failed: string[] = []
for (const minutes of frames) {
  const ids = local.filter(id => low.has(id) ? LOW_RANGE_TIMEFRAMES.some(m => m === minutes) : kinds.get(id) === 'inverse' || id.startsWith('sig-') || supportsTacticTimeframe(id, minutes))
  const run = (batch: string[]) => {
    const entries = new Map(batch.map(id => [id, [[], []] as [number[], number[]]]))
    for (const [time, hits] of historicalPortedSignals(newSignalState(), bars, minutes, batch, symbol)) {
      const i = index.get(time)!
      for (const [id, direction] of hits) if (direction) entries.get(id)![direction === 'long' ? 0 : 1].push(i)
    }
    for (const [id, pair] of entries) { pair[0].sort((a, b) => a - b); pair[1].sort((a, b) => a - b); score(id, minutes, pair) }
  }
  for (let k = 0; k < ids.length; k += 100) {
    const batch = ids.slice(k, k + 100)
    try { run(batch) } catch { for (const id of batch) try { run([id]) } catch { failed.push(`${id}@${minutes}`) } }
  }
  for (const type of INDICATIONS) {
    if (['Tactic', 'Inverse', 'Signals', 'Low-Range', 'Trend-Reversal'].includes(type)) continue
    for (const period of [10, 20, 40]) {
      const trace = strategySignalTrace(bars as never[], {type, position_cost_step: period, signalTimeframeMinutes: minutes} as never, [])
      const pair: [number[], number[]] = [[], []]
      trace.forEach((direction, i) => { if (direction) pair[direction === 'long' ? 0 : 1].push(i) })
      score(`${type}:${period}`, minutes, pair)
    }
  }
}
writeFileSync(arg('--out', 'screen.tsv'), rows.join('\n') + '\n')
console.log(`${symbol}: ${all.length} sources (${all.length - local.length} need another market, skipped), ${configs.length} geometries, ${rows.length} rows, ${signalCount} signals, ${duplicates} duplicate lanes, ${failed.length} failed ${failed.slice(0, 3)}, ${((performance.now() - t0) / 1000).toFixed(0)} s`)
