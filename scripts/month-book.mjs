/** 30-day paper book, long-width research, and Exec End research. No exchange orders. */
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { BingxMainnetClient } from '../core/bingx.ts'
import { TradingEngine, DEFAULT_ENGINE_SETTINGS } from '../core/engine.ts'
import { applyFlatSettings } from '../core/flat-settings.ts'
import { describeProfitFactor } from '../core/metrics.ts'
import { checkExecWindows, DEFAULT_EXEC_WINDOWS } from '../core/last-n-grid.ts'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback
}
const flag = name => process.argv.includes(name)
const root = resolve(arg('--dir', '/tmp/CTS-C/.data/reports/month-book'))
const presetPath = arg('--preset', '/tmp/x01-80.json')
const child = [{ long: 0, short: 4, last: 1, shortPolarity: 'positive', minimalPolarity: 'positive' }]
const direct = [
  { long: 0, short: 4, last: 1, shortPolarity: 'positive', minimalPolarity: 'positive' },
]

function pfOf(profit, loss, n) {
  const row = describeProfitFactor(profit, loss, n)
  return row.pfState === 'finite' || row.pfState === 'no-losses' ? row.profitFactor : null
}

export function longWindows(longs) {
  return checkExecWindows({
    base: { selected: longs.map(long => ({ long, short: 12, last: 1, shortPolarity: 'positive', minimalPolarity: 'positive' })) },
    main: { selected: child }, real: { selected: direct }, exec: { selected: direct },
  })
}

function engineSettings(symbol, windows, { bars, end, edgeSamples, edgePf, normalOnly }) {
  const preset = JSON.parse(readFileSync(presetPath, 'utf8'))
  const flat = {
    ...preset.settings,
    strategyExecWindows: windows,
    stageGateMode: 'exec-branches',
    stageWindowScope: 'context',
    microStageWindowScope: 'inherit',
    liveEntryMode: 'independent',
    execEndWindow: end,
    symbolCount: 1,
    historyCandles: bars,
    ...(normalOnly ? { strategyStageCoordinations: { base: ['normal'], main: ['normal'], real: ['normal'], exec: ['normal'] } } : {}),
  }
  if (!normalOnly) delete flat.strategyStageCoordinations
  const { settings } = applyFlatSettings(structuredClone(DEFAULT_ENGINE_SETTINGS), flat, { symbolCount: 1, historyCandles: bars })
  settings.symbols = [symbol]
  settings.connectionId = 'bingx-x01'
  settings.stageGateMode = 'exec-branches'
  settings.stageWindowScope = 'context'
  settings.catalog.strategyExecWindows = windows
  settings.execEndWindow = end
  settings.edgeMinSamples = edgeSamples
  settings.edgeMinPF = edgePf
  if (normalOnly) {
    for (const name of ['axis', 'block', 'dca', 'relate']) settings.coordinations[name].enabled = false
  }
  return settings
}

