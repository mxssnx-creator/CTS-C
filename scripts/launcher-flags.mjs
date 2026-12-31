/**
 * Flag parsing shared by the x01 and x02 launchers. Every function is a pure function of argv (the preset reader aside), so the
 * flags are tested without starting a server.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const flagIn = (argv, name, fallback) => { const i = argv.indexOf(name); return i < 0 ? fallback : Number(argv[i + 1]) }
export const wordIn = (argv, name) => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1] }
// Comma lists for the restricted live configuration, e.g. --types Signals,Inverse --ranges Micro,Minimal --range-tp "Micro:2,3,4" --range-sl "Micro:4,6" --exit-modes fixed,bracket-trail-fixed.
export const listIn = (argv, name, convert = v => v) => { const value = wordIn(argv, name); return value === undefined ? undefined : value.split(',').map(v => convert(v.trim())) }
// "Micro:2,3,4;Minimal:5,6" -> { Micro: [2, 3, 4], Minimal: [5, 6] }: whole step counts for each range (1 step = --step-unit % of the price).
export const rangeStepsIn = (argv, name) => {
  const value = wordIn(argv, name)
  if (value === undefined) return undefined
  return Object.fromEntries(value.split(';').map(part => {
    const [range, steps] = part.split(':')
    const numbers = (steps ?? '').split(',').map(v => Number(v.trim()))
    if (!range?.trim() || !numbers.length || numbers.some(n => !Number.isInteger(n) || n < 1)) throw new Error(`${name} needs Range:steps pairs such as Micro:2,3,4;Minimal:5,6`)
    return [range.trim(), numbers]
  }))
}
// "Micro=1.05,Minimal=1.1" -> { Micro: 1.05, Minimal: 1.1 }: an own minimum PF for those ranges (the others keep the stage minimum).
export const rangeFloorsIn = (argv, name) => {
  const value = wordIn(argv, name)
  if (value === undefined) return undefined
  return Object.fromEntries(value.split(',').map(part => {
    const [range, pf] = part.split('=')
    if (!range?.trim() || !Number.isFinite(Number(pf))) throw new Error(`${name} needs Range=PF pairs such as Micro=1.05,Minimal=1.1`)
    return [range.trim(), Number(pf)]
  }))
}
/**
 * The strategy restriction the launcher flags describe. Static step geometry is the default; the legacy cost-ratio flags
 * (--tp-steps/--sl-ratios) keep working and switch the geometry back to cost ratios.
 */
export function restrictionFromArgs(argv = process.argv) {
  const has = name => argv.includes(name)
  const legacyGeometry = has('--tp-steps') || has('--sl-ratios')
  const geometry = wordIn(argv, '--geometry') ?? (legacyGeometry ? 'cost-ratio' : undefined)
  if (geometry !== undefined && geometry !== 'steps' && geometry !== 'cost-ratio') throw new Error('--geometry must be steps or cost-ratio')
  if (geometry === 'steps' && legacyGeometry) throw new Error('--tp-steps and --sl-ratios belong to --geometry cost-ratio; use --range-tp and --range-sl for step geometry')
  if (has('--no-step-costs')) throw new Error('Price steps always include round-trip costs')
  const stepUnit = has('--step-unit') ? flagIn(argv, '--step-unit') : undefined
  if (stepUnit !== undefined && stepUnit !== 0.1) throw new Error('--step-unit must be 0.1 (percent of the market price per step)')
  const rangeTp = rangeStepsIn(argv, '--range-tp'), rangeSl = rangeStepsIn(argv, '--range-sl'), floors = rangeFloorsIn(argv, '--range-min-pf')
  const lists = [['--types', 'strategyIndicationTypes'], ['--ranges', 'strategyEnabledRanges'], ['--exit-modes', 'strategyExitModes']]
  const numbers = [['--trail-base', 'strategyTrailBaseSteps'], ['--trail-start', 'strategyTrailStartSteps'], ['--trail-ratios', 'strategyTrailRatios'], ['--tp-steps', 'strategyTpSteps'], ['--sl-ratios', 'strategySlRatios']]
  return {
    ...(geometry && { strategyGeometry: geometry }),
    ...(stepUnit !== undefined && { stepUnitPct: stepUnit }),
    ...Object.fromEntries(lists.filter(([name]) => has(name)).map(([name, key]) => [key, listIn(argv, name)])),
    ...(rangeTp && { strategyRangeTpSteps: rangeTp }),
    ...(rangeSl && { strategyRangeSlSteps: rangeSl }),
    ...Object.fromEntries(numbers.filter(([name]) => has(name)).map(([name, key]) => [key, listIn(argv, name, Number)])),
    ...(floors && { rangeMinPF: floors }),
  }
}

/**
 * The symbol universe flags: --symbol-selection volatility|exchange (volatility ranks the contracts by their 24-hour range, the
 * default) and --min-quote-volume N (24-hour traded value in USDT a contract needs to be ranked).
 */
export function universeFromArgs(argv = process.argv) {
  const selection = wordIn(argv, '--symbol-selection')
  if (selection !== undefined && selection !== 'volatility' && selection !== 'exchange') throw new Error('--symbol-selection must be volatility or exchange')
  const minQuoteVolume = argv.includes('--min-quote-volume') ? flagIn(argv, '--min-quote-volume') : undefined
  if (minQuoteVolume !== undefined && !(Number.isFinite(minQuoteVolume) && minQuoteVolume >= 0)) throw new Error('--min-quote-volume must be 0 or a positive USDT amount')
  return { ...(selection !== undefined && { symbolSelection: selection }), ...(minQuoteVolume !== undefined && { symbolMinQuoteVolume: minQuoteVolume }) }
}

/** --preset <file>: a saved settings preset (research-data/*.json, field `settings`). Its values take precedence over the other flags. */
/**
 * --warm-fast: larger history slices and batches, one cold symbol at a time (the pacing the 80-symbol x01 warm-up needs). Explicit
 * CTS_HISTORY_* variables in the environment still win. Without the flag nothing is added and the runtime keeps its own pacing.
 * @param {string[]} [argv]
 * @param {Record<string, string | undefined>} [env]
 */
export function warmPacingFromArgs(argv = process.argv, env = process.env) {
  if (!argv.includes('--warm-fast')) return {}
  return {
    CTS_HISTORY_SLICE_MS: env.CTS_HISTORY_SLICE_MS ?? '300', CTS_HISTORY_BATCH_MAX: env.CTS_HISTORY_BATCH_MAX ?? '64',
    CTS_HISTORY_BATCH_TARGET_MS: env.CTS_HISTORY_BATCH_TARGET_MS ?? '100', CTS_HISTORY_SEQUENTIAL: env.CTS_HISTORY_SEQUENTIAL ?? '1',
  }
}

export function presetFromArgs(argv = process.argv) {
  const file = wordIn(argv, '--preset')
  if (file === undefined) return {}
  const settings = JSON.parse(readFileSync(resolve(file), 'utf8')).settings
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('--preset must contain a settings object')
  return settings
}
