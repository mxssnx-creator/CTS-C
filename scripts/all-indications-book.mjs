/** Paper sim of every indication and coordination. No exchange orders.
 * One shared Micro geometry (TP step 3, SL step 4, fixed) so a weak indication
 * is not confused with a different stop. 20 symbols, the latest 20 days of the
 * cached 30-day tapes. Nothing is disabled here.
 */
import { spawn } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { TradingEngine, DEFAULT_ENGINE_SETTINGS } from '../core/engine.ts'
import { applyFlatSettings } from '../core/flat-settings.ts'
import { generateEngineCatalog } from '../core/catalog.ts'
import { describeProfitFactor } from '../core/metrics.ts'
import { DEFAULT_EXEC_WINDOWS } from '../core/last-n-grid.ts'
import { EXEC_PROFILES } from '../core/exec-profile.ts'
import { INDICATIONS } from '../core/indications.ts'
import { PORTED_CATALOG } from '../shared/cts-indications/catalog.ts'
import { RESEARCH_TACTIC_SOURCES } from '../shared/cts-indications/research-sources.ts'
import { INVERSE_CONTINUATION_SOURCES } from '../shared/cts-indications/inverse-sources.ts'
import { REVERSAL_SOURCES } from '../shared/cts-reversal/reversal.ts'
import { TREND_BREAKOUT_SOURCES } from '../shared/cts-trend-breakout/signals.mjs'
import { SIGNALS_CATALOG } from '../shared/cts-indications/signals-catalog.ts'
import { LOW_RANGE_IDS } from '../shared/cts-indications/low-range-catalog.ts'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback
}
const flag = name => process.argv.includes(name)
const root = resolve(arg('--dir', '/tmp/CTS-C/.data/reports/all-indications'))
const BARS = 20 * 1440
const CHUNK = Number(arg('--chunk', '40'))
const PROFILE_OFF = Object.fromEntries(EXEC_PROFILES.map(profile => [profile.setting, false]))
const CLASSIC = INDICATIONS.filter(type => !['Tactic', 'Inverse', 'Signals', 'Low-Range', 'Trend-Reversal'].includes(type))

function unique(ids) {
  const out = []
  const seen = new Set()
  for (const id of ids) if (!seen.has(id)) { seen.add(id); out.push(id) }
  return out
}
function chunks(ids, size) {
  const out = []
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size))
  return out
}
function families() {
  const picked = arg('--sources')
  if (picked) return [{ family: 'tactic', type: 'Tactic', ids: picked.split(',').filter(Boolean) }]
  const limit = arg('--limit-sources') ? Number(arg('--limit-sources')) : Infinity
  const take = ids => ids.slice(0, limit)
  const sourced = [...PORTED_CATALOG, ...RESEARCH_TACTIC_SOURCES, ...INVERSE_CONTINUATION_SOURCES, ...REVERSAL_SOURCES, ...TREND_BREAKOUT_SOURCES]
  const byKind = kind => unique(sourced.filter(source => source.kind === kind).map(source => source.id))
  const jobs = []
  for (const ids of chunks(take(byKind('tactic')), CHUNK)) jobs.push({ family: 'tactic', type: 'Tactic', ids })
  for (const ids of chunks(take(byKind('inverse')), CHUNK)) jobs.push({ family: 'inverse', type: 'Inverse', ids })
  for (const ids of chunks(take(byKind('trend-reversal')), CHUNK)) jobs.push({ family: 'trend-reversal', type: 'Trend-Reversal', ids })
  for (const ids of chunks(take(SIGNALS_CATALOG.map(source => source.id)), CHUNK)) jobs.push({ family: 'signals', type: 'Signals', ids })
  for (const ids of chunks(take([...LOW_RANGE_IDS]), CHUNK)) jobs.push({ family: 'low-range', type: 'Low-Range', ids })
  jobs.push({ family: 'classic', type: 'classic', ids: [] })
  jobs.push({ family: 'profiles', type: 'profiles', ids: take(byKind('tactic')).slice(0, 1) })
  const only = arg('--family')
  return only ? jobs.filter(job => job.family === only) : jobs
}

