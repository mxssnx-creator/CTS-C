/** Explicitly start the long-lived VST runtime and retain a local status record. */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, closeSync, chmodSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { createServer } from 'node:net'
import { loadEnvFile } from 'node:process'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { MIN_WARMUP_CANDLES, MAX_WARMUP_CANDLES, validWarmupCount } from '../core/history-policy.mjs'
import { pollPause } from '../core/poll-pause.mjs'
import { restrictionFromArgs, universeFromArgs, presetFromArgs, warmPacingFromArgs, flagIn } from './launcher-flags.mjs'

/** 120 s; a large checkpoint restores slower (1.8 GB took 231 s), so `CTS_STARTUP_TIMEOUT_MS` may raise it, never lower it. */
export const STARTUP_REQUEST_TIMEOUT = Math.max(120_000, Math.min(1_800_000, Number(process.env.CTS_STARTUP_TIMEOUT_MS) || 0))
export const OBSERVATION_REQUEST_TIMEOUT = 30_000
// Leave four days inside the VST endpoint's observed 14-day 1m history horizon
// so the first backward page does not begin before data is available.
export const DEFAULT_X02_WARMUP_CANDLES = 10 * 1440
export function historyCandlesFromArgs(argv = process.argv) {
  const historyIndex = argv.indexOf('--history-candles')
  const historyCandles = historyIndex < 0 ? DEFAULT_X02_WARMUP_CANDLES : Number(argv[historyIndex + 1])
  if (!validWarmupCount(historyCandles)) throw new Error(`--history-candles must be ${MIN_WARMUP_CANDLES}..${MAX_WARMUP_CANDLES}`)
  return historyCandles
}
export class RunnerRequestError extends Error {
  constructor(context, status, code) {
    super(`${context}: HTTP ${status}${code ? ` (${code})` : ''}`)
    this.status = status
    this.code = code
  }
}
export function createRequester(origin, password, fetcher = fetch) {
  let cookie = ''
  async function request(path, body, options = {}, retried = false) {
    const timeoutMs = options.timeoutMs ?? OBSERVATION_REQUEST_TIMEOUT
    const action = ['save-settings', 'start-x02', 'pause-x02', 'configure-x02'].includes(body?.action) ? ` [${body.action}]` : ''
    const context = `${body === undefined ? 'GET' : 'POST'} ${path}${action}`
    let response
    try {
      response = await fetcher(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      // Preserve action context without printing fetch errors, URLs or account data.
      throw new Error(`${context}: ${error?.name === 'TimeoutError' || error?.name === 'AbortError' ? `request timed out after ${timeoutMs}ms` : 'transport failed; action outcome is unconfirmed'}`)
    }
    if (response.status === 401 && cookie && path !== '/api/auth/login' && !retried) {
      await response.body?.cancel()
      await authenticate(options)
      return request(path, body, options, true)
    }
    // Read only the allowlisted conflict code; never copy response bodies to logs.
    if (!response.ok) {
      let code
      if (response.status === 409) {
        try { if ((await response.json()).code === 'RUNTIME_OWNED') code = 'RUNTIME_OWNED' } catch { /* Not an explicit ownership conflict. */ }
      } else await response.body?.cancel()
      throw new RunnerRequestError(context, response.status, code)
    }
    let result
    try { result = await response.json() } catch { throw new Error(`${context}: invalid JSON response; action outcome is unconfirmed`) }
    return { response, result }
  }
  async function authenticate(options = {}) {
    const login = await request('/api/auth/login', { password }, options)
    const nextCookie = login.response.headers.get('set-cookie')?.split(';')[0]
    if (!nextCookie || !/^cts_session=[a-f0-9]{64}$/.test(nextCookie)) throw new Error('POST /api/auth/login: no valid session cookie')
    cookie = nextCookie
  }
  return { request, authenticate }
}

export async function waitForReady({ request, canContinue, sleep, now = Date.now }) {
  const deadline = now() + STARTUP_REQUEST_TIMEOUT
  while (canContinue()) {
    const remaining = deadline - now()
    if (remaining <= 0) throw new Error(`GET /api/health: server did not become ready within ${STARTUP_REQUEST_TIMEOUT / 1000} seconds`)
    try {
      const health = await request('/api/health', undefined, { timeoutMs: remaining })
      if (health.result.ready === true && health.result.application === 'CTS-C') return
    } catch { /* Health reads have no side effects and may retry until ready. */ }
    await sleep(Math.min(200, Math.max(0, deadline - now())))
  }
  throw new Error('GET /api/health: startup canceled or server exited')
}
export async function saveInitialSettings(request, settings, { sleep, now = Date.now, canContinue = () => true }) {
  let ownershipDeadline
  for (;;) {
    if (!canContinue()) throw new Error('POST /api/terminal [save-settings]: startup canceled or server exited')
    const remaining = ownershipDeadline === undefined ? STARTUP_REQUEST_TIMEOUT : ownershipDeadline - now()
    if (remaining <= 0) throw new Error('POST /api/terminal [save-settings]: runtime ownership unavailable after 60 seconds')
    try { return await request('/api/terminal', { action: 'save-settings', settings }, { timeoutMs: remaining }) }
    catch (error) {
      // This exact response guarantees the lease guard refused before any mutation.
      if (!(error instanceof RunnerRequestError) || error.status !== 409 || error.code !== 'RUNTIME_OWNED') throw error
      ownershipDeadline ??= now() + 60_000
      await sleep(Math.min(1000, Math.max(0, ownershipDeadline - now())))
    }
  }
}

export function childIsRunning(child) { return child.exitCode === null && child.signalCode === null }
export function childCompletion(child) {
  // Install listeners immediately after spawn; signal exits also leave exitCode null.
  return new Promise(resolve => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
    child.once('error', error => resolve({ error }))
  })
}
export async function stopChild(child, completion) {
  if (childIsRunning(child)) child.kill('SIGTERM')
  await completion
}
export async function assertPortAvailable(port) {
  const probe = createServer()
  await new Promise((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(port, '127.0.0.1', () => probe.close(error => error ? reject(error) : resolve()))
  })
}
export function writeObservation(directory, status) {
  const target = join(directory, 'x02-runtime-observation.json')
  const temporary = `${target}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(status, null, 2), { mode: 0o600, flag: 'wx' })
    renameSync(temporary, target)
  } finally { if (existsSync(temporary)) unlinkSync(temporary) }
}
export async function observeRuntime({ request, isRunning, isStopping, publish, sleep, warn }) {
  while (!isStopping()) {
    if (!isRunning()) throw new Error('Server stopped unexpectedly; inspect runtime-server.log')
    const began = performance.now()
    try {
      const { result } = await request('/api/terminal')
      if (!isStopping()) publish(result)
    } catch {
      if (isStopping()) break
      if (!isRunning()) throw new Error('Server stopped unexpectedly; inspect runtime-server.log')
      // Observation/auth/network failures must not terminate the trading server.
      warn('Status observation unavailable; retrying')
    }
    if (!isStopping()) await sleep(pollPause(performance.now() - began))
  }
}

export async function runX02() {
  if (!process.argv.includes('--execute')) throw new Error('Pass --execute to start the authorized x02 VST runtime')
  for (const file of ['.env.local', '.env']) if (existsSync(file)) loadEnvFile(file)
  if (!process.env.CTS_ADMIN_PASSWORD || process.env.CTS_ADMIN_PASSWORD.length < 12) throw new Error('CTS_ADMIN_PASSWORD of at least 12 characters is required')
  const dataDir = resolve(process.env.CTS_DATA_DIR || '.data')
  mkdirSync(dataDir, { recursive: true, mode: 0o700 }); chmodSync(dataDir, 0o700)
  const port = Number(process.env.PORT || '3001')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535')
  // Refuse an existing listener before sending either credentials or start actions.
  await assertPortAvailable(port)
  const origin = `http://127.0.0.1:${port}`
  const logPath = join(dataDir, 'runtime-server.log'), log = openSync(logPath, 'a', 0o600)
  chmodSync(logPath, 0o600)
  const child = spawn(process.execPath, ['scripts/start-server.mjs'], { env: { ...process.env, ...warmPacingFromArgs(), CTS_DATA_DIR: dataDir, CTS_HOST: '127.0.0.1', PORT: String(port) }, stdio: ['ignore', log, log] })
  const completion = childCompletion(child)
  closeSync(log)
  let stopping = false, lastReported = ''
  const stop = () => { stopping = true; if (childIsRunning(child)) child.kill('SIGTERM') }
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop)
  const { request, authenticate } = createRequester(origin, process.env.CTS_ADMIN_PASSWORD)
  const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
  try {
    const canContinue = () => !stopping && childIsRunning(child)
    await waitForReady({ request, canContinue, sleep })
    if (!canContinue()) return
    await authenticate({ timeoutMs: STARTUP_REQUEST_TIMEOUT })
    if (!canContinue()) return
    const symbolsIndex=process.argv.indexOf('--symbols'),symbolCount=symbolsIndex<0?50:Number(process.argv[symbolsIndex+1])
    if(!Number.isInteger(symbolCount)||symbolCount<1||symbolCount>500)throw new Error('--symbols must be 1..500')
    const historyCandles = historyCandlesFromArgs()
    // Run choices (the same flags as the x01 launcher): --volume-factor (default .01, applied to the verified wallet balance / 5),
    // the strategy restriction flags (--ranges, --range-tp, --exit-modes, ...), --symbol-selection,
    // --min-quote-volume and --preset <file> (settings, applied last). Without restriction flags the full saved catalog runs. Everything else is kept.
    const volumeFactor = flagIn(process.argv, '--volume-factor', .01)
    if (!(volumeFactor > 0 && volumeFactor <= 100)) throw new Error('--volume-factor must be above 0 and at most 100')
    const restriction = restrictionFromArgs(), universe = universeFromArgs(), preset = presetFromArgs()
    const initialSettings = { symbolCount, historyCandles, volumeFactor, ...restriction, ...universe, ...preset }
    delete initialSettings.maxOrderNotional
    delete initialSettings.maxOpenNotional
    await saveInitialSettings(request, initialSettings, { sleep, canContinue })
    if (!canContinue()) return
    await request('/api/terminal', { action: 'start-x02' }, { timeoutMs: STARTUP_REQUEST_TIMEOUT })
    await observeRuntime({ request, isRunning: () => childIsRunning(child), isStopping: () => stopping, sleep, warn: message => console.error(message), publish: s => {
      const status = { checkedAt: new Date().toISOString(), environment: 'BingX VST', runtime: s.readiness, connection: s.connections.find(c=>c.id==='bingx-x02'), symbols: s.engine.symbolCount, configurations: s.engine.catalogCount, processedCandles: s.engine.processedCandles, stages: s.stages,coordinationStats:s.coordinationStats, execution: s.execution.summary }
      writeObservation(dataDir, status)
      const key = JSON.stringify([s.readiness.status, Math.floor(s.engine.processedCandles / 10000), s.execution.summary.ownedLots])
      if (key !== lastReported) {
        console.log(JSON.stringify({ at: status.checkedAt, status: s.readiness.status, symbols: status.symbols, configurations: status.configurations, processedCandles: status.processedCandles, ownedExchangeLots: s.execution.summary.ownedLots }))
        lastReported = key
      }
    } })
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, stop)
    await stopChild(child, completion)
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runX02().catch(error => { console.error(error.message); process.exitCode = 1 })
}
