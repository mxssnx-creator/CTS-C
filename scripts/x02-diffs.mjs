/**
 * Simulation versus exchange for the positions a running x02 (or x01) runtime has closed: the qualified-owned-position pairs of the
 * runtime's execution comparison, grouped by range, so the cost model of the tight ranges can be checked against real fills.
 *
 *   node scripts/x02-diffs.mjs            # reads the snapshot of the runtime on PORT (default 3001), password from .env.local
 *   node scripts/x02-diffs.mjs --json     # the same as JSON
 *   node scripts/x02-diffs.mjs --by tp    # per range and take-profit steps ("Micro tp2"): the lowest configurations side by side
 *   node scripts/x02-diffs.mjs --by config  # per range, take-profit and stop steps and exit mode ("Micro tp2/sl4 fx")
 *
 * Per group: matched pairs, mean simulated and exchange return per position (percent of notional), their difference in percentage
 * points (negative = the exchange did worse than the simulation), the real fee against the modeled cost, the signed entry slippage
 * in basis points (positive = filled worse than the simulated entry) and the quantity ratio. Nothing is printed about the account.
 */
import { existsSync } from 'node:fs'
import { loadEnvFile } from 'node:process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequester } from './run-x02.mjs'
import { wordIn } from './launcher-flags.mjs'

const RANGES = ['Micro', 'Minimal', 'Short', 'Normal', 'Long', 'Wide', 'Low-Range']
/** v5_<type>_<range>_tp<N>_sl<M>_<mode>_<hash> -> { range, tp, sl, mode }; anything else is "other". */
export function configGroup(configId) {
  const match = /^v\d+_.+?_(Micro|Minimal|Short|Normal|Long|Wide|Low-Range)_tp(\d+)_sl(\d+)_(fx|tf-[^_]+|td-[^_]+)(?:_|$)/.exec(String(configId ?? ''))
  return match ? { range: match[1], tp: Number(match[2]), sl: Number(match[3]), mode: match[4].slice(0, 2) } : { range: 'other', tp: null, sl: null, mode: null }
}

const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null
function profitFactor(returns) {
  let profit = 0, loss = 0
  for (const value of returns) value > 0 ? profit += value : loss -= value
  return loss > 0 ? profit / loss : profit > 0 ? Infinity : null
}
function summarize(rows) {
  const sim = rows.map(row => row.simulatedReturnPct), live = rows.map(row => row.exchangeReturnPct)
  return {
    matched: rows.length,
    simulatedMeanPct: mean(sim), exchangeMeanPct: mean(live), meanDeltaPp: mean(rows.map(row => row.deltaPp)),
    simulatedPF: profitFactor(sim), exchangePF: profitFactor(live),
    meanFeeDeltaPp: mean(rows.map(row => row.feeDeltaPp).filter(Number.isFinite)),
    meanEntrySlippageBps: mean(rows.map(row => row.entrySlippageBps).filter(Number.isFinite)),
    meanQuantityRatio: mean(rows.map(row => row.quantityRatio).filter(Number.isFinite)),
  }
}
/**
 * The group a configuration is reported under: its range ("Micro"), its range and take-profit steps ("Micro tp2", `by` "tp": the
 * lowest take-profits of a range side by side) or its range, steps and exit mode ("Micro tp2/sl4 fx", `by` "config").
 * @param {unknown} configId
 * @param {'range' | 'tp' | 'config'} [by]
 */
export function groupName(configId, by = 'range') {
  const group = configGroup(configId)
  if (group.range === 'other' || by === 'range') return group.range
  return by === 'tp' ? `${group.range} tp${group.tp}` : `${group.range} tp${group.tp}/sl${group.sl} ${group.mode}`
}
/**
 * Matched rows of an execution comparison, grouped by range (or finer, see `groupName`) and as a total. The groups stay under
 * `byRange` whatever the grouping, ordered by range and then by take-profit and stop steps.
 * @param {any} comparison
 * @param {'range' | 'tp' | 'config'} [by]
 */
export function summarizeComparison(comparison, by = 'range') {
  const matched = (comparison?.rows ?? []).filter(row => row.status === 'matched' && Number.isFinite(row.deltaPp))
  const rank = configId => { const g = configGroup(configId); return [RANGES.indexOf(g.range) < 0 ? RANGES.length : RANGES.indexOf(g.range), g.tp ?? 0, g.sl ?? 0, g.mode ?? ''] }
  /** @type {Map<string, any[]>} */
  const rowsByGroup = new Map()
  for (const row of matched) { const name = groupName(row.configId, by); if (!rowsByGroup.has(name)) rowsByGroup.set(name, []); rowsByGroup.get(name).push(row) }
  const names = [...rowsByGroup.keys()].sort((a, b) => {
    const x = rank(rowsByGroup.get(a)[0].configId), y = rank(rowsByGroup.get(b)[0].configId)
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || String(x[3]).localeCompare(String(y[3]))
  })
  /** @type {Record<string, ReturnType<typeof summarize>>} */
  const groups = {}
  for (const name of names) groups[name] = summarize(rowsByGroup.get(name))
  return { by, total: summarize(matched), byRange: groups, open: comparison?.open ?? 0, awaitingSimulation: comparison?.awaitingSimulation ?? 0, incomplete: comparison?.incomplete ?? 0, rowsTotal: comparison?.rowsTotal ?? 0 }
}

