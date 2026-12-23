/** Paper replay of the Relate book. No exchange orders.
 * One symbol per process. Relate is the only coordination. Exec still passes
 * End, then Live is funded with no second Last-N. Lanes keep processing after
 * a memory-guard spawn block; only a hard heap cap stops the file so the
 * process can still write its report.
 */
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { BingxMainnetClient } from '../core/bingx.ts'
import { TradingEngine, DEFAULT_ENGINE_SETTINGS } from '../core/engine.ts'
import { applyFlatSettings } from '../core/flat-settings.ts'
import { describeProfitFactor } from '../core/metrics.ts'
import { DEFAULT_EXEC_WINDOWS, execPathCount } from '../core/last-n-grid.ts'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback
}
const flag = name => process.argv.includes(name)
const bars = Number(arg('--bars', '21600'))
const root = resolve(arg('--dir', '/tmp/CTS-C/.data/reports/default-book'))
const presetPath = arg('--preset', '/tmp/x01-80.json')
const job = 'book'

function pfOf(profit, loss, n) {
  const row = describeProfitFactor(profit, loss, n)
  return row.pfState === 'finite' || row.pfState === 'no-losses' ? row.profitFactor : null
}

async function loadCandles(client, symbol, wanted) {
  const cache = resolve(root, 'candles', `${symbol}-${wanted}.json`)
  const prior = resolve('/tmp/CTS-C/.data/reports/pause-sweep/candles', `${symbol}-14400.json`)
  if (existsSync(cache)) return JSON.parse(readFileSync(cache, 'utf8'))
  const rows = new Map()
  if (existsSync(prior) && wanted >= 14400) {
    for (const bar of JSON.parse(readFileSync(prior, 'utf8'))) rows.set(bar.timestamp, bar)
  }
  let end = rows.size ? Math.min(...rows.keys()) - 60_000 : Date.now()
  const pages = Math.ceil((wanted + 80) / 1440) + 2
  for (let page = 0; page < pages && rows.size < wanted + 80; page++) {
    const batch = await client.candles(symbol, '1m', 1440, end)
    if (!batch.length) break
    let oldest = Infinity
    for (const bar of batch) {
      oldest = Math.min(oldest, bar.time)
      const timestamp = bar.time + 60_000
      rows.set(timestamp, { timestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume })
    }
    if (oldest >= end) break
    end = oldest - 1
  }
  const ordered = [...rows.values()].sort((a, b) => a.timestamp - b.timestamp)
  let best = []
  let run = []
  for (const bar of ordered) {
    const prev = run.at(-1)
    if (prev && bar.timestamp !== prev.timestamp + 60_000) run = []
    if (prev && bar.timestamp <= prev.timestamp) continue
    run.push(bar)
    if (run.length > best.length) best = run
  }
  if (best.length < wanted) return null
  const candles = best.slice(-wanted)
  await mkdir(dirname(cache), { recursive: true })
  await writeFile(cache, JSON.stringify(candles))
  return candles
}

async function prepare() {
  const count = Number(arg('--symbols', '12'))
  const client = new BingxMainnetClient(null, { timeoutMs: 20000, minRequestIntervalMs: 80 })
  const tickers = await client.tickers24h()
  const ranked = tickers
    .filter(row => row.quoteVolume >= 5_000_000 && row.lowPrice > 0)
    .map(row => ({ symbol: row.symbol, range: (row.highPrice - row.lowPrice) / row.lowPrice }))
    .sort((a, b) => b.range - a.range)
  const pinned = (arg('--symbol-list', 'OPENEDEN-USDT,LISTA-USDT,RIVER-USDT,MMT-USDT,INIT-USDT,GALA-USDT,WLD-USDT,1000PEPE-USDT') || '').split(',').filter(Boolean)
  const ordered = [...pinned, ...ranked.map(row => row.symbol).filter(symbol => !pinned.includes(symbol))]
  const symbols = []
  for (const symbol of ordered) {
    if (symbols.length >= count) break
    const candles = await loadCandles(client, symbol, bars)
    process.stderr.write(`${symbol} ${candles ? candles.length : 'short'}\n`)
    if (candles) symbols.push(symbol)
  }
  if (!symbols.length) throw new Error(`no symbol has ${bars} contiguous minutes`)
  await mkdir(root, { recursive: true })
  await writeFile(resolve(root, 'symbols.json'), JSON.stringify({ bars, symbols, preparedAt: new Date().toISOString() }, null, 2))
  console.log(JSON.stringify({ symbols, bars }))
}

