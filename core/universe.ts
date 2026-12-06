/**
 * Symbol universe by volatility.
 *
 * The tight ranges (Micro, Minimal, Short) pay a fixed round-trip cost on every trade, so what a trade can earn above that
 * cost depends on how far the symbol moves. In 21 days of recorded one-minute candles the pooled profit factor of the same
 * Micro, Minimal and Short configurations rose with the average one-minute move of the symbol (BTC lowest, NEAR highest;
 * `docs/volatility-universe.md`): an exit observed on a candle close overshoots its barrier more on a volatile symbol, and the
 * cost is the same. The runtime therefore ranks the tradable contracts by their 24-hour range (high - low over the last price)
 * and keeps the most volatile ones that still trade enough volume to be entered and left at the modeled cost.
 *
 * The ranking is a pure function of one ticker snapshot, so it is tested without an exchange.
 */
export interface TickerStats { symbol: string; lastPrice: number; highPrice: number; lowPrice: number; quoteVolume: number }

export const UNIVERSE_SELECTIONS = ["volatility", "exchange"] as const
export type UniverseSelection = typeof UNIVERSE_SELECTIONS[number]

export const UNIVERSE_DEFAULTS = {
  selection: "volatility" as UniverseSelection,
  /** 24-hour traded value (USDT) a symbol needs to be ranked by volatility; the others only fill what is missing. */
  minQuoteVolume: 1_000_000,
  /** A 24-hour range beyond this is a squeeze or a broken market, not a volatile one: never ranked. */
  maxRangePct: 60,
}

/** Tokenized stocks and commodities (NCSK..., NCCO...): oracle-priced, thin outside their home market hours. */
const NON_CRYPTO = /^NC[A-Z]{2}[A-Z0-9]*2USD-USDT$/

export interface UniverseOptions { count: number; minQuoteVolume?: number; maxRangePct?: number }

/** (high - low) / last price in percent: the 24-hour range of a symbol. */
export function dailyRangePct(ticker: TickerStats): number {
  return ticker.lastPrice > 0 && ticker.highPrice >= ticker.lowPrice ? (ticker.highPrice - ticker.lowPrice) / ticker.lastPrice * 100 : 0
}

/**
 * The `count` symbols to trade. Tradable symbols with at least `minQuoteVolume` come first, most volatile first; a shortfall is
 * filled with the most liquid of the rest, and symbols without a ticker keep the exchange order after those.
 */
export function rankByVolatility(tickers: readonly TickerStats[], tradable: readonly string[], options: UniverseOptions): string[] {
  const minQuoteVolume = options.minQuoteVolume ?? UNIVERSE_DEFAULTS.minQuoteVolume, maxRangePct = options.maxRangePct ?? UNIVERSE_DEFAULTS.maxRangePct
  const allowed = new Set(tradable)
  const stats = new Map<string, TickerStats>()
  for (const ticker of tickers) if (allowed.has(ticker.symbol) && !NON_CRYPTO.test(ticker.symbol) && ticker.quoteVolume > 0) stats.set(ticker.symbol, ticker)
  const eligible = [...stats.values()].filter(ticker => dailyRangePct(ticker) > 0 && dailyRangePct(ticker) <= maxRangePct)
  const liquid = eligible.filter(ticker => ticker.quoteVolume >= minQuoteVolume).sort((a, b) => dailyRangePct(b) - dailyRangePct(a) || b.quoteVolume - a.quoteVolume || a.symbol.localeCompare(b.symbol))
  const rest = eligible.filter(ticker => ticker.quoteVolume < minQuoteVolume).sort((a, b) => b.quoteVolume - a.quoteVolume || a.symbol.localeCompare(b.symbol))
  const ranked = [...liquid, ...rest].map(ticker => ticker.symbol)
  const unranked = tradable.filter(symbol => !stats.has(symbol) && !NON_CRYPTO.test(symbol))
  return [...new Set([...ranked, ...unranked])].slice(0, options.count)
}
