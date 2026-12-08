import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { generateStrategyCatalog } from "../core/catalog.ts"
import { TradingEngine } from "../core/engine.ts"
import type { Candle } from "../core/types.ts"

const [, , directory, profileFile] = process.argv
if (!directory || !profileFile) {
  throw new Error("Usage: node --import tsx scripts/replay-post-base.ts <candle-directory> <profile-json>")
}
const profile = JSON.parse(readFileSync(profileFile, "utf8")) as { catalog: Record<string, unknown> }
if (!profile.catalog) throw new Error("The profile must contain catalog settings.")
const files = readdirSync(directory).filter(file => /^[A-Z0-9]+-USDT\.json$/.test(file)).sort()
if (!files.length) throw new Error("The directory must contain SYMBOL-USDT.json 1-minute candle arrays.")

const market = "bingx-x01"
const candlesPerDay = 1440
const minute = 60_000
const configs = generateStrategyCatalog(market, profile.catalog)
const byId = new Map(configs.map(config => [config.id, config]))
const candidates = []
for (const file of files) {
  const symbol = file.slice(0, -5)
  const candles = JSON.parse(readFileSync(join(directory, file), "utf8")) as Candle[]
  const bars = candles.slice(-4 * candlesPerDay)
  if (bars.length !== 4 * candlesPerDay ||
      bars.some((bar, i) => i > 0 && bar.timestamp !== bars[i - 1]!.timestamp + minute)) {
    throw new Error(`${symbol} needs four contiguous days of minute candles`)
  }
  const cutoff = bars[2 * candlesPerDay]!.timestamp
  const ends = [cutoff + candlesPerDay * minute, cutoff + 2 * candlesPerDay * minute]
  const engine = new TradingEngine({ symbols: [symbol], stageGateMode: "exec-branches", catalog: profile.catalog })
  const results = new Map<string, {
    id: string; direction: "long" | "short";
    folds: { closes: number; gains: number; losses: number; cash: number }[];
  }>()
  engine.observeStageCloses(trade => {
    if (trade.stage !== "main" || trade.coordination !== "normal" || !trade.parentPositionId ||
        trade.openedAt < cutoff) return
    const fold = trade.openedAt < ends[0]! ? 0 : 1
    if (trade.closedAt >= ends[fold]!) return
    const id = trade.configId.split(".branch")[0]!
    if (!byId.has(id)) throw new Error(`Unknown source configuration: ${id}`)
    // Preserve the Base branch when the profile contains multiple Last-N policies.
    const key = `${trade.configId}|${trade.direction}`
    let row = results.get(key)
    if (!row) {
      row = { id, direction: trade.direction,
        folds: ends.map(() => ({ closes: 0, gains: 0, losses: 0, cash: 0 })) }
      results.set(key, row)
    }
    const stats = row.folds[fold]!
    stats.closes++
    stats.gains += Math.max(0, trade.netReturnPct)
    stats.losses += Math.max(0, -trade.netReturnPct)
    stats.cash += trade.netPnl
  })
  engine.processCandles(symbol, bars, { allowExecution: false, eventLimit: 0 })
  if (engine.pendingIntents().length) throw new Error("Offline replay created venue execution intents")
  for (const [key, row] of results) {
    candidates.push({ symbol, key, configuration: byId.get(row.id), direction: row.direction,
      folds: row.folds.map(({ closes, gains, losses, cash }, i) => ({
        endUtc: new Date(ends[i]!).toISOString(), closes, gains, losses, netReturnPct: gains - losses,
        returnProfitFactor: losses > 0 ? gains / losses : null, modeledCashNet: cash,
      })) })
  }
}
console.log(JSON.stringify({ connectionId: market, catalog: profile.catalog, configurations: configs.length,
  markets: files.length, candidates }, null, 2))