const fixed = (value, digits = 3) => value === null || value === undefined || !Number.isFinite(value) ? '-' : value.toFixed(digits)
export function formatSummary(summary) {
  const lines = [`pairs ${summary.total.matched} matched, ${summary.open} open, ${summary.awaitingSimulation} awaiting simulation, ${summary.incomplete} incomplete (${summary.rowsTotal} qualified)`]
  const width = Math.max(10, ...Object.keys(summary.byRange).map(name => name.length))
  lines.push(['group'.padEnd(width), 'n'.padStart(5), 'sim %'.padStart(8), 'live %'.padStart(8), 'delta pp'.padStart(9), 'simPF'.padStart(7), 'livePF'.padStart(7), 'fee pp'.padStart(8), 'slip bps'.padStart(9), 'qty'.padStart(6)].join(' '))
  for (const [name, g] of [['all', summary.total], ...Object.entries(summary.byRange)]) {
    lines.push([name.padEnd(width), String(g.matched).padStart(5), fixed(g.simulatedMeanPct).padStart(8), fixed(g.exchangeMeanPct).padStart(8), fixed(g.meanDeltaPp).padStart(9),
      fixed(g.simulatedPF, 2).padStart(7), fixed(g.exchangePF, 2).padStart(7), fixed(g.meanFeeDeltaPp).padStart(8), fixed(g.meanEntrySlippageBps, 2).padStart(9), fixed(g.meanQuantityRatio, 2).padStart(6)].join(' '))
  }
  return lines.join('\n')
}

function stageOutcome(stages) {
  if (!stages || typeof stages !== 'object') return []
  const lines = ['stage results (pool PF, later post-stage PF, validated window that must clear its floor)']
  for (const name of ['base', 'main', 'real', 'exec', 'live']) {
    const stage = stages[name]
    if (!stage) continue
    const post = stage.postStage ?? {}
    const validated = stage.validatedWindow ?? {}
    const executed = stage.executed
    lines.push([
      name.padEnd(5),
      `pool ${fixed(stage.pf, 3)}`,
      `later ${fixed(post.profitFactor, 3)} (${post.closed ?? 0})`,
      `validated ${fixed(validated.profitFactor, 3)} ${validated.meetsMinPF === true ? 'clears' : validated.meetsMinPF === false ? 'fails' : 'n/a'} floor ${fixed(validated.minPF, 3)}`,
      executed ? `executed ${fixed(executed.profitFactor, 3)} (${executed.closed ?? 0})` : '',
    ].filter(Boolean).join('  '))
  }
  return lines
}

async function main() {
  for (const file of ['.env.local', '.env']) if (existsSync(file)) loadEnvFile(file)
  if (!process.env.CTS_ADMIN_PASSWORD) throw new Error('CTS_ADMIN_PASSWORD is required (.env.local)')
  const origin = `http://127.0.0.1:${Number(process.env.PORT || '3001')}`
  const { request, authenticate } = createRequester(origin, process.env.CTS_ADMIN_PASSWORD)
  await authenticate()
  const asked = wordIn(process.argv, '--connection')
  const ids = asked ? [asked === 'x01' || asked === 'x02' ? `bingx-${asked}` : asked] : ['bingx-x01', 'bingx-x02']
  let selected
  for (const id of ids) {
    const { result } = await request(`/api/terminal?connection=${encodeURIComponent(id)}`)
    const running = result.readiness?.engineStatus === 'running'
    if (!selected || running) selected = { id, result, running }
    if (asked && running) break
  }
  const by = wordIn(process.argv, '--by') ?? 'range'
  if (by !== 'range' && by !== 'tp' && by !== 'config') throw new Error('--by must be range, tp or config')
  const summary = summarizeComparison(selected.result.execution?.comparison, by)
  const header = `${selected.id} ${selected.running ? 'running' : 'stopped'} — ${selected.result.readiness?.status ?? 'no status'}`
  const body = process.argv.includes('--json')
    ? JSON.stringify({ connection: selected.id, running: selected.running, status: selected.result.readiness?.status ?? null, stages: stageOutcome(selected.result.stages), ...summary }, null, 1)
    : [header, ...stageOutcome(selected.result.stages), formatSummary(summary)].join('\n')
  console.log(body)
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(error.message); process.exitCode = 1 })
