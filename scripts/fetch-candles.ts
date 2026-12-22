/**
 * Downloads closed 1-minute candles from the public BingX mainnet market-data endpoint into one JSON file per symbol, in the
 * engine's candle format (timestamp = close time). Read-only, no credentials. The fast harness and the geometry sweep read them.
 *
 *   node --import tsx scripts/fetch-candles.ts --out /home/user/sim/mainnet-21d --days 21 --symbols BTC-USDT,ETH-USDT
 */
import {mkdir, writeFile} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {validateObservedCandles} from '../core/engine'
import type {Candle} from '../core/types'

const arg = (name: string, fallback?: string) => { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback }
const HOST = 'https://open-api.bingx.com'
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
async function get(path: string): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(HOST + path, {signal: AbortSignal.timeout(20000)})
      const body: any = await response.json()
      if (body.code === 0) return body.data
      throw new Error(`BingX ${body.code} ${body.msg}`)
    } catch (error) {
      if (attempt >= 4) throw error
      await sleep(800 * (attempt + 1))
    }
  }
}

async function main() {
  const out = resolve(arg('--out', '/home/user/sim/mainnet-21d')!), days = Number(arg('--days', '21')), pause = Number(arg('--pause-ms', '220'))
  const symbols = (arg('--symbols', 'BTC-USDT,ETH-USDT,SOL-USDT,XRP-USDT,DOGE-USDT,LINK-USDT,ADA-USDT,LTC-USDT,AVAX-USDT,DOT-USDT,UNI-USDT,NEAR-USDT')!).split(',').map(s => s.trim().toUpperCase())
  await mkdir(out, {recursive: true})
  const clock = await get('/openApi/swap/v2/server/time'), until = arg('--until')
  // --until <ISO time or epoch ms>: an older window with the same number of days, for a test on data no selection has seen.
  const cutoff = Math.floor(Math.min(Number(clock.serverTime), until ? Number(until) || Date.parse(until) : Infinity) / 60000) * 60000
  if (!Number.isFinite(cutoff)) throw new Error('--until needs an ISO time or epoch milliseconds')
  const bars = Math.round(days * 1440), start = cutoff - bars * 60000
  for (const symbol of symbols) {
    const rows = new Map<number, Candle>()
    let end = cutoff - 1
    while (rows.size < bars) {
      const batch: any[] = await get(`/openApi/swap/v3/quote/klines?symbol=${symbol}&interval=1m&limit=1000&endTime=${end}`)
      if (!batch.length) break
      for (const b of batch) {
        const time = Number(b.time)
        if (time >= start && time + 60000 <= cutoff) rows.set(time, {timestamp: time + 60000, open: Number(b.open), high: Number(b.high), low: Number(b.low), close: Number(b.close), volume: Number(b.volume)})
      }
      const oldest = Math.min(...batch.map(b => Number(b.time)))
      if (oldest <= start || oldest >= end) break
      end = oldest - 1
      await sleep(pause)
    }
    const list = [...rows.values()].sort((a, b) => a.timestamp - b.timestamp)
    validateObservedCandles(list)
    const gaps = list.reduce((n, c, i) => n + (i > 0 && c.timestamp - list[i - 1].timestamp !== 60000 ? 1 : 0), 0)
    await writeFile(join(out, `${symbol}.json`), JSON.stringify(list))
    console.log(`${symbol}: ${list.length} candles, ${gaps} gaps, ${new Date(list[0].timestamp).toISOString()} .. ${new Date(list.at(-1)!.timestamp).toISOString()}`)
  }
}
main().catch(e => { console.error(e); process.exit(1) })
