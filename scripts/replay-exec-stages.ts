import { availableParallelism } from "node:os"
import { appendFileSync, createReadStream, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads"
import { createHash } from "node:crypto"
import { TradingEngine, STAGES } from "../core/engine"
import { generateEngineCatalog } from "../core/catalog"
import { EXEC_PROFILES, execProfileEnabled } from "../core/exec-profile"
import { describeProfitFactor } from "../core/metrics"
import { LEGACY_EXIT_MODES, type Candle, type ClosedTrade, type EndGateProof, type EngineSettings, type GateProof } from "../core/types"
import { endCounts, endShort } from "../core/tp-end"
import { checkExecWindows } from "../core/last-n-grid"
import { normalizeReplaySettings } from "./replay-scenario-settings"
import { pathToFileURL } from "node:url"

type Scenario = { tapeMinutes?: number; warmupMinutes?: number; fitMinutes?: number; workerMemoryMb?:number; groupSources?: boolean; detailed?: boolean; reviewBase?: boolean; market?: boolean; settings?: Partial<EngineSettings> }
type Job = { files: string[]; family: "ordinary" | "signals"; profile: "short" | "mixed" | "full"; scenario: Scenario }
type Totals = { closes:number; wins:number; profit:number; loss:number; fees:number; pnl:number; cashProfit:number; cashLoss:number }
const empty = (): Totals => ({ closes:0,wins:0,profit:0,loss:0,fees:0,pnl:0,cashProfit:0,cashLoss:0 })
type Cohort = { fit: Totals; holdout: Totals }
const cohort = (): Cohort => ({ fit:empty(),holdout:empty() })
const periods = ["fit","holdout"] as const
function* jsonChunks(value:unknown):Generator<string>{
  if(value===undefined){yield "null";return}
  if(value===null||typeof value!=="object") { yield JSON.stringify(value)??"null";return }
  if(Array.isArray(value)){
    yield "["
    for(let i=0;i<value.length;i++){if(i)yield ",";yield* jsonChunks(value[i])}
    yield "]";return
  }
  yield "{"
  let first=true
  for(const [key,item]of Object.entries(value)){
    if(item===undefined)continue
    if(!first)yield ","
    first=false;yield JSON.stringify(key);yield ":";yield* jsonChunks(item)
  }
  yield "}"
}
function writeJsonStreaming(file:string,value:unknown){
  writeFileSync(file,"")
  let buffer=""
  for(const chunk of jsonChunks(value)){
    buffer+=chunk
    if(buffer.length>=1_000_000){appendFileSync(file,buffer);buffer=""}
  }
  if(buffer)appendFileSync(file,buffer+"\n")
}
const score = (row:Totals) => {
  const cash=describeProfitFactor(row.cashProfit,row.cashLoss,row.closes)
  return {...row,...describeProfitFactor(row.profit,row.loss,row.closes),cashProfitFactor:cash.profitFactor,cashPfState:cash.pfState}
}
const scoredCohorts = (rows:Record<string,Cohort>) => Object.fromEntries(Object.entries(rows)
  .map(([key,row])=>[key,{fit:score(row.fit),holdout:score(row.holdout)}]))
function merge(target:Record<string,Cohort>, source:Record<string,Cohort>) {
  for (const [key, seasons] of Object.entries(source)) {
    const row = target[key]??=cohort()
    for (const period of periods) {
      for (const metric of Object.keys(seasons[period]) as (keyof Totals)[]) row[period][metric]+=seasons[period][metric]
    }
  }
}
function shortWidth(configId:string):string {
  const short = /\.exec\d+-(\d+)-\d+(?:-sn)?(?:-ln)?(?:-w\d+)?(?:-p\d+|-n\d+)?$/.exec(configId)?.[1]
  if (!short) throw new Error(`Missing Exec Short for ${configId}`)
  return short
}

function signedWindow(trade: ClosedTrade, gate: GateProof) {
  const direct = gate.blockPolicyKey == null
  const [policy,long,short,last,shortOutcome,lastOutcome,...options] = direct
    ? ["direct",0,0,0,"positive","positive"] : JSON.parse(gate.blockPolicyKey!)
  const wins=typeof options[0]==="number"?options.shift():0
  const extra=(wins?"-w"+wins:"")+(options[0]==="pause"?"-p"+options[1]:options[0]==="next"?"-n"+options[1]:"")
  const signed = (outcome: string) => outcome === "negative" ? "-" : "+"
  const suffix = `.${gate.stage}${long}-${short}-${last}${shortOutcome==="negative"?"-sn":""}${lastOutcome==="negative"?"-ln":""}`+extra
  const offset = trade.configId.indexOf(suffix), end = offset + suffix.length
  const [,symbol,configId,direction,coordination,stage] = JSON.parse(gate.laneId)
  const isFinal = end === trade.configId.length
  const ownedBy = isFinal ? trade.coordination : trade.configId.slice(end+1).split(".",1)[0]
  if (!gate.qualified||gate.checkedAt!==trade.openedAt||gate.count!==gate.required||
      gate.profitFactor===null||gate.profitFactor<gate.minPF||
      (direct ? gate.required<1 || gate.required>20 : policy!=="disjoint-positions-v2" || gate.required!==long+short+last) ||
      !["positive","negative"].includes(shortOutcome) || !["positive","negative"].includes(lastOutcome) ||
      offset<0 || (!isFinal && trade.configId[end]!==".") || configId!==trade.configId.slice(0,end) ||
      symbol!==trade.symbol || direction!==trade.direction || coordination!==ownedBy || stage!==gate.stage) {
    throw new Error(`Signed window does not belong to ${trade.id}`)
  }
  return { long, key:direct ? `${gate.stage}/direct-${gate.required}` : `${gate.stage}/L${long}/S${short}${signed(shortOutcome)}/N${last}${signed(lastOutcome)}`+extra }
}

function auditEndProof(trade:ClosedTrade, gate:EndGateProof | undefined, counts:number[], short:number) {
  if (!counts.length && !gate) return
  const checks=gate?.checks ?? (gate ? [gate] : [])
  if (!gate?.qualified || gate.checkedAt!==trade.openedAt || checks.length!==counts.length ||
      checks.some((check,i)=>!check.qualified || check.required!==counts[i]+short ||
        check.count!==check.required || check.profitFactor===null || check.profitFactor<check.minPF)) {
    throw new Error(`Invalid End admission for ${trade.id}`)
  }
}

function run({files,family,profile,scenario}: Job) {
  const start = performance.now()
  const tapeMinutes = scenario.tapeMinutes ?? 5760
  const inputs=files.map(file=>{
    const symbol=file.split("/").at(-1)!.replace(".json",""), bytes=readFileSync(file)
    const sourceBars=JSON.parse(bytes.toString()) as Candle[]
    if(sourceBars.length<tapeMinutes)throw new Error(`Expected at least ${tapeMinutes} minute bars for ${symbol}`)
    // When a source tape is longer than the requested study, use its latest
    // contiguous window so warmup and scored periods remain aligned by symbol.
    const bars=sourceBars.slice(-tapeMinutes)
    if(bars.some((bar,index)=>bar.timestamp!==bars[0].timestamp+index*60_000||bar.timestamp%60_000!==0))throw new Error(`Incomplete minute tape for ${symbol}`)
    return {symbol,bars,tape:{firstClose:bars[0].timestamp,lastClose:bars.at(-1)!.timestamp,sha256:createHash("sha256").update(JSON.stringify(bars)).digest("hex")}}
  })
  const [{bars,tape}]=inputs, symbols=inputs.map(input=>input.symbol)
  const symbol=symbols.length===1?symbols[0]:"market"
  if(inputs.some(input=>input.tape.firstClose!==tape.firstClose))throw new Error("Market replay tapes need the same starting close")
  const warmupMinutes = scenario.warmupMinutes ?? 4320
  const fitMinutes = scenario.fitMinutes ?? 720
  const from = bars[warmupMinutes].timestamp, split = from + fitMinutes * 60_000
  const short = { long:["none"],short:[4],last:[1] }
  const mixed = { long:["none","inherit"],short:[4],last:[1,2] }
  const windows = profile === "full" ? undefined : checkExecWindows({
    base:{long:profile==="mixed"?[10,20]:[10],short:[4],last:[1]},
    main:profile==="mixed"?mixed:short, real:profile==="mixed"?mixed:short, exec:profile==="mixed"?mixed:short,
  })
  const engine = new TradingEngine({
    stageGateMode:"exec-branches", ...scenario.settings, symbols,
    catalog: {
      strategyEnabledRanges:profile==="full"?["Micro"]:["Micro","Low-Range","Minimal","Short","Normal","Long","Wide"],
      strategyTpSteps:profile==="full"?[2]:Array.from({length:29},(_,index)=>index+2), strategySlRatios:[1],
      strategyGeometry:"cost-ratio", strategyExitModes:profile==="full"?["fixed"]:[...LEGACY_EXIT_MODES],
      strategyIndicationTypes:family==="signals"?["Signals"]:profile==="full"?["Trend"]:["Trend","Break"],
      strategyExecWindows:windows,
      ...scenario.settings?.catalog,
    },
  })
  const stages = Object.fromEntries([...STAGES,"executed"].map(stage=>[stage,cohort()]))
  const continuation=cohort(), continuationFunded=cohort()
  const postStages = Object.fromEntries(STAGES.filter(stage=>stage!=="live").map(stage=>[stage,cohort()]))
  const settings = engine.settings
  const execShorts = [...new Set([...checkExecWindows(settings.catalog.strategyExecWindows).exec.short,
    ...EXEC_PROFILES.filter(profile=>execProfileEnabled(settings,profile)).flatMap(profile=>profile.windows.exec.short)])].sort((a,b)=>a-b)
  const shortBooks = Object.fromEntries(execShorts.map(count=>[count,cohort()]))
  const shortAccepted = Object.fromEntries(execShorts.map(count=>[count,cohort()]))
  const variants: Record<string, Cohort> = {}
  const groups: Record<string, Cohort> = {}
  const postSigns: Record<string, Cohort> = {}
  const executedSigns: Record<string, Cohort> = {}
  const sources = scenario.groupSources || scenario.detailed ? new Map(symbols.flatMap(symbol=>generateEngineCatalog(settings,settings.symbolFees?.[symbol])
    .map(config=>[config.id,config] as const))) : undefined
  const detailKeys = scenario.detailed ? new Map([...sources!.values()].map(config=>[config.id,JSON.stringify([
    config.type,config.indicationSourceId??config.type,config.range,config.tpStep,config.takeprofit*100,
    config.stoploss*100,config.exitMode,config.signalTimeframeMinutes??1,config.position_cost_step,config.execProfile??null,
  ])])) : undefined
  const blockRounds: Record<string,Cohort> = {}
  const detail: Record<string, Cohort> = {}, hourly: Record<string, Cohort> = {}
  const executedByDay: Record<string,Cohort> = {}
  const distinct = {fit:new Map<string,{n:number;returns:number}>(),holdout:new Map<string,{n:number;returns:number}>()}
  const shortPaths = Object.fromEntries(execShorts.map(count=>[count,{fit:new Set<string>(),holdout:new Set<string>()}]))
  const awaitingMirror = new Map<string,Readonly<ClosedTrade>>()
  let crossingCloses = 0, fundedClosed = 0
  const decisions:Record<string,Record<string,number>>={}
  const decisions4h:Record<string,Record<string,number>>={}
  const baseSets=new Map<string,{id:string;config:string;type?:string;source?:string;range?:string;tpStep?:number;slStep?:number;slRatio?:number;side:string;coordination:string;count:number;pf:number;floor:number;policy:string}>()
  const validatedSets=new Map<string,{stage:string;id:string;config:string;type?:string;source?:string;range?:string;tpStep?:number;slStep?:number;slRatio?:number;side:string;coordination:string;count:number;pf:number;floor:number;policy:string;drawdown:number|null;maxDrawdown:number|null}>()
  const setOutcomes:Record<string,{gateStage:string;resultStage:string;setId:string;config:string;type?:string;source?:string;range?:string;tpStep?:number;slStep?:number;slRatio?:number;side:string;coordination:string;count:number;gatePf:number;gatePfMin:number;gatePfMax:number;minPF:number;minPFMin:number;minPFMax:number;gateProofs:number;policy:string;drawdown:number|null;maxDrawdown:number|null;closes:number;wins:number;profit:number;loss:number;cashProfit:number;cashLoss:number;pnl:number;fees:number}>={}
  const laneRows:Record<string,{post:number;g:number;l:number;cg:number;cl:number}>={}
  engine.observeStageDecisions(({stage,reason,timestamp})=>{
    const row=decisions[(timestamp<from?"warmup":timestamp<split?"fit":"holdout")+"/"+stage]??={}
    row[reason]=(row[reason]??0)+1
    const bucket=Math.floor(timestamp/(4*3_600_000))*4*3_600_000
    const period=timestamp<from?"warmup":timestamp<split?"fit":"holdout"
    const fourHour=decisions4h[`${bucket}/${period}/${stage}`]??={}
    fourHour[reason]=(fourHour[reason]??0)+1
  })
  engine.observeStageCloses(trade=>{
    let signed: ReturnType<typeof signedWindow>[] | undefined
    if (trade.executed) {
      // Live already carries the Exec decision as its fourth admission.
      const proof=trade.stage==="live" ? trade.admission??[] : [...(trade.admission??[]),trade.executionProof]
      if(trade.stage==="live" && (!trade.executionProof || trade.executionProof.laneId!==proof[3]?.laneId ||
          trade.executionProof.checkedAt!==trade.openedAt))throw Error("Missing matching Exec proof for "+trade.id)
      if(proof.length!==4||proof.some((gate,i)=>!gate||gate.stage!==STAGES[i]||!gate.qualified||gate.checkedAt!==trade.openedAt||gate.count!==gate.required||gate.profitFactor===null||gate.profitFactor<gate.minPF))throw new Error(`Invalid Exec admission for ${trade.id}`)
      signed = proof.map(gate=>signedWindow(trade,gate!))
      const config={tpStep:Number(/_tp(\d+)_/.exec(trade.configId)?.[1])}
      const finalProof=proof[3]!
      auditEndProof(trade,finalProof.endGate,endCounts(settings,config,"exec"),Math.abs(endShort(settings,config)))
      auditEndProof(trade,finalProof.continuation,endCounts(settings,config,"live"),0)
      if(trade.stage==="exec")awaitingMirror.set(trade.id,trade)
    }
    if (trade.stage==="live"&&trade.executed) {
      fundedClosed++
      const parent = awaitingMirror.get(trade.parentPositionId??"")
      if (!parent||parent.openedAt!==trade.openedAt||parent.closedAt!==trade.closedAt||parent.direction!==trade.direction||
          parent.netReturnPct!==trade.netReturnPct||parent.cost!==trade.cost||parent.quantity!==trade.quantity||
          parent.entryPrice!==trade.entryPrice||parent.exitPrice!==trade.exitPrice||parent.netPnl!==trade.netPnl||
          parent.notional!==trade.notional||JSON.stringify(parent.blockRound)!==JSON.stringify(trade.blockRound)||parent.fills.length!==trade.fills.length||
          parent.fills.some((fill,i)=>{ const other=trade.fills[i]; return fill.timestamp!==other.timestamp||
              fill.price!==other.price||fill.quantity!==other.quantity||fill.kind!==other.kind })) throw new Error(`Exec/Live fill divergence for ${symbol}`)
      awaitingMirror.delete(parent.id)
    }
    if (trade.openedAt < from) return
    if (trade.openedAt < split && trade.closedAt >= split) {
      if (trade.stage==="live"&&trade.executed) crossingCloses++
      return
    }
    const period = trade.openedAt < split ? "fit" : "holdout"
    function record(row:Totals) {
      row.closes++
      row.wins += Number(trade.netReturnPct > 0)
      row.profit += Math.max(0,trade.netReturnPct)
      row.loss += Math.max(0,-trade.netReturnPct)
      row.fees += trade.cost
      row.pnl += trade.netPnl
      row.cashProfit += Math.max(0,trade.netPnl)
      row.cashLoss += Math.max(0,-trade.netPnl)
    }
    record(stages[trade.stage][period])
    if(trade.blockRound){
      const {level,multiplier,recoveryLocked}=trade.blockRound
      const book=trade.stage==="live"&&trade.executed?"executed":trade.stage
      const key=[book,level,recoveryLocked?"locked":multiplier>1?"raised":"base"].join("/")
      record((blockRounds[key]??=cohort())[period])
    }
    if(trade.stage==="live"){
      record(continuation[period])
      if(trade.executed)record(continuationFunded[period])
    }
    const progression = trade.executed ? trade.executionProof : trade.progressionProof
    const ownProof=trade.stage==="live"?undefined:trade.progressionProof
    if(ownProof?.stage===trade.stage&&ownProof.qualified&&ownProof.profitFactor!==null){
      const [,proofSymbol,config,side,coordination,stage]=JSON.parse(ownProof.laneId) as [string,string,string,string,string,string]
      if(proofSymbol!==trade.symbol||stage!==trade.stage||side!==trade.direction||coordination!==trade.coordination)
        throw new Error(`Stage set proof does not match ${trade.id}`)
      const sourceConfig=sources?.get(config.split(".branch2",1)[0])
      if(!validatedSets.has(ownProof.laneId))validatedSets.set(ownProof.laneId,{stage,id:ownProof.laneId,config,
        type:sourceConfig?.type,source:sourceConfig?.indicationSourceId??sourceConfig?.type,range:sourceConfig?.range,tpStep:sourceConfig?.tpStep,slStep:sourceConfig?.slStep,slRatio:sourceConfig?.slRatio,side,coordination,
        count:ownProof.count,pf:ownProof.profitFactor,floor:ownProof.minPF,policy:ownProof.blockPolicyKey??"direct",
        drawdown:ownProof.drawdownPct??null,maxDrawdown:ownProof.maxDrawdownPct??null})
    }
    const proofList=[...(trade.admission??[]),...(ownProof&&!trade.admission?.some(gate=>gate.laneId===ownProof.laneId)?[ownProof]:[])]
    const resultStage=trade.stage==="live"&&trade.executed?"executed":trade.stage
    for(const gate of proofList){
      if(!gate.qualified||gate.profitFactor===null)continue
      const [,proofSymbol,config,side,coordination,stage]=JSON.parse(gate.laneId) as [string,string,string,string,string,string]
      if(proofSymbol!==trade.symbol||side!==trade.direction)throw new Error(`Set outcome proof does not match ${trade.id}`)
      const sourceConfig=sources?.get(config.split(".branch2",1)[0])
      const key=JSON.stringify([gate.laneId,resultStage])
      const row=setOutcomes[key]??={gateStage:stage,resultStage,setId:gate.laneId,config,type:sourceConfig?.type,
        source:sourceConfig?.indicationSourceId??sourceConfig?.type,range:sourceConfig?.range,tpStep:sourceConfig?.tpStep,slStep:sourceConfig?.slStep,slRatio:sourceConfig?.slRatio,
        side,coordination,count:gate.count,gatePf:0,gatePfMin:gate.profitFactor,gatePfMax:gate.profitFactor,minPF:0,minPFMin:gate.minPF,minPFMax:gate.minPF,gateProofs:0,policy:gate.blockPolicyKey??"direct",
        drawdown:gate.drawdownPct??null,maxDrawdown:gate.maxDrawdownPct??null,closes:0,wins:0,profit:0,loss:0,cashProfit:0,cashLoss:0,pnl:0,fees:0}
      if(row.gateStage!==stage||row.setId!==gate.laneId||row.count!==gate.count)
        throw new Error(`Set outcome identity changed for ${trade.id}`)
      row.gatePf=(row.gatePf*row.gateProofs+gate.profitFactor)/(row.gateProofs+1)
      row.minPF=(row.minPF*row.gateProofs+gate.minPF)/(row.gateProofs+1)
      row.gatePfMin=Math.min(row.gatePfMin,gate.profitFactor);row.gatePfMax=Math.max(row.gatePfMax,gate.profitFactor)
      row.minPFMin=Math.min(row.minPFMin,gate.minPF);row.minPFMax=Math.max(row.minPFMax,gate.minPF);row.gateProofs++
      row.closes++;row.wins+=Number(trade.netReturnPct>0);row.profit+=Math.max(0,trade.netReturnPct);row.loss+=Math.max(0,-trade.netReturnPct)
      row.cashProfit+=Math.max(0,trade.netPnl);row.cashLoss+=Math.max(0,-trade.netPnl);row.pnl+=trade.netPnl;row.fees+=trade.cost
    }
    const baseProof=trade.stage==="base"?trade.progressionProof:trade.admission?.find(gate=>gate.stage==="base")
    if(baseProof?.stage==="base"&&baseProof.qualified&&baseProof.profitFactor!==null){
      const [,proofSymbol,config,side,coordination,stage]=JSON.parse(baseProof.laneId) as [string,string,string,string,string,string]
      if(proofSymbol!==trade.symbol||stage!=="base"||side!==trade.direction)
        throw new Error(`Base set proof does not match ${trade.id}`)
      const sourceConfig=sources?.get(config.split(".branch2",1)[0])
      if(!baseSets.has(baseProof.laneId))baseSets.set(baseProof.laneId,{id:baseProof.laneId,config,
        type:sourceConfig?.type,source:sourceConfig?.indicationSourceId??sourceConfig?.type,range:sourceConfig?.range,tpStep:sourceConfig?.tpStep,slStep:sourceConfig?.slStep,slRatio:sourceConfig?.slRatio,side,coordination,
        count:baseProof.count,pf:baseProof.profitFactor,floor:baseProof.minPF,policy:baseProof.blockPolicyKey??"direct"})
      if(trade.stage==="base"&&trade.progressionProof){
        const key=[period==="holdout"?0:1,"base",config,side,coordination].join("|")
        const row=laneRows[key]??={post:0,g:0,l:0,cg:0,cl:0}
        row.post++
        row.g+=Math.max(0,trade.netReturnPct);row.l+=Math.max(0,-trade.netReturnPct)
        row.cg+=Math.max(0,trade.netPnl);row.cl+=Math.max(0,-trade.netPnl)
      }
    }
    if (progression && trade.stage!=="live") {
      record(postStages[trade.stage][period])
      const {key} = signed?.at(-1) ?? signedWindow(trade,progression)
      record((postSigns[key]??=cohort())[period])
      if (detailKeys) {
        const hour = Math.floor((trade.closedAt-1)/3_600_000)*3_600_000
        record((hourly[`${trade.stage}/${hour}`]??=cohort())[period])
      }
    }
    if (trade.stage === "exec") {
      const short = shortWidth(trade.configId)
      record(shortBooks[short][period])
      if (trade.executed) record(shortAccepted[short][period])
    }
    const geometry = trade.configId.split(".branch2",1)[0]
    if (detailKeys) {
      const setup = detailKeys.get(geometry)
      if (!setup) throw new Error(`Missing detailed geometry for ${trade.configId}`)
      const key = `${setup}/${trade.coordination}`
      record((detail[`${key}/${trade.stage}`]??=cohort())[period])
      if (progression) record((detail[`${key}/post-${trade.stage}`]??=cohort())[period])
    }
    if (scenario.groupSources) {
      const config = sources!.get(geometry)
      if (!config) throw new Error(`Missing geometry for ${trade.configId}`)
      const source = config.execProfile ?? config.indicationSourceId ?? config.type
      const family = source.startsWith("rsi-") ? "RSI" : source.startsWith("parabolic-sar-") || source.startsWith("sar-") ? "Parabolic SAR" : source
      for (const group of new Set([source,family])) {
        const key = `${group}/${trade.stage}`
        record((groups[key]??=cohort())[period])
        if (trade.stage==="live"&&trade.executed) record((groups[`${group}/executed`]??=cohort())[period])
      }
      if (trade.stage==="live"&&trade.executed) {
        const key = ["setup",source,config.range,config.tpStep,config.slRatio,config.exitMode,trade.coordination].join("/")
        record((groups[key]??=cohort())[period])
      }
    }
    if (trade.executed) {
      if(trade.stage==="live"){
        for (const {key} of signed!) record((executedSigns[key]??=cohort())[period])
        record(stages.executed[period])
        if (detailKeys) {
          const hour = Math.floor((trade.closedAt-1)/3_600_000)*3_600_000
          record((hourly[`executed/${hour}`]??=cohort())[period])
          const config=sources!.get(geometry)
          if(!config)throw new Error(`Missing detailed geometry for ${trade.configId}`)
          const anchor=period==="fit"?from:split
          const day=Math.max(0,Math.floor((trade.closedAt-1-anchor)/(24*3_600_000)))
          const dayKey=JSON.stringify([config.indicationSourceId??config.type,config.range,config.tpStep,config.slRatio,config.exitMode,trade.coordination,trade.direction,day])
          record((executedByDay[dayKey]??=cohort())[period])
        }
      }
      if(trade.stage==="live"){
      const key = [trade.symbol,trade.configId,trade.coordination,trade.direction].join("/")
      record((variants[key]??=cohort())[period])
      const [type,range] = geometry.slice(3).split(/_(?=(?:Micro|Low-Range|Minimal|Short|Normal|Long|Wide)_)/,2)
      for (const group of [type, range?.split("_")[0], trade.coordination, trade.executionProof?.autoPf?.mode ?? "static"].filter(Boolean)) {
        record((groups[group]??=cohort())[period])
      }
      const path = [trade.symbol,trade.direction,trade.openedAt,trade.closedAt,trade.entryPrice,trade.exitPrice].join("/")
      const outcome = distinct[period].get(path) ?? {n:0,returns:0}
      outcome.n++
      outcome.returns += trade.netReturnPct
      distinct[period].set(path,outcome)
      shortPaths[shortWidth(trade.configId)][period].add(path)
      }
    }
  })
  if(scenario.market)engine.processMarketCandles(Object.fromEntries(inputs.map(input=>[input.symbol,input.bars])))
  else engine.processCandles(symbol,bars,{eventLimit:0})
  const snapshot = engine.snapshot({laneStage:"exec"})
  const baseReview = scenario.reviewBase ? engine.snapshot({laneStage:"base",laneLimit:Infinity,positionLimit:0,sharedReadOnly:true})
    .lanes.filter(lane=>lane.current&&lane.validated).map(lane=>{
      if(!lane.qualified||lane.count!==lane.required||lane.profitFactor===null||lane.profitFactor<lane.minPF)
        throw new Error(`Invalid Base qualification for ${lane.id}`)
      return {id:lane.id,configId:lane.configId,geometry:lane.configId.split(".branch2",1)[0],symbol:lane.symbol,
        side:lane.direction,coordination:lane.coordination,count:lane.count,pf:lane.profitFactor,pfState:lane.pfState,minPF:lane.minPF,
        type:sources?.get(lane.configId)?.type,source:sources?.get(lane.configId)?.indicationSourceId??sources?.get(lane.configId)?.type,
        range:sources?.get(lane.configId)?.range,tpStep:sources?.get(lane.configId)?.tpStep,slStep:sources?.get(lane.configId)?.slStep}
    }) : undefined
  const executed = snapshot.stages.find(row=>row.stage==="exec")!.executed!
  const pendingMirrors=snapshot.positions.filter(position=>position.stage==="live"&&position.executed)
    .map(position=>position.parentPositionId).filter((id):id is string=>Boolean(id))
  const openExecIds=new Set(snapshot.positions.filter(position=>position.stage==="exec"&&position.executed).map(position=>position.id))
  if (awaitingMirror.size || pendingMirrors.some(id=>!openExecIds.has(id)) ||
      executed.closed !== fundedClosed ||
      stages.executed.fit.closes !== continuationFunded.fit.closes || stages.executed.holdout.closes !== continuationFunded.holdout.closes) {
    throw new Error(`Exec/Live paper close divergence for ${symbol}`)
  }
  const shortCoverage = Object.fromEntries(execShorts.map(count=>[count,{sets:0,ready:0}]))
  for (const lane of snapshot.lanes) if (lane.current) {
    const row = shortCoverage[shortWidth(lane.configId)]
    row.sets++
    row.ready += Number(lane.enoughSamples)
  }
  const unique = {fit:distinct.fit.size,holdout:distinct.holdout.size}
  const distinctReturns = Object.fromEntries(periods.map(period=>{
    let profit=0,loss=0
    for (const path of distinct[period].values()) {
      const net=path.returns/path.n
      profit+=Math.max(0,net)
      loss+=Math.max(0,-net)
    }
    return [period,{closed:unique[period],profit,loss}]
  }))
  return { symbol, ms:performance.now()-start, heapMiB:process.memoryUsage().heapUsed/2**20,
    ...(sources&&{sources:Object.fromEntries([...sources].map(([id,config])=>[id,config.indicationSourceId??config.type]))}),
    tape,...(scenario.market&&{tapes:Object.fromEntries(inputs.map(input=>[input.symbol,input.tape]))}),
    baseReview,baseSets:[...baseSets.values()],validatedSets:[...validatedSets.values()],setOutcomes,laneRows,blockRounds,decisions,decisions4h,lanes:Object.fromEntries(snapshot.stages.map(row=>[row.stage,row.currentLanes])),
    enoughSamples:Object.fromEntries(snapshot.stages.map(row=>[row.stage,row.currentEnoughSamples])),
    baseCandidates:snapshot.stages[0].baseCandidates,
    open:snapshot.positions.filter(position=>position.stage==="live"&&position.executed&&position.openedAt>=from).length,
    unique,distinctReturns,crossingCloses,stages,postStages,continuation,continuationFunded,shortBooks,shortAccepted,shortCoverage,variants,groups,postSigns,executedSigns,
    ...(detailKeys&&{detail,detailCatalog:[...new Set(detailKeys.values())],hourly,executedByDay}),
    shortUnique:Object.fromEntries(execShorts.map(n=>[n,{fit:shortPaths[n].fit.size,holdout:shortPaths[n].holdout.size}])) }
}

async function main() {
  const [directory,output,profileText="short",familyText="ordinary",countText="50",workersText="2",scenarioFile] = process.argv.slice(2)
  const resume=process.argv.includes("--resume")
  if (!directory || !output || !["short","mixed","full"].includes(profileText) || !["ordinary","signals"].includes(familyText)) {
    throw new Error("Usage: replay-exec-stages <tape directory> <results.json> [short|mixed|full] [ordinary|signals] [symbol count] [workers] [scenario.json] [--resume]")
  }
  const symbolCount = Number(countText), workerCount = Number(workersText)
  if (![symbolCount,workerCount].every(value=>Number.isSafeInteger(value)&&value>0)) throw new Error("Invalid replay symbol or worker count")
  const files = readdirSync(directory).filter(file=>/^[A-Z0-9]+-USDT\.json$/.test(file)).sort().slice(0,symbolCount)
  if (!files.length) throw new Error("No observed symbol tapes")
  const scenario = scenarioFile ? JSON.parse(readFileSync(scenarioFile,"utf8")) as Scenario : {}
  if (scenario.settings) scenario.settings = normalizeReplaySettings(scenario.settings as Record<string, unknown>) as Scenario["settings"]
  const tapeMinutes = scenario.tapeMinutes ?? 5760, warmupMinutes = scenario.warmupMinutes ?? 4320, fitMinutes = scenario.fitMinutes ?? 720
  if (!Number.isSafeInteger(tapeMinutes) || !Number.isSafeInteger(warmupMinutes) || warmupMinutes < 1 || warmupMinutes >= tapeMinutes ||
      !Number.isSafeInteger(fitMinutes) || fitMinutes < 0 || warmupMinutes + fitMinutes > tapeMinutes) throw new Error("Invalid chronological replay slices")
  if(scenario.market!==undefined&&typeof scenario.market!=="boolean")throw new Error("Invalid market replay mode")
  if(scenario.workerMemoryMb!==undefined&&(!Number.isSafeInteger(scenario.workerMemoryMb)||scenario.workerMemoryMb<512||scenario.workerMemoryMb>4096))throw new Error("Replay worker memory must be between 512 and 4096 MiB")
  const paths=files.map(file=>join(directory,file))
  const jobs = (scenario.market?[paths]:paths.map(file=>[file])).map(files=>({files,family:familyText as Job["family"],profile:profileText as Job["profile"],scenario}))
  const fullDuration = performance.now()
  const results: ReturnType<typeof run>[] = []
  const ndjsonPath=output+".ndjson"
  if(resume&&existsSync(ndjsonPath)){
    const stream=createInterface({input:createReadStream(ndjsonPath),crlfDelay:Infinity})
    for await(const line of stream)if(line.trim())results.push(JSON.parse(line) as ReturnType<typeof run>)
  }else writeFileSync(ndjsonPath,"")
  const completed=new Set(results.map(result=>result.symbol))
  if(resume){
    for(let i=jobs.length-1;i>=0;i--)if(jobs[i].files.every(file=>completed.has(file.split("/").at(-1)!.replace(".json",""))))jobs.splice(i,1)
  }
  const workers = Math.min(jobs.length,workerCount,availableParallelism())
  await Promise.all(Array.from({length:workers},async()=>{
    while (jobs.length) {
      const job = jobs.shift()!
      const result = await new Promise<ReturnType<typeof run>>((resolve,reject)=>{
        const worker = new Worker(new URL(import.meta.url),{workerData:job,resourceLimits:{maxOldGenerationSizeMb:scenario.workerMemoryMb??1024}})
        let observation: ReturnType<typeof run> | undefined
        worker.once("message",result=>{observation=result})
        worker.once("error",reject)
        worker.once("exit",code=>{
          if (code===0&&observation) resolve(observation)
          else reject(new Error(`Replay worker exited with code ${code}`))
        })
      })
      results.push(result)
      appendFileSync(ndjsonPath,JSON.stringify(result)+"\n")
      process.stderr.write(`${result.symbol} ${Math.round(result.ms)} ms · ${result.lanes.exec} Exec Sets · ${result.stages.executed.fit.closes}/${result.stages.executed.holdout.closes} scored closes\n`)
    }
  }))
  const stages:Record<string,Cohort> = {}, variants:Record<string,Cohort> = {}, groups:Record<string,Cohort> = {}
  const postStages:Record<string,Cohort> = {}, shortBooks:Record<string,Cohort> = {}, shortAccepted:Record<string,Cohort> = {}
  const postSigns:Record<string,Cohort> = {}, executedSigns:Record<string,Cohort> = {}
  const blockRounds:Record<string,Cohort> = {}
  const detail:Record<string,Cohort> = {}, hourly:Record<string,Cohort> = {}, executedByDay:Record<string,Cohort> = {}, detailCatalog = new Set<string>()
  const decisions4h:Record<string,Record<string,number>>={}
  const baseSets=new Map<string,(typeof results)[number]["baseSets"][number]>()
  const validatedSets=new Map<string,(typeof results)[number]["validatedSets"][number]>()
  const baseReview=new Map<string,NonNullable<(typeof results)[number]["baseReview"]>[number]>()
  const setOutcomes:Record<string,(typeof results)[number]["setOutcomes"][string]>={}
  const laneRows:Record<string,{post:number;g:number;l:number;cg:number;cl:number}>={}
  const shortCoverage:Record<string,{sets:number;ready:number}> = {}
  const shortUnique:Record<string,{fit:number;holdout:number}> = {}
  // Worker completion order must not change floating-point sums across repeated replays.
  results.sort((a,b)=>a.symbol.localeCompare(b.symbol))
  for (const result of results) {
    for (const item of result.baseSets) baseSets.set(item.id,item)
    for (const item of result.validatedSets) validatedSets.set(item.id,item)
    for (const item of result.baseReview??[]) baseReview.set(item.id,item)
    for (const [key,row] of Object.entries(result.setOutcomes)) {
      const target=setOutcomes[key]??={...row,gatePf:0,minPF:0,gatePfMin:row.gatePfMin,gatePfMax:row.gatePfMax,minPFMin:row.minPFMin,minPFMax:row.minPFMax,gateProofs:0,closes:0,wins:0,profit:0,loss:0,cashProfit:0,cashLoss:0,pnl:0,fees:0}
      target.gatePf=(target.gatePf*target.gateProofs+row.gatePf*row.gateProofs)/(target.gateProofs+row.gateProofs)
      target.minPF=(target.minPF*target.gateProofs+row.minPF*row.gateProofs)/(target.gateProofs+row.gateProofs)
      target.gateProofs+=row.gateProofs;target.gatePfMin=Math.min(target.gatePfMin,row.gatePfMin);target.gatePfMax=Math.max(target.gatePfMax,row.gatePfMax)
      target.minPFMin=Math.min(target.minPFMin,row.minPFMin);target.minPFMax=Math.max(target.minPFMax,row.minPFMax)
      target.closes+=row.closes;target.wins+=row.wins;target.profit+=row.profit;target.loss+=row.loss
      target.cashProfit+=row.cashProfit;target.cashLoss+=row.cashLoss;target.pnl+=row.pnl;target.fees+=row.fees
    }
    for (const [key,row] of Object.entries(result.laneRows)) {
      const target=laneRows[key]??={post:0,g:0,l:0,cg:0,cl:0}
      target.post+=row.post;target.g+=row.g;target.l+=row.l;target.cg+=row.cg;target.cl+=row.cl
    }
    merge(blockRounds,result.blockRounds)
    merge(stages,result.stages); merge(variants,result.variants); merge(groups,result.groups)
    merge(postStages,result.postStages); merge(shortBooks,result.shortBooks); merge(shortAccepted,result.shortAccepted)
    merge(postSigns,result.postSigns); merge(executedSigns,result.executedSigns)
    for(const [key,reasons]of Object.entries(result.decisions4h)){
      const target=decisions4h[key]??={}
      for(const [reason,count]of Object.entries(reasons))target[reason]=(target[reason]??0)+count
    }
    if (result.detail && result.hourly) {
      merge(detail,result.detail)
      merge(hourly,result.hourly)
      merge(executedByDay,result.executedByDay??{})
      for (const key of result.detailCatalog!) detailCatalog.add(key)
    }
    for (const [count,observed] of Object.entries(result.shortCoverage)) {
      const row = shortCoverage[count]??={sets:0,ready:0}
      row.sets += observed.sets
      row.ready += observed.ready
      const unique = shortUnique[count]??={fit:0,holdout:0}
      for (const period of periods) unique[period] += result.shortUnique[count][period]
    }
  }
  const distinctReturns = Object.fromEntries(periods.map(period=>{
    const totals={closed:0,profit:0,loss:0}
    for (const result of results) {
      const row = result.distinctReturns[period]
      totals.closed+=row.closed
      totals.profit+=row.profit
      totals.loss+=row.loss
    }
    return [period,{...totals,...describeProfitFactor(totals.profit,totals.loss,totals.closed)}]
  }))
  const rank = Object.entries(variants).filter(([,row])=>row.fit.closes>=30)
    .sort(([,a],[,b])=>score(b.fit).profitFactor-score(a.fit).profitFactor).slice(0,10)
    .map(([config,row])=>({config,fit:score(row.fit),holdout:score(row.holdout)}))
  writeJsonStreaming(output,{
    profile:profileText,family:familyText, symbols:files.length,workers,workerMemoryMb:scenario.workerMemoryMb??1024,durationMs:performance.now()-fullDuration,
    warmupMinutes, fitMinutes, holdoutMinutes:tapeMinutes-warmupMinutes-fitMinutes, settings:scenario.settings,
    blockRounds:scoredCohorts(blockRounds),
    stages:scoredCohorts(stages),postStages:scoredCohorts(postStages),groups:scoredCohorts(groups),
    signedWindows:{postStage:scoredCohorts(postSigns),executedByAncestor:scoredCohorts(executedSigns)},
    decisions4h,
    baseSets:[...baseSets.values()].sort((a,b)=>a.id.localeCompare(b.id)),
    validatedSets:[...validatedSets.values()].sort((a,b)=>a.id.localeCompare(b.id)),
    baseReview:[...baseReview.values()].sort((a,b)=>a.id.localeCompare(b.id)),
    setOutcomes,
    laneRows,
    ...(scenario.detailed&&{detailCatalog:[...detailCatalog].sort(),details:scoredCohorts(detail),hourly:scoredCohorts(hourly),executedByDay:scoredCohorts(executedByDay)}),
    execShort:{coverage:shortCoverage,book:scoredCohorts(shortBooks),accepted:scoredCohorts(shortAccepted),unique:shortUnique},
    unique:Object.fromEntries(periods.map(period=>[period,distinctReturns[period].closed])),
    distinctReturns,rank,results,
  })
}

if (!isMainThread) parentPort!.postMessage(run(workerData as Job))
else if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) void main()
