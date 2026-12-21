/** Paper later-PF sweep for Pause lanes and stage coordinations. No exchange orders.
 * One symbol and one coordination per engine so a wide last/pause grid cannot cartesian-multiply. */
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { BingxMainnetClient } from '../core/bingx.ts'
import { TradingEngine, DEFAULT_ENGINE_SETTINGS } from '../core/engine.ts'
import { applyFlatSettings } from '../core/flat-settings.ts'
import { describeProfitFactor } from '../core/metrics.ts'
import { MEASURED_BASE_WINDOWS } from '../core/last-n-grid.ts'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback
}
const flag = name => process.argv.includes(name)
const bars = Number(arg('--bars', '14400'))
const root = resolve(arg('--dir', '/tmp/CTS-C/.data/reports/pause-sweep'))
const presetPath = arg('--preset', '/tmp/x01-80.json')
const job = arg('--job', 'pause')
const COORDS = ['normal', 'axis', 'block', 'dca', 'relate']
const LASTS = [1, 2, 3, 4, 5]
const PAUSES = [1, 2, 3, 4, 5]
const keyOf = row => `${row.long}/${row.short}/${row.last}/${row.shortPolarity}/${row.minimalPolarity}/${row.pause ?? 0}/${row.next ?? 0}`

function uniquePairs(windows) {
  const seen = new Set()
  const pairs = []
  for (const window of windows) {
    const key = `${window.long}/${window.short}/${window.shortPolarity}`
    if (seen.has(key)) continue
    seen.add(key)
    pairs.push({ long: window.long, short: window.short, shortPolarity: window.shortPolarity })
  }
  return pairs
}
function addWindow(rows, seen, row) {
  const key = keyOf(row)
  if (seen.has(key)) return
  seen.add(key)
  rows.push(row)
}
function basePauseWindows(pairLimit) {
  const rows = []
  const seen = new Set()
  for (const window of MEASURED_BASE_WINDOWS) addWindow(rows, seen, { ...window })
  const pairs = uniquePairs(MEASURED_BASE_WINDOWS).slice(0, pairLimit ?? Infinity)
  for (const pair of pairs) {
    for (const last of LASTS) for (const minimalPolarity of ["positive", "negative"]) {
      addWindow(rows, seen, { long: pair.long, short: pair.short, last, shortPolarity: pair.shortPolarity, minimalPolarity })
      for (const pause of PAUSES) addWindow(rows, seen, { long: pair.long, short: pair.short, last, shortPolarity: pair.shortPolarity, minimalPolarity, pause })
    }
  }
  return rows
}
const CHILD_SHORTS = [
  { short: 0, shortPolarity: 'positive' },
  { short: 4, shortPolarity: 'positive' },
  { short: 4, shortPolarity: 'negative' },
  { short: 8, shortPolarity: 'positive' },
  { short: 8, shortPolarity: 'negative' },
  { short: 12, shortPolarity: 'positive' },
]
function childSweepWindows() {
  const rows = []
  const seen = new Set()
  for (const short of [5, 10, 20]) addWindow(rows, seen, { long: 0, short, last: 1, shortPolarity: 'positive', minimalPolarity: 'negative' })
  for (const pair of CHILD_SHORTS) {
    for (const last of LASTS) for (const minimalPolarity of ["positive", "negative"]) {
      addWindow(rows, seen, { long: 0, short: pair.short, last, shortPolarity: pair.shortPolarity, minimalPolarity })
      for (const pause of PAUSES) addWindow(rows, seen, { long: 0, short: pair.short, last, shortPolarity: pair.shortPolarity, minimalPolarity, pause })
    }
  }
  return rows
}
const bridge = () => [{ long: 0, short: 4, last: 1, shortPolarity: 'positive', minimalPolarity: 'positive' }]
function selectedOf(stage, windows) {
  return stage === 'base' ? { selected: windows } : { long: ['none'], selected: windows }
}

