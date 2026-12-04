/**
 * Static step geometry sweep. Every signal of a few indication traces opens one independent trade per geometry; exits use the
 * engine's own observedExitInto on observed closes, so a close here is a close of the engine. Output is per configuration:
 * trades, profit factor, average return, stability across the two halves of the data and across symbol/trace cells.
 * Use it to choose default TP/SL/trailing selections per range; the staged engine then decides which of them trade.
 *
 *   node --import tsx scripts/geometry-sweep.ts --data /home/user/sim/mainnet-21d --days 21 --symbols 12 --ranges Micro,Minimal,Short \
 *        --types MA_Cross,RSI_Band,MACD_Signal,Bollinger_Bounce --workers 4 --out /home/user/sim/sweep/s1.json
 */
import {spawn} from 'node:child_process'
import {readdirSync, readFileSync, writeFileSync, mkdirSync} from 'node:fs'
import {resolve, join, dirname} from 'node:path'
import {generateStrategyCatalog} from '../core/catalog'
import {observedExitInto} from '../core/exits'
import {replayStrategy, strategySignalTrace} from '../core/replay'
import {STEP_DOMAIN, TRAIL_BASE_DOMAIN, TRAIL_RATIO_DOMAIN, TRAIL_START_DOMAIN} from '../core/step-geometry'
import type {Candle, Direction, StrategyConfig} from '../core/types'

const arg = (name: string, fallback?: string) => { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback }
const list = (name: string, fallback: string) => arg(name, fallback)!.split(',').map(s => s.trim()).filter(Boolean)
const PREFERRED = ['BTC-USDT', 'ETH-USDT', 'SOL-USDT', 'XRP-USDT', 'DOGE-USDT', 'LINK-USDT', 'ADA-USDT', 'LTC-USDT', 'AVAX-USDT', 'DOT-USDT', 'UNI-USDT', 'NEAR-USDT']
const STAT = 10 // per (config, cell): n, wins, profit, loss, then the same three for each half of the period
const SOURCES = list('--sources', '')

/** "Micro:3,4;Minimal:5,7" -> {Micro: [3, 4], Minimal: [5, 7]}; undefined when the flag is absent. */
function rangeSteps(name: string): Record<string, number[]> | undefined {
  const value = arg(name)
  if (value === undefined) return undefined
  return Object.fromEntries(value.split(';').map(part => { const [range, steps] = part.split(':'); return [range.trim(), steps.split(',').map(Number)] }))
}

function geometryConfigs(): StrategyConfig[] {
  const ranges = list('--ranges', 'Micro,Minimal,Short')
  const ratios = list('--ratios', '0.5').map(Number)
  // --range-tp / --range-sl / --modes / --trail-base / --trail-start narrow the grid (the full domain is the default).
  const tpSteps = rangeSteps('--range-tp'), slSteps = rangeSteps('--range-sl')
  const settings = {
    strategyGeometry: 'steps', strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ranges,
    strategyRangeTpSteps: Object.fromEntries(ranges.map(r => [r, tpSteps?.[r] ?? STEP_DOMAIN[r as keyof typeof STEP_DOMAIN].tp])),
    strategyRangeSlSteps: Object.fromEntries(ranges.map(r => [r, slSteps?.[r] ?? STEP_DOMAIN[r as keyof typeof STEP_DOMAIN].sl])),
    strategyTrailBaseSteps: arg('--trail-base') ? list('--trail-base', '').map(Number) : TRAIL_BASE_DOMAIN,
    strategyTrailStartSteps: arg('--trail-start') ? list('--trail-start', '').map(Number) : TRAIL_START_DOMAIN,
    strategyTrailRatios: ratios.length ? ratios : TRAIL_RATIO_DOMAIN,
    strategyExitModes: arg('--modes') ? list('--modes', '') : ['fixed', 'bracket-trail-fixed', 'bracket-trail-dynamic'],
    // The sweep explores the widest stops the setting allows (4 x the target); read it at the system default of 2.5 afterwards.
    strategyMaxSlTpRatio: Number(arg('--max-sl-tp', '4')),
  }
  return generateStrategyCatalog('sweep', settings as any)
}

/** Trade loop shared by the sweep and the self-check. Returns the exit index or -1 when the data ends first. */
function runTrade(cfg: StrategyConfig, dir: Direction, entryIndex: number, closes: Float64Array, times: Float64Array, input: any, res: any): number {
  const entry = closes[entryIndex]
  input.direction = dir; input.entryPrice = entry; input.openedAt = times[entryIndex]
  input.peak = entry; input.trailingActive = false; input.trailingStopPrice = undefined; input.trailingAnchor = 0
  let peak = entry
  for (let j = entryIndex + 1; j < closes.length; j++) {
    input.peak = peak
    observedExitInto(res, input, closes[j], times[j], undefined as any, 'peak')
    peak = res.peak; input.trailingActive = res.trailingActive; input.trailingStopPrice = res.stop; input.trailingAnchor = res.anchor
    if (res.reason) return j
  }
  return -1
}
const exitInput = (cfg: StrategyConfig) => ({
  takeProfitPct: cfg.takeprofit * 100, stopLossPct: cfg.stoploss * 100, trailDistancePct: cfg.trailDistancePct, trailStartPct: cfg.trailStartPct, trailRatio: cfg.trailRatio,
  exitMode: cfg.exitMode ?? 'fixed', maxHoldMinutes: cfg.maxHoldMinutes ?? 0, trailingBasis: 'peak', direction: 'long', entryPrice: 0, peak: 0, openedAt: 0,
})
const newResult = () => ({peak: 0, stop: 0, trailingActive: false, reason: undefined as string | undefined, anchor: 0})

