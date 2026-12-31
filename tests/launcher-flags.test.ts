import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {presetFromArgs, restrictionFromArgs, universeFromArgs, warmPacingFromArgs} from '../scripts/launcher-flags.mjs'
import {restrictionFromArgs as x01Restriction} from '../scripts/run-x01.mjs'

const args = (...rest: string[]) => ['node', 'launcher.mjs', ...rest]

test('both launchers share one restriction parser', () => {
  assert.equal(x01Restriction, restrictionFromArgs)
})

test('the universe flags select the ranking and its liquidity floor, and say nothing when not given', () => {
  assert.deepEqual(universeFromArgs(args('--execute')), {})
  assert.deepEqual(universeFromArgs(args('--symbol-selection', 'exchange', '--min-quote-volume', '250000')), {symbolSelection: 'exchange', symbolMinQuoteVolume: 250_000})
  assert.deepEqual(universeFromArgs(args('--symbol-selection', 'volatility')), {symbolSelection: 'volatility'})
  assert.deepEqual(universeFromArgs(args('--min-quote-volume', '0')), {symbolMinQuoteVolume: 0}, '0 turns the liquidity floor off')
  assert.throws(() => universeFromArgs(args('--symbol-selection', 'random')), /volatility or exchange/)
  assert.throws(() => universeFromArgs(args('--min-quote-volume', '-5')), /min-quote-volume/)
  assert.throws(() => universeFromArgs(args('--min-quote-volume', 'lots')), /min-quote-volume/)
})

test('a preset file supplies the settings object and nothing else', () => {
  const dir = mkdtempSync(join(tmpdir(), 'launcher-flags-'))
  try {
    const good = join(dir, 'good.json'), bad = join(dir, 'bad.json'), array = join(dir, 'array.json')
    writeFileSync(good, JSON.stringify({name: 'x', settings: {symbolCount: 7, maxOrderNotional: 0}}))
    writeFileSync(bad, JSON.stringify({name: 'x'}))
    writeFileSync(array, JSON.stringify({settings: [1]}))
    assert.deepEqual(presetFromArgs(args('--preset', good)), {symbolCount: 7, maxOrderNotional: 0})
    assert.deepEqual(presetFromArgs(args('--execute')), {})
    assert.throws(() => presetFromArgs(args('--preset', bad)), /settings object/)
    assert.throws(() => presetFromArgs(args('--preset', array)), /settings object/)
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('--warm-fast sets the history pacing for both launchers and an explicit variable wins', () => {
  assert.deepEqual(warmPacingFromArgs(args('--execute'), {}), {}, 'no flag, no pacing: the runtime keeps its own')
  assert.deepEqual(warmPacingFromArgs(args('--warm-fast'), {}), {
    CTS_HISTORY_SLICE_MS: '300', CTS_HISTORY_BATCH_MAX: '64', CTS_HISTORY_BATCH_TARGET_MS: '100', CTS_HISTORY_SEQUENTIAL: '1',
  })
  assert.equal(warmPacingFromArgs(args('--warm-fast'), {CTS_HISTORY_BATCH_MAX: '16'}).CTS_HISTORY_BATCH_MAX, '16')
  assert.equal(warmPacingFromArgs(args('--warm-fast'), {CTS_HISTORY_SEQUENTIAL: '0'}).CTS_HISTORY_SEQUENTIAL, '0')
})