function pfOf(profit, loss, n) {
  const row = describeProfitFactor(profit, loss, n)
  return row.pfState === 'finite' || row.pfState === 'no-losses' ? row.profitFactor : null
}
async function loadCandles(client, symbol, wanted) {
  const cache = resolve(root, 'candles', `${symbol}-${wanted}.json`)
  if (existsSync(cache)) return JSON.parse(readFileSync(cache, 'utf8'))
  const rows = new Map()
  let end = Date.now()
  for (let page = 0; page < 24 && rows.size < wanted + 80; page++) {
    const batch = await client.candles(symbol, '1m', 1440, end)
    if (!batch.length) break
    let oldest = Infinity
    for (const bar of batch) {
      oldest = Math.min(oldest, bar.time)
      rows.set(bar.time, bar)
    }
    if (oldest >= end) break
    end = oldest - 1
  }
  const ordered = [...rows.values()].sort((a, b) => a.time - b.time)
  let best = []
  let run = []
  for (const bar of ordered) {
    const timestamp = bar.time + 60_000
    const prev = run.at(-1)
    if (prev && timestamp !== prev.timestamp + 60_000) run = []
    if (prev && timestamp <= prev.timestamp) continue
    run.push({ timestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume })
    if (run.length > best.length) best = run
  }
  if (best.length < wanted) return null
  const candles = best.slice(-wanted)
  await mkdir(dirname(cache), { recursive: true })
  await writeFile(cache, JSON.stringify(candles))
  return candles
}

async function prepare() {
  const count = Number(arg('--symbols', '8'))
  const client = new BingxMainnetClient(null, { timeoutMs: 20000, minRequestIntervalMs: 60 })
  const tickers = await client.tickers24h()
  const ranked = tickers
    .filter(row => row.quoteVolume >= 5_000_000 && row.lowPrice > 0)
    .map(row => ({ symbol: row.symbol, range: (row.highPrice - row.lowPrice) / row.lowPrice }))
    .sort((a, b) => b.range - a.range)
  const pinned = (arg('--symbol-list', 'OPENEDEN-USDT,LISTA-USDT,RIVER-USDT,MMT-USDT,INIT-USDT') || '').split(',').filter(Boolean)
  const ordered = [...pinned, ...ranked.map(row => row.symbol).filter(symbol => !pinned.includes(symbol))]
  const symbols = []
  for (const symbol of ordered) {
    if (symbols.length >= count) break
    const candles = await loadCandles(client, symbol, bars)
    process.stderr.write(`${symbol} ${candles ? candles.length : 'short'}\n`)
    if (candles) symbols.push(symbol)
  }
  if (symbols.length < count) throw new Error(`only ${symbols.length} symbols have ${bars} contiguous minutes`)
  await mkdir(root, { recursive: true })
  await writeFile(resolve(root, 'symbols.json'), JSON.stringify({ bars, symbols, preparedAt: new Date().toISOString() }, null, 2))
  console.log(JSON.stringify({ symbols, bars }))
}

function windowsFor(stage, grid, hold, pairLimit) {
  const measured = MEASURED_BASE_WINDOWS.map(window => ({ ...window }))
  const focus = grid === 'pause' ? basePauseWindows(pairLimit) : grid === 'child' ? childSweepWindows() : measured
  const held = name => hold?.[name]?.length ? hold[name] : name === 'base' ? measured : bridge()
  const use = name => name === stage ? focus : held(name)
  return {
    base: selectedOf('base', use('base')),
    main: selectedOf('main', use('main')),
    real: selectedOf('real', use('real')),
    exec: selectedOf('exec', use('exec')),
  }
}

