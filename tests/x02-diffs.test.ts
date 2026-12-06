import assert from 'node:assert/strict'
import {test} from 'node:test'
import {generateStrategyCatalog} from '../core/catalog'
import {configGroup, formatSummary, summarizeComparison} from '../scripts/x02-diffs.mjs'

const row = (configId: string, simulated: number, exchange: number, extra: Record<string, unknown> = {}) =>
  ({status: 'matched', configId, simulatedReturnPct: simulated, exchangeReturnPct: exchange, deltaPp: exchange - simulated, feeDeltaPp: -0.01, entrySlippageBps: 1.5, quantityRatio: 1, ...extra})

test('every configuration id of the default catalog belongs to a range, and the lowest ranges are told apart', () => {
  const catalog = generateStrategyCatalog('x')
  assert.ok(catalog.length > 0)
  for (const config of catalog) assert.equal(configGroup(config.id).range, config.range, config.id)
  assert.deepEqual(configGroup('v5_Tactic_Micro_tp3_sl6_fx_ab12'), {range: 'Micro', tp: 3, sl: 6, mode: 'fx'})
  assert.deepEqual(configGroup('v5_Inverse_Minimal_tp5_sl9_td-s2b4r5_ab12'), {range: 'Minimal', tp: 5, sl: 9, mode: 'td'})
  assert.equal(configGroup('v5_MA_Cross_Low-Range_tp2_sl2_fx_c1').range, 'Low-Range')
  assert.equal(configGroup('legacy-id').range, 'other')
  assert.equal(configGroup(undefined).range, 'other')
})

test('the comparison is summarized per range from matched pairs only', () => {
  const summary = summarizeComparison({
    open: 2, awaitingSimulation: 1, incomplete: 1, rowsTotal: 8,
    rows: [
      row('v5_Tactic_Micro_tp3_sl6_fx_a', 0.4, 0.2), row('v5_Tactic_Micro_tp3_sl6_fx_b', -0.3, -0.5),
      row('v5_Tactic_Short_tp8_sl8_fx_c', 0.9, 0.9, {entrySlippageBps: 0.5}),
      {...row('v5_Tactic_Micro_tp3_sl6_fx_d', 1, 1), status: 'open'}, {...row('v5_Tactic_Micro_tp3_sl6_fx_e', 1, 1), status: 'incomplete-exchange', deltaPp: null},
    ],
  })
  assert.equal(summary.total.matched, 3)
  assert.equal(summary.byRange.Micro.matched, 2)
  assert.ok(Math.abs(summary.byRange.Micro.meanDeltaPp! - -0.2) < 1e-12)
  assert.ok(Math.abs(summary.byRange.Micro.simulatedMeanPct! - 0.05) < 1e-12)
  assert.equal(summary.byRange.Short.meanEntrySlippageBps, 0.5)
  assert.equal(summary.byRange.Minimal, undefined)
  assert.equal(summary.byRange.Micro.simulatedPF, 0.4 / 0.3)
  assert.equal(summary.byRange.Micro.exchangePF, 0.2 / 0.5)
  assert.deepEqual([summary.open, summary.awaitingSimulation, summary.incomplete, summary.rowsTotal], [2, 1, 1, 8])
  assert.match(formatSummary(summary), /Micro\s+2/)
  const empty = summarizeComparison(undefined)
  assert.equal(empty.total.matched, 0)
  assert.equal(empty.total.meanDeltaPp, null)
  assert.match(formatSummary(empty), /0 matched/)
})