async function worker() {
  const dir = resolve(arg('--data')!), days = Number(arg('--days', '21')), cap = Number(arg('--max-entries', '1500'))
  const symbols = arg('--worker-symbols')!.split(','), types = list('--types', 'MA_Cross,RSI_Band,MACD_Signal,Bollinger_Bounce')
  const configs = geometryConfigs(), cells: string[] = []
  const stats = new Float64Array(configs.length * symbols.length * (types.length + SOURCES.length) * STAT)
  let cell = 0
  const cost = configs[0].roundTripCostPct ?? 0.11
  for (const symbol of symbols) {
    const all = JSON.parse(readFileSync(join(dir, `${symbol}.json`), 'utf8')) as Candle[]
    const candles = all.slice(-Math.round(days * 1440))
    const closes = Float64Array.from(candles, c => c.close), times = Float64Array.from(candles, c => c.timestamp), half = times[Math.floor(times.length / 2)]
    for (const type of [...types, ...SOURCES]) {
      const isSource = SOURCES.includes(type)
      const base: Partial<StrategyConfig> = isSource ? {type: type.startsWith('sig-') ? 'Signals' : type.startsWith('tactic-') ? 'Tactic' : type.startsWith('low-range') ? 'Low-Range' : 'Inverse', indicationSourceId: type, position_cost_step: 20, signalTimeframeMinutes: 1} : {type, position_cost_step: 20, signalTimeframeMinutes: 1}
      const trace = strategySignalTrace(candles as any[], base as any, [])
      let entries: number[] = []
      for (let i = 0; i < trace.length - 1; i++) if (trace[i]) entries.push(i)
      const total = entries.length
      if (total > cap) { const step = total / cap; entries = Array.from({length: cap}, (_, k) => entries[Math.floor(k * step)]) }
      cells.push(`${symbol}|${type}|${total}`)
      const input = {} as any, res = newResult()
      for (let c = 0; c < configs.length; c++) {
        const cfg = configs[c]; Object.assign(input, exitInput(cfg))
        const at = ((c * symbols.length * (types.length + SOURCES.length)) + cell) * STAT
        for (const e of entries) {
          const dir = trace[e] as Direction, j = runTrade(cfg, dir, e, closes, times, input, res)
          if (j < 0) continue
          const sign = dir === 'long' ? 1 : -1, r = sign * (closes[j] - closes[e]) / closes[e] * 100 - cost
          const h = times[e] < half ? 4 : 7
          stats[at] += 1; if (r > 0) stats[at + 1]++; if (r > 0) stats[at + 2] += r; else stats[at + 3] -= r
          stats[at + h] += 1; if (r > 0) stats[at + h + 1] += r; else stats[at + h + 2] -= r
        }
      }
      cell++
      process.stderr.write(`${symbol} ${type}: ${total} signals, ${entries.length} used\n`)
    }
  }
  writeFileSync(arg('--shard-out')!, JSON.stringify({cells, ids: configs.map(c => c.id), stats: Array.from(stats)}))
}

function selfCheck() {
  // Gated lean replay must reproduce core/replay.replayStrategy trade for trade.
  const dir = resolve(arg('--data')!), symbol = list('--symbols', 'BTC-USDT')[0]
  const all = JSON.parse(readFileSync(join(dir, `${symbol}.json`), 'utf8')) as Candle[], candles = all.slice(-3 * 1440)
  const closes = Float64Array.from(candles, c => c.close), times = Float64Array.from(candles, c => c.timestamp)
  const configs = geometryConfigs(), pick = Array.from({length: 40}, (_, k) => configs[Math.floor(k * configs.length / 40)])
  let compared = 0
  for (const cfg of pick) {
    const trace = strategySignalTrace(candles as any[], {...cfg, type: 'MA_Cross', position_cost_step: 20, signalTimeframeMinutes: 1} as any, [])
    const replay = replayStrategy(symbol, candles as any[], cfg as any, 100000, [], trace as any).filter(p => p.status === 'closed')
    const lean: {entry: number; exit: number; dir: Direction}[] = []
    const input = {} as any, res = newResult(); Object.assign(input, exitInput(cfg))
    for (const dir of ['long', 'short'] as Direction[]) {
      let i = 0
      while (i < trace.length) {
        if (trace[i] !== dir) { i++; continue }
        const j = runTrade(cfg, dir, i, closes, times, input, res)
        if (j < 0) break
        lean.push({entry: i, exit: j, dir}); i = j + 1
      }
    }
    lean.sort((a, b) => a.exit - b.exit || a.entry - b.entry)
    if (lean.length !== replay.length) throw new Error(`Self-check: ${cfg.id} replay ${replay.length} trades, sweep ${lean.length}`)
    for (let k = 0; k < lean.length; k++) {
      const a = lean[k], b = replay[k]
      if (Math.abs(closes[a.exit] - Number(b.exit_price)) > 1e-9 || Math.abs(closes[a.entry] - b.entry_price) > 1e-9) throw new Error(`Self-check: ${cfg.id} trade ${k} differs`)
      compared++
    }
  }
  console.log(`self-check: ${compared} trades over ${pick.length} configurations identical to core/replay`)
}