async function runOne() {
  const symbol = arg('--symbol')
  const coordination = arg('--coordination', 'normal')
  if (!symbol || !COORDS.includes(coordination)) throw new Error('Need --symbol and a coordination')
  const pairLimit = arg('--pair-limit') ? Number(arg('--pair-limit')) : undefined
  const hold = arg('--hold') ? JSON.parse(readFileSync(arg('--hold'), 'utf8')) : undefined
  const stage = arg('--stage', job === 'pause' || job === 'probe' ? 'base' : job)
  const grid = arg('--grid', job === 'pause' ? 'pause' : job === 'probe' ? 'measured' : 'child')
  const maxHeap = Number(arg('--max-heap-mb', '2100')) * 1e6
  const preset = JSON.parse(readFileSync(presetPath, 'utf8'))
  const windowGrid = windowsFor(stage, grid, hold, pairLimit)
  const stageCoords = { base: [coordination], main: [coordination], real: [coordination], exec: [coordination] }
  const flat = {
    ...preset.settings,
    strategyExecWindows: windowGrid,
    strategyStageCoordinations: stageCoords,
    stageGateMode: 'exec-branches',
    stageWindowScope: 'context',
    microStageWindowScope: 'inherit',
    liveEntryMode: 'independent',
    execEndWindow: 0,
    symbolCount: 1,
    historyCandles: bars,
  }
  const { settings } = applyFlatSettings(structuredClone(DEFAULT_ENGINE_SETTINGS), flat, { symbolCount: 1, historyCandles: bars })
  settings.symbols = [symbol]
  settings.connectionId = 'bingx-x01'
  settings.stageGateMode = 'exec-branches'
  settings.stageWindowScope = 'context'
  settings.catalog.strategyExecWindows = windowGrid
  settings.catalog.strategyStageCoordinations = stageCoords
  for (const name of ['axis', 'block', 'dca', 'relate']) settings.coordinations[name].enabled = name === coordination
  const client = new BingxMainnetClient(null, { timeoutMs: 20000, minRequestIntervalMs: 60 })
  const t0 = Date.now()
  const candles = await loadCandles(client, symbol, bars)
  if (!candles) throw new Error(`${symbol} is short of ${bars} bars`)
  const fetched = Date.now() - t0
  const engine = new TradingEngine(settings)
  engine.setMemoryGuard(maxHeap / 0.75)
  const p0 = Date.now()
  let complete = true
  const chunk = 1440
  for (let i = 0; i < candles.length; i += chunk) {
    engine.processCandles(symbol, candles.slice(i, i + chunk), { allowExecution: false, eventLimit: 0 })
    const heap = process.memoryUsage().heapUsed
    const guard = engine.laneGuardStatus()
    process.stderr.write(`${symbol} ${coordination} ${Math.min(candles.length, i + chunk)}/${candles.length} heapMB=${Math.round(heap / 1e6)} blocked=${guard?.blockedSpawns ?? 0}\n`)
    if (guard?.blockedSpawns || heap > maxHeap) { complete = false; break }
  }
  const snap = engine.snapshot({ laneLimit: 0, positionLimit: 0, includeLastNPolicies: true, lastNByCoordination: true, sharedReadOnly: true })
  const policies = (snap.lastNPolicies ?? []).filter(row => row.stage === stage).map(row => ({
    stage: row.stage, coordination: row.coordination ?? coordination, long: row.long, short: row.short, last: row.minimal,
    shortPolarity: row.shortPolarity, minimalPolarity: row.minimalPolarity, pause: row.pause ?? 0, next: row.next ?? 0,
    lanes: row.lanes, closed: row.closed, wins: row.wins, profit: row.profit, loss: row.loss, net: row.netPnl,
    qualifiedLanes: row.qualifiedLanes, validSets: row.validSets,
    laterClosed: row.postClosed, laterProfit: row.postProfit, laterLoss: row.postLoss, laterNet: row.postNetPnl,
  }))
  const report = {
    job, stage, grid, symbol, coordination, bars, complete, ordersSubmitted: 0,
    configured: windowGrid[stage].selected.length, fetchMs: fetched, processMs: Date.now() - p0,
    heapMB: Math.round(process.memoryUsage().heapUsed / 1e6),
    guard: engine.laneGuardStatus() ?? null,
    stages: snap.stages.map(row => ({ stage: row.stage, lanes: row.lanes, closed: row.closed, laterClosed: row.postStage?.closed ?? 0, laterPF: row.postStage?.profitFactor ?? null })),
    policies,
  }
  const out = resolve(root, job, `${symbol}-${coordination}.json`)
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, JSON.stringify(report))
  console.log(JSON.stringify({ out, complete, policies: policies.length, heapMB: report.heapMB, processMs: report.processMs, lanes: report.stages }))
  if (!complete) process.exitCode = 3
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