function engineSettings(symbol) {
  const preset = JSON.parse(readFileSync(presetPath, 'utf8'))
  const flat = {
    ...preset.settings,
    stageGateMode: 'exec-branches',
    stageWindowScope: preset.settings.stageWindowScope ?? 'context',
    microStageWindowScope: preset.settings.microStageWindowScope ?? 'inherit',
    liveEntryMode: preset.settings.liveEntryMode ?? 'independent',
    symbolCount: 1,
    historyCandles: bars,
  }
  const { settings } = applyFlatSettings(structuredClone(DEFAULT_ENGINE_SETTINGS), flat, { symbolCount: 1, historyCandles: bars })
  settings.symbols = [symbol]
  settings.connectionId = 'bingx-x01'
  settings.stageGateMode = 'exec-branches'
  return settings
}

async function runOne() {
  const symbol = arg('--symbol')
  if (!symbol) throw new Error('Need --symbol')
  const limit = arg('--max-bars') ? Number(arg('--max-bars')) : bars
  const maxHeap = Number(arg('--max-heap-mb', '2400')) * 1e6
  const client = new BingxMainnetClient(null, { timeoutMs: 20000, minRequestIntervalMs: 80 })
  const t0 = Date.now()
  const all = await loadCandles(client, symbol, bars)
  if (!all) throw new Error(`${symbol} is short of ${bars} bars`)
  const candles = all.slice(-limit)
  const settings = engineSettings(symbol)
  const engine = new TradingEngine(settings)
  engine.setMemoryGuard(maxHeap / 0.75)
  const catalog = engine.snapshot({ laneLimit: 0, positionLimit: 0 }).catalogCount
  const p0 = Date.now()
  let stopped = null
  const chunk = 1440
  for (let i = 0; i < candles.length; i += chunk) {
    engine.processCandles(symbol, candles.slice(i, i + chunk), { allowExecution: false, eventLimit: 0 })
    const heap = process.memoryUsage().heapUsed
    const guard = engine.laneGuardStatus()
    process.stderr.write(`${symbol} ${Math.min(candles.length, i + chunk)}/${candles.length} heapMB=${Math.round(heap / 1e6)} blocked=${guard?.blockedSpawns ?? 0} catalog=${catalog}\n`)
    if (heap > maxHeap) { stopped = 'heap'; break }
  }
  const snap = engine.snapshot({ laneLimit: 0, positionLimit: 0, includeLastNPolicies: true, lastNByCoordination: true, sharedReadOnly: true })
  const policies = (snap.lastNPolicies ?? []).map(row => ({
    stage: row.stage, coordination: row.coordination ?? 'normal', long: row.long, short: row.short, last: row.minimal,
    shortPolarity: row.shortPolarity, minimalPolarity: row.minimalPolarity, pause: row.pause ?? 0, next: row.next ?? 0,
    lanes: row.lanes, closed: row.closed, wins: row.wins, profit: row.profit, loss: row.loss, net: row.netPnl,
    qualifiedLanes: row.qualifiedLanes, validSets: row.validSets,
    laterClosed: row.postClosed, laterProfit: row.postProfit, laterLoss: row.postLoss, laterNet: row.postNetPnl,
  }))
  const report = {
    job, symbol, bars: candles.length, wanted: bars, complete: stopped === null, stopped,
    ordersSubmitted: 0, paths: execPathCount(settings.catalog.strategyExecWindows), catalog,
    fetchMs: Date.now() - t0, processMs: Date.now() - p0,
    heapMB: Math.round(process.memoryUsage().heapUsed / 1e6),
    guard: engine.laneGuardStatus() ?? null,
    stages: snap.stages.map(row => ({
      stage: row.stage, lanes: row.lanes, closed: row.closed, profitFactor: row.profitFactor ?? null,
      laterClosed: row.postStage?.closed ?? 0, laterPF: row.postStage?.profitFactor ?? null,
      laterNet: row.postStage?.netPnl ?? null,
    })),
    policies,
  }
  const out = resolve(root, job, `${symbol}.json`)
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, JSON.stringify(report))
  console.log(JSON.stringify({ out, complete: report.complete, stopped, policies: policies.length, heapMB: report.heapMB, processMs: report.processMs, catalog, stages: report.stages }))
}