const pf = (p: number, l: number, n: number) => n === 0 ? NaN : l > 0 ? p / l : p > 0 ? 99 : 1

async function main() {
  const dir = resolve(arg('--data', '/home/user/sim/mainnet-21d')!), requested = arg('--symbols', '12')!, workers = Number(arg('--workers', '4'))
  const available = readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, ''))
  const symbols = /^\d+$/.test(requested) ? [...PREFERRED.filter(s => available.includes(s)), ...available.filter(s => !PREFERRED.includes(s))].slice(0, Number(requested)) : requested.split(',')
  if (process.argv.includes('--self-check')) { selfCheck(); return }
  const out = resolve(arg('--out', '/home/user/sim/sweep/sweep.json')!); mkdirSync(dirname(out), {recursive: true})
  const types = list('--types', 'MA_Cross,RSI_Band,MACD_Signal,Bollinger_Bounce'), days = Number(arg('--days', '21'))
  const shards = Array.from({length: Math.min(workers, symbols.length)}, (_, i) => symbols.filter((_, k) => k % Math.min(workers, symbols.length) === i))
  const started = Date.now()
  const files = await Promise.all(shards.map((group, i) => new Promise<string>((ok, bad) => {
    const file = `${out}.shard${i}`
    const child = spawn(process.execPath, ['--import', 'tsx', process.argv[1], '--worker', ...process.argv.slice(2).filter((_, k, a) => a[k - 1] !== '--out' && a[k] !== '--out'), '--worker-symbols', group.join(','), '--shard-out', file], {stdio: ['ignore', 'inherit', 'inherit'], env: {...process.env, NODE_OPTIONS: '--max-old-space-size=4096'}})
    child.on('exit', code => code === 0 ? ok(file) : bad(new Error(`shard ${i} exited ${code}`)))
  })))
  const parts = files.map(f => JSON.parse(readFileSync(f, 'utf8')) as {cells: string[]; ids: string[]; stats: number[]})
  const configs = geometryConfigs(), cellsPerShard = parts.map(p => p.cells.length), cellCount = cellsPerShard.reduce((a, b) => a + b, 0)
  const rows = configs.map((cfg, c) => {
    let n = 0, w = 0, p = 0, l = 0, n1 = 0, p1 = 0, l1 = 0, n2 = 0, p2 = 0, l2 = 0, good = 0, cellsUsed = 0
    for (const part of parts) {
      const per = part.cells.length
      for (let k = 0; k < per; k++) {
        const at = (c * per + k) * STAT, s = part.stats
        n += s[at]; w += s[at + 1]; p += s[at + 2]; l += s[at + 3]; n1 += s[at + 4]; p1 += s[at + 5]; l1 += s[at + 6]; n2 += s[at + 7]; p2 += s[at + 8]; l2 += s[at + 9]
        if (s[at] >= 20) { cellsUsed++; if (pf(s[at + 2], s[at + 3], s[at]) > 1) good++ }
      }
    }
    return {id: cfg.id, range: cfg.range, tp: cfg.tpStep, sl: cfg.slStep, mode: cfg.exitMode, start: cfg.trailStartPct, base: cfg.trailDistancePct, ratio: cfg.trailRatio, n, winPct: n ? 100 * w / n : 0,
      pf: pf(p, l, n), avg: n ? (p - l) / n : 0, pf1: pf(p1, l1, n1), pf2: pf(p2, l2, n2), cellsGood: cellsUsed ? good / cellsUsed : 0}
  })
  writeFileSync(out, JSON.stringify({symbols, types, days, seconds: (Date.now() - started) / 1000, cellCount, rows}))
  console.log(`sweep: ${rows.length} configurations x ${cellCount} cells in ${((Date.now() - started) / 1000).toFixed(0)}s -> ${out}`)
}
if (process.argv.includes('--worker')) worker().catch(e => { console.error(e); process.exit(1) })
else main().catch(e => { console.error(e); process.exit(1) })