function pfOf(profit, loss, n) {
  const row = describeProfitFactor(profit, loss, n)
  return row.pfState === 'finite' || row.pfState === 'no-losses' ? row.profitFactor : null
}

function loadCandles(symbol) {
  const file = resolve('/tmp/CTS-C/.data/reports/month-book/candles', `${symbol}-43200.json`)
  const all = JSON.parse(readFileSync(file, 'utf8'))
  const candles = all.slice(-BARS)
  if (candles.length < BARS) throw new Error(`${symbol} has ${candles.length} bars, need ${BARS}`)
  const max = arg('--max-bars') ? Number(arg('--max-bars')) : BARS
  return candles.slice(0, max)
}

function engineSettings(symbol, job, bars) {
  const range = job.family === 'low-range' ? 'Low-Range' : 'Micro'
  const flat = {
    strategyGeometry: 'steps',
    strategyExecWindows: DEFAULT_EXEC_WINDOWS,
    stageGateMode: 'exec-branches',
    stageWindowScope: 'context',
    microStageWindowScope: 'inherit',
    liveEntryMode: 'independent',
    execEndWindow: 0,
    symbolCount: 1,
    historyCandles: bars,
    volumeFactor: 0.01,
    baseNotional: 100,
    strategyExitModes: ['fixed'],
    strategyEnabledRanges: [range],
    strategyRangeTpSteps: { [range]: [3] },
    strategyRangeSlSteps: { [range]: [4] },
    strategySignalPeriods: [20],
    strategyCoreSignalPeriods: [0],
    strategySignalTimeframes: [1],
    ...PROFILE_OFF,
    ...(job.family === 'profiles' ? Object.fromEntries(EXEC_PROFILES.map(profile => [profile.setting, true])) : {}),
    strategyIndicationTypes: job.family === 'classic' ? [...CLASSIC] : job.family === 'profiles' ? ['Tactic'] : [job.type],
    strategyIndicationSources: job.ids.length ? job.ids : ['mc-bbx-25'],
    ...(job.family === 'signals' ? { strategySignalsSources: job.ids } : {}),
    ...(job.family === 'low-range' ? { strategyLowRangeSources: job.ids } : {}),
  }
  const { settings } = applyFlatSettings(structuredClone(DEFAULT_ENGINE_SETTINGS), flat, { symbolCount: 1, historyCandles: bars })
  settings.symbols = [symbol]
  settings.connectionId = 'bingx-x01'
  settings.stageGateMode = 'exec-branches'
  settings.stageWindowScope = 'context'
  settings.execEndWindow = 0
  settings.edgeMinSamples = 0
  settings.catalog.strategyExecWindows = DEFAULT_EXEC_WINDOWS
  for (const name of ['axis', 'block', 'dca', 'relate']) settings.coordinations[name].enabled = true
  return settings
}

function add(bucket, trade, later) {
  bucket.ownN++
  const ret = trade.netReturnPct
  if (ret > 0) { bucket.ownProfit += ret; bucket.wins++ } else bucket.ownLoss += -ret
  bucket.ownCash += trade.netPnl
  if (trade.stage === 'live' && trade.executed) {
    bucket.fundedN++
    if (ret > 0) bucket.fundedProfit += ret
    else bucket.fundedLoss += -ret
    bucket.fundedCash += trade.netPnl
  }
  if (!later) return
  bucket.laterN++
  if (ret > 0) bucket.laterProfit += ret
  else bucket.laterLoss += -ret
  bucket.laterCash += trade.netPnl
}

