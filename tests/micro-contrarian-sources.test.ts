import assert from 'node:assert/strict'
import {test} from 'node:test'
import {portedStates, entryOnsets} from '../shared/cts-indications/index.ts'
import {INDICATIONS} from '../shared/cts-indications/origin/indications/registry.ts'
import {MICRO_CONTRARIAN_SOURCES, RESEARCH_TACTIC_SOURCES, isResearchTacticSource, supportsTacticTimeframe} from '../shared/cts-indications/research-sources'
import {generateStrategyCatalog} from '../core/catalog'
import {DEFAULTS, configurationCount, validateConfiguration} from '../core/settings-schema'

const ids = MICRO_CONTRARIAN_SOURCES.map(source => source.id)

/** Deterministic one-minute series with a calm drift, bursts of activity and sudden spikes, so the fade families have something to fade. */
function volatileBars(count: number) {
  let seed = 7, price = 100
  const next = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296
  const t0 = Date.UTC(2026, 10, 1)
  return Array.from({length: count}, (_, i) => {
    const burst = i % 97 < 8 ? 6 : 1, shock = i % 211 === 210 ? (next() < .5 ? -1 : 1) * 2.8 : 0
    const open = price, move = ((next() - .5) * .16 * burst) + shock * .3
    price = Math.max(1, price * (1 + move / 100))
    const wick = next() * .12 * burst
    return {timestamp: t0 + i * 60_000, open, high: Math.max(open, price) * (1 + wick / 100), low: Math.min(open, price) * (1 - wick / 100), close: price, volume: 100 + next() * 400 * burst}
  })
}

test('the micro-contrarian family is a curated, unique list of vendored registry sources on the 1, 5 and 15 minute lanes', () => {
  assert.ok(ids.length >= 10)
  assert.equal(new Set(ids).size, ids.length)
  const registry = new Set(INDICATIONS.map(source => source.id))
  for (const id of ids) {
    assert.ok(registry.has(id), `${id} must exist in the vendored registry`)
    assert.ok(isResearchTacticSource(id), id)
    for (const minutes of [1, 5, 15]) assert.ok(supportsTacticTimeframe(id, minutes), `${id} ${minutes}m`)
    assert.ok(!supportsTacticTimeframe(id, 60), `${id} is a minute-scale source`)
  }
  assert.equal(RESEARCH_TACTIC_SOURCES.filter(source => ids.includes(source.id)).length, ids.length, 'each id is exposed exactly once as a Tactic source')
  for (const source of MICRO_CONTRARIAN_SOURCES) assert.ok(!/peer|market|lag/.test(source.id), `${source.id} needs no peer symbol`)
})

test('they fire on a volatile series and never look ahead: a prefix of the series gives the same states', () => {
  const bars = volatileBars(900), full = portedStates('ASSET-USDT', 1, bars, ids), prefix = portedStates('ASSET-USDT', 1, bars.slice(0, 500), ids)
  let firing = 0
  for (const id of ids) {
    assert.ok(full.available[id], id)
    assert.deepEqual(prefix.states[id], full.states[id].slice(0, 500), `${id} must be causal`)
    if (entryOnsets(full.states[id]).some(side => side !== 0)) firing++
  }
  assert.ok(firing >= Math.ceil(ids.length / 2), `most sources must fire on a bursty series (${firing} of ${ids.length})`)
})

test('a Tactic catalog of these sources gives each of them its own configurations in the tight ranges', () => {
  const settings = validateConfiguration({...DEFAULTS, strategyIndicationTypes: ['Tactic'], strategyIndicationSources: ids, strategyEnabledRanges: ['Micro', 'Minimal', 'Short'], strategyExitModes: ['fixed']})
  const configs = generateStrategyCatalog('test', settings)
  assert.equal(configs.length, configurationCount(settings))
  assert.equal(new Set(configs.map(config => config.id)).size, configs.length)
  for (const id of ids) for (const range of ['Micro', 'Minimal', 'Short']) assert.ok(configs.some(config => config.indicationSourceId === id && config.range === range), `${id} ${range}`)
})