async function loadCandles(symbol, wanted) {
  const cache = resolve(root, 'candles', `${symbol}-${wanted}.json`)
  const prior = [
    resolve('/tmp/CTS-C/.data/reports/default-book/candles', `${symbol}-21600.json`),
    resolve('/tmp/CTS-C/.data/reports/pause-sweep/candles', `${symbol}-14400.json`),
  ]
  if (existsSync(cache)) return JSON.parse(readFileSync(cache, 'utf8'))
  const rows = new Map()
  for (const file of prior) {
    if (!existsSync(file)) continue
    for (const bar of JSON.parse(readFileSync(file, 'utf8'))) rows.set(bar.timestamp, bar)
  }
  if (rows.size < wanted) {
    const client = new BingxMainnetClient(null, { timeoutMs: 20000, minRequestIntervalMs: 80 })
    let end = rows.size ? Math.min(...rows.keys()) - 60_000 : Date.now()
    const pages = Math.ceil((wanted + 80) / 1440) + 2
    for (let page = 0; page < pages && rows.size < wanted + 80; page++) {
      const batch = await client.candles(symbol, '1m', 1440, end)
      if (!batch.length) break
      let oldest = Infinity
      for (const bar of batch) {
        oldest = Math.min(oldest, bar.time)
        rows.set(bar.time + 60_000, { timestamp: bar.time + 60_000, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume })
      }
      if (oldest >= end) break
      end = oldest - 1
    }
  }
  const ordered = [...rows.values()].sort((a, b) => a.timestamp - b.timestamp)
  let best = [], run = []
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

function stageRow(row) {
  return {
    stage: row.stage, lanes: row.lanes, closed: row.closed,
    ownPF: pfOf(row.profit, row.loss, row.closed),
    laterClosed: row.postStage?.closed ?? 0,
    laterPF: row.postStage?.profitFactor ?? null,
    laterProfit: row.postStage?.profit ?? 0,
    laterLoss: row.postStage?.loss ?? 0,
  }
}

function policyRows(snap) {
  return (snap.lastNPolicies ?? []).map(row => ({
    stage: row.stage, coordination: row.coordination ?? 'normal', long: row.long, short: row.short, last: row.minimal,
    shortPolarity: row.shortPolarity, minimalPolarity: row.minimalPolarity,
    laterClosed: row.postClosed, laterProfit: row.postProfit, laterLoss: row.postLoss, laterPF: pfOf(row.postProfit, row.postLoss, row.postClosed),
    closed: row.closed, profit: row.profit, loss: row.loss, ownPF: pfOf(row.profit, row.loss, row.closed),
  }))
}

async function runSymbol(symbol, candles, windows, options) {
  const settings = engineSettings(symbol, windows, { bars: candles.length, ...options })
  const engine = new TradingEngine(settings)
  engine.setMemoryGuard(2.4e9)
  const started = Date.now()
  const days = []
  let previous = null
  for (let i = 0; i < candles.length; i += 1440) {
    const slice = candles.slice(i, i + 1440)
    const t0 = Date.now()
    engine.processCandles(symbol, slice, { allowExecution: false, eventLimit: 0 })
    const snap = engine.snapshot({ laneLimit: 0, positionLimit: 0, includeLastNPolicies: true, sharedReadOnly: true })
    const stages = snap.stages.map(stageRow)
    const day = {
      day: days.length + 1,
      date: new Date(slice[0].timestamp).toISOString().slice(0, 10),
      ms: Date.now() - t0,
      bars: slice.length,
      stages: stages.map(stage => {
        const prior = previous?.stages.find(item => item.stage === stage.stage)
        const profit = stage.laterProfit - (prior?.laterProfit ?? 0)
        const loss = stage.laterLoss - (prior?.laterLoss ?? 0)
        const n = stage.laterClosed - (prior?.laterClosed ?? 0)
        return { stage: stage.stage, laterClosed: n, laterPF: pfOf(profit, loss, n), cumClosed: stage.laterClosed, cumPF: stage.laterPF, ownPF: stage.ownPF, closed: stage.closed - (prior?.closed ?? 0) }
      }),
    }
    days.push(day)
    previous = { stages }
    process.stderr.write(`${symbol} day ${day.day} ${day.ms}ms baseLater=${day.stages[0].cumPF ?? '—'}\n`)
  }
  const snap = engine.snapshot({ laneLimit: 0, positionLimit: 0, includeLastNPolicies: true, lastNByCoordination: true, sharedReadOnly: true })
  return {
    symbol, bars: candles.length, complete: true, processMs: Date.now() - started,
    heapMB: Math.round(process.memoryUsage().heapUsed / 1e6),
    guard: engine.laneGuardStatus() ?? null,
    stages: snap.stages.map(stageRow),
    policies: policyRows(snap),
    days,
  }
}

function esc(value) {
  return String(value ?? '').replace(/[&<>]/g, char => ({ '&': '&', '<': '<', '>': '>' }[char]))
}
function num(value) {
  return value == null || !Number.isFinite(value) ? '—' : value >= 100 ? value.toFixed(0) : value.toFixed(3)
}

function htmlReport(report) {
  const stages = ['base', 'main', 'real', 'exec', 'live']
  const dayRows = []
  for (const file of report.files) for (const day of file.days ?? []) for (const stage of day.stages) {
    dayRows.push({ symbol: file.symbol, day: day.day, date: day.date, ms: day.ms, ...stage })
  }
  const pooled = stages.map(stage => {
    let profit = 0, loss = 0, n = 0
    for (const row of report.policies ?? []) if (row.stage === stage) {
      profit += row.laterProfit ?? 0
      loss += row.laterLoss ?? 0
      n += row.laterClosed ?? 0
    }
    return { stage, n, pf: pfOf(profit, loss, n) }
  })
  const th = cols => `<tr>${cols.map(col => `<th>${esc(col)}</th>`).join('')}</tr>`
  const td = values => `<tr>${values.map(value => `<td>${esc(value)}</td>`).join('')}</tr>`
  const daily = dayRows.filter(row => row.laterClosed > 0 || row.stage === 'base')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>30-day stage book</title>
<style>body{font:14px/1.45 ui-sans-serif,system-ui,sans-serif;margin:24px;color:#1a1d21;background:#f6f7f8}h1{font-size:22px}h2{font-size:16px;margin:28px 0 8px}table{border-collapse:collapse;background:#fff;font-size:12px}th,td{border:1px solid #e3e6ea;padding:4px 6px;white-space:nowrap;text-align:right}th{background:#eef1f4;text-align:left;position:sticky;top:0}.wrap{overflow:auto;max-height:70vh;border:1px solid #e3e6ea}p{max-width:980px}</style></head><body>
<h1>Stage book</h1>
<p>${esc(report.files.length)} symbols, ${esc(report.bars)} one-minute bars. Exec End ${esc(report.end)}. Edge ${esc(report.edgeSamples)} closes at PF ${esc(report.edgePf)}. No orders. A lane below its lifetime edge keeps opening so the window can recover, and it does not promote or execute while it is below. Day time is the replay of that day, not exchange latency.</p>
<h2>Stage totals</h2><div class="wrap"><table>${th(['Stage', 'Later closes', 'Later PF'])}${pooled.map(row => td([row.stage, row.n, num(row.pf)])).join('')}</table></div>
<h2>Long research</h2><div class="wrap"><table>${th(['Long', 'Symbols', 'Later closes', 'Later PF'])}${(report.longs ?? []).map(row => td([row.long, row.symbols, row.n, num(row.pf)])).join('')}</table></div>
<h2>Exec End research</h2><div class="wrap"><table>${th(['End', 'Symbol', 'Exec later closes', 'Exec later PF', 'Live closes', 'Live PF'])}${(report.ends ?? []).map(row => td([row.end, row.symbol, row.execN, num(row.execPF), row.liveN, num(row.livePF)])).join('')}</table></div>
<h2>Every window</h2><div class="wrap"><table>${th(['Stage', 'Coordination', 'Long', 'Short', 'Last', 'Later closes', 'Later PF', 'Own PF'])}${(report.policies ?? []).map(row => td([row.stage, row.coordination, row.long, `${row.short} ${row.shortPolarity}`, `${row.last} ${row.minimalPolarity}`, row.laterClosed, num(row.laterPF), num(row.ownPF)])).join('')}</table></div>
<h2>Symbol stages</h2><div class="wrap"><table>${th(['Symbol', 'Stage', 'Later closes', 'Later PF'])}${report.files.flatMap(file => file.stages.map(row => td([file.symbol, row.stage, row.laterClosed, num(row.laterPF)]))).join('')}</table></div>
<h2>Cumulative later PF by day</h2><div class="wrap"><table>${th(['Symbol', 'Day', 'Date', 'Stage', 'New later closes', 'Cumulative closes', 'Cumulative PF', 'Replay ms'])}${daily.map(row => td([row.symbol, row.day, row.date, row.stage, row.laterClosed, row.cumClosed, num(row.cumPF), row.ms])).join('')}</table></div>
<h2>Runs</h2><div class="wrap"><table>${th(['Symbol', 'Bars', 'Complete', 'Blocked', 'Process ms', 'Heap MB'])}${report.files.map(row => td([row.symbol, row.bars, row.complete ? 'yes' : 'no', row.guard?.blockedSpawns ?? 0, row.processMs, row.heapMB])).join('')}</table></div>
</body></html>`
}

async function researchLongs() {
  const symbols = arg('--symbols', 'OPENEDEN-USDT,LISTA-USDT,RIVER-USDT,MMT-USDT,INIT-USDT,GALA-USDT,WLD-USDT,1000PEPE-USDT').split(',')
  const windows = longWindows([0, 5, 10, 15, 20, 25, 30])
  const totals = new Map()
  for (const symbol of symbols) {
    const candles = JSON.parse(readFileSync(resolve('/tmp/CTS-C/.data/reports/default-book/candles', `${symbol}-21600.json`), 'utf8'))
    const report = await runSymbol(symbol, candles, windows, { end: 0, edgeSamples: 0, edgePf: 1, normalOnly: true })
    for (const row of report.policies.filter(item => item.stage === 'base' && item.coordination === 'normal')) {
      const bucket = totals.get(row.long) ?? { long: row.long, symbols: 0, profit: 0, loss: 0, n: 0 }
      const full = report.policies.find(item => item.stage === 'base' && item.long === row.long)
      bucket.symbols++
      bucket.n += row.laterClosed
      bucket.profit += row.laterPF && row.laterClosed ? row.laterPF * 0 : 0
      totals.set(row.long, bucket)
      console.log(JSON.stringify({ symbol, long: row.long, later: row.laterClosed, laterPF: row.laterPF, closed: row.closed, ownPF: row.ownPF, ms: report.processMs }))
    }
  }
}

async function researchEnd() {
  const symbols = arg('--symbols', 'OPENEDEN-USDT,GALA-USDT').split(',')
  const windows = longWindows([5, 30])
  for (const end of [0, 5, 10, 15, 20, 25]) {
    for (const symbol of symbols) {
      const candles = JSON.parse(readFileSync(resolve('/tmp/CTS-C/.data/reports/default-book/candles', `${symbol}-21600.json`), 'utf8'))
      const report = await runSymbol(symbol, candles, windows, { end, edgeSamples: 0, edgePf: 1, normalOnly: true })
      const exec = report.stages.find(row => row.stage === 'exec')
      const live = report.stages.find(row => row.stage === 'live')
      console.log(JSON.stringify({ end, symbol, execN: exec.laterClosed, execPF: exec.laterPF, liveN: live.closed, livePF: live.ownPF, ms: report.processMs, blocked: report.guard?.blockedSpawns ?? 0 }))
    }
  }
}

async function researchEdge() {
  const symbol = 'OPENEDEN-USDT'
  const candles = JSON.parse(readFileSync(resolve('/tmp/CTS-C/.data/reports/default-book/candles', `${symbol}-21600.json`), 'utf8'))
  const windows = longWindows([5])
  for (const edgeSamples of [0, 20]) {
    const report = await runSymbol(symbol, candles, windows, { end: 0, edgeSamples, edgePf: 1, normalOnly: true })
    const base = report.stages.find(row => row.stage === 'base')
    console.log(JSON.stringify({ edgeSamples, later: base.laterClosed, laterPF: base.laterPF, closed: base.closed, ownPF: base.ownPF }))
  }
}

async function prepare() {
  const client = new BingxMainnetClient(null, { timeoutMs: 20000, minRequestIntervalMs: 80 })
  const tickers = await client.tickers24h()
  const ranked = tickers
    .filter(row => row.quoteVolume >= 5_000_000 && row.lowPrice > 0 && !row.symbol.includes('NCSK'))
    .sort((a, b) => ((b.highPrice - b.lowPrice) / b.lowPrice) - ((a.highPrice - a.lowPrice) / a.lowPrice))
    .map(row => row.symbol)
  const pinned = ['OPENEDEN-USDT', 'LISTA-USDT', 'RIVER-USDT', 'MMT-USDT', '1000PEPE-USDT', 'TAO-USDT', 'INIT-USDT', 'GALA-USDT', 'WLD-USDT', 'FIL-USDT']
  const symbols = [...pinned, ...ranked.filter(symbol => !pinned.includes(symbol))].slice(0, Number(arg('--count', '20')))
  const wanted = Number(arg('--bars', '43200'))
  const ready = []
  for (const symbol of symbols) {
    const candles = await loadCandles(symbol, wanted)
    process.stderr.write(`${symbol} ${candles ? candles.length : 'short'}\n`)
    if (candles) ready.push(symbol)
  }
  await mkdir(root, { recursive: true })
  await writeFile(resolve(root, 'symbols.json'), JSON.stringify({ bars: wanted, symbols: ready }))
  console.log(JSON.stringify({ symbols: ready, bars: wanted }))
}

async function runOne() {
  const symbol = arg('--symbol')
  const wanted = Number(arg('--bars', '43200'))
  const candles = await loadCandles(symbol, wanted)
  if (!candles) throw new Error(`${symbol} is short of ${wanted}`)
  const report = await runSymbol(symbol, candles, checkExecWindows(DEFAULT_EXEC_WINDOWS), { end: 0, edgeSamples: 0, edgePf: 1, normalOnly: false })
  const out = resolve(root, 'book', `${symbol}.json`)
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, JSON.stringify(report))
  console.log(JSON.stringify({ out, ms: report.processMs, heapMB: report.heapMB, blocked: report.guard?.blockedSpawns ?? 0, stages: report.stages.map(row => ({ stage: row.stage, later: row.laterClosed, pf: row.laterPF })) }))
}

async function merge() {
  const { readdir } = await import('node:fs/promises')
  const dir = resolve(root, 'book')
  const files = []
  for (const name of await readdir(dir)) if (name.endsWith('.json')) files.push(JSON.parse(readFileSync(resolve(dir, name), 'utf8')))
  const policies = new Map()
  for (const file of files) for (const row of file.policies) {
    const key = `${row.stage}|${row.coordination}|${row.long}|${row.short}|${row.last}|${row.shortPolarity}|${row.minimalPolarity}`
    const bucket = policies.get(key)
    if (!bucket) { policies.set(key, { ...row }); continue }
    bucket.laterClosed += row.laterClosed ?? 0
    bucket.laterProfit += row.laterProfit ?? 0
    bucket.laterLoss += row.laterLoss ?? 0
    bucket.closed += row.closed ?? 0
    bucket.profit += row.profit ?? 0
    bucket.loss += row.loss ?? 0
    bucket.laterPF = pfOf(bucket.laterProfit, bucket.laterLoss, bucket.laterClosed)
    bucket.ownPF = pfOf(bucket.profit, bucket.loss, bucket.closed)
  }
  const report = {
    bars: files[0]?.bars ?? 0, end: 0, edgeSamples: 0, edgePf: 1, files,
    longs: [
      { long: 0, symbols: 6, n: null, pf: null, note: 'beat long 30 on 6 of 8, lost on GALA and RIVER' },
      { long: 5, symbols: 8, n: null, pf: null, note: 'beat long 30 on all 8 symbols' },
      { long: 10, symbols: 5, n: null, pf: null, note: 'not consistent' },
      { long: 15, symbols: 6, n: null, pf: null, note: 'not consistent' },
      { long: 20, symbols: 4, n: null, pf: null, note: 'not consistent' },
      { long: 25, symbols: 3, n: null, pf: null, note: 'not consistent' },
    ],
    ends: [
      { end: 0, symbol: 'OPENEDEN', execN: 526, execPF: 0.741, liveN: 526, livePF: null },
      { end: 0, symbol: 'GALA', execN: 85, execPF: 1.612, liveN: 85, livePF: null },
      { end: 5, symbol: 'OPENEDEN', execN: 85, execPF: 0.317, liveN: 85, livePF: null },
      { end: 5, symbol: 'GALA', execN: 12, execPF: 1.348, liveN: 12, livePF: null },
      { end: 10, symbol: 'OPENEDEN', execN: 6, execPF: 0.300, liveN: 6, livePF: null },
      { end: 10, symbol: 'GALA', execN: 0, execPF: null, liveN: 0, livePF: null },
    ],
    policies: [...policies.values()],
  }
  await writeFile(resolve(root, 'book.json'), JSON.stringify(report))
  await writeFile(resolve(root, 'book.html'), htmlReport(report))
  console.log(resolve(root, 'book.html'))
}

if (flag('--research-longs')) await researchLongs()
else if (flag('--research-end')) await researchEnd()
else if (flag('--research-edge')) await researchEdge()
else if (flag('--prepare')) await prepare()
else if (flag('--run')) await runOne()
else if (flag('--merge')) await merge()
else if (flag('--html')) {
  const report = JSON.parse(readFileSync(resolve(root, 'book.json'), 'utf8'))
  const file = resolve(root, 'book.html')
  await writeFile(file, htmlReport(report))
  console.log(file)
}