async function runSymbol(symbol) {
  const candles = loadCandles(symbol)
  const dayOf = new Map(candles.map((bar, index) => [bar.timestamp, Math.floor(index / 1440) + 1]))
  const dates = []
  for (let i = 0; i < candles.length; i += 1440) dates.push(new Date(candles[i].timestamp).toISOString().slice(0, 10))
  const jobs = families()
  const partDir = resolve(root, 'parts', symbol)
  await mkdir(partDir, { recursive: true })
  const started = Date.now()
  let failed = 0
  for (let index = 0; index < jobs.length; index++) {
    const job = jobs[index]
    const partFile = resolve(partDir, `${String(index).padStart(3, '0')}.json`)
    if (existsSync(partFile)) {
      process.stderr.write(`${symbol} ${job.family} ${index} cached\n`)
      continue
    }
    const t0 = Date.now()
    const buckets = new Map()
    try {
      const settings = engineSettings(symbol, job, candles.length)
      const engine = new TradingEngine(settings)
      engine.setMemoryGuard(2.2e9)
      const configs = generateEngineCatalog(engine.settings)
      const meta = new Map(configs.map(config => [config.id, {
        type: config.execProfile ? `profile:${config.execProfile}` : config.type,
        source: config.execProfile ? config.execProfile : (config.indicationSourceId || config.type),
        range: config.range,
        profile: Boolean(config.execProfile),
      }]))
      const lookup = id => meta.get(id) ?? meta.get(id.split('.branch')[0])
      let closes = 0
      engine.observeStageCloses(trade => {
        const info = lookup(trade.configId)
        if (!info) return
        if (job.family === 'profiles' ? !info.profile : info.profile) return
        const day = dayOf.get(trade.closedAt)
        if (!day) return
        const key = `${day}|${trade.stage}|${info.type}|${info.source}|${trade.coordination}|${info.range}`
        let bucket = buckets.get(key)
        if (!bucket) {
          bucket = { day, stage: trade.stage, type: info.type, source: info.source, coordination: trade.coordination, range: info.range, ownN: 0, ownProfit: 0, ownLoss: 0, ownCash: 0, wins: 0, laterN: 0, laterProfit: 0, laterLoss: 0, laterCash: 0, fundedN: 0, fundedProfit: 0, fundedLoss: 0, fundedCash: 0 }
          buckets.set(key, bucket)
        }
        add(bucket, trade, Boolean(trade.progressionProof))
        closes++
      })
      engine.processCandles(symbol, candles, { allowExecution: false, eventLimit: 0 })
      const raw = []
      const seen = new Map()
      for (const lane of Object.values(engine.state.lanes)) {
        if (!lane.baseObservation || !lane.closedCount) continue
        const info = lookup(lane.configId)
        if (!info || (job.family === 'profiles' ? !info.profile : info.profile)) continue
        const key = `${info.type}|${info.source}|${lane.coordination}|${info.range}|${lane.direction}`
        let row = seen.get(key)
        if (!row) {
          row = { type: info.type, source: info.source, coordination: lane.coordination, range: info.range, direction: lane.direction, n: 0, profit: 0, loss: 0 }
          seen.set(key, row)
          raw.push(row)
        }
        row.n += lane.closedCount
        row.profit += lane.grossProfit
        row.loss += lane.grossLoss
      }
      const blocked = engine.laneGuardStatus()?.blockedSpawns ?? 0
      const chunk = { family: job.family, sources: job.ids.length || CLASSIC.length, catalog: configs.length, closes, raw: raw.length, ms: Date.now() - t0, heapMB: Math.round(process.memoryUsage().heapUsed / 1e6), blocked }
      await writeFile(partFile, JSON.stringify({ symbol, days: dates, bars: candles.length, chunk, rows: [...buckets.values()], raw }))
      process.stderr.write(`${symbol} ${job.family} ${chunk.sources} catalog=${configs.length} setCloses=${closes} raw=${raw.length} ${chunk.ms}ms heap=${chunk.heapMB} blocked=${blocked}\n`)
      if (blocked) failed++
    } catch (error) {
      failed++
      const message = error instanceof Error ? error.message : String(error)
      process.stderr.write(`${symbol} ${job.family} ERROR ${message}\n`)
    }
  }
  const report = {
    symbol, bars: candles.length, days: dates, from: dates[0], to: dates.at(-1),
    complete: failed === 0, processMs: Date.now() - started, chunks: jobs.length,
  }
  const out = resolve(root, 'book', `${symbol}.json`)
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, JSON.stringify(report))
  console.log(JSON.stringify({ symbol, ms: report.processMs, complete: report.complete, chunks: jobs.length }))
}