function addInto(map, row) {
  const key = `${row.stage}|${row.coordination}|${row.long}|${row.short}|${row.last}|${row.shortPolarity}|${row.minimalPolarity}|${row.pause}|${row.next ?? 0}`
  let total = map.get(key)
  if (!total) {
    total = { ...row, symbols: 0, lanes: 0, closed: 0, wins: 0, profit: 0, loss: 0, net: 0, qualifiedLanes: 0, validSets: 0, laterClosed: 0, laterProfit: 0, laterLoss: 0, laterNet: 0 }
    map.set(key, total)
  }
  total.symbols += 1
  for (const field of ['lanes', 'closed', 'wins', 'profit', 'loss', 'net', 'qualifiedLanes', 'validSets', 'laterClosed', 'laterProfit', 'laterLoss', 'laterNet']) total[field] += row[field] || 0
}
function decorate(row) {
  return { ...row, ownPF: pfOf(row.profit, row.loss, row.closed), laterPF: pfOf(row.laterProfit, row.laterLoss, row.laterClosed) }
}
function addStage(map, symbol, row) {
  let total = map.get(row.stage)
  if (!total) total = { stage: row.stage, symbols: 0, lanes: 0, closed: 0, laterClosed: 0, laterProfit: 0, laterLoss: 0 }
  if (!map.has(row.stage)) map.set(row.stage, total)
  total.symbols += 1
  total.lanes += row.lanes || 0
  total.closed += row.closed || 0
  total.laterClosed += row.laterClosed || 0
}