async function merge() {
  const dir = resolve(root, job)
  const files = (await readdir(dir)).filter(name => name.endsWith('.json'))
  const parts = []
  for (const name of files) parts.push(JSON.parse(await readFile(resolve(dir, name), 'utf8')))
  const usable = parts.filter(part => part.complete)
  const map = new Map()
  const bySymbol = []
  for (const part of usable) for (const row of part.policies) {
    addInto(map, row)
    bySymbol.push(decorate({ ...row, symbol: part.symbol }))
  }
  const policies = [...map.values()].map(decorate).sort((a, b) => (b.laterPF ?? -1) - (a.laterPF ?? -1) || b.laterClosed - a.laterClosed)
  const winners = policies.filter(row => row.laterPF !== null && row.laterPF >= 1.1 && row.laterClosed >= 30)
  const report = {
    job, generatedAt: new Date().toISOString(), bars: parts[0]?.bars ?? bars, ordersSubmitted: 0,
    files: parts.map(part => ({ symbol: part.symbol, coordination: part.coordination, complete: part.complete, processMs: part.processMs, heapMB: part.heapMB, configured: part.configured })),
    incomplete: parts.filter(part => !part.complete).map(part => `${part.symbol} ${part.coordination}`),
    policies, winners,
  }
  const jsonPath = resolve(root, `${job}.json`)
  await writeFile(jsonPath, JSON.stringify(report))
  const htmlPath = resolve(root, `${job}.html`)
  await writeFile(htmlPath, htmlReport(report, bySymbol))
  console.log(JSON.stringify({ htmlPath, jsonPath, policies: policies.length, winners: winners.length, incomplete: report.incomplete }))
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
  return [symbol ?? row.symbols, row.coordination, row.long, row.short, row.shortPolarity, row.last, row.minimalPolarity, row.next ? 'Next '+row.next : row.pause || '—', row.lanes, row.closed, num(row.ownPF), row.qualifiedLanes, row.validSets, row.laterClosed, num(row.laterPF), num(row.laterNet, 4)]
}
function htmlReport(report, bySymbol) {
  const head = ['Symbols', 'Coordination', 'Long', 'Short', 'Short sign', 'Last', 'Last sign', 'Pause / Next', 'Lanes', 'Closes', 'Own PF', 'Qualified lanes', 'Valid sets', 'Later closes', 'Later PF', 'Later net']
  const symbolHead = ['Symbol', ...head.slice(1)]
  const rowHtml = row => td(policyCells(row), ['', '', '', '', '', '', '', '', '', '', cls(row.ownPF), '', '', '', cls(row.laterPF)])
  const symbolHtml = row => td(policyCells(row, row.symbol), ['', '', '', '', '', '', '', '', '', '', cls(row.ownPF), '', '', '', cls(row.laterPF)])
  const focus = bySymbol.filter(row => row.laterClosed >= 10).sort((a, b) => a.symbol.localeCompare(b.symbol) || (b.laterPF ?? -1) - (a.laterPF ?? -1))
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Pause lanes ${esc(report.job)}</title>
<style>
  body{font:14px/1.45 ui-sans-serif,system-ui,sans-serif;margin:24px;color:#1a1d21;background:#f6f7f8}
  h1{font-size:22px;margin:0 0 8px} h2{font-size:16px;margin:28px 0 8px}
  p,li{max-width:980px} .meta{color:#4b5563}
  table{border-collapse:collapse;background:#fff;width:max-content;max-width:100%;font-size:12px}
  th,td{border:1px solid #e3e6ea;padding:4px 6px;white-space:nowrap;text-align:right}
  th{background:#eef1f4;text-align:left;position:sticky;top:0}
  td:nth-child(-n+8),th:nth-child(-n+8){text-align:left}
  .wrap{overflow:auto;max-height:70vh;border:1px solid #e3e6ea}
  .low{color:#9b1c1c;font-weight:600} .ok{color:#166534;font-weight:600}
</style></head><body>
<h1>Pause lanes, ${esc(report.job)}</h1>
<p class="meta">Paper replay, ${esc(report.files.length)} symbol-coordination files, ${report.bars} one-minute bars (${(report.bars / 1440).toFixed(1)} days). No exchange orders. Each file is one symbol and one coordination, so a Pause lane is not crossed with every other coordination. Later PF is the profit factor of closes after that set was promoted. A window is a winner at later PF ≥ 1.1 with at least 30 later closes. Pause 1–5 skips that many following eligible opens on the same lane after a new matching signed Last streak; the streak itself stays in the last-window PF, and the same streak does not rearm.</p>
<ul>
  <li>Incomplete runs (heap guard or abort; excluded from the totals): ${esc(report.incomplete.join(', ') || 'none')}.</li>
  <li>Winners under the bar: ${report.winners.length} of ${report.policies.length} window rows.</li>
  <li>Base rows with pause 0 are the measured long/short ranges and the last 1–5 positive controls. Pause 1–5 is additional.</li>
</ul>
<h2>Winners</h2>
<div class="wrap"><table>${th(head)}${report.winners.map(rowHtml).join('') || td(['none'])}</table></div>
<h2>Every window</h2>
<div class="wrap"><table>${th(head)}${report.policies.map(rowHtml).join('')}</table></div>
<h2>Symbol rows with at least 10 later closes</h2>
<div class="wrap"><table>${th(symbolHead)}${focus.map(symbolHtml).join('')}</table></div>
<h2>Runs</h2>
<div class="wrap"><table>${th(['Symbol', 'Coordination', 'Complete', 'Process ms', 'Heap MB', 'Configured'])}${report.files.map(row => td([row.symbol, row.coordination, row.complete ? 'yes' : 'no', row.processMs, row.heapMB, row.configured])).join('')}</table></div>
</body></html>`
}

if (flag('--prepare')) await prepare()
else if (flag('--merge')) await merge()
else await runOne()
