/**
 * Public BingX 1-minute candles for a longer, wider paper screen. No credentials, no orders.
 *   node --import tsx scripts/fetch-long-universe.mjs [days] [endDaysAgo] [outDir] [SYMBOL,SYMBOL...]
 *
 * An `endDaysAgo` before the tape a book was chosen on gives an independent window.
 */
import { mkdir, writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { rankByVolatility } from "../core/universe.ts"

const DAYS = Number(process.argv[2] ?? 60)
const END_DAYS_AGO = Number(process.argv[3] ?? 0)
if (!Number.isInteger(DAYS) || DAYS < 1 || !Number.isInteger(END_DAYS_AGO) || END_DAYS_AGO < 0) throw new Error("Invalid days")
const COUNT = 40
const OUT = resolve(process.argv[4] ?? ".data/reports/long-book/candles")
const HOST = "https://open-api.bingx.com"
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

async function get(path) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(HOST + path, { signal: AbortSignal.timeout(20000) })
      const body = await response.json()
      if (body.code === 0) return body.data
      throw new Error(`BingX ${body.code} ${body.msg}`)
    } catch (error) {
      if (attempt >= 5) throw error
      await sleep(600 * (attempt + 1))
    }
  }
}

const contracts = await get("/openApi/swap/v2/quote/contracts")
const tradable = contracts
  .filter((row) => /^[A-Z0-9]+-USDT$/.test(row.symbol) && String(row.apiStateOpen ?? "true") !== "false" && String(row.status) !== "2")
  .map((row) => row.symbol)
const tickers = (await get("/openApi/swap/v2/quote/ticker")).map((row) => ({
  symbol: row.symbol,
  lastPrice: Number(row.lastPrice),
  highPrice: Number(row.highPrice),
  lowPrice: Number(row.lowPrice),
  quoteVolume: Number(row.quoteVolume),
}))
const symbols = process.argv[5]?.split(",").filter(Boolean) ?? rankByVolatility(tickers, tradable, { count: COUNT })
const clock = await get("/openApi/swap/v2/server/time")
const cutoff = Math.floor(Number(clock.serverTime) / 60000) * 60000 - END_DAYS_AGO * 86_400_000
const bars = DAYS * 1440
const start = cutoff - bars * 60000
await mkdir(OUT, { recursive: true })
process.stderr.write(`ranked ${symbols.length}: ${symbols.join(",")}\n`)

async function one(symbol) {
  const rows = new Map()
  let end = cutoff - 1
  while (rows.size < bars) {
    const batch = await get(`/openApi/swap/v3/quote/klines?symbol=${symbol}&interval=1m&limit=1000&endTime=${end}`)
    if (!batch?.length) break
    for (const bar of batch) {
      const time = Number(bar.time)
      if (time >= start && time + 60000 <= cutoff) {
        rows.set(time, {
          timestamp: time + 60000,
          open: Number(bar.open),
          high: Number(bar.high),
          low: Number(bar.low),
          close: Number(bar.close),
          volume: Number(bar.volume),
        })
      }
    }
    const oldest = Math.min(...batch.map((bar) => Number(bar.time)))
    if (oldest <= start || oldest >= end) break
    end = oldest - 1
    await sleep(180)
  }
  const list = [...rows.values()].sort((a, b) => a.timestamp - b.timestamp)
  const gaps = list.reduce((n, candle, index) => n + (index > 0 && candle.timestamp - list[index - 1].timestamp !== 60000 ? 1 : 0), 0)
  if (list.length < Math.min(DAYS, 30) * 1440 * .95) {
    process.stderr.write(`${symbol} short ${list.length}\n`)
    return null
  }
  await writeFile(resolve(OUT, `${symbol}-${bars}.json`), JSON.stringify(list))
  process.stderr.write(`${symbol} ${list.length} gaps ${gaps}\n`)
  return symbol
}

const jobs = [...symbols]
const kept = []
await Promise.all(Array.from({ length: 4 }, async () => {
  while (jobs.length) {
    const symbol = jobs.shift()
    const saved = await one(symbol)
    if (saved) kept.push(saved)
  }
}))
const ordered = symbols.filter((symbol) => kept.includes(symbol))
await writeFile(resolve(OUT, "../symbols.json"), JSON.stringify({ bars, days: DAYS, symbols: ordered, fetchedAt: new Date().toISOString() }, null, 2))
process.stderr.write(`saved ${ordered.length}\n`)
