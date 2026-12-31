/**
 * Speed and equality of the engine on real candles. Replays cached observed candles in time order across symbols (as the live runtime
 * does) and prints the time, the peak memory and one hash over every event and the complete final state. Two checkouts that print the
 * same hash made the same decisions, trades and evidence, so a speed change can be proven to change nothing else.
 *
 *   node --expose-gc --import tsx scripts/engine-equality.ts --source . --data /home/user/sim/mainnet-8d --symbols 6 --hours 24
 *   options: --source DIR (checkout whose engine is loaded)  --chunk N (candles per call, default 15)  --set key=<json> (repeatable catalog setting)
 *            --setting key=<json> (repeatable engine setting)  --deep (few samples, to reach Exec, End gate and Live)
 *            --offset H (hours cut from the end, for a second window)  --scope config|both|context (stage window scope)
 */
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { Candle, EngineEvent } from "../core/types"

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? fallback : fallback }

/** Few samples and no extra floors, so that real candles reach Exec, the End gate and Live within a day. For equality only, never a trading preset. */
const DEEP_CATALOG = { autoPfEnabled: false, tpStepMinPfMultiplier: 1 }
const DEEP_SETTINGS = { stageMinSamples: 2, execEndWindow: 5, execEndCounts: [5], execEndMinPF: 1, execMinPF: 1 }

async function main() {
  const source = resolve(arg("--source", ".")), data = resolve(arg("--data", "/home/user/sim/mainnet-8d"))
  const count = Number(arg("--symbols", "6")), bars = Math.round(Number(arg("--hours", "24")) * 60), chunk = Number(arg("--chunk", "15")), skip = Math.round(Number(arg("--offset", "0")) * 60)
  const { TradingEngine, DEFAULT_ENGINE_SETTINGS } = await import(pathToFileURL(join(source, "core/engine.ts")).href) as typeof import("../core/engine")
  const symbols = readdirSync(data).filter(f => f.endsWith("-USDT.json")).sort().slice(0, count).map(f => f.replace(/\.json$/, ""))
  if (symbols.length < count) throw new Error(`${data} has only ${symbols.length} symbols`)
  const feeds = symbols.map(s => (JSON.parse(readFileSync(join(data, `${s}.json`), "utf8")) as Candle[]).slice(-bars - skip, skip ? -skip : undefined))
  const catalog: Record<string, unknown> = { ...DEFAULT_ENGINE_SETTINGS.catalog }, settings: Record<string, unknown> = {}
  if (process.argv.includes("--deep")) Object.assign(catalog, DEEP_CATALOG), Object.assign(settings, DEEP_SETTINGS)
  process.argv.forEach((v, i) => {
    if (v !== "--set" && v !== "--setting") return
    const [key, ...raw] = process.argv[i + 1].split("=")
    ;(v === "--set" ? catalog : settings)[key] = JSON.parse(raw.join("="))
  })
  const engine = new TradingEngine({ ...settings, symbols, catalog: catalog as typeof DEFAULT_ENGINE_SETTINGS.catalog, stageGateMode: "exec-branches",
    stageWindowScope: arg("--scope", "config") as "config" })
  const hash = createHash("sha256")
  let ms = 0, events = 0
  for (let at = 0; at < bars; at += chunk) for (const [i, symbol] of symbols.entries()) {
    const began = performance.now()
    const batch: EngineEvent[] = engine.processCandles(symbol, feeds[i].slice(at, at + chunk))
    ms += performance.now() - began
    events += batch.length
    for (const event of batch) hash.update(JSON.stringify(event))
  }
  // With --expose-gc the heap figure is what the engine really retains, not garbage that no collection has reached yet.
  ;(globalThis as { gc?: () => void }).gc?.()
  const heapMiB = process.memoryUsage().heapUsed / 2 ** 20
  const { lanes, startedAt: _startedAt, ...rest } = engine.exportState()
  for (const id of Object.keys(lanes).sort()) hash.update(JSON.stringify(lanes[id]))
  hash.update(JSON.stringify(rest))
  const { stages } = engine.snapshot({ laneLimit: 0, positionLimit: 0 })
  hash.update(JSON.stringify(stages))
  console.log(JSON.stringify({ ms: Math.round(ms), candlesPerSecond: Math.round(bars * symbols.length / ms * 1000), heapMiB: Math.round(heapMiB),
    peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024), lanes: Object.keys(lanes).length, events,
    closed: Object.fromEntries(stages.map(s => [s.stage, s.closed])), hash: hash.digest("hex").slice(0, 24) }))
}

void main()
