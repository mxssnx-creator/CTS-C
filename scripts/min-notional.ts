/**
 * Which symbols of the volatility-ranked universe can take the sizes the engine asks for, against the exchange's own minimum order?
 * Public mainnet data only (contract list and 24-hour tickers): no credentials, nothing is sent to an account.
 *
 *   node --import tsx scripts/min-notional.ts [--symbols 80] [--volume-factor 0.35] [--base-notional 100] [--block-ratio 0.3]
 *
 * The requested entry is `baseNotional x volumeFactor / SYSTEM_VOLUME_DIVISOR` (7 USDT at 100, 0.35 and 5); a Block add is that entry
 * times the Block volume ratio. A contract's minimum order is the larger of its minimum notional and its minimum quantity at the last
 * price. The executor raises a new entry to the exchange minimum while preserving relative Block allocation. An add whose requested
 * proportion cannot meet that minimum is rejected. This public-data check reports the requested size separately from those outcomes.
 */
import { BingxClient, type Contract, type Ticker24h } from "../core/bingx"
import { rankByVolatility, UNIVERSE_DEFAULTS } from "../core/universe"
import { SYSTEM_VOLUME_DIVISOR } from "../shared/cts-volume/ratios"

const option = (name: string, fallback: number): number => {
  const at = process.argv.indexOf(name)
  const value = at < 0 ? fallback : Number(process.argv[at + 1])
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`)
  return value
}

/** Smallest order in USDT the exchange accepts for a contract at its last price. */
export function minimumOrder(contract: Pick<Contract, "minNotional" | "minQuantity">, lastPrice: number): number {
  return Math.max(contract.minNotional || 0, (contract.minQuantity || 0) * lastPrice)
}

/** How many of the symbols can take an order of `size` USDT. */
export function placeable(minimums: readonly number[], size: number): number {
  return minimums.filter(minimum => minimum <= size).length
}

/** A regular entry is rounded up to its venue minimum; the account/factor request is not a maximum. */
export function normalizedEntryNotional(minimum: number, requested: number): number {
  return Math.max(minimum, requested)
}

async function main() {
  const count = option("--symbols", 80), volumeFactor = option("--volume-factor", 0.35), baseNotional = option("--base-notional", 100), blockRatio = option("--block-ratio", 0.3)
  const client = new BingxClient(null, {}, "mainnet")
  const [contracts, tickers]: [Contract[], Ticker24h[]] = await Promise.all([client.contracts(), client.tickers24h()])
  const tradable = contracts.filter(contract => contract.status === undefined || contract.status === "" || /TRADING|ONLINE|1/.test(String(contract.status))).map(contract => contract.symbol)
  const universe = rankByVolatility(tickers, tradable, { count, minQuoteVolume: UNIVERSE_DEFAULTS.minQuoteVolume, maxRangePct: UNIVERSE_DEFAULTS.maxRangePct })
  const price = new Map(tickers.map(ticker => [ticker.symbol, ticker.lastPrice]))
  const info = new Map(contracts.map(contract => [contract.symbol, contract]))
  const minimums = universe.map(symbol => minimumOrder(info.get(symbol)!, price.get(symbol) ?? 0))
  const entry = baseNotional * volumeFactor / SYSTEM_VOLUME_DIVISOR

  console.log(`contracts ${contracts.length}, tradable ${tradable.length}, selected ${universe.length} by 24-hour range`)
  console.log(`entry ${entry.toFixed(2)} USDT (base ${baseNotional} x factor ${volumeFactor} / ${SYSTEM_VOLUME_DIVISOR}) meets the minimum for ${placeable(minimums, entry)}/${universe.length}`)
  console.log(`block add ${(entry * blockRatio).toFixed(2)} USDT (ratio ${blockRatio}) meets the minimum for ${placeable(minimums, entry * blockRatio)}/${universe.length}`)
  const normalized=minimums.map(minimum=>normalizedEntryNotional(minimum,entry)),normalizedSorted=[...normalized].sort((a,b)=>a-b)
  const multiple=entry>0?normalizedSorted[Math.floor(normalizedSorted.length/2)]/entry:Infinity
  console.log(`new-entry minimum scaling: one order per selected symbol would request ${entry.toFixed(4)} USDT each; venue minima raise that to ${normalized.reduce((sum,size)=>sum+size,0).toFixed(2)} USDT aggregate, median ${normalizedSorted[Math.floor(normalizedSorted.length/2)].toFixed(2)} USDT (${multiple.toFixed(0)}x requested), largest ${normalizedSorted.at(-1)!.toFixed(2)} USDT`)
  console.log(`Block additions keep their ratio and may be rejected when the resulting size is below the exchange minimum.`)
  const below = universe.filter((_, index) => minimums[index] > entry).map(symbol => `${symbol}:${minimums[universe.indexOf(symbol)].toFixed(2)}`)
  console.log(`entry below the minimum: ${below.join(" ") || "none"}`)
  const sorted = [...minimums].sort((a, b) => a - b)
  console.log(`minimum order USDT: median ${sorted[Math.floor(sorted.length / 2)].toFixed(2)}, 90th percentile ${sorted[Math.floor(sorted.length * 0.9)].toFixed(2)}, largest ${sorted.at(-1)!.toFixed(2)}`)
  for (const ratio of [0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1]) console.log(`block ratio ${ratio}: add ${(entry * ratio).toFixed(2)} USDT meets the minimum for ${placeable(minimums, entry * ratio)}/${universe.length}`)
}

import { pathToFileURL } from "node:url"
import { resolve } from "node:path"
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(error.message); process.exitCode = 1 })
