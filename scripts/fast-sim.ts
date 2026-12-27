/**
 * Fast simulation harness: a handful of symbols, a short prehistory and a short forward run on cached observed
 * candles. No exchange access. It reports closes, profit factor and timing per stage, range, exit family and
 * coordination, and audits the arithmetic of every closed trade, the sizing of every entry, the last-N lanes and the
 * engine's own stage counters against the event stream.
 *
 *   node --import tsx scripts/fast-sim.ts --data /home/user/sim/mainnet-8d --symbols 8 --prehist-hours 24 --sim-hours 24
 *   options: --windows N (walk forward over N consecutive windows, oldest first)  --preset file.json (flat settings)
 *            --set key=<json> (repeatable, wins over the preset)  --out report.json  --top N  --min-closes N
 *            --dump-ndjson file [--dump-stage base] [--dump-coord normal]  one tab-separated line per close of that stage (and coordination):
 *            geometry id, symbol, direction, coordination, opened, closed, net return %, reason. For offline checks of gates the engine does not have.
 */
import {appendFileSync, readFileSync, writeFileSync} from 'node:fs'
import {getHeapStatistics} from 'node:v8'
import {readFile, writeFile} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {TradingEngine, DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG} from '../core/engine'
import {generateEngineCatalog} from '../core/catalog'
import {withDefaultExecProfile} from '../core/exec-profile'
import {applyFlatSettings} from '../core/flat-settings'
import {describeProfitFactor} from '../core/metrics'
import {DEFAULT_EXEC_END_WINDOW, DEFAULT_EXEC_MIN_PF, EXEC_SHORT_MIN_WINS, execLastOutcomesForCount, execShortOutcomesForCount, type ExecWindows} from '../core/last-n-grid'
import {endCounts,endShort} from '../core/tp-end'
import type {Candle, ClosedTrade, EngineEvent, EngineSettings, StrategyConfig} from '../core/types'

const arg = (name: string, fallback?: string) => { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback }
const argAll = (name: string) => process.argv.flatMap((v, i) => v === name && process.argv[i + 1] !== undefined ? [process.argv[i + 1]] : [])
const num = (name: string, fallback: number) => { const v = Number(arg(name, String(fallback))); if (!Number.isFinite(v)) throw new Error(`${name} must be a number`); return v }
const PREFERRED = ['BTC-USDT', 'ETH-USDT', 'SOL-USDT', 'XRP-USDT', 'DOGE-USDT', 'LINK-USDT', 'ADA-USDT', 'LTC-USDT', 'AVAX-USDT', 'DOT-USDT', 'UNI-USDT', 'NEAR-USDT']

class Acc {
  n = 0; wins = 0; profit = 0; loss = 0; cashProfit = 0; cashLoss = 0; net = 0; ret = 0; hold = 0; entries = 0; adds = 0
  add(t: ClosedTrade, countFills=true) {
    if(countFills){this.entries++; this.adds+=t.fills.length-1}
    this.n++; if (t.netReturnPct > 0) this.wins++
    this.profit += Math.max(0, t.netReturnPct); this.loss += Math.max(0, -t.netReturnPct)
    this.cashProfit += Math.max(0, t.netPnl); this.cashLoss += Math.max(0, -t.netPnl)
    this.net += t.netPnl; this.ret += t.netReturnPct; this.hold += (t.closedAt - t.openedAt) / 60000
  }
  get pf() { return describeProfitFactor(this.profit, this.loss, this.n).profitFactor }
  get cashPf() { return describeProfitFactor(this.cashProfit, this.cashLoss, this.n).profitFactor }
  row() { return {closes: this.n, pfState: describeProfitFactor(this.profit,this.loss,this.n).pfState, cashPfState: describeProfitFactor(this.cashProfit,this.cashLoss,this.n).pfState, winPct: this.n ? +(100 * this.wins / this.n).toFixed(1) : 0, pf: +this.pf.toFixed(3), cashPf: +this.cashPf.toFixed(3), net: +this.net.toFixed(4), avgRetPct: this.n ? +(this.ret / this.n).toFixed(4) : 0, avgHoldMin: this.n ? +(this.hold / this.n).toFixed(1) : 0, entries: this.entries, adds: this.adds} }
}
// Keep the full branch key for research. Display cohorts merge many Sets
// and must never be used to select a strategy or a volume increase.
class FundedSet extends Acc {
  floor=1
  peak=0
  drawdown=0
  recoveries=0
  settle(t:ClosedTrade){
    const wasUnderwater=this.net<0
    this.add(t)
    if(wasUnderwater && this.net>0)this.recoveries++
    this.peak=Math.max(this.peak,this.net)
    this.drawdown=Math.max(this.drawdown,this.peak-this.net)
    const proof=t.executionProof!
    for(const gate of [proof,...(proof.endGate?.checks??[]),...(proof.continuation?.checks??[])])
      this.floor=Math.max(this.floor,gate.minPF,gate.configWindow?.minPF??0)
  }
  evidence(){
    return {closes:this.n,profit:this.profit,loss:this.loss,cashProfit:this.cashProfit,cashLoss:this.cashLoss,
      floor:this.floor,net:this.net,drawdown:this.drawdown,recoveries:this.recoveries}
  }
}
const bucket = <K extends string>(m: Map<K, Acc>, key: K) => { let a = m.get(key); if (!a) { a = new Acc(); m.set(key, a) } return a }

