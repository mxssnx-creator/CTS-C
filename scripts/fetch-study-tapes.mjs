/**
 * Fetch a synchronized, closed 1-minute BingX study tape for the paper replay.
 * Public market data only; this script does not read credentials or place orders.
 *
 *   NODE_USE_ENV_PROXY=1 node --import tsx scripts/fetch-study-tapes.mjs --out research-data/study/tapes --days 13 --count 100
 */
import { mkdir, rename, writeFile } from "node:fs/promises"
import { resolve, join } from "node:path"
import { rankByVolatility } from "../core/universe.ts"

const arg = (name, fallback) => {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : fallback
}
const host = "https://open-api.bingx.com"
const out = resolve(arg("--out", "research-data/study/tapes"))
const days = Number(arg("--days", "13"))
const count = Number(arg("--count", "100"))
const concurrency = Number(arg("--concurrency", "4"))
const pauseMs = Number(arg("--pause-ms", "180"))
const minQuoteVolume = Number(arg("--min-quote-volume", "1000000"))
if (![days, count, concurrency, pauseMs, minQuoteVolume].every(Number.isFinite) ||
    !Number.isInteger(days) || days < 1 || !Number.isInteger(count) || count < 1 ||
    !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8 || pauseMs < 0 || minQuoteVolume < 0) {
  throw new Error("Invalid tape-study options")
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function get(path) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(host + path, { signal: AbortSignal.timeout(25000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const body = await response.json()
      if (body.code === 0) return body.data
      throw new Error(`BingX ${body.code} ${body.msg}`)
    } catch (error) {
      if (attempt >= 5) throw error
      await sleep(500 * (attempt + 1))
    }
  }
}

const [contracts, tickers, clock] = await Promise.all([
  get("/openApi/swap/v2/quote/contracts"),
  get("/openApi/swap/v2/quote/ticker"),
  get("/openApi/swap/v2/server/time"),
])
const cutoff = Math.floor(Number(clock.serverTime) / 60_000) * 60_000
const bars = days * 1_440
const start = cutoff - bars * 60_000
const launch = new Map(contracts.map(row => [row.symbol, Number(row.launchTime || 0)]))
const tradable = contracts
  .filter(row => /^[A-Z0-9]+-USDT$/.test(row.symbol) &&
    !/^NC[A-Z]{2}/.test(row.symbol) &&
    String(row.apiStateOpen ?? "true") !== "false" && String(row.status) !== "2" &&
    (!launch.get(row.symbol) || launch.get(row.symbol) <= start))
  .map(row => row.symbol)
const ranked = rankByVolatility(tickers.map(row => ({
  symbol: row.symbol, lastPrice: Number(row.lastPrice), highPrice: Number(row.highPrice),
  lowPrice: Number(row.lowPrice), quoteVolume: Number(row.quoteVolume),
})), tradable, { count: tradable.length, minQuoteVolume })
const symbols = ranked.slice(0, count)
if (symbols.length !== count) throw new Error(`Only ${symbols.length} eligible contracts for requested count ${count}`)
await mkdir(out, { recursive: true })

const jobs = [...symbols]
const completed = []
const failures = []
async function fetchSymbol(symbol) {
  const rows = new Map()
  let end = cutoff - 1
  while (rows.size < bars) {
    const batch = await get(`/openApi/swap/v3/quote/klines?symbol=${symbol}&interval=1m&limit=1440&endTime=${end}`)
    if (!Array.isArray(batch) || !batch.length) break
    for (const bar of batch) {
      const time = Number(bar.time)
      if (!Number.isSafeInteger(time) || time < start || time + 60_000 > cutoff) continue
      const candle = {
        timestamp: time + 60_000,
        open: Number(bar.open), high: Number(bar.high), low: Number(bar.low),
        close: Number(bar.close), volume: Number(bar.volume),
      }
      if (Object.values(candle).some(value => !Number.isFinite(value)) ||
          candle.open <= 0 || candle.close <= 0 || candle.high < Math.max(candle.open, candle.close) ||
          candle.low > Math.min(candle.open, candle.close) || candle.volume < 0) {
        throw new Error(`${symbol} has an invalid candle at ${time}`)
      }
      rows.set(time, candle)
    }
    const oldest = Math.min(...batch.map(bar => Number(bar.time)))
    if (oldest <= start || oldest >= end) break
    end = oldest - 1
    if (pauseMs) await sleep(pauseMs)
  }
  const candles = [...rows.values()].sort((a, b) => a.timestamp - b.timestamp)
  if (candles.length !== bars) throw new Error(`${symbol} expected ${bars} candles, got ${candles.length}`)
  for (let index = 0; index < candles.length; index++) {
    if (candles[index].timestamp !== start + (index + 1) * 60_000) {
      throw new Error(`${symbol} has a missing or misaligned 1-minute candle at index ${index}`)
    }
  }
  const path = join(out, `${symbol}.json`)
  const temp = path + ".part"
  await writeFile(temp, JSON.stringify(candles))
  await rename(temp, path)
  return { symbol, candles: candles.length, firstClose: candles[0].timestamp, lastClose: candles.at(-1).timestamp }
}

await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
  while (jobs.length) {
    const symbol = jobs.shift()
    try {
      completed.push(await fetchSymbol(symbol))
      process.stderr.write(`${completed.length}/${count} ${symbol}\n`)
    } catch (error) {
      failures.push({ symbol, error: String(error) })
      process.stderr.write(`FAILED ${symbol}: ${String(error)}\n`)
    }
  }
}))
if (failures.length || completed.length !== count) {
  throw new Error(`Study tape incomplete: ${completed.length}/${count} complete; ${failures.length} failed`)
}
completed.sort((a, b) => a.symbol.localeCompare(b.symbol))
const manifest = {
  venue: "BingX perpetual swaps",
  endpoint: "/openApi/swap/v3/quote/klines",
  interval: "1m",
  days,
  barsPerSymbol: bars,
  requestedSymbols: count,
  ranking: `rankByVolatility; minimum 24h quote volume ${minQuoteVolume} USDT; contracts launched before the tape start`,
  serverTime: Number(clock.serverTime),
  startOpenTime: start,
  firstClose: start + 60_000,
  lastClose: cutoff,
  symbols: completed,
  fetchedAt: new Date().toISOString(),
}
await writeFile(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n")
process.stderr.write(`Saved ${completed.length} synchronized tapes (${bars} bars each) to ${out}\n`)
