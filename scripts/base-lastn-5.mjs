/** Five-symbol Base / last-N later-PF report. Paper only: no exchange orders. */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { BingxMainnetClient } from '../core/bingx.ts'
import { TradingEngine } from '../core/engine.ts'
import { DEFAULT_ENGINE_SETTINGS } from '../core/engine.ts'
import { applyFlatSettings } from '../core/flat-settings.ts'
import { describeProfitFactor } from '../core/metrics.ts'
import { blockRequired } from '../shared/cts-lastn/blocks.ts'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const bars = Number(arg('--bars', '7200'))
const count = Number(arg('--symbols', '5'))
const out = resolve(arg('--out', '/tmp/CTS-C/.data/reports/base-lastn-grid.html'))
const preset = JSON.parse(readFileSync(arg('--preset', '/tmp/x01-80.json'), 'utf8'))

function pfOf(profit, loss, n) {
  const row = describeProfitFactor(profit, loss, n)
  return { pf: row.pfState === 'finite' || row.pfState === 'no-losses' ? row.profitFactor : null, state: row.pfState }
}
function num(value, digits = 3) {
  return value === null || value === undefined || !Number.isFinite(value) ? '—' : Number(value).toFixed(digits)
}
function esc(value) {
  return String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&', '<': '<', '>': '>', '"': '"' }[ch]))
}
async function loadCandles(client, symbol, wanted) {
  const rows = new Map()
  let end = Date.now()
  for (let page = 0; page < 12 && rows.size < wanted + 30; page++) {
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
  const candles = []
  for (const bar of ordered) {
    const timestamp = bar.time + 60_000
    const prev = candles.at(-1)
    if (prev && timestamp !== prev.timestamp + 60_000) candles.length = 0
    if (prev && timestamp <= prev.timestamp) continue
    candles.push({ timestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume })
  }
  if (candles.length < wanted) throw new Error(`${symbol} has ${candles.length} contiguous minutes, need ${wanted}`)
  return candles.slice(-wanted)
}

const signed = {
  short: [0, 4, 8, 12], last: [0, 1, 2, 3, 4, 5], lastOutcomes: ["positive"],
  shortOutcomesByCount: { 4: ["positive", "negative"], 8: ["positive", "negative"], 12: ["positive"] },
  lastOutcomesByCount: { 1: ["positive", "negative"], 2: ["positive", "negative"], 3: ["positive", "negative"] },
}
const child = { long: ["none"], short: [4], last: [1], shortOutcomes: ["positive"], lastOutcomes: ["positive"] }
const windowGrid = {
  base: { long: [10, 20, 30, 40, 50], ...signed },
  main: child, real: child, exec: child,
}
const flat = {
  ...preset.settings,
  strategyExecWindows: windowGrid,
  strategyStageCoordinations: { base: ["normal"], main: ["normal"], real: ["normal"], exec: ["normal"] },
  stageGateMode: 'exec-branches',
  stageWindowScope: 'context',
  microStageWindowScope: 'inherit',
  liveEntryMode: 'independent',
  execEndWindow: 0,
  symbolCount: count,
}
const { settings } = applyFlatSettings(structuredClone(DEFAULT_ENGINE_SETTINGS), flat, { symbolCount: count, historyCandles: bars })
const client = new BingxMainnetClient(null, { timeoutMs: 20000, minRequestIntervalMs: 80 })
const tickers = await client.tickers24h()
const pinned = (arg('--symbol-list', 'OPENEDEN-USDT,LISTA-USDT,RIVER-USDT,MMT-USDT,INIT-USDT') || '').split(',').filter(Boolean)
const symbols = pinned.length ? pinned.slice(0, count) : tickers
  .filter(row => row.quoteVolume >= 5_000_000 && row.lowPrice > 0)
  .map(row => ({ symbol: row.symbol, range: (row.highPrice - row.lowPrice) / row.lowPrice, quoteVolume: row.quoteVolume }))
  .sort((a, b) => b.range - a.range)
  .slice(0, count)
  .map(row => row.symbol)
settings.symbols = symbols
settings.connectionId = 'bingx-x01'
settings.stageGateMode = 'exec-branches'
settings.stageWindowScope = 'context'
const started = Date.now()
const engine = new TradingEngine(settings)
const timing = []
for (const symbol of symbols) {
  const t0 = Date.now()
  const candles = await loadCandles(client, symbol, bars)
  const fetched = Date.now() - t0
  const p0 = Date.now()
  engine.processCandles(symbol, candles, { allowExecution: false, eventLimit: 0 })
  timing.push({ symbol, bars: candles.length, fetchMs: fetched, processMs: Date.now() - p0, lanes: Object.keys(engine.exportState().lanes).length })
  process.stderr.write(JSON.stringify(timing.at(-1)) + "\n")
}
const snap = engine.snapshot({ laneLimit: 100000, positionLimit: 0, includeLastNPolicies: true })
const byId = new Map(snap.lanes.map(lane => [lane.id, lane]))
const state = engine.exportState()
const lanes = []
for (const lane of Object.values(state.lanes)) {
  if (lane.baseObservation || lane.calculationOnly) continue
  const policy = lane.config.branch?.windows?.[lane.stage === 'live' ? 'exec' : lane.stage]
  if (!policy) continue
  const view = byId.get(lane.id)
  const own = pfOf(lane.grossProfit, lane.grossLoss, lane.closedCount)
  const later = lane.postStage ? pfOf(lane.postStage.profit, lane.postStage.loss, lane.postStage.closed) : { pf: null, state: 'empty' }
  lanes.push({
    stage: lane.stage, symbol: lane.symbol, direction: lane.direction, coordination: lane.coordination,
    configId: lane.configId, range: lane.config.range ?? '', indication: lane.config.type ?? '',
    source: lane.config.indicationSourceId ?? '', tpStep: lane.config.tpStep ?? '', slRatio: lane.config.slRatio ?? '',
    exitMode: lane.config.exitMode ?? '',
    long: policy.long, short: policy.short, last: policy.minimal,
    shortPolarity: policy.shortPolarity, lastPolarity: policy.minimalPolarity,
    required: blockRequired(policy),
    closed: lane.closedCount, wins: lane.wins, ownPF: own.pf, ownState: own.state, net: lane.netPnl,
    windowCount: view?.count ?? null, windowPF: view?.profitFactor ?? null, windowState: view?.pfState ?? '',
    qualified: Boolean(view?.qualified), validated: Boolean(view?.validated), minPF: view?.minPF ?? null,
    laterClosed: lane.postStage?.closed ?? 0, laterPF: later.pf, laterState: later.state, laterNet: lane.postStage?.netPnl ?? 0,
    open: Boolean(lane.open),
  })
}
lanes.sort((a, b) => a.stage.localeCompare(b.stage) || a.symbol.localeCompare(b.symbol) || a.coordination.localeCompare(b.coordination) || String(a.configId).localeCompare(String(b.configId)) || a.direction.localeCompare(b.direction))
const policies = (snap.lastNPolicies ?? []).map(row => {
  const own = pfOf(row.profit, row.loss, row.closed)
  const gate = row.gateUnknownLanes ? { pf: null, state: 'unknown' } : pfOf(row.gateProfit, row.gateLoss, row.gateSamples)
  const later = pfOf(row.postProfit, row.postLoss, row.postClosed)
  return { ...row, ownPF: own.pf, ownState: own.state, gatePF: gate.pf, gateState: gate.state, laterPF: later.pf, laterState: later.state }
})
const baseLanes = lanes.filter(row => row.stage === 'base')
const stageSummary = snap.stages.map(stage => ({
  stage: stage.stage, lanes: stage.lanes, closed: stage.closed, pf: stage.closed ? stage.profitFactor : null,
  validatedSets: stage.validatedWindow?.sets ?? 0, validatedPF: stage.validatedWindow?.profitFactor ?? null,
  laterClosed: stage.postStage?.closed ?? 0, laterPF: stage.postStage?.profitFactor ?? null, laterState: stage.postStage?.pfState ?? 'empty',
}))
const report = {
  kind: 'base-lastn-5-paper', generatedAt: new Date().toISOString(), elapsedMs: Date.now() - started,
  ordersSubmitted: 0, symbols, bars, scope: settings.stageWindowScope, gate: settings.stageGateMode,
  windows: settings.catalog.strategyExecWindows, timing, stageSummary, policies, lanes,
}
await mkdir(dirname(out), { recursive: true })
await writeFile(out.replace(/\.html$/, '.json'), JSON.stringify(report))
const th = cols => `<tr>${cols.map(col => `<th>${esc(col)}</th>`).join('')}</tr>`
const td = values => `<tr>${values.map(value => `<td>${esc(value)}</td>`).join('')}</tr>`
const policyTable = policies.map(row => td([
  row.stage, row.long, row.short, row.minimal, row.shortPolarity, row.minimalPolarity,
  row.lanes, row.qualifiedLanes, row.validSets, row.closed, num(row.ownPF), row.ownState,
  row.gateSamples, num(row.gatePF), row.gateState, num(row.minSetPF), num(row.maxSetPF),
  row.postClosed, num(row.laterPF), row.laterState, num(row.postNetPnl, 6),
])).join('')
const laneTable = lanes.map(row => td([
  row.stage, row.symbol, row.direction, row.coordination, row.range, row.indication, row.source,
  row.tpStep, row.slRatio, row.exitMode, `${row.long}/${row.short}/${row.last}`, row.shortPolarity, row.lastPolarity,
  row.closed, row.wins, num(row.ownPF), row.windowCount, num(row.windowPF), row.qualified ? 'yes' : 'no', row.validated ? 'yes' : 'no', num(row.minPF),
  row.laterClosed, num(row.laterPF), row.laterState, num(row.laterNet, 6), row.configId,
])).join('')
const stageTable = stageSummary.map(row => td([row.stage, row.lanes, row.closed, num(row.pf), row.validatedSets, num(row.validatedPF), row.laterClosed, num(row.laterPF), row.laterState])).join('')
const basePolicies = policies.filter(row => row.stage === 'base')
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Base last-N later PF, 5 symbols</title>
<style>
  body{font:14px/1.4 ui-sans-serif,system-ui,sans-serif;margin:24px;color:#1a1d21;background:#f6f7f8}
  h1{font-size:22px;margin:0 0 8px} h2{font-size:16px;margin:28px 0 8px}
  p,li{max-width:980px} .meta{color:#4b5563}
  table{border-collapse:collapse;background:#fff;width:max-content;max-width:100%;font-size:12px}
  th,td{border:1px solid #e3e6ea;padding:4px 6px;white-space:nowrap;text-align:right}
  th{background:#eef1f4;text-align:left;position:sticky;top:0} td:nth-child(-n+7),th:nth-child(-n+7){text-align:left}
  .wrap{overflow:auto;max-height:70vh;border:1px solid #e3e6ea}
  .low{color:#9b1c1c} .ok{color:#166534}
</style></head><body>
<h1>Last-N grid, 5 symbols</h1>
<p class="meta">Paper replay of ${esc(symbols.join(', '))}. ${bars} one-minute mainnet candles each (${(bars / 1440).toFixed(1)} days). Base long 10–50 step 10. Short 0/4/8/12, with 4 and 8 also negative. Last 0–5, with 1–3 also negative. Normal coordination only. Main, Real and Exec stay on one window (long none, short 4, last 1, positive) so each Base window can be scored without multiplying every later window. Each lane is its own evaluation. Later PF is the profit factor of closes after that set was promoted. No exchange orders. Elapsed ${(report.elapsedMs / 1000).toFixed(1)}s.</p>
<ul>
  <li>Own PF is every close on the lane. Window PF is the current last-N evaluation used for the gate.</li>
  <li>Later PF below 1 means the trades after promotion lost more than they made. A high window PF does not carry into later PF.</li>
  <li>Base policies in this preset: ${esc(basePolicies.map(row => `${row.long}/${row.short}/${row.last} ${row.shortPolarity}/${row.minimalPolarity}`).join(', ') || 'none')}.</li>
</ul>
<h2>Stages</h2>
<div class="wrap"><table>${th(['Stage','Lanes','Closes','PF','Validated sets','Validated PF','Later closes','Later PF','Later state'])}${stageTable}</table></div>
<h2>Last-N policies</h2>
<div class="wrap"><table>${th(['Stage','Long','Short','Last','Short sign','Last sign','Lanes','Qualified lanes','Valid sets','Closes','Own PF','Own state','Gate samples','Gate PF','Gate state','Min set PF','Max set PF','Later closes','Later PF','Later state','Later net'])}${policyTable}</table></div>
<h2>Every last-N lane (${lanes.length}, base ${baseLanes.length})</h2>
<div class="wrap"><table>${th(['Stage','Symbol','Side','Coordination','Range','Indication','Source','TP step','SL ratio','Exit','Window','Short sign','Last sign','Closes','Wins','Own PF','Window n','Window PF','Qualified','Validated','Floor','Later closes','Later PF','Later state','Later net','Config'])}${laneTable}</table></div>
<h2>Timing</h2>
<div class="wrap"><table>${th(['Symbol','Bars','Fetch ms','Process ms'])}${timing.map(row => td([row.symbol, row.bars, row.fetchMs, row.processMs])).join('')}</table></div>
</body></html>`
await writeFile(out, html)
console.log(JSON.stringify({ out, lanes: lanes.length, base: baseLanes.length, policies: policies.length, stages: stageSummary }))