const checks = new Map<string, {pass: number; fail: number; examples: string[]}>()
const check = (name: string, ok: boolean, detail: () => string) => {
  let c = checks.get(name); if (!c) { c = {pass: 0, fail: 0, examples: []}; checks.set(name, c) }
  if (ok) c.pass++; else { c.fail++; if (c.examples.length < 3) c.examples.push(detail()) }
}
const close = (a: number, b: number, rel = 1e-7, abs = 1e-9) => Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b)))
/** min (-1) or max (1) without spreading the array: a day of entries is far beyond the argument limit of Math.min. */
const extreme = (v: number[], sign: 1 | -1) => { let best = v[0]; for (const x of v) if (sign * x > sign * best) best = x; return best }
const median = (v: number[]) => { if (!v.length) return NaN; const s = [...v].sort((a, b) => a - b); return s[s.length >> 1] }
const pct = (v: number[], q: number) => { if (!v.length) return NaN; const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))] }
const familyOf = (c?: StrategyConfig) => !c ? 'unmapped' : c.execProfile ? `exec:${c.execProfile}` : c.exitMode === 'bracket-trail-fixed' ? 'trail-fixed' : c.exitMode === 'bracket-trail-dynamic' ? 'trail-dyn' : c.exitMode ?? (c.trailing ? 'trailing' : 'fixed')
const baseId = (id: string) => id.split('.')[0]
const windowKey = (stage: string, policy: {long:number;short:number;minimal:number;shortPolarity:string;minimalPolarity:string;shortMinWins?:number;pause?:number;next?:number}) =>
  `${stage}/${policy.long}/${policy.short}/${policy.minimal}/${policy.shortPolarity}/${policy.minimalPolarity}/${policy.shortMinWins??0}/${policy.pause??0}/${policy.next??0}`
const measuredPf = (row?: ReturnType<typeof describeProfitFactor> | null) =>
  row?.pfState === 'finite' ? row.profitFactor : null
function configuredWindowRows(windows: ExecWindows) {
  const rows = new Map<string, any>()
  for (const stage of ['base','main','real','exec'] as const) {
    const w=windows[stage]
    if (w.selected?.length) {
      for (const item of w.selected) {
        const policy={long:item.long,short:item.short,minimal:item.last,shortPolarity:item.shortPolarity,minimalPolarity:item.minimalPolarity,...(item.pause?{pause:item.pause}:{}),...(item.next?{next:item.next}:{}),...(stage==='exec'&&item.short===10?{shortMinWins:EXEC_SHORT_MIN_WINS}:{})}
        rows.set(windowKey(stage,policy as any),{stage,...policy,configured:true,lanes:0,closed:0,wins:0,profit:0,loss:0,netPnl:0,qualifiedLanes:0,gateSamples:0,gateProfit:0,gateLoss:0,gateUnknownLanes:0,postClosed:0,postProfit:0,postLoss:0,postNetPnl:0,postCashClosed:0,postCashProfit:0,postCashLoss:0})
      }
      continue
    }
    // Match the numeric parent widths used in branch identities.
    const widths = new Set<number>()
    for(const choice of w.long){
      if(choice==="inherit")for(const long of windows.base.long)widths.add(long)
      else widths.add(choice==="none"?0:choice)
    }
    for (const long of widths) for (const short of w.short) for (const minimal of w.last) {
      if (long + short + minimal === 0) continue
      for (const shortPolarity of execShortOutcomesForCount(w,short)) for (const minimalPolarity of execLastOutcomesForCount(w,minimal)) {
        const shortMinWins=stage==='exec'&&short===10?EXEC_SHORT_MIN_WINS:undefined
        const policy={long,short,minimal,shortPolarity,minimalPolarity,...(shortMinWins?{shortMinWins}:{})}
        const key=windowKey(stage,policy as any)
        rows.set(key,{stage,...policy,configured:true,lanes:0,closed:0,wins:0,profit:0,loss:0,netPnl:0,qualifiedLanes:0,gateSamples:0,gateProfit:0,gateLoss:0,gateUnknownLanes:0,postClosed:0,postProfit:0,postLoss:0,postNetPnl:0,postCashClosed:0,postCashProfit:0,postCashLoss:0})
      }
    }
  }
  return rows
}
function allAvailableWindowRows(engine: TradingEngine, snapshot: ReturnType<TradingEngine['snapshot']>) {
  const rows=configuredWindowRows(engine.settings.catalog.strategyExecWindows as ExecWindows)
  for (const totals of snapshot.lastNPolicies??[]) {
    const key=windowKey(totals.stage,totals)
    let row=rows.get(key)
    if(!row){row={...totals,configured:false};rows.set(key,row)}
    Object.assign(row,totals)
  }
  return [...rows.values()].map(row => {
    const all = describeProfitFactor(row.profit, row.loss, row.closed)
    const gate = describeProfitFactor(row.gateProfit, row.gateLoss, row.gateSamples)
    const cash = describeProfitFactor(row.postCashProfit,row.postCashLoss,row.postCashClosed)
    const post = describeProfitFactor(row.postProfit, row.postLoss, row.postClosed)
    return {
      ...row,
      winPct: row.closed ? 100 * row.wins / row.closed : 0,
      profitFactor: measuredPf(all),
      pfState: all.pfState,
      gateProfitFactor: row.gateUnknownLanes ? null : measuredPf(gate),
      gatePfState: row.gateUnknownLanes ? 'unknown' : gate.pfState,
      postProfitFactor: measuredPf(post),
      postPfState: post.pfState,
      postCashPF: measuredPf(cash),
      postCashPfState: row.postClosed&&!row.postCashClosed?'unknown':cash.pfState,
    }
  }).sort((a,b)=>a.stage.localeCompare(b.stage)||String(a.long).localeCompare(String(b.long),undefined,{numeric:true})||a.short-b.short||a.minimal-b.minimal||a.shortPolarity.localeCompare(b.shortPolarity)||a.minimalPolarity.localeCompare(b.minimalPolarity))
}

