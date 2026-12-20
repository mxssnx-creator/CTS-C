import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mergeX01LaunchSettings, restrictionFromArgs} from '../scripts/run-x01.mjs'
import {DEFAULTS, validateConfiguration} from '../core/settings-schema'

const args = (...rest: string[]) => ['node', 'run-x01.mjs', ...rest]

test('no restriction flags leave every setting to the preset and the defaults', () => {
  assert.deepEqual(restrictionFromArgs(args('--execute', '--real-money', '--symbols', '80')), {})
})

test('x01 explicit run choices override the preset and retired caps are stripped', () => {
  const merged = mergeX01LaunchSettings(
    {symbolCount: 80, volumeFactor: 0.5, maxOrderNotional: 10, maxOpenNotional: 100, strategyIndicationTypes: ['Signals']},
    {symbolCount: 50, volumeFactor: 0.35, maxOrderNotional: 5},
  )
  assert.equal(merged.symbolCount, 50)
  assert.equal(merged.volumeFactor, 0.35)
  assert.equal('maxOrderNotional' in merged, false)
  assert.equal('maxOpenNotional' in merged, false)
  assert.deepEqual(merged.strategyIndicationTypes, ['Signals'])
})

test('step geometry flags describe whole steps for each range, the trailing grid and the range floors', () => {
  const out = restrictionFromArgs(args('--ranges', 'Micro,Minimal', '--range-tp', 'Micro:2,3,4;Minimal:5,6', '--range-sl', 'Micro:4,6;Minimal:3,8', '--exit-modes', 'fixed,bracket-trail-fixed',
    '--trail-base', '2,4', '--trail-start', '2,4', '--trail-ratios', '0.5', '--step-unit', '0.1', '--range-min-pf', 'Micro=1.05,Minimal=1.1'))
  assert.deepEqual(out, {
    stepUnitPct: 0.1, strategyEnabledRanges: ['Micro', 'Minimal'], strategyExitModes: ['fixed', 'bracket-trail-fixed'],
    strategyRangeTpSteps: {Micro: [2, 3, 4], Minimal: [5, 6]}, strategyRangeSlSteps: {Micro: [4, 6], Minimal: [3, 8]},
    strategyTrailBaseSteps: [2, 4], strategyTrailStartSteps: [2, 4], strategyTrailRatios: [0.5], rangeMinPF: {Micro: 1.05, Minimal: 1.1},
  })
  // The launcher output is accepted by the same validation the settings form and the server use.
  const valid = validateConfiguration({...DEFAULTS, ...out}, {partial: true}) as Record<string, any>
  assert.deepEqual(valid.rangeMinPF, {Micro: 1.05, Minimal: 1.1})
  assert.deepEqual(valid.strategyRangeTpSteps.Micro, [2, 3, 4])
})

test('the legacy cost-ratio flags keep working and select the cost-ratio geometry', () => {
  const out = restrictionFromArgs(args('--ranges', 'Micro,Low-Range', '--tp-steps', '2,3,5', '--sl-ratios', '0.6,1', '--exit-modes', 'fixed'))
  assert.equal(out.strategyGeometry, 'cost-ratio')
  assert.deepEqual(out.strategyTpSteps, [2, 3, 5])
  assert.deepEqual(out.strategySlRatios, [0.6, 1])
  assert.throws(() => restrictionFromArgs(args('--geometry', 'steps', '--tp-steps', '2')), /cost-ratio/)
})

test('malformed geometry flags fail before any order can depend on them', () => {
  assert.throws(() => restrictionFromArgs(args('--geometry', 'both')), /steps or cost-ratio/)
  assert.throws(() => restrictionFromArgs(args('--step-unit', '5')), /must be 0\.1/)
  assert.throws(() => restrictionFromArgs(args('--no-step-costs')), /always include/)
  assert.throws(() => restrictionFromArgs(args('--range-tp', 'Micro:2,x')), /Range:steps/)
  assert.throws(() => restrictionFromArgs(args('--range-tp', 'Micro:0')), /Range:steps/)
  assert.throws(() => restrictionFromArgs(args('--range-min-pf', 'Micro')), /Range=PF/)
})
