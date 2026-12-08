import assert from 'node:assert/strict'
import {test} from 'node:test'
import {generateStrategyCatalog} from '../core/catalog'
import {configGroup, formatSummary, groupName, summarizeComparison} from '../scripts/x02-diffs.mjs'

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

test('the lowest configurations are told apart by take-profit steps or by the whole configuration, in order', () => {
  assert.equal(groupName('v5_Tactic_Micro_tp2_sl4_fx_a'), 'Micro')
  assert.equal(groupName('v5_Tactic_Micro_tp2_sl4_fx_a', 'tp'), 'Micro tp2')
  assert.equal(groupName('v5_Tactic_Micro_tp2_sl4_td-s2b4r5_a', 'config'), 'Micro tp2/sl4 td')
  assert.equal(groupName('legacy-id', 'tp'), 'other')
  const comparison = {
    rows: [
      row('v5_Tactic_Short_tp8_sl8_fx_a', 0.9, 0.9), row('v5_Tactic_Micro_tp10_sl2_fx_b', 0.1, 0.1), row('v5_Tactic_Micro_tp2_sl4_fx_c', 0.2, 0.1),
      row('v5_Tactic_Micro_tp2_sl6_fx_d', -0.2, -0.4), row('v5_Tactic_Micro_tp3_sl6_tf-s2b4_e', 0.3, 0.2), row('legacy-id', 0, 0),
    ],
  }
  const byRange = summarizeComparison(comparison), byTp = summarizeComparison(comparison, 'tp'), byConfig = summarizeComparison(comparison, 'config')
  assert.deepEqual(Object.keys(byRange.byRange), ['Micro', 'Short', 'other'])
  assert.deepEqual(Object.keys(byTp.byRange), ['Micro tp2', 'Micro tp3', 'Micro tp10', 'Short tp8', 'other'])
  assert.deepEqual(Object.keys(byConfig.byRange), ['Micro tp2/sl4 fx', 'Micro tp2/sl6 fx', 'Micro tp3/sl6 tf', 'Micro tp10/sl2 fx', 'Short tp8/sl8 fx', 'other'])
  assert.equal(byTp.byRange['Micro tp2'].matched, 2)
  assert.ok(Math.abs(byTp.byRange['Micro tp2'].meanDeltaPp! - -0.15) < 1e-12)
  assert.equal(byTp.total.matched, byRange.total.matched, 'the grouping does not change what is counted')
  assert.equal(byTp.by, 'tp')
  assert.match(formatSummary(byConfig), /Micro tp2\/sl4 fx\s+1/)
})