function allAvailableStageMetrics(stages: ReturnType<TradingEngine['snapshot']>['stages']) {
  return stages.filter(row=>['base','main','real','exec','live'].includes(row.stage)).map(row=>({
    stage:row.stage,closed:row.closed,profitFactor:measuredPf(row),pfState:row.pfState,netPnl:row.netPnl,
    validatedWindow:row.validatedWindow,
    postClosed:row.postStage?.closed??null,postProfitFactor:measuredPf(row.postStage),postPfState:row.postStage?.pfState??'empty',
    executedClosed:row.executed?.closed??null,executedProfitFactor:measuredPf(row.executed),executedPfState:row.executed?.pfState??'empty',
  }))
}
const table = (title: string, rows: [string, ReturnType<Acc['row']>][], sortBy: 'key' | 'closes' = 'key') => {
  console.log(`\n${title}`)
  console.log('  ' + 'key'.padEnd(46) + ['closes', 'win%', 'PF', 'cashPF', 'net', 'avgRet%', 'hold', 'entries', 'adds'].map(h => h.padStart(9)).join(''))
  const sorted = [...rows].sort((a, b) => sortBy === 'closes' ? b[1].closes - a[1].closes : a[0].localeCompare(b[0]))
  for (const [k, r] of sorted) console.log('  ' + k.padEnd(46) + [r.closes, r.winPct, r.pf, r.cashPf, r.net, r.avgRetPct, r.avgHoldMin, r.entries, r.adds].map(v => String(v).padStart(9)).join(''))
}

