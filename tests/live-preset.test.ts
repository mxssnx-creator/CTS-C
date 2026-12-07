import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {generateStrategyCatalog} from '../core/catalog'
import {EXEC_EVALUATION_STAGES, execLastOutcomes} from '../core/last-n-grid'
import {configurationCount, DEFAULTS, validateConfiguration} from '../core/settings-schema'

const preset = JSON.parse(readFileSync(join(process.cwd(), 'research-data/x01-live-working-preset.json'), 'utf8')) as {settings: Record<string, any>}
const validated = () => validateConfiguration({...DEFAULTS, ...preset.settings}, {partial: true}) as Record<string, any>

test('the live x01 preset validates with wallet-scaled sizing and no retired notional caps', () => {
  const out = validated()
  assert.equal(Number(out.volumeFactor), Number(preset.settings.volumeFactor))
  assert.equal('maxOrderNotional' in out, false)
  assert.equal('maxOpenNotional' in out, false)
  const entry = out.baseNotional * out.volumeFactor / 5
  assert.ok(entry < 2, 'the low requested factor intentionally remains below the common minimum before venue normalization')
  assert.equal(out.historyCandles, 20 * 1440)
  assert.ok(entry * out.blockVolumeRatio < 2, 'low-factor Block adds are subject to venue minimum rejection')
  assert.ok(configurationCount({...DEFAULTS, ...out}) > 0)
})

test('the live x01 preset runs the static step geometry on the tight ranges and asks every stage for a negative last close', () => {
  const out = validated()
  for (const key of ['strategyTpSteps', 'strategySlRatios']) assert.equal(preset.settings[key], undefined, `${key} belongs to the cost-ratio geometry`)
  assert.equal(out.strategyGeometry, 'steps')
  assert.deepEqual(out.strategyEnabledRanges, ['Micro', 'Minimal', 'Short'])
  assert.equal(out.symbolCount, 60)
  assert.equal(out.symbolSelection, 'volatility')
  for (const stage of EXEC_EVALUATION_STAGES) assert.deepEqual(execLastOutcomes(out.strategyExecWindows[stage]), ['negative'], `${stage} last outcome`)
  const catalog = generateStrategyCatalog('x01', out)
  assert.ok(catalog.length > 0)
  assert.equal(new Set(catalog.map(config => config.id)).size, catalog.length)
  assert.deepEqual([...new Set(catalog.map(config => config.range))].sort(), ['Micro', 'Minimal', 'Short'])
  assert.ok(catalog.every(config => config.stoploss <= config.takeprofit * out.strategyMaxSlTpRatio + 1e-12), 'the stop never exceeds the take-profit limit')
  assert.ok(catalog.length <= 250, `a 50-symbol live runtime keeps its per-symbol catalog lean (${catalog.length} configurations)`)
})
