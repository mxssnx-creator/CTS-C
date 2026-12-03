import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {configurationCount, DEFAULTS, validateConfiguration} from '../core/settings-schema'

const preset = JSON.parse(readFileSync(join(process.cwd(), 'research-data/x01-live-working-preset.json'), 'utf8')) as {settings: Record<string, unknown>}

test('the live x01 preset validates and keeps its sizing: factor-based entries, no order cap, no position limit', () => {
  const out = validateConfiguration({...DEFAULTS, ...preset.settings}, {partial: true}) as Record<string, any>
  assert.equal(Number(out.volumeFactor), Number(preset.settings.volumeFactor))
  assert.equal(out.maxOrderNotional, 0, 'order cap must stay disabled when the factor sets the size')
  assert.equal(out.maxOpenNotional, 0, 'open exposure must not be limited by default')
  const entry = out.baseNotional * out.volumeFactor / 5
  assert.ok(entry >= 2, 'entries must clear the 2 USDT exchange minimum')
  assert.ok(entry * out.blockVolumeRatio >= 2, 'block adds must clear the 2 USDT exchange minimum for every entry')
  assert.ok(configurationCount({...DEFAULTS, ...out}) > 0)
})