async function main() {
  const dir = resolve(arg('--data', '/home/user/sim/mainnet-8d')!)
  const prehistBars = Math.round(num('--prehist-hours', 24) * 60), simBars = Math.round(num('--sim-hours', 24) * 60)
  const windows = Math.max(1, Math.floor(num('--windows', 1))), endOffset = Math.round(num('--end-offset-hours', 0) * 60)
  const chunk = Math.max(1, Math.floor(num('--chunk', 30))), minCloses = num('--min-closes', 20), top = Math.floor(num('--top', 8))
  const dumpStages = new Set((arg('--dump-stages', '') ?? '').split(',').map(v => v.trim()).filter(Boolean)), dumped: unknown[] = []
  const ndjsonFile = arg('--dump-ndjson'), ndjsonStage = arg('--dump-stage', 'base'), ndjsonCoord = arg('--dump-coord'), ndjson: string[] = []
  if (ndjsonFile) writeFileSync(resolve(ndjsonFile), '')
  const flushNdjson = () => { if (ndjsonFile && ndjson.length) { appendFileSync(resolve(ndjsonFile), ndjson.join('\n') + '\n'); ndjson.length = 0 } }
  const requested = arg('--symbols', '8')!
  const available = (await import('node:fs')).readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'manifest.json').map(f => f.replace(/\.json$/, ''))
  const symbols = /^\d+$/.test(requested)
    ? [...PREFERRED.filter(s => available.includes(s)), ...available.filter(s => !PREFERRED.includes(s))].slice(0, Number(requested))
    : requested.split(',').map(s => s.trim().toUpperCase())
  for (const s of symbols) if (!available.includes(s)) throw new Error(`No candle file for ${s} in ${dir}`)
  const feeds = new Map<string, Candle[]>()
  for (const s of symbols) feeds.set(s, JSON.parse(await readFile(join(dir, `${s}.json`), 'utf8')) as Candle[])
  const total = Math.min(...[...feeds.values()].map(c => c.length))
  if (prehistBars + simBars + endOffset + (windows - 1) * simBars > total) throw new Error(`Need ${prehistBars + simBars + endOffset + (windows - 1) * simBars} candles per symbol, ${dir} has ${total}`)

  const presetFile = arg('--preset')
  const preset = presetFile ? JSON.parse(readFileSync(resolve(presetFile), 'utf8')) : {}
  const values = Object.hasOwn(preset, 'settings') ? preset.settings : preset
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw Error('Expected flat settings or a settings object')
  const flat: Record<string, unknown> = {...values}
  for (const kv of argAll('--set')) { const at = kv.indexOf('='); if (at < 1) throw new Error('--set needs key=<json>'); const key = kv.slice(0, at), raw = kv.slice(at + 1); try { flat[key] = JSON.parse(raw) } catch { flat[key] = raw } }
  for (const key of ['symbolCount', 'historyCandles']) delete flat[key]

  const report: Record<string, unknown> = {options: {dir, symbols, prehistBars, simBars, windows, chunk, flat}, windows: [] as unknown[]}
  const windowReports = report.windows as unknown[]
  const all = {forwarded: new Map<string, Acc>(),funded: new Map<string, Acc>(), fundedCoordDirection: new Map<string, Acc>(), stage: new Map<string, Acc>(), stageCoord: new Map<string, Acc>(), stageRangeFam: new Map<string, Acc>(), stageType: new Map<string, Acc>(), stageDir: new Map<string, Acc>(), liveReason: new Map<string, Acc>(), config: new Map<string, Acc>(), symbol: new Map<string, Acc>(), stageTpSl: new Map<string, Acc>(), stageTypeCoord: new Map<string, Acc>()}
  const entryNotional = new Map<string, number[]>()
  const chunkMs: number[] = []
  let totalSimCandles = 0, simMs = 0, prehistMs = 0, peakHeap = 0, peakRss = 0, catalogCount = 0

  for (let w = windows - 1; w >= 0; w--) {
    const simEnd = total - endOffset - w * simBars, simStart = simEnd - simBars, preStart = simStart - prehistBars
    const base = withDefaultExecProfile({...DEFAULT_ENGINE_SETTINGS, connectionId: 'bingx-x01', symbols, stageGateMode: 'exec-branches', stageWindowScope: 'config', catalog: structuredClone(STEP_ENGINE_CATALOG)}) as EngineSettings
    const settings = Object.keys(flat).length ? applyFlatSettings(base, flat, {symbolCount: symbols.length, historyCandles: prehistBars}).settings : base
    const engine = new TradingEngine(settings)
    engine.setMemoryGuard(getHeapStatistics().heap_size_limit) // a run that outgrows the heap degrades (and says so) instead of aborting
    const effective=engine.settings
    const configs = new Map(generateEngineCatalog(effective).map(c => [c.id, c] as const)); catalogCount = configs.size
    if (!report.settings) {
      const catalog=effective.catalog as Record<string, unknown>, rows=[...configs.values()]
      const values=(key:keyof StrategyConfig)=>[...new Set(rows.map(config=>config[key]).filter(value=>value!==undefined))]
      report.settings={
        stageGateMode:effective.stageGateMode,stageWindowScope:effective.stageWindowScope,microStageWindowScope:effective.microStageWindowScope,
        stageMinSamples:effective.stageMinSamples,execEndCounts:effective.execEndCounts,execEndShort:effective.execEndShort,tpEndWindows:effective.tpEndWindows,
        stageLastN:effective.stageLastN,stageMinPF:effective.stageMinPF,execMinPF:effective.execMinPF??DEFAULT_EXEC_MIN_PF,
        execEndWindow:effective.execEndWindow??DEFAULT_EXEC_END_WINDOW,execEndMinPF:effective.execEndMinPF??effective.execMinPF??DEFAULT_EXEC_MIN_PF,rangeMinPF:effective.rangeMinPF??{},
        tpStepMinPfMultiplier:catalog.tpStepMinPfMultiplier??2,stepUnitPct:catalog.stepUnitPct??.1,stageMinPfGrowthFactor:catalog.stageMinPfGrowthFactor??1,
        strategyExecWindows:catalog.strategyExecWindows,strategyStageCoordinations:catalog.strategyStageCoordinations,
        volumeFactor:effective.volumeFactor,volumeRatios:effective.volumeRatios,coordinations:effective.coordinations,
        strategy:{geometry:catalog.strategyGeometry,ranges:values("range"),indicationTypes:values("type"),indicationSources:values("indicationSourceId"),
          tpSteps:values("tpStep"),slSteps:values("slStep"),exitModes:values("exitMode"),signalPeriods:catalog.strategySignalPeriods,
          signalTimeframes:values("signalTimeframeMinutes"),enabledRanges:catalog.strategyEnabledRanges,lowRangeSources:catalog.strategyLowRangeSources,
          signalsSources:catalog.strategySignalsSources,stepAddsCosts:catalog.stepAddsCosts,maxSlTpRatio:catalog.strategyMaxSlTpRatio},
      }
    }
    let t0 = performance.now()
    const decisions:Record<string,Record<string,number>>={}
    const cut=feeds.get(symbols[0])![simStart].timestamp
    engine.observeStageDecisions(({timestamp,stage,reason})=>{
      const row=decisions[(timestamp<cut?"warmup/":"scored/")+stage]??={}
      row[reason]=(row[reason]??0)+1
    })
    for (let at = 0; at < prehistBars; at += 240) for (const s of symbols) engine.processCandles(s, feeds.get(s)!.slice(preStart + at, preStart + Math.min(prehistBars, at + 240)), {allowExecution: false, eventLimit: 0})
    const prehistWindowMs = performance.now() - t0; prehistMs += prehistWindowMs
    const before = engine.snapshot({laneLimit: 0, positionLimit: 0})
    const setBooks=process.argv.includes('--funded-sets')?new Map<string,FundedSet>():undefined
    const win = {stage: new Map<string, Acc>(), funded: new Acc(), settlements: new Map<number, number>()}
    const counters = {events: 0, opened: 0, added: 0, closed: 0, qualified: 0, execution: 0}
    t0 = performance.now()
    for (let at = 0; at < simBars; at += chunk) for (const s of symbols) {
      const slice = feeds.get(s)!.slice(simStart + at, simStart + Math.min(simBars, at + chunk))
      const c0 = performance.now()
      engine.processCandles(s, slice, {allowExecution: true,eventLimit:0,eventObserver:(e) => {
        counters.events++
        if (e.type === 'opened') { counters.opened++; bucket(all.stage, e.stage).entries++ }
        else if (e.type === 'added') { counters.added++; bucket(all.stage, e.stage).adds++ }
        else if (e.type === 'qualified') counters.qualified++
        else if (e.type === 'execution') counters.execution++
        if (e.type === 'closed' && e.trade) {
          counters.closed++
          const t = e.trade, cfg = ((engine as any).state.lanes[t.laneId]?.config as StrategyConfig | undefined) ?? configs.get(baseId(t.configId)), fam = familyOf(cfg), range = cfg?.range ?? '?'
          // Qualification was frozen before this entry. Count once per sending
          // book, independent of the number of child configurations it opened.
          if(t.stage!=='live' && t.progressionProof)bucket(all.forwarded,t.stage).add(t)
          if (t.stage === 'live' && t.executed) {
            for (const acc of [win.funded, bucket(all.funded, 'live'),
              bucket(all.fundedCoordDirection, `${t.coordination}/${t.direction}/TP${cfg?.tpStep ?? '?'}`)]) {
              acc.add(t)
            }
            if(setBooks && t.executionProof){
              const key=JSON.stringify([t.symbol,t.direction,t.coordination,t.configId])
              let book=setBooks.get(key)
              if(!book)setBooks.set(key,book=new FundedSet())
              book.settle(t)
            }
            win.settlements.set(t.closedAt, (win.settlements.get(t.closedAt) ?? 0) + t.netPnl)
          }
          if (ndjsonFile && t.stage === ndjsonStage && (!ndjsonCoord || t.coordination === ndjsonCoord)) {
            ndjson.push([baseId(t.configId), t.symbol, t.direction, t.coordination, t.openedAt, t.closedAt, t.netReturnPct.toFixed(5), t.reason].join('\t'))
            if (ndjson.length >= 20000) flushNdjson()
          }
          if (dumpStages.has(t.stage)) dumped.push({id: t.id, stage: t.stage, coordination: t.coordination, symbol: t.symbol, direction: t.direction, configId: t.configId, openedAt: t.openedAt, closedAt: t.closedAt, entry: t.entryPrice, exit: t.exitPrice, reason: t.reason, netReturnPct: t.netReturnPct, fills: t.fills.length})
          bucket(all.stage, t.stage).add(t,false); bucket(win.stage, t.stage).add(t)
          bucket(all.stageCoord, `${t.stage}/${t.coordination}`).add(t)
          bucket(all.stageRangeFam, `${t.stage}/${range}/${fam}`).add(t)
          bucket(all.stageType, `${t.stage}/${cfg?.type ?? '?'}`).add(t)
          bucket(all.stageDir, `${t.stage}/${t.direction}`).add(t)
          bucket(all.liveReason, `${t.stage}/${range}/${fam}/${t.reason}`).add(t)
          bucket(all.symbol, `${t.stage}/${t.symbol}`).add(t)
          if (cfg) bucket(all.stageTpSl, `${t.stage}/${range} tp${cfg.tpStep} sl${cfg.slStep ?? cfg.slRatio}`).add(t)
          bucket(all.stageTypeCoord, `${t.stage}/${cfg?.type ?? '?'}/${t.coordination}`).add(t)
          if (cfg && (t.stage === 'live' || t.stage === 'exec')) bucket(all.config, `${t.stage}/${range} tp${cfg.tpStep} sl${cfg.slStep ?? cfg.slRatio} ${cfg.type} ${cfg.exitMode === 'fixed' ? 'fixed' : cfg.exitMode?.replace('bracket-trail-', '') + ' s' + cfg.trailStartPct + ' b' + cfg.trailDistancePct}`).add(t)
          // Arithmetic audit of every close.
          const sign = t.direction === 'long' ? 1 : -1, entry = t.fills[0]
          check('gross = signed price move x quantity', close(t.grossPnl, sign * (t.exitPrice - t.entryPrice) * t.quantity), () => `${t.id} gross ${t.grossPnl} vs ${sign * (t.exitPrice - t.entryPrice) * t.quantity}`)
          check('net = gross - cost', close(t.netPnl, t.grossPnl - t.cost), () => `${t.id}`)
          check('net return = net / notional', close(t.netReturnPct, t.netPnl / t.notional * 100), () => `${t.id}`)
          check('notional = sum of fill notionals', close(t.notional, t.fills.reduce((a, f) => a + f.price * f.quantity, 0), 1e-6), () => `${t.id} ${t.notional} vs ${t.fills.reduce((a, f) => a + f.price * f.quantity, 0)}`)
          check('quantity = sum of fill quantities', close(t.quantity, t.fills.reduce((a, f) => a + f.quantity, 0)), () => `${t.id}`)
          check('first fill is the entry', entry?.kind === 'entry' && t.fills.slice(1).every(f => f.kind !== 'entry'), () => `${t.id}`)
          check('entry price is the quantity-weighted average of fills', close(t.entryPrice, t.fills.reduce((a, f) => a + f.price * f.quantity, 0) / t.quantity, 1e-6), () => `${t.id} ${t.entryPrice}`)
          check('positive size, prices and hold', t.quantity > 0 && t.notional > 0 && t.entryPrice > 0 && t.exitPrice > 0 && t.closedAt > t.openedAt, () => `${t.id}`)
          if (cfg) {
            check('cost = notional x modeled round trip', close(t.cost, t.notional * (cfg.roundTripCostPct ?? 0) / 100, 1e-6) || cfg.roundTripCostPct === undefined, () => `${t.id} ${t.cost} vs ${t.notional * (cfg.roundTripCostPct ?? 0) / 100}`)
            if (t.fills.length === 1) {
              const move = sign * (t.exitPrice - t.entryPrice) / t.entryPrice * 100
              if (t.reason === 'take_profit') check('take-profit exits reached the take-profit distance', move >= cfg.takeprofit * 100 - 1e-9, () => `${t.id} move ${move} tp ${cfg.takeprofit * 100}`)
              if (t.reason === 'stop_loss') check('stop-loss exits reached the stop-loss distance', move <= -cfg.stoploss * 100 + 1e-9, () => `${t.id} move ${move} sl ${cfg.stoploss * 100}`)
              if (t.reason === 'trailing_stop') check('trailing exits only in trailing modes', cfg.exitMode !== 'fixed', () => `${t.id} ${cfg.exitMode}`)
              if (t.reason === 'max_hold') check('max-hold exits waited the hold limit', (t.closedAt - t.openedAt) / 60000 >= (t.maxHoldMinutes ?? cfg.maxHoldMinutes ?? 240), () => `${t.id}`)
              if (cfg.exitMode === 'bracket-trail-fixed' || cfg.exitMode === 'bracket-trail-dynamic') {
                // The trailing stop is never looser than the initial stop. Exits are judged on candle closes, so a position can lose more than its stop only by the move of the closing candle itself
                // (the previous close was still inside the stop). A one-minute spike of 2 % is real data, not a defect.
                const feed = feeds.get(t.symbol)!, at = Math.round((t.closedAt - feed[0].timestamp) / 60000), prior = feed[at - 1], candle = feed[at]
                const gap = candle && prior && candle.timestamp === t.closedAt ? Math.abs(candle.close - prior.close) / t.entryPrice * 100 : 1.5
                check('bracket trailing never loses more than the stop plus its closing candle gap', move >= -cfg.stoploss * 100 - gap - 1e-9, () => `${t.id} move ${move} sl ${cfg.stoploss * 100} gap ${gap} reason ${t.reason} mode ${cfg.exitMode}`)
              }
            }
          }
          if (entry) { const key = `${t.stage}/${t.coordination}`; let list = entryNotional.get(key); if (!list) entryNotional.set(key, list = []); list.push(entry.price * entry.quantity) }
          if (t.stage !== 'base') {
            check('staged trade carries its admission chain', (t.admission?.length ?? 0) > 0, () => `${t.id} ${t.stage}`)
            check('every admission proof was qualified', (t.admission ?? []).every(p => p.qualified), () => `${t.id} ${t.stage}`)
            if(effective.stageGateMode==='exec-branches'){
              const path=['base','main','real','exec','live']
              check('only current complete exact Set proofs promote a trade', Boolean(t.admission &&
                t.admission.length===path.indexOf(t.stage) && t.admission.every((p,i)=>
                  p.stage===path[i] && p.checkedAt===t.openedAt && p.count===p.required && p.count>0 &&
                  p.profitFactor!==null && p.profitFactor>=p.minPF &&
                  (!p.configWindow || (p.configWindow.qualified && p.configWindow.count===p.required &&
                    p.configWindow.profitFactor!==null && p.configWindow.profitFactor>=(p.configWindow.minPF??p.minPF))))),
                ()=>t.id)
            }
            if(t.stage==='live'&&t.executed&&(effective.execEndWindow??DEFAULT_EXEC_END_WINDOW)>0){
              const proof=t.executionProof?.continuation,liveCounts=cfg?endCounts(effective,cfg,'live'):[]
              const end=t.executionProof?.endGate, counts=cfg?endCounts(effective,cfg,'exec'):[]
              const short=cfg?Math.abs(endShort(effective,cfg)):0
              check('funded entry passed every exact Exec End window',Boolean(counts.length && end?.qualified &&
                end.checkedAt===t.openedAt && end.checks?.length===counts.length && end.checks.every((row,i)=>
                  row.qualified && row.count===row.required && row.required===counts[i]+short &&
                  row.profitFactor!==null && row.profitFactor>=row.minPF)),()=>t.id)
              if(!liveCounts.length){
                check('TP-disabled Live continuation has no fabricated PF evaluation',proof===undefined,()=>`${t.id} continuation ${JSON.stringify(proof)}`)
                const execProof=t.executionProof?.endGate
                check('TP-disabled Live retains its qualified Exec End proof',Boolean(execProof?.qualified&&execProof.checks?.length&&execProof.checks.every(row=>row.qualified&&row.count===row.required&&row.profitFactor!==null&&row.profitFactor>=row.minPF)),()=>`${t.id} Exec End ${JSON.stringify(execProof)}`)
              }else{
                const checks=proof?.checks??[]
                check('funded Live trade passed every configured continuation PF window',Boolean(proof?.qualified&&proof.checkedAt===t.openedAt&&checks.length===liveCounts.length&&checks.every((row,index)=>row.required===liveCounts[index]&&row.qualified&&row.count===row.required&&row.profitFactor!==null&&row.profitFactor>=row.minPF)),()=>`${t.id} continuation ${JSON.stringify(proof)}`)
              }
            }
          }
        }
      }})
      chunkMs.push(performance.now() - c0)
      totalSimCandles += slice.length
      peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed); peakRss = Math.max(peakRss, process.memoryUsage().rss)
    }
    const winSimMs = performance.now() - t0; simMs += winSimMs
    const guard = engine.laneGuardStatus()
    if (guard && guard.blockedSpawns > 0) console.log(`WARNING window ${windows - 1 - w}: the memory guard refused ${guard.blockedSpawns} new lanes (heap ${guard.heapMB} of ${guard.limitMB} MB); this window's results are degraded`)
    // The full per-lane UI view is expensive at this grid size. Reports need only
    // the compact per-policy totals, which snapshot computes in its existing pass.
    const after = engine.snapshot({laneLimit: 0, positionLimit: 0, includeLastNPolicies:true, observeWindow(id,lane){
      // Config scope pools across matching lanes; Both requires its exact and pooled windows.
      check('lane: enough samples requires complete exact and pooled windows', !lane.enoughSamples ||
        (lane.count >= lane.required && (!lane.configWindow || lane.configWindow.count >= lane.required)), () => `${id} ${lane.count}/${lane.required} config ${lane.configWindow?.count}`)
      check('lane: qualified implies enough samples and PF at or above the floor', !lane.qualified || (lane.enoughSamples && (lane.profitFactor ?? 0) >= lane.minPF - 1e-9), () => `${id} pf ${lane.profitFactor} floor ${lane.minPF}`)
      check('lane: sample count within the window', lane.count <= lane.required && (!lane.configWindow || lane.configWindow.count <= lane.required), () => `${id} ${lane.count}/${lane.required} config ${lane.configWindow?.count}`)
    }
    })
    // The engine's own counters must agree with the event stream for stages that emit every close.
    for (const st of after.stages) {
      const b = before.stages.find(x => x.stage === st.stage)!
      const emitted = bucket(win.stage, st.stage).n
      if (st.stage !== 'base') check(`engine stage counter = emitted closes (${st.stage})`, st.closed - b.closed === emitted, () => `${st.stage}: engine ${st.closed - b.closed} vs events ${emitted}`)
    }
    // The snapshot already carries the intents. A full export clones every lane
    // and retained sample, even though the audit only reads intent fields.
    const intents = after.intents
    for (const i of intents) {
      check('intent: positive size and price', i.requestedQuantity > 0 && i.price > 0 && i.notional > 0, () => `${i.id}`)
      check('intent: live-stage source only', i.source === 'real-qualified' || i.source === 'exec-qualified', () => `${i.id} ${i.source}`)
    }
    let equity = 0, peak = 0, maxDd = 0
    for (const [, net] of [...win.settlements].sort(([a],[b]) => a-b)) { equity += net; peak = Math.max(peak, equity); maxDd = Math.max(maxDd, peak - equity) }
    check('engine realized equity equals funded Live settlements',close(after.equity-before.equity,equity,1e-8,1e-7),()=>`engine delta ${after.equity-before.equity} vs funded Live ${equity}`)
    const stages = Object.fromEntries(after.stages.map(stage => {
      const row = bucket(win.stage, stage.stage)
      const pf = describeProfitFactor(row.profit, row.loss, row.n)
      const percentage = (count: number) => stage.currentLanes ? +(100 * count / stage.currentLanes).toFixed(4) : null
      return [stage.stage, {
        lanes: stage.currentLanes,
        enoughSamples: stage.currentEnoughSamples,
        enoughPct: percentage(stage.currentEnoughSamples),
        qualified: stage.currentQualified,
        qualifiedPct: percentage(stage.currentQualified),
        closedInWindow: row.n,
        pfInWindow: pf.pfState === 'finite' ? +pf.profitFactor.toFixed(3) : null,
        pfStateInWindow: pf.pfState,
      }]
    }))
    windowReports.push({window: windows - 1 - w, simStart: new Date(feeds.get(symbols[0])![simStart].timestamp).toISOString(), simEnd: new Date(feeds.get(symbols[0])![simEnd - 1].timestamp).toISOString(),
      prehistMs: Math.round(prehistWindowMs), simMs: Math.round(winSimMs), laneGuard: guard, counters, intents: intents.length, funded: win.funded.n ? win.funded.row() : null, liveNet: +equity.toFixed(4), liveMaxDrawdownUsdt: +maxDd.toFixed(4), engineEquity: after.equity, engineMaxDrawdownPct: after.maxDrawdownPct,
      stages,decisions,
      ...(setBooks?{fundedSets:Object.fromEntries(Array.from(setBooks,([key,book])=>[key,book.evidence()]))}:{}),
      allAvailableStages: allAvailableStageMetrics(after.stages), lastNConfigs: allAvailableWindowRows(engine,after)})
  }

  const simSeconds = simMs / 1000
  console.log(`\nFast simulation  symbols=${symbols.length} (${symbols.join(', ')})  prehist=${prehistBars / 60}h  sim=${simBars / 60}h  windows=${windows}  configs/symbol=${catalogCount}`)
  console.log(`speed: prehist ${(prehistMs / 1000).toFixed(1)}s, sim ${simSeconds.toFixed(1)}s for ${totalSimCandles} candles = ${(totalSimCandles / simSeconds).toFixed(0)} candles/s, ${(simMs / totalSimCandles).toFixed(2)} ms/candle; per-call p50 ${pct(chunkMs, .5).toFixed(1)} ms, p95 ${pct(chunkMs, .95).toFixed(1)} ms, max ${extreme(chunkMs,1).toFixed(1)} ms (${chunk} candles); peak heap ${(peakHeap / 1e6).toFixed(0)} MB, rss ${(peakRss / 1e6).toFixed(0)} MB`)
  for (const w of windowReports as any[]) console.log(`window ${w.window} ${w.simStart.slice(0, 16)} .. ${w.simEnd.slice(0, 16)}  events ${w.counters.events} (open ${w.counters.opened}, add ${w.counters.added}, close ${w.counters.closed})  intents ${w.intents}  live net ${w.liveNet} USDT, max dd ${w.liveMaxDrawdownUsdt}  stages ${Object.entries(w.stages).map(([k, v]: any) => `${k}:${v.closedInWindow}@${v.pfInWindow ?? v.pfStateInWindow}`).join(' ')}`)
  table('Forwarded from qualified Sets', [...all.forwarded].map(([k,a])=>[k,a.row()]))
  table('Funded Live only', [...all.funded].map(([k,a]) => [k,a.row()]))
  table('By stage', [...all.stage].map(([k, a]) => [k, a.row()]))
  table('By stage / coordination', [...all.stageCoord].map(([k, a]) => [k, a.row()]))
  table('By stage / range / exit family', [...all.stageRangeFam].map(([k, a]) => [k, a.row()]))
  table('By stage / direction', [...all.stageDir].map(([k, a]) => [k, a.row()]))
  table('By stage / indication type', [...all.stageType].map(([k, a]) => [k, a.row()]))
  for(const w of windowReports as any[]){
    console.log(`\nAll-available stage and post-stage PF (window ${w.window}, includes ${prehistBars/60}h prehistory + scored window)`)
    console.log('  stage     closes       PF         net   post closes   post PF   executed   exec PF')
    for(const s of w.allAvailableStages)console.log(`  ${s.stage.padEnd(8)}${String(s.closed).padStart(8)}${String(s.profitFactor??'n/a').padStart(10)}${s.netPnl.toFixed(4).padStart(13)}${String(s.postClosed??'').padStart(13)}${String(s.postProfitFactor??'n/a').padStart(10)}${String(s.executedClosed??'').padStart(10)}${String(s.executedProfitFactor??'n/a').padStart(10)}`)
    console.log(`\nDetailed Last-N policies across all available samples (window ${w.window}; siblings share market paths)`)
    console.log('  stage long short last shortPol lastPol pause next lanes closes allPF gatePF     net qualified postCl postPF')
    for(const r of w.lastNConfigs)console.log(`  ${r.stage.padEnd(5)} ${String(r.long).padStart(5)} ${String(r.short).padStart(5)} ${String(r.minimal).padStart(4)} ${r.shortPolarity.padEnd(8)} ${r.minimalPolarity.padEnd(7)} ${String(r.pause??0).padStart(5)} ${String(r.next??0).padStart(4)} ${String(r.lanes).padStart(5)} ${String(r.closed).padStart(6)} ${String(r.profitFactor??'n/a').padStart(5)} ${String(r.gateProfitFactor??'n/a').padStart(6)} ${r.netPnl.toFixed(4).padStart(9)} ${String(r.qualifiedLanes).padStart(9)} ${String(r.postClosed).padStart(6)} ${String(r.postProfitFactor??'n/a').padStart(7)}`)
  }
  table('Live and exec by exit reason (range / family / reason)', [...all.liveReason].filter(([k]) => k.startsWith('live/') || k.startsWith('exec/')).map(([k, a]) => [k, a.row()]))
  const configRows = [...all.config].filter(([, a]) => a.n >= minCloses).map(([k, a]) => [k, a.row()] as [string, ReturnType<Acc['row']>])
  table(`Best live/exec configurations (>= ${minCloses} closes, by PF)`, configRows.sort((a, b) => b[1].pf - a[1].pf).slice(0, top))
  table(`Worst live/exec configurations (>= ${minCloses} closes, by PF)`, configRows.sort((a, b) => a[1].pf - b[1].pf).slice(0, top))
  console.log('\nEntry notional per stage/coordination (USDT): min / median / max')
  for (const [k, v] of [...entryNotional].sort((a, b) => a[0].localeCompare(b[0]))) console.log('  ' + k.padEnd(24) + [extreme(v, -1), median(v), extreme(v, 1)].map(x => x.toFixed(4).padStart(10)).join('') + `   n=${v.length}`)
  console.log('\nInvariants')
  let failed = 0
  for (const [name, c] of [...checks].sort((a, b) => a[0].localeCompare(b[0]))) { failed += c.fail ? 1 : 0; console.log(`  ${c.fail ? 'FAIL' : 'ok  '} ${name}  (${c.pass} ok, ${c.fail} failed)${c.fail ? '\n        e.g. ' + c.examples.join('\n             ') : ''}`) }
  report.summary = {symbols, configsPerSymbol: catalogCount, simCandles: totalSimCandles, prehistMs, simMs, candlesPerSecond: totalSimCandles / simSeconds, chunkP50Ms: pct(chunkMs, .5), chunkP95Ms: pct(chunkMs, .95), peakHeapMB: peakHeap / 1e6, peakRssMB: peakRss / 1e6, failedInvariants: failed}
  report.tables = Object.fromEntries(Object.entries(all).map(([k, m]) => [k, Object.fromEntries([...m].map(([key, a]) => [key, a.row()]))]))
  report.invariants = Object.fromEntries(checks)
  flushNdjson()
  const out = arg('--out'); if (out) await writeFile(resolve(out), JSON.stringify(report, null, 1))
  if (out && dumped.length) await writeFile(resolve(out).replace(/\.json$/, '') + '.trades.json', JSON.stringify(dumped))
  if (failed) { console.error(`\n${failed} invariant(s) failed`); process.exitCode = 1 }
}
main().catch(e => { console.error(e); process.exit(1) })
