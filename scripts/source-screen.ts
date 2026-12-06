/**
 * Source screening on the tight step geometries: every entry onset of every indication source opens one independent trade per
 * geometry (the engine's own observedExitInto on observed closes), so a source is judged by what the ranges Micro / Minimal /
 * Short would do with it before any staged gating.
 *
 *   node --import tsx scripts/source-screen.ts --data <dir of <SYMBOL>.json candle files> --symbols 4 --days 21 --pick mc-,inverse-mc- \
 *        [--ids a,b,c] [--x-ids a,b --x-registry <CTS-X checkout>] [--max-entries 400] [--out file.json]
 *
 * --pick   prefixes of the vendored CTS-A-O registry ids to screen (self-contained ones: no peer symbols needed)
 * --ids    explicit ids of the vendored registry
 * --x-ids  explicit ids of the CTS-X registry (sweep-reclaim, specialties), evaluated with CTS-X's own code from --x-registry
 */
import {readFileSync, writeFileSync, readdirSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {generateStrategyCatalog} from '../core/catalog'
import {observedExitInto} from '../core/exits'
import {portedBars} from '../shared/cts-indications/index.ts'
import {INDICATIONS, indicationState} from '../shared/cts-indications/origin/indications/registry.ts'
import {SeriesCache} from '../shared/cts-indications/origin/indications/cache.ts'
import type {Candle, Direction, StrategyConfig} from '../core/types'

const arg = (name: string, fallback?: string) => { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback }
const list = (name: string, fallback = '') => arg(name, fallback)!.split(',').map(s => s.trim()).filter(Boolean)
const PREFERRED = ['BTC-USDT', 'ETH-USDT', 'SOL-USDT', 'XRP-USDT', 'DOGE-USDT', 'LINK-USDT', 'ADA-USDT', 'LTC-USDT', 'AVAX-USDT', 'DOT-USDT', 'UNI-USDT', 'NEAR-USDT']

// A compact geometry set: the ranges' working core, cap 2.5, plain bracket plus one Fixed and one Dynamic trailing variant each.
function geometries(): StrategyConfig[] {
  const ranges = ['Micro', 'Minimal', 'Short']
  return generateStrategyCatalog('screen', {
    strategyGeometry: 'steps', strategyIndicationTypes: ['MA_Cross'], strategyEnabledRanges: ranges,
    strategyRangeTpSteps: {Micro: [2, 3, 4, 6], Minimal: [5, 7, 10], Short: [8, 11, 14]},
    strategyRangeSlSteps: {Micro: [2, 4, 6], Minimal: [3, 6, 10], Short: [4, 8, 12]},
    strategyTrailBaseSteps: [4], strategyTrailStartSteps: [2], strategyTrailRatios: [0.5],
    strategyExitModes: ['fixed', 'bracket-trail-fixed', 'bracket-trail-dynamic'], strategyMaxSlTpRatio: 2.5,
  } as any)
}
function runTrade(dir: Direction, entryIndex: number, closes: Float64Array, times: Float64Array, input: any, res: any): number {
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

async function main() {
  const dir = resolve(arg('--data', 'candles')!), days = Number(arg('--days', '21')), cap = Number(arg('--max-entries', '400'))
  const available = readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, ''))
  const requested = arg('--symbols', '4')!
  const symbols = /^\d+$/.test(requested) ? PREFERRED.filter(s => available.includes(s)).slice(0, Number(requested)) : requested.split(',')
  const prefixes = list('--pick'), explicit = list('--ids'), xIds = list('--x-ids')
  const vendored = INDICATIONS.filter(s => prefixes.some(p => s.id.startsWith(p)) || explicit.includes(s.id)).map(s => s.id)
  let xState: ((id: string, bars: any) => Int8Array | null) | undefined
  if (xIds.length) {
    const root = arg('--x-registry'); if (!root) throw new Error('--x-ids needs --x-registry <CTS-X checkout>')
    const xr: any = await import(join(resolve(root), 'src/core/indications/registry.ts')), xc: any = await import(join(resolve(root), 'src/core/indications/cache.ts'))
    xState = (id, bars) => xr.indicationState(id, new xc.SeriesCache(bars))
  }
  const ids = [...new Set([...vendored, ...xIds])]
  const configs = geometries(), cost = configs[0].roundTripCostPct ?? 0.11
  console.error(`screening ${ids.length} sources x ${symbols.length} symbols x ${configs.length} geometries`)
  type Acc = {n: number; p: number; l: number; w: number}
  const stats = new Map<string, Acc>() // key: source|range|family
  const signals = new Map<string, number>()
  const acc = (key: string) => { let a = stats.get(key); if (!a) stats.set(key, a = {n: 0, p: 0, l: 0, w: 0}); return a }
  for (const symbol of symbols) {
    const all = JSON.parse(readFileSync(join(dir, `${symbol}.json`), 'utf8')) as Candle[]
    const candles = all.slice(-Math.round(days * 1440))
    const closes = Float64Array.from(candles, c => c.close), times = Float64Array.from(candles, c => c.timestamp)
    const bars = portedBars(symbol, 1, candles as any)
    const input = {} as any, res = {peak: 0, stop: 0, trailingActive: false, reason: undefined as string | undefined, anchor: 0}
    for (const id of ids) {
      let state: Int8Array | null
      try { state = xIds.includes(id) ? xState!(id, bars) : indicationState(id, new SeriesCache(bars)) } catch (e) { console.error(`${id}: ${(e as Error).message}`); continue }
      if (!state) continue
      let entries: number[] = []
      for (let i = 1; i < state.length - 1; i++) if (state[i] !== 0 && state[i] !== state[i - 1]) entries.push(i)
      signals.set(id, (signals.get(id) ?? 0) + entries.length)
      if (entries.length > cap) { const step = entries.length / cap; entries = Array.from({length: cap}, (_, k) => entries[Math.floor(k * step)]) }
      if (!entries.length) continue
      for (const cfg of configs) {
        Object.assign(input, exitInput(cfg))
        const fam = cfg.exitMode === 'bracket-trail-fixed' ? 'trail-fixed' : cfg.exitMode === 'bracket-trail-dynamic' ? 'trail-dyn' : 'fixed'
        const a = acc(`${id}|${cfg.range}|${fam}`)
        for (const e of entries) {
          const dirn: Direction = state[e] > 0 ? 'long' : 'short'
          const j = runTrade(dirn, e, closes, times, input, res)
          if (j < 0) continue
          const r = (dirn === 'long' ? 1 : -1) * (closes[j] - closes[e]) / closes[e] * 100 - cost
          a.n++; if (r > 0) { a.w++; a.p += r } else a.l -= r
        }
      }
      console.error(`${symbol} ${id}: ${entries.length} entries`)
    }
  }
  const rows = [...stats].map(([key, a]) => { const [id, range, fam] = key.split('|'); return {id, range, fam, n: a.n, pf: a.l > 0 ? a.p / a.l : a.p > 0 ? 99 : 0, win: a.n ? 100 * a.w / a.n : 0, avg: a.n ? (a.p - a.l) / a.n : 0, signals: signals.get(id) ?? 0} })
  const out = arg('--out')
  if (out) writeFileSync(resolve(out), JSON.stringify({symbols, days, rows}))
  // compact report: per range, the sources by pooled PF over the three exit families
  for (const range of ['Micro', 'Minimal', 'Short']) {
    const per = new Map<string, {n: number; p: number; l: number; sig: number}>()
    for (const [key, a] of stats) { const [id, r] = key.split('|'); if (r !== range) continue; const x = per.get(id) ?? {n: 0, p: 0, l: 0, sig: signals.get(id) ?? 0}; x.n += a.n; x.p += a.p; x.l += a.l; per.set(id, x) }
    const sorted = [...per].filter(([, x]) => x.n >= 200).sort((a, b) => (b[1].p / Math.max(1e-9, b[1].l)) - (a[1].p / Math.max(1e-9, a[1].l)))
    console.log(`\n${range}: top sources by pooled PF (all geometries and exits, >= 200 trades)`)
    for (const [id, x] of sorted.slice(0, 15)) console.log(`  ${id.padEnd(44)} PF ${(x.p / Math.max(1e-9, x.l)).toFixed(3)}  trades ${String(x.n).padStart(7)}  signals/${symbols.length} sym ${x.sig}`)
  }
}
main().catch(e => { console.error(e); process.exit(1) })
