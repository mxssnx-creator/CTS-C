/**
 * Fetch a reproducible 1-minute public-market cohort for the wide offline study.
 * No credentials or order APIs are used. A symbol is admitted only when its full
 * requested history is present, unique, and contiguous; ranked candidates fill
 * gaps so the saved manifest always names the requested number of markets.
 *
 *   node --import tsx scripts/fetch-study-universe.ts --days 40 --symbols 200 --out /tmp/cts-c-200x30
 */
import { createHash } from "node:crypto"
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import { resolve, join } from "node:path"
import { rankByVolatility } from "../core/universe"
import { validateObservedCandles } from "../core/engine"
import type { Candle } from "../core/types"

const HOST = "https://open-api.bingx.com"
const MINUTE = 60_000
const arg = (name: string, fallback: string) => {
  const index = process.argv.indexOf(name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const days = Number(arg("--days", "40"))
const prehistoryDays = Number(arg("--prehistory", "10"))
const desired = Number(arg("--symbols", "200"))
const concurrency = Math.min(16, Math.max(1, Number(arg("--concurrency", "8"))))
const out = resolve(arg("--out", ".data/cts-c-200x30"))
if (!Number.isSafeInteger(days) || days < 2 || days > 90) throw new Error("--days must be an integer from 2 to 90")
if (!Number.isSafeInteger(prehistoryDays) || prehistoryDays < 1 || prehistoryDays >= days) throw new Error("--prehistory must be an integer from 1 to less than --days")
if (!Number.isSafeInteger(desired) || desired < 1 || desired > 500) throw new Error("--symbols must be an integer from 1 to 500")
if (!Number.isSafeInteger(concurrency)) throw new Error("--concurrency must be an integer")

let nextRequestAt = 0
async function request(path: string): Promise<any> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const now = Date.now(), wait = Math.max(0, nextRequestAt - now)
    nextRequestAt = Math.max(now, nextRequestAt) + 35
    if (wait) await sleep(wait)
    try {
      const response = await fetch(HOST + path, { signal: AbortSignal.timeout(25_000) })
      const body = await response.json() as { code?: number; msg?: string; data?: any }
      if (response.ok && body.code === 0) return body.data
      throw new Error(`BingX HTTP ${response.status} ${body.code ?? "?"}: ${body.msg ?? "request failed"}`)
    } catch (error) {
      if (attempt === 5) throw error
      await sleep(Math.min(12_000, 500 * 2 ** attempt))
    }
  }
  throw new Error("Unreachable request retry state")
}