function roll(map, key, row, fields) {
  let total = map.get(key)
  if (!total) {
    total = { ...fields, ownN: 0, ownProfit: 0, ownLoss: 0, ownCash: 0, wins: 0, laterN: 0, laterProfit: 0, laterLoss: 0, laterCash: 0, fundedN: 0, fundedProfit: 0, fundedLoss: 0, fundedCash: 0, symbols: new Set() }
    map.set(key, total)
  }
  total.symbols.add(row.symbol)
  for (const field of ['ownN', 'ownProfit', 'ownLoss', 'ownCash', 'wins', 'laterN', 'laterProfit', 'laterLoss', 'laterCash', 'fundedN', 'fundedProfit', 'fundedLoss', 'fundedCash']) total[field] += row[field] || 0
}
function finish(row) {
  const symbols = row.symbols instanceof Set ? row.symbols.size : row.symbols
  return {
    ...row, symbols,
    ownPF: pfOf(row.ownProfit, row.ownLoss, row.ownN),
    laterPF: pfOf(row.laterProfit, row.laterLoss, row.laterN),
    fundedPF: pfOf(row.fundedProfit, row.fundedLoss, row.fundedN),
    winRate: row.ownN ? row.wins / row.ownN : null,
  }
}

async function merge() {
  const partRoot = resolve(root, 'parts')
  const symbols = existsSync(partRoot) ? (await readdir(partRoot)).sort() : []
  const expected = families().length
  const daily = new Map()
  const dailyType = new Map()
  const sources = new Map()
  const coordinations = new Map()
  const types = new Map()
  const raw = new Map()
  const files = []
  for (const symbol of symbols) {
    const dir = resolve(partRoot, symbol)
    const names = (await readdir(dir)).filter(name => name.endsWith('.json')).sort()
    const markerPath = resolve(root, 'book', `${symbol}.json`)
    const marker = existsSync(markerPath) ? JSON.parse(await readFile(markerPath, 'utf8')) : null
    files.push({
      symbol, from: marker?.from, to: marker?.to, bars: marker?.bars ?? BARS,
      complete: Boolean(marker?.complete) && names.length >= expected,
      processMs: marker?.processMs ?? 0, chunks: names.length, rows: 0, raw: 0,
    })
    for (const name of names) {
      let part
      try { part = JSON.parse(await readFile(resolve(dir, name), 'utf8')) }
      catch { continue }
      files.at(-1).rows += part.rows?.length ?? 0
      files.at(-1).raw += part.raw?.length ?? 0
      if (!files.at(-1).from && part.days) { files.at(-1).from = part.days[0]; files.at(-1).to = part.days.at(-1) }
      for (const row of part.rows ?? []) {
        const item = { ...row, symbol }
        roll(daily, `${symbol}|${row.day}|${row.stage}`, item, { symbol, day: row.day, date: part.days[row.day - 1], stage: row.stage })
        roll(dailyType, `${row.day}|${row.stage}|${row.type}|${row.coordination}`, item, { day: row.day, date: part.days[row.day - 1], stage: row.stage, type: row.type, coordination: row.coordination })
        roll(sources, `${row.type}|${row.source}|${row.stage}|${row.coordination}|${row.range}`, item, { type: row.type, source: row.source, stage: row.stage, coordination: row.coordination, range: row.range })
        roll(coordinations, `${row.stage}|${row.coordination}`, item, { stage: row.stage, coordination: row.coordination })
        roll(types, `${row.stage}|${row.type}`, item, { stage: row.stage, type: row.type })
      }
      for (const row of part.raw ?? []) {
        const item = { ...row, symbol, ownN: row.n, ownProfit: row.profit, ownLoss: row.loss, wins: 0 }
        roll(raw, `${row.type}|${row.source}|${row.coordination}|${row.range}|${row.direction}`, item, { type: row.type, source: row.source, coordination: row.coordination, range: row.range, direction: row.direction })
      }
    }
  }
  const done = rows => [...rows.values()].map(finish)
  const report = {
    generatedAt: new Date().toISOString(),
    bars: BARS, days: 20, ordersSubmitted: 0,
    geometry: 'Micro TP step 3 / SL step 4 / fixed, except Low-Range on its own grid at the same steps',
    windows: 'default high-later base, main short 4/8 last 1-2, real and exec short 4 last 1',
    files, incomplete: files.filter(file => !file.complete).map(file => file.symbol),
    daily: done(daily), dailyType: done(dailyType), sources: done(sources), coordinations: done(coordinations), types: done(types), raw: done(raw),
  }
  await mkdir(root, { recursive: true })
  const jsonPath = resolve(root, 'book.json')
  await writeFile(jsonPath, JSON.stringify(report))
  const htmlPath = resolve(root, 'book.html')
  await writeFile(htmlPath, htmlReport(report))
  await mkdir('/workspace/public', { recursive: true })
  await writeFile('/workspace/public/all-indications.html', htmlReport(report))
  console.log(JSON.stringify({ htmlPath, symbols: files.length, sources: report.sources.length, incomplete: report.incomplete }))
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&', '<': '<', '>': '>', '"': '"' }[ch]))
}
function num(value, digits = 3) {
  return value === null || value === undefined || !Number.isFinite(value) ? '—' : Number(value).toFixed(digits)
}
function cls(pf) { return pf === null || pf === undefined ? '' : pf >= 1 ? 'ok' : 'low' }
const th = cols => `<tr>${cols.map(col => `<th>${esc(col)}</th>`).join('')}</tr>`
const td = (values, classes = []) => `<tr>${values.map((value, i) => `<td class="${classes[i] ?? ''}">${esc(value)}</td>`).join('')}</tr>`
const stageRank = { base: 0, main: 1, real: 2, exec: 3, live: 4 }

