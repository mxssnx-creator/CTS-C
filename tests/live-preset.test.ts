import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {generateStrategyCatalog} from '../core/catalog'
import {EXEC_EVALUATION_STAGES, execLastOutcomes} from '../core/last-n-grid'
import {configurationCount, DEFAULTS, validateConfiguration} from '../core/settings-schema'

const preset = JSON.parse(readFileSync(join(process.cwd(), 'research-data/x01-live-working-preset.json'), 'utf8')) as {settings: Record<string, any>}
const validated = () => validateConfiguration({...DEFAULTS, ...preset.settings}, {partial: true}) as Record<string, any>

test('the live x01 preset validates and keeps its sizing: factor-based entries, no order cap, no position limit', () => {
  const out = validated()
  assert.equal(Number(out.volumeFactor), Number(preset.settings.volumeFactor))
  assert.equal(out.maxOrderNotional, 0, 'order cap must stay disabled when the factor sets the size')
  assert.equal(out.maxOpenNotional, 0, 'open exposure must not be limited by default')
  const entry = out.baseNotional * out.volumeFactor / 5
  assert.ok(entry >= 2, 'entries must clear the 2 USDT exchange minimum')
  assert.ok(entry * out.blockVolumeRatio >= 2, 'block adds must clear the 2 USDT exchange minimum for every entry')
  assert.ok(configurationCount({...DEFAULTS, ...out}) > 0)
})

test('the live x01 preset runs the static step geometry on the tight ranges and asks every stage for a negative last close', () => {
  const out = validated()
  for (const key of ['strategyTpSteps', 'strategySlRatios']) assert.equal(preset.settings[key], undefined, `${key} belongs to the cost-ratio geometry`)
  assert.equal(out.strategyGeometry, 'steps')
  assert.deepEqual(out.strategyEnabledRanges, ['Micro', 'Minimal', 'Short'])
  assert.equal(out.symbolCount, 80)
  assert.equal(out.symbolSelection, 'volatility')
  for (const stage of EXEC_EVALUATION_STAGES) assert.deepEqual(execLastOutcomes(out.strategyExecWindows[stage]), ['negative'], `${stage} last outcome`)
  const catalog = generateStrategyCatalog('x01', out)
  assert.ok(catalog.length > 0)
  assert.equal(new Set(catalog.map(config => config.id)).size, catalog.length)
  assert.deepEqual([...new Set(catalog.map(config => config.range))].sort(), ['Micro', 'Minimal', 'Short'])
  assert.ok(catalog.every(config => config.stoploss <= config.takeprofit * out.strategyMaxSlTpRatio + 1e-12), 'the stop never exceeds the take-profit limit')
  assert.ok(catalog.length <= 250, `an 80-symbol live runtime keeps its per-symbol catalog lean (${catalog.length} configurations)`)
})
