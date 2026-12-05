/**
 * Causal check of pooled ("config-wide") last-N windows against the exact lane windows the engine uses, on the closes of one stage
 * dumped by `scripts/fast-sim.ts --dump-ndjson`:
 *
 *   node --import tsx scripts/fast-sim.ts --windows 1 --prehist-hours 72 --sim-hours 168 --dump-ndjson base.tsv --dump-stage base --dump-coord normal
 *   node --import tsx scripts/pooled-window-check.ts base.tsv
 *
 * Every trade is judged only with closes that settled strictly BEFORE it opened (the engine's own cutoff). Three views of the same
 * last-N closes: `lane` (symbol, geometry, side: the engine), `side` (geometry and side, all symbols) and `config` (geometry, all
 * symbols and both sides). For each view and N the trades whose window passes a gate are summarised by profit factor and mean return:
 * the mean return is the number that decides, a profit factor can rise by dropping small losses alone.
 */
import { readFileSync } from 'node:fs'

export interface Trade { geometry: string; symbol: string; direction: string; opened: number; closed: number; ret: number }
export interface Summary { n: number; share: number; profitFactor: number; meanReturnPct: number }
export type View = 'lane' | 'side' | 'config'
const KEYS: Record<View, (t: Trade) => string> = {
  lane: t => `${t.symbol}|${t.geometry}|${t.direction}`,
  side: t => `${t.geometry}|${t.direction}`,
  config: t => t.geometry,
}

export function parseDump(text: string): Trade[] {
  const trades: Trade[] = []
  for (const line of text.split('\n')) {
    if (!line) continue
    const [geometry, symbol, direction, , opened, closed, ret] = line.split('\t')
    trades.push({ geometry, symbol, direction, opened: Number(opened), closed: Number(closed), ret: Number(ret) })
  }
  return trades
}

export interface Window { profitFactor: number; mean: number }
/** For every trade: the profit factor and mean of the last `n` closes of its group that settled before it opened (undefined while fewer exist). */
export function windows(trades: readonly Trade[], view: View, n: number): (Window | undefined)[] {
  const groups = new Map<string, number[]>()
  trades.forEach((t, i) => { const key = KEYS[view](t); const list = groups.get(key); if (list) list.push(i); else groups.set(key, [i]) })
  const result: (Window | undefined)[] = Array.from({ length: trades.length }, () => undefined)
  for (const members of groups.values()) {
    const order = [...members].sort((a, b) => trades[a].closed - trades[b].closed || a - b)
    const closed = order.map(i => trades[i].closed)
    const gain = [0], loss = [0], sum = [0]
    for (const i of order) { const r = trades[i].ret; gain.push(gain.at(-1)! + Math.max(r, 0)); loss.push(loss.at(-1)! + Math.max(-r, 0)); sum.push(sum.at(-1)! + r) }
    for (const i of members) {
      // number of closes with closed < opened
      let lo = 0, hi = closed.length
      while (lo < hi) { const mid = (lo + hi) >> 1; if (closed[mid] < trades[i].opened) lo = mid + 1; else hi = mid }
      if (lo < n) continue
      const profit = gain[lo] - gain[lo - n], lost = loss[lo] - loss[lo - n]
      result[i] = { profitFactor: lost > 0 ? profit / lost : profit > 0 ? 99 : NaN, mean: (sum[lo] - sum[lo - n]) / n }
    }
  }
  return result
}

export function summarize(trades: readonly Trade[], pick: (index: number) => boolean): Summary {
  let n = 0, profit = 0, loss = 0, sum = 0
  trades.forEach((t, i) => { if (!pick(i)) return; n++; sum += t.ret; if (t.ret > 0) profit += t.ret; else loss -= t.ret })
  return { n, share: trades.length ? n / trades.length : 0, profitFactor: loss > 0 ? profit / loss : Infinity, meanReturnPct: n ? sum / n : NaN }
}

const row = (label: string, s: Summary) => `  ${label.padEnd(40)} n=${String(s.n).padStart(8)} (${(100 * s.share).toFixed(1).padStart(5)}%)  PF ${s.profitFactor.toFixed(3).padStart(6)}  mean ${s.meanReturnPct >= 0 ? '+' : ''}${s.meanReturnPct.toFixed(4)} %`

function main() {
  const file = process.argv[2]
  if (!file) throw new Error('usage: pooled-window-check.ts dump.tsv')
  const trades = parseDump(readFileSync(file, 'utf8'))
  console.log(`${trades.length} closes; ungated: ${row('all', summarize(trades, () => true)).trim()}`)
  for (const n of [4, 10, 20, 40]) {
    console.log(`\n=== last ${n} closes ===`)
    for (const view of ['lane', 'side', 'config'] as View[]) {
      const w = windows(trades, view, n)
      console.log(` view ${view}`)
      for (const theta of [0.8, 1.0, 1.2, 1.5]) console.log(row(`${view} PF(last ${n}) >= ${theta}`, summarize(trades, i => (w[i]?.profitFactor ?? -1) >= theta)))
      console.log(row(`${view} mean(last ${n}) > 0`, summarize(trades, i => (w[i]?.mean ?? -1) > 0)))
      console.log(row(`${view} mean(last ${n}) <= 0`, summarize(trades, i => w[i] !== undefined && w[i]!.mean <= 0)))
    }
  }
  for (const [view, n] of [['config', 20], ['lane', 4]] as [View, number][]) {
    const w = windows(trades, view, n), known = trades.map((_, i) => i).filter(i => w[i] !== undefined).sort((a, b) => w[a]!.mean - w[b]!.mean)
    console.log(`\n=== deciles of the ${view} mean of the last ${n} closes -> next trade ===`)
    for (let d = 0; d < 10; d++) {
      const part = new Set(known.slice(Math.floor(known.length * d / 10), Math.floor(known.length * (d + 1) / 10)))
      const mean = [...part].reduce((a, i) => a + w[i]!.mean, 0) / Math.max(1, part.size)
      console.log(row(`decile ${d} (window mean ${mean >= 0 ? '+' : ''}${mean.toFixed(3)} %)`, summarize(trades, i => part.has(i))))
    }
  }
}
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main()