function htmlReport(report) {
  const poolRaw = rows => {
    const map = new Map()
    for (const row of rows) {
      const key = `${row.type}|${row.source}|${row.coordination}|${row.range}`
      const total = map.get(key) ?? { ...row, ownN: 0, ownProfit: 0, ownLoss: 0 }
      total.ownN += row.ownN
      total.ownProfit += row.ownProfit
      total.ownLoss += row.ownLoss
      map.set(key, total)
    }
    return [...map.values()].map(row => ({ ...row, ownPF: pfOf(row.ownProfit, row.ownLoss, row.ownN) }))
  }
  const rawNormal = poolRaw((report.raw ?? []).filter(row => row.coordination === 'normal' && row.ownN > 0))
    .filter(row => row.ownN >= 20)
    .sort((a, b) => (a.ownPF ?? 9) - (b.ownPF ?? 9))
  const rawDrop = rawNormal.filter(row => row.ownPF !== null && row.ownPF < 1)
  const rawKeep = rawNormal.filter(row => row.ownPF !== null && row.ownPF >= 1).sort((a, b) => b.ownPF - a.ownPF)
  const baseSources = report.sources.filter(row => row.stage === 'base' && row.coordination === 'normal' && row.ownN >= 20)
  const drop = baseSources.filter(row => row.laterPF !== null && row.laterPF < 1 && row.laterN >= 30).sort((a, b) => a.laterPF - b.laterPF || b.laterN - a.laterN)
  const keep = baseSources.filter(row => row.laterPF !== null && row.laterPF >= 1 && row.laterN >= 30).sort((a, b) => b.laterPF - a.laterPF || b.laterN - a.laterN)
  const sourceHead = ['Type', 'Source', 'Range', 'Symbols', 'Closes', 'Win rate', 'Own PF', 'Later closes', 'Later PF', 'Later cash']
  const sourceCells = row => [row.type, row.source, row.range, row.symbols, row.ownN, num(row.winRate == null ? null : row.winRate * 100, 1) + '%', num(row.ownPF), row.laterN, num(row.laterPF), num(row.laterCash, 2)]
  const daily = report.daily.filter(row => row.stage === 'base' || row.stage === 'live' || row.ownN > 0)
    .sort((a, b) => a.symbol.localeCompare(b.symbol) || a.day - b.day || stageRank[a.stage] - stageRank[b.stage])
  const typeDaily = report.dailyType.filter(row => row.stage === 'base' && row.ownN > 0)
    .sort((a, b) => a.day - b.day || a.type.localeCompare(b.type) || a.coordination.localeCompare(b.coordination))
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>All indications, 20 days</title>
<style>
body{font:14px/1.45 ui-sans-serif,system-ui,sans-serif;margin:24px;color:#1a1d21;background:#f6f7f8}
h1{font-size:22px;margin:0 0 8px}h2{font-size:16px;margin:28px 0 8px}p,li{max-width:980px}.meta{color:#4b5563}
table{border-collapse:collapse;background:#fff;width:max-content;font-size:12px}
th,td{border:1px solid #e3e6ea;padding:4px 6px;white-space:nowrap;text-align:right}
th{background:#eef1f4;text-align:left;position:sticky;top:0}
td:nth-child(-n+4),th:nth-child(-n+4){text-align:left}
.wrap{overflow:auto;max-height:70vh;border:1px solid #e3e6ea}
.low{color:#9b1c1c;font-weight:600}.ok{color:#166534;font-weight:600}
</style></head><body>
<h1>All indications and strategies, 20 symbols × 20 days</h1>
<p class="meta">Paper replay only. No exchange orders, and nothing was turned off. ${esc(report.files.length)} symbols, ${esc(report.bars)} one-minute bars (${esc(report.files[0]?.from)} to ${esc(report.files[0]?.to)}). Geometry: ${esc(report.geometry)}. Windows: ${esc(report.windows)}. Every coordination stays on (normal, axis, block, dca, relate), plus the exec profiles as their own book. Later PF is the book of closes that had already qualified into the next stage. Own PF is that stage's own closes. A zero later PF with closes means the window promoted losing trades. Candidates below are labels for a later pass, not a change to the engine.</p>
<h2>Strategy by stage</h2>
<div class="wrap"><table>${th(['Stage', 'Coordination', 'Symbols', 'Closes', 'Own PF', 'Later closes', 'Later PF', 'Later cash'])}
${report.coordinations.sort((a, b) => stageRank[a.stage] - stageRank[b.stage] || b.laterN - a.laterN).map(row => td([row.stage, row.coordination, row.symbols, row.ownN, num(row.ownPF), row.laterN, num(row.laterPF), num(row.laterCash, 2)], ['', '', '', '', cls(row.ownPF), '', cls(row.laterPF)])).join('')}
</table></div>
<h2>Indication type by stage</h2>
<div class="wrap"><table>${th(['Stage', 'Type', 'Symbols', 'Closes', 'Own PF', 'Later closes', 'Later PF', 'Later cash'])}
${report.types.sort((a, b) => stageRank[a.stage] - stageRank[b.stage] || (b.laterPF ?? -1) - (a.laterPF ?? -1)).map(row => td([row.stage, row.type, row.symbols, row.ownN, num(row.ownPF), row.laterN, num(row.laterPF), num(row.laterCash, 2)], ['', '', '', '', cls(row.ownPF), '', cls(row.laterPF)])).join('')}
</table></div>
<h2>Raw base tape, Normal, PF at least 1 (${rawKeep.length})</h2>
<p class="meta">Every base observation close, before a set has to qualify. Long and short are pooled. This is the indication itself. A name can be absent from the traded-set tables and still be here.</p>
<div class="wrap"><table>${th(['Type', 'Source', 'Range', 'Symbols', 'Closes', 'Raw PF'])}
${rawKeep.slice(0, 80).map(row => td([row.type, row.source, row.range, row.symbols, row.ownN, num(row.ownPF)], ['', '', '', '', '', cls(row.ownPF)])).join('') || td(['none with 20 closes'])}
</table></div>
<h2>Raw base tape, Normal, below PF 1 (${rawDrop.length}, disable candidates)</h2>
<div class="wrap"><table>${th(['Type', 'Source', 'Range', 'Symbols', 'Closes', 'Raw PF'])}
${rawDrop.slice(0, 150).map(row => td([row.type, row.source, row.range, row.symbols, row.ownN, num(row.ownPF)], ['', '', '', '', '', cls(row.ownPF)])).join('') || td(['none with 20 closes'])}
</table></div>
<h2>Base Normal sources that clear later PF 1 (keep candidates, ${keep.length})</h2>
<div class="wrap"><table>${th(sourceHead)}
${keep.slice(0, 80).map(row => td(sourceCells(row), ['', '', '', '', '', '', cls(row.ownPF), '', cls(row.laterPF)])).join('') || td(['none with 30 later closes'])}
</table></div>
<h2>Base Normal sources below later PF 1 (disable candidates, ${drop.length})</h2>
<p class="meta">Worst first. At least 20 own closes and 30 later closes. These still ran. Live and the other coordinations are in the source table below.</p>
<div class="wrap"><table>${th(sourceHead)}
${drop.slice(0, 120).map(row => td(sourceCells(row), ['', '', '', '', '', '', cls(row.ownPF), '', cls(row.laterPF)])).join('') || td(['none with 30 later closes'])}
</table></div>
<h2>Every source, every stage and coordination</h2>
<div class="wrap"><table>${th(['Stage', 'Coordination', ...sourceHead])}
${report.sources.filter(row => row.ownN >= 5).sort((a, b) => stageRank[a.stage] - stageRank[b.stage] || a.type.localeCompare(b.type) || (a.laterPF ?? 9) - (b.laterPF ?? 9)).slice(0, 4000).map(row => td([row.stage, row.coordination, ...sourceCells(row)], ['', '', '', '', '', '', '', '', cls(row.ownPF), '', cls(row.laterPF)])).join('')}
</table></div>
<h2>Daily book by symbol and stage</h2>
<div class="wrap"><table>${th(['Symbol', 'Day', 'Date', 'Stage', 'Closes', 'Own PF', 'Later closes', 'Later PF', 'Later cash'])}
${daily.map(row => td([row.symbol, row.day, row.date, row.stage, row.ownN, num(row.ownPF), row.laterN, num(row.laterPF), num(row.laterCash, 2)], ['', '', '', '', '', cls(row.ownPF), '', cls(row.laterPF)])).join('')}
</table></div>
<h2>Daily base book by indication and coordination</h2>
<div class="wrap"><table>${th(['Day', 'Date', 'Type', 'Coordination', 'Symbols', 'Closes', 'Own PF', 'Later closes', 'Later PF'])}
${typeDaily.map(row => td([row.day, row.date, row.type, row.coordination, row.symbols, row.ownN, num(row.ownPF), row.laterN, num(row.laterPF)], ['', '', '', '', '', '', cls(row.ownPF), '', cls(row.laterPF)])).join('')}
</table></div>
<h2>Runs</h2>
<p>Traded base later book: ${report.coordinations.filter(row => row.stage === 'base').map(row => `${row.coordination} later ${num(row.laterPF)} on ${row.laterN}`).join('; ') || 'no traded base book'}.</p>
<div class="wrap"><table>${th(['Symbol', 'From', 'To', 'Bars', 'Complete', 'Chunks', 'Rows', 'Minutes'])}
${report.files.map(row => td([row.symbol, row.from, row.to, row.bars, row.complete ? 'yes' : 'no', row.chunks?.length ?? 0, row.rows, num((row.processMs || 0) / 60000, 1)])).join('')}
</table></div>
</body></html>`
}

async function runAll() {
  const symbols = JSON.parse(readFileSync('/tmp/CTS-C/.data/reports/month-book/symbols.json', 'utf8')).symbols
  const pending = []
  for (const symbol of symbols) {
    const out = resolve(root, 'book', `${symbol}.json`)
    if (!flag('--force') && existsSync(out)) {
      const prior = JSON.parse(readFileSync(out, 'utf8'))
      if (prior.complete && prior.bars === (arg('--max-bars') ? Number(arg('--max-bars')) : BARS)) continue
    }
    pending.push(symbol)
  }
  const workers = Number(arg('--workers', '4'))
  let cursor = 0
  let failed = 0
  async function next() {
    const symbol = pending[cursor++]
    if (!symbol) return
    const code = await new Promise(resolveCode => {
      const child = spawn(process.execPath, ['--import', 'tsx', '--max-old-space-size=3072', process.argv[1], '--symbol', symbol, '--chunk', String(CHUNK), '--dir', root], { stdio: 'inherit' })
      child.on('exit', resolveCode)
    })
    if (code) { failed++; process.stderr.write(`${symbol} exit ${code}\n`) }
    await next()
  }
  await Promise.all(Array.from({ length: Math.min(workers, pending.length) }, () => next()))
  await merge()
  if (failed) throw new Error(`${failed} symbols failed`)
}

const symbol = arg('--symbol')
if (flag('--merge')) await merge()
else if (flag('--all') || flag('--queue')) await runAll()
else if (symbol) await runSymbol(symbol)
else throw new Error('Use --symbol SYMBOL, --all, or --merge')
