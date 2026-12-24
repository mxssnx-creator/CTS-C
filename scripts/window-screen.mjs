/** Screen many last-N windows on the cached 30-day tapes. Normal only, one child, so the base later PF is the window. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { TradingEngine, DEFAULT_ENGINE_SETTINGS } from '../core/engine.ts'
import { applyFlatSettings } from '../core/flat-settings.ts'
import { checkExecWindows } from '../core/last-n-grid.ts'

const symbols = process.argv.slice(2)
if (!symbols.length) throw new Error('symbol required')
const longs = [5, 10, 20, 30]
const shorts = [4, 8, 12]
const lasts = [0, 1, 2, 3]
const selected = []
for (const long of longs) for (const short of shorts) for (const last of lasts) for (const shortPolarity of ['positive', 'negative']) {
  if (last === 0 && shortPolarity === 'negative' && long < 20) continue
  selected.push({ long, short, last, shortPolarity, minimalPolarity: 'positive' })
}
const child = [{ long: 0, short: 4, last: 1, shortPolarity: 'positive', minimalPolarity: 'positive' }]
const windows = checkExecWindows({ base: { selected }, main: { selected: child }, real: { selected: child }, exec: { selected: child } })
const preset = JSON.parse(readFileSync('/tmp/x01-80.json', 'utf8'))
for (const symbol of symbols) {
  const candles = JSON.parse(readFileSync(resolve('/tmp/CTS-C/.data/reports/month-book/candles', `${symbol}-43200.json`), 'utf8'))
  const flat = { ...preset.settings, strategyExecWindows: windows, stageGateMode: 'exec-branches', stageWindowScope: 'context', microStageWindowScope: 'inherit', liveEntryMode: 'independent', execEndWindow: 0, symbolCount: 1, historyCandles: candles.length, strategyStageCoordinations: { base: ['normal'], main: ['normal'], real: ['normal'], exec: ['normal'] } }
  const { settings } = applyFlatSettings(structuredClone(DEFAULT_ENGINE_SETTINGS), flat, { symbolCount: 1, historyCandles: candles.length })
  settings.symbols = [symbol]
  settings.connectionId = 'bingx-x01'
  settings.stageGateMode = 'exec-branches'
  settings.catalog.strategyExecWindows = windows
  settings.execEndWindow = 0
  for (const name of ['axis', 'block', 'dca', 'relate']) settings.coordinations[name].enabled = false
  const engine = new TradingEngine(settings)
  const started = Date.now()
  engine.processCandles(symbol, candles, { allowExecution: false, eventLimit: 0 })
  const snap = engine.snapshot({ laneLimit: 0, positionLimit: 0, includeLastNPolicies: true, sharedReadOnly: true })
  const rows = (snap.lastNPolicies ?? []).filter(row => row.stage === 'base').map(row => ({
    long: row.long, short: row.short, last: row.minimal, shortPolarity: row.shortPolarity,
    n: row.postClosed, profit: row.postProfit, loss: row.postLoss,
  }))
  console.log(JSON.stringify({ symbol, ms: Date.now() - started, blocked: engine.laneGuardStatus()?.blockedSpawns ?? 0, rows }))
}