async function merge() {
  const dir = resolve(root, job)
  const files = (await readdir(dir)).filter(name => name.endsWith('.json'))
  const parts = []
  for (const name of files) parts.push(JSON.parse(await readFile(resolve(dir, name), 'utf8')))
  const usable = parts.filter(part => part.policies?.length)
  const map = new Map()
  const stageMap = new Map()
  const bySymbol = []
  for (const part of usable) {
    for (const row of part.policies) {
      addInto(map, row)
      bySymbol.push(decorate({ ...row, symbol: part.symbol }))
    }
    for (const row of part.stages ?? []) addStage(stageMap, part.symbol, row)
  }
  const stageRank = { base: 0, main: 1, real: 2, exec: 3, live: 4 }
  const policies = [...map.values()].map(decorate).sort((a, b) => (stageRank[a.stage] ?? 9) - (stageRank[b.stage] ?? 9) || (b.laterPF ?? -1) - (a.laterPF ?? -1) || b.laterClosed - a.laterClosed)
  const winners = policies.filter(row => row.laterPF !== null && row.laterPF >= 1.1 && row.laterClosed >= 30)
  const stageOrder = ['base', 'main', 'real', 'exec', 'live']
  const stages = stageOrder.map(stage => {
    const rows = policies.filter(row => row.stage === stage)
    const totals = rows.reduce((sum, row) => {
      sum.lanes += row.lanes
      sum.closed += row.closed
      sum.profit += row.profit
      sum.loss += row.loss
      sum.laterClosed += row.laterClosed
      sum.laterProfit += row.laterProfit
      sum.laterLoss += row.laterLoss
      sum.laterNet += row.laterNet
      sum.validSets += row.validSets
      return sum
    }, { lanes: 0, closed: 0, profit: 0, loss: 0, laterClosed: 0, laterProfit: 0, laterLoss: 0, laterNet: 0, validSets: 0 })
    return { stage, symbols: usable.length, ...totals, ownPF: pfOf(totals.profit, totals.loss, totals.closed), laterPF: pfOf(totals.laterProfit, totals.laterLoss, totals.laterClosed) }
  }).filter(row => row.lanes || row.closed || row.stage !== 'live')
  const windows = JSON.parse(readFileSync(presetPath, 'utf8')).settings.strategyExecWindows ?? DEFAULT_EXEC_WINDOWS
  const report = {
    job, generatedAt: new Date().toISOString(),
    bars: parts[0]?.bars ?? bars, ordersSubmitted: 0, paths: execPathCount(windows),
    windows,
    files: parts.map(part => ({ symbol: part.symbol, complete: part.complete, stopped: part.stopped, processMs: part.processMs, heapMB: part.heapMB, catalog: part.catalog, bars: part.bars, stages: part.stages })),
    incomplete: parts.filter(part => !part.complete).map(part => `${part.symbol} ${part.stopped ?? 'incomplete'}`),
    stages, policies, winners,
  }
  await mkdir(root, { recursive: true })
  const jsonPath = resolve(root, 'book.json')
  await writeFile(jsonPath, JSON.stringify(report))
  const htmlPath = resolve(root, 'book.html')
  await writeFile(htmlPath, htmlReport(report, bySymbol))
  console.log(JSON.stringify({ htmlPath, jsonPath, policies: policies.length, winners: winners.length, incomplete: report.incomplete, stages }))
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&', '<': '<', '>': '>', '"': '"' }[ch]))
}
function num(value, digits = 3) {
  return value === null || value === undefined || !Number.isFinite(value) ? '—' : Number(value).toFixed(digits)
}
function cls(pf) { return pf === null || pf === undefined ? '' : pf >= 1.1 ? 'ok' : pf < 1 ? 'low' : '' }
const th = cols => `<tr>${cols.map(col => `<th>${esc(col)}</th>`).join('')}</tr>`
const td = (values, classes = []) => `<tr>${values.map((value, i) => `<td class="${classes[i] ?? ''}">${esc(value)}</td>`).join('')}</tr>`
function policyCells(row, symbol) {
  return [symbol ?? row.symbols, row.stage, row.coordination, row.long, row.short, row.shortPolarity, row.last, row.minimalPolarity, row.next ? 'Next '+row.next : row.pause || '—', row.lanes, row.closed, num(row.ownPF), row.qualifiedLanes, row.validSets, row.laterClosed, num(row.laterPF), num(row.laterNet, 4)]
}
function htmlReport(report, bySymbol) {
  const head = ['Symbols', 'Stage', 'Coordination', 'Long', 'Short', 'Short sign', 'Last', 'Last sign', 'Pause / Next', 'Lanes', 'Closes', 'Own PF', 'Qualified lanes', 'Valid sets', 'Later closes', 'Later PF', 'Later net']
  const symbolHead = ['Symbol', ...head.slice(1)]
  const rowHtml = row => td(policyCells(row), ['', '', '', '', '', '', '', '', '', '', '', cls(row.ownPF), '', '', '', cls(row.laterPF)])
  const symbolHtml = row => td(policyCells(row, row.symbol), ['', '', '', '', '', '', '', '', '', '', '', cls(row.ownPF), '', '', '', cls(row.laterPF)])
  const focus = bySymbol.filter(row => row.laterClosed >= 10).sort((a, b) => a.symbol.localeCompare(b.symbol) || a.stage.localeCompare(b.stage) || (b.laterPF ?? -1) - (a.laterPF ?? -1))
  const days = (report.bars / 1440).toFixed(1)
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Default last-N book</title>
<style>
  body{font:14px/1.45 ui-sans-serif,system-ui,sans-serif;margin:24px;color:#1a1d21;background:#f6f7f8}
  h1{font-size:22px;margin:0 0 8px} h2{font-size:16px;margin:28px 0 8px}
  p,li{max-width:980px} .meta{color:#4b5563}
  table{border-collapse:collapse;background:#fff;width:max-content;max-width:100%;font-size:12px}
  th,td{border:1px solid #e3e6ea;padding:4px 6px;white-space:nowrap;text-align:right}
  th{background:#eef1f4;text-align:left;position:sticky;top:0}
  td:nth-child(-n+9),th:nth-child(-n+9){text-align:left}
  .wrap{overflow:auto;max-height:70vh;border:1px solid #e3e6ea}
  .low{color:#9b1c1c;font-weight:600} .ok{color:#166534;font-weight:600}
</style></head><body>
<h1>Default last-N book</h1>
<p class="meta">Paper replay of the preset. Relate is the only coordination: each set starts at minimum volume, multiplies by 2.5 after each of its own losses (at most five steps), and returns to minimum after a win. Stops stay at or under half the take-profit. ${esc(report.files.length)} symbols, ${report.bars} one-minute bars (${days} days). No exchange orders. A lane is not frozen after it qualifies. Last 0 is not a base window. Pause is unchanged: 1–5 eligible opens after a new positive last streak, and the same streak does not rearm.</p>
<ul>
  <li>Incomplete runs (hard heap cap; their rows are still listed because existing lanes kept processing): ${esc(report.incomplete.join(', ') || 'none')}.</li>
  <li>Window rows at later PF ≥ 1.1 with at least 30 later closes: ${report.winners.length} of ${report.policies.length}.</li>
</ul>
<h2>Stage totals</h2>
<div class="wrap"><table>${th(['Stage', 'Symbols', 'Lanes', 'Closes', 'Own PF', 'Valid sets', 'Later closes', 'Later PF', 'Later net'])}${report.stages.map(row => td([row.stage, row.symbols, row.lanes, row.closed, num(row.ownPF), row.validSets, row.laterClosed, num(row.laterPF), num(row.laterNet, 4)], ['', '', '', '', cls(row.ownPF), '', '', cls(row.laterPF)])).join('')}</table></div>
<h2>Windows at the bar</h2>
<div class="wrap"><table>${th(head)}${report.winners.map(rowHtml).join('') || td(['none'])}</table></div>
<h2>Every window</h2>
<div class="wrap"><table>${th(head)}${report.policies.map(rowHtml).join('')}</table></div>
<h2>Symbol rows with at least 10 later closes</h2>
<div class="wrap"><table>${th(symbolHead)}${focus.map(symbolHtml).join('')}</table></div>
<h2>Symbol stages</h2>
<div class="wrap"><table>${th(['Symbol', 'Stage', 'Lanes', 'Closes', 'Own PF', 'Later closes', 'Later PF'])}${report.files.flatMap(file => (file.stages ?? []).map(row => td([file.symbol, row.stage, row.lanes, row.closed, num(row.profitFactor), row.laterClosed, num(row.laterPF)], ['', '', '', '', cls(row.profitFactor), '', cls(row.laterPF)]))).join('')}</table></div>
<h2>Runs</h2>
<div class="wrap"><table>${th(['Symbol', 'Bars', 'Complete', 'Stopped', 'Process ms', 'Heap MB', 'Catalog'])}${report.files.map(row => td([row.symbol, row.bars, row.complete ? 'yes' : 'no', row.stopped ?? '—', row.processMs, row.heapMB, row.catalog])).join('')}</table></div>
</body></html>`
}

if (flag('--prepare')) await prepare()
else if (flag('--merge')) await merge()
else await runOne()