async function main() {
const clock = await request("/openApi/swap/v2/server/time")
const requestedCutoff = arg("--cutoff", "")
let cutoff = requestedCutoff ? Number(requestedCutoff) : Math.floor(Number(clock.serverTime) / MINUTE) * MINUTE
const barCount = days * 1440
await mkdir(out, { recursive: true })
// Resume a partial study only from a shared, full-length endpoint. This keeps
// already verified tapes and fetches missing markets against the exact same clock.
if (!requestedCutoff) {
  const cachedFiles = (await readdir(out)).filter(file => file.endsWith(".json") && file !== "manifest.json")
  const endpoints = new Map<number, number>()
  for (const file of cachedFiles) {
    try {
      const candles = JSON.parse(await readFile(join(out, file), "utf8")) as Candle[]
      if (candles.length === barCount && candles.length > 0) {
        const end = Number(candles[candles.length - 1].timestamp)
        endpoints.set(end, (endpoints.get(end) ?? 0) + 1)
      }
    } catch { /* Invalid/partial tapes are ignored and overwritten after refetch. */ }
  }
  const shared = [...endpoints].sort((a, b) => b[1] - a[1])[0]
  if (shared) cutoff = shared[0]
}
if (!Number.isSafeInteger(cutoff) || cutoff <= 0 || cutoff % MINUTE !== 0) throw new Error("--cutoff must be a minute-aligned epoch in milliseconds")
const start = cutoff - barCount * MINUTE
const [contracts, rawTickers] = await Promise.all([
  request("/openApi/swap/v2/quote/contracts"), request("/openApi/swap/v2/quote/ticker"),
])
const allowed = (contracts as any[]).filter(row => /^[A-Z0-9]+-USDT$/.test(row.symbol) &&
  String(row.apiStateOpen ?? "true") !== "false" && String(row.status) !== "2" && Number(row.launchTime) <= start)
  .map(row => row.symbol as string)
const tickers = (rawTickers as any[]).map(row => ({
  symbol: String(row.symbol), lastPrice: Number(row.lastPrice), highPrice: Number(row.highPrice),
  lowPrice: Number(row.lowPrice), quoteVolume: Number(row.quoteVolume),
}))
const ranked = rankByVolatility(tickers, allowed, { count: allowed.length })
if (ranked.length < desired) throw new Error(`Only ${ranked.length} mature, ranked contracts are available; ${desired} requested`)

process.stderr.write(`candidate universe ${ranked.length}; fetching ${desired} contiguous ${days}-day tapes with ${concurrency} workers\n`)
type Result = { symbol: string; candles: Candle[]; requests: number; quoteVolume: number; rangePct: number; sha256: string }
async function fetchOne(symbol: string): Promise<Result> {
  const ticker = tickers.find(item => item.symbol === symbol)
  try {
    const cached = JSON.parse(await readFile(join(out, `${symbol}.json`), "utf8")) as Candle[]
    if (cached.length === barCount && cached[0]?.timestamp === start + MINUTE && cached.at(-1)?.timestamp === cutoff) {
      validateObservedCandles(cached)
      const rangePct = ticker && ticker.lastPrice > 0 ? (ticker.highPrice - ticker.lowPrice) / ticker.lastPrice * 100 : 0
      return { symbol, candles: cached, requests: 0, quoteVolume: ticker?.quoteVolume ?? 0,
        rangePct, sha256: createHash("sha256").update(JSON.stringify(cached)).digest("hex") }
    }
  } catch { /* Missing/invalid cache: fetch from the venue below. */ }
  const rows = new Map<number, Candle>()
  let end = cutoff - 1, requestCount = 0
  while (rows.size < barCount) {
    const batch = await request(`/openApi/swap/v3/quote/klines?symbol=${encodeURIComponent(symbol)}&interval=1m&limit=1000&endTime=${end}`) as any[]
    requestCount++
    if (!Array.isArray(batch) || !batch.length) break
    for (const raw of batch) {
      const time = Number(raw.time)
      if (time >= start && time + MINUTE <= cutoff) rows.set(time + MINUTE, {
        timestamp: time + MINUTE, open: Number(raw.open), high: Number(raw.high), low: Number(raw.low),
        close: Number(raw.close), volume: Number(raw.volume),
      })
    }
    const oldest = Math.min(...batch.map(raw => Number(raw.time)))
    if (!Number.isFinite(oldest) || oldest <= start || oldest >= end) break
    end = oldest - 1
  }
  const candles = [...rows.values()].sort((a, b) => a.timestamp - b.timestamp)
  if (candles.length !== barCount) throw new Error(`received ${candles.length}/${barCount} candles`)
  for (let index = 1; index < candles.length; index++) {
    if (candles[index].timestamp - candles[index - 1].timestamp !== MINUTE) throw new Error(`gap at ${new Date(candles[index].timestamp).toISOString()}`)
  }
  validateObservedCandles(candles)
  const rangePct = ticker && ticker.lastPrice > 0 ? (ticker.highPrice - ticker.lowPrice) / ticker.lastPrice * 100 : 0
  return { symbol, candles, requests: requestCount, quoteVolume: ticker?.quoteVolume ?? 0, rangePct,
    sha256: createHash("sha256").update(JSON.stringify(candles)).digest("hex") }
}

const completed = new Map<string, Result>()
let cursor = 0
while (completed.size < desired && cursor < ranked.length) {
  const wave = ranked.slice(cursor, cursor + Math.min(concurrency, desired - completed.size)); cursor += wave.length
  const results = await Promise.all(wave.map(async symbol => {
    try {
      const result = await fetchOne(symbol)
      process.stderr.write(`${symbol}: ${result.candles.length} contiguous candles, ${result.requests} pages\n`)
      return result
    } catch (error) {
      process.stderr.write(`${symbol}: skipped (${error instanceof Error ? error.message : "history request failed"})\n`)
      return null
    }
  }))
  for (const result of results) if (result) {
    completed.set(result.symbol, result)
    await writeFile(join(out, `${result.symbol}.json`), JSON.stringify(result.candles))
  }
}
const symbols = ranked.filter(symbol => completed.has(symbol)).slice(0, desired)
if (symbols.length !== desired) throw new Error(`Only ${symbols.length}/${desired} complete tapes were collected; no complete manifest was written`)
const manifest = { venue: "BingX public perpetual market data", interval: "1m", days, barsPerSymbol: barCount,
  prehistoryDays, scoredDays: days - prehistoryDays, start: new Date(start + MINUTE).toISOString(), end: new Date(cutoff).toISOString(),
  cutoff, fetchedAt: new Date().toISOString(), selection: "24-hour volatility, minimum liquidity and mature listing; no return screening",
  symbols: symbols.map(symbol => {
    const result = completed.get(symbol)!
    return { symbol, quoteVolume: result.quoteVolume, rangePct: result.rangePct, pages: result.requests, sha256: result.sha256 }
  }) }
await writeFile(join(out, "manifest.json"), JSON.stringify(manifest, null, 2))
process.stderr.write(`saved manifest: ${symbols.length} symbols, ${barCount.toLocaleString()} candles each, ${new Date(start + MINUTE).toISOString()} .. ${new Date(cutoff).toISOString()}\n`)
}
main().catch(error => { console.error(error); process.exitCode = 1 })
