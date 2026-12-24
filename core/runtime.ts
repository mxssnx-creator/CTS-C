import { pollPause } from './poll-pause.mjs'
import {BingxTradeStream,TradeBarBuilder,type ObservedTrade,type TradeBar} from './trade-stream'
import { randomUUID } from 'node:crypto'
import { getHeapStatistics } from 'node:v8'
import { normalizeSymbol, TradingEngine, DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG, validateObservedCandles } from './engine'
import { connectionClient, connectionCredentials,type Balance,type BingxClient,type ClientOptions } from './bingx'
import {CONNECTIONS,connectionInfo,type ConnectionId} from './connections'
import { DEFAULT_INTENT_BATCH_LIMIT, planExecutionIntents } from './runtime-policy'
import { closedHistory, planHistory, validateHistory, type HistoryPlan } from './history'
import { DEFAULT_WARMUP_CANDLES } from './history-policy.mjs'
import { DemoExecutor } from './executor'
import { getStore,type StateStore } from './store'
import { type Candle, type EngineSettings, type EngineEvent } from './types'
import { flatEngineSettings } from './settings-schema'
import { applyFlatSettings } from './flat-settings'
import { UNIVERSE_DEFAULTS, UNIVERSE_SELECTIONS, rankByVolatility, type UniverseSelection } from './universe'
import { withDefaultExecProfile } from './exec-profile'

interface Control { running: boolean; exchangeExecution: boolean; warmed: string[]; symbolCount: number; historyCandles:number;symbolSelection?:UniverseSelection;symbolMinQuoteVolume?:number; lastTick: number | null; lastError: string | null;feeReadFailures:string[];feeCheckedAt:number|null }
interface Bar { bucket: number; candle: Candle; lastObservation: number }
interface HistoryJob {data?:Candle[];error?:string;plan?:HistoryPlan;live?:boolean;validated?:boolean;offset?:number;cursor?:number|null;readyAt?:number;batchSize?:number}
interface TradeBatch {trades:{trade:ObservedTrade;bar?:TradeBar}[];bars:{symbol:string;bar:TradeBar}[];offset:number}
const DEFAULT_CONTROL: Control = { running:false,exchangeExecution:false,warmed:[],symbolCount:100,historyCandles:DEFAULT_WARMUP_CANDLES,symbolSelection:UNIVERSE_DEFAULTS.selection,symbolMinQuoteVolume:UNIVERSE_DEFAULTS.minQuoteVolume,lastTick:null,lastError:null,feeReadFailures:[],feeCheckedAt:null }
const EXECUTION_INTERVAL_MS = 250
const RECONCILIATION_INTERVAL_MS = 1000
/** BingX answers kline reads with `x-ratelimit-requests-remain: 499` and `x-ratelimit-requests-expire: 10000` (VST and mainnet, 24 Dec
 * 2026): 500 reads in ten seconds. The fastest pace here is a fifth of that. */
const KLINE_INTERVAL_FLOOR_MS = 100
/** An entry signal expires 30 s after its candle closed, so every symbol must be read well inside that time, not just inside the minute. */
const KLINE_CYCLE_BUDGET_MS = 15_000
const KLINE_INTERVAL_MAX_MS = 1050
const explicitKlineInterval = Number(process.env.CTS_KLINE_INTERVAL_MS)
/** Spacing of the public kline reads. An explicit CTS_KLINE_INTERVAL_MS of at least 100 ms wins. The ticker keeps one read per second. */
export function klineIntervalForSymbolCount(symbolCount: number, explicit = explicitKlineInterval): number {
  if (Number.isFinite(explicit) && explicit >= KLINE_INTERVAL_FLOOR_MS) return explicit
  const count = Number.isInteger(symbolCount) && symbolCount > 0 ? symbolCount : 1
  return Math.min(KLINE_INTERVAL_MAX_MS, Math.max(KLINE_INTERVAL_FLOOR_MS, Math.floor(KLINE_CYCLE_BUDGET_MS / count)))
}
export function marketClientOptions(symbolCount: number): ClientOptions {
  return {minRequestIntervalMs:45,pacePublicMarket:true,klineIntervalMs:klineIntervalForSymbolCount(symbolCount)}
}
const TRADE_SLICE_MS = 15
const TERMINAL_VIEW = {laneLimit:500,positionLimit:1000,positionStage:'live',fundedPositionsOnly:true,includeCoordinationStats:true} as const
const HISTORY_QUOTE_WAIT_MS = 2_000
/** An entry needs a price from after its candle's close, and the exchange's ticker prices are up to 11 s old. A symbol is therefore read when
 * that price has arrived; without one it is read after this time, so its Sets still advance, without a new entry. */
const POST_CLOSE_QUOTE_WAIT_MS = 20_000
const HISTORY_REQUESTS = 4
const HISTORY_QUEUE_LIMIT = 8
/** History pacing. Defaults keep the trade loop responsive (100 ms slices, 8 candles per engine call). A run that only warms history can raise them with the environment. */
const envInt=(name:string,fallback:number,min:number,max:number)=>{const raw=process.env[name];if(raw===undefined||raw==='')return fallback;const value=Number(raw);return Number.isInteger(value)&&value>=min&&value<=max?value:fallback}
const HISTORY_SLICE_MS=envInt('CTS_HISTORY_SLICE_MS',100,20,1000)
// Every batch recomputes the indicator history once (about 25 ms), whatever its size. A target below that cost shrank the batches to a
// few candles and made a warm-up over ten times slower, so the target is one whole slice.
const HISTORY_BATCH_MAX=envInt('CTS_HISTORY_BATCH_MAX',64,1,256)
const HISTORY_BATCH_TARGET_MS=envInt('CTS_HISTORY_BATCH_TARGET_MS',100,1,200)
/** Opt-in: finish one cold symbol before starting the next, and serve live catch-up first. Off keeps the round-robin default. */
const HISTORY_SEQUENTIAL=process.env.CTS_HISTORY_SEQUENTIAL==='1'
/** Use the verified wallet balance as the live base so the volume factor scales with account size. */
export function sizingNotionalFromBalance(balance:Balance):number{
  if(!Number.isFinite(balance.balance)||balance.balance<=0||balance.balance>1e9)throw new Error('A positive verified USDT wallet balance is required for live sizing')
  return balance.balance
}
const sameSizingNotional=(current:number,next:number)=>Math.abs(current-next)<Math.max(.01,Math.abs(current)*.001)
export function historyBatchSize(processed:number,ms:number,max=HISTORY_BATCH_MAX,targetMs=HISTORY_BATCH_TARGET_MS) {
  // Within the target the batch doubles: scaling by time would stop at one candle once the fixed cost passes half the target.
  return Math.max(1,Math.min(max,ms<=targetMs?processed*2:Math.floor(targetMs*processed/ms)))
}
function retainEvents(target:EngineEvent[],source:readonly EngineEvent[],limit=5000){
  if(source.length>=limit)target.length=0
  for(let i=Math.max(0,source.length-limit);i<source.length;i++)target.push(source[i])
  if(target.length>limit)target.splice(0,target.length-limit)
}
export class TerminalRuntime {
  engine: TradingEngine
  control: Control
  private tradeStream?:BingxTradeStream
  private tradeBars=new TradeBarBuilder()
  private tradeGeneration=0
  private tradeBatch?:TradeBatch
  private tradeTimer?:ReturnType<typeof setTimeout>
  private tradeSerialPending=false
  private tradeBarsRecorded=0
  private timer?: ReturnType<typeof setTimeout>
  private executionTimer?: ReturnType<typeof setTimeout>
  private reconciledAt = 0
  private readonly owner=randomUUID()
  private leased=false
  private leaseRenewedAt=0
  private leaseLost=false
  private hydratedCheckpointToken:string|null=null
  private heartbeat?:ReturnType<typeof setInterval>
  private checkpointAt=0
  private checkpointIntentRevision=-1
  private bufferedEvents:EngineEvent[]=[]
  private sequence: Promise<unknown> = Promise.resolve()
  private executionTask?:Promise<void>
  private readonly executionRetryAt=new Map<string,number>()
  private quoteTask?:Promise<void>
  private freshDiag:Record<string,number>={};private freshDiagAt=0
  private quoteResult?:Awaited<ReturnType<BingxClient["quotes"]>>
  private quoteError:Error|null=null
  private quoteGeneration=0
  private accountTask?:Promise<void>
  private accountRetryAt=0
  private accountGeneration=0
  private accountError:string|null=null
  private bars = new Map<string,Bar>()
  private warmJobs=new Map<string,HistoryJob>()
  private warmRetryAt=new Map<string,number>()
  private marks = new Map<string,{price:number;timestamp:number}>()
  private client:BingxClient
  private executor:DemoExecutor
  constructor(readonly connectionId:ConnectionId='bingx-x02',readonly store:StateStore=getStore(connectionId),private readonly createClient:(id:ConnectionId,options?:ClientOptions)=>BingxClient=connectionClient) {
    connectionInfo(connectionId)
    const restoredControl = this.store.get<Control>('control')
    this.client=this.createClient(connectionId,marketClientOptions(restoredControl?.symbolCount??DEFAULT_CONTROL.symbolCount))
    this.executor=new DemoExecutor(this.store,this.createClient(connectionId),{connectionId,beforeSubmit:()=>this.ensureLease(),validateIntent:intent=>this.validateLiveIntent(intent)})
    const restored = this.store.loadEngineState()
    this.hydratedCheckpointToken=this.store.loadedCheckpointToken()
    if (restored) restored.settings = withDefaultExecProfile(restored.settings)
    this.engine = restored ? TradingEngine.fromOwnedCheckpoint(restored) : new TradingEngine(withDefaultExecProfile({...DEFAULT_ENGINE_SETTINGS,connectionId,stageGateMode:"exec-branches",catalog:structuredClone(STEP_ENGINE_CATALOG)}))
    this.engine.setMemoryGuard(getHeapStatistics().heap_size_limit)
    this.engine.observeLiveCloses(trade=>this.executor.recordSimulatedClose(this.connectionId,trade))
    if(this.engine.settings.connectionId!==connectionId)throw new Error('Engine checkpoint belongs to another connection')
    this.control = { ...DEFAULT_CONTROL, ...restoredControl, warmed: [] }
  }
  private validateLiveIntent(intent:import('./types').ExecutionIntent){
    if(!this.control.exchangeExecution||!this.engine.isLiveIntentEligible(intent.positionId))throw new Error('Entry/add signal is no longer active or its qualification changed; no exchange order submitted')
    const account=this.store.get<{balance:number;updatedAt:number}>('account')
    if(!account||!Number.isFinite(account.balance)||account.balance<=0||Date.now()-account.updatedAt>60_000)throw new Error('A fresh verified USDT wallet balance is required for volume-factor sizing; no exchange order submitted')
  }
  private ensureLease() {
    if(this.leaseLost)throw new Error('Execution ownership was lost; restart this process to reload durable state')
    if(this.leased){
      const now=Date.now(),renew=now-this.leaseRenewedAt>=1000
      if(renew?this.store.renewLease(this.owner):this.store.ownsLease(this.owner)){if(renew)this.leaseRenewedAt=now;return}
      this.leaseLost=true;this.control.running=false;clearTimeout(this.timer);clearTimeout(this.executionTimer);throw new Error('Another runtime owns execution or this runtime lease expired')
    }
    let acquired=false
    for(let attempt=0;attempt<3;attempt++){
      if(!this.store.acquireLease(this.owner))throw new Error('Another CTS-C process owns this data directory')
      if(this.hydratedCheckpointToken===this.store.checkpointToken()){
        if(!this.store.renewLease(this.owner)){this.leaseLost=true;throw new Error('Runtime ownership expired during checkpoint verification')}
        acquired=true;break
      }
      this.store.releaseLease(this.owner)
      // Hydration can take longer than a lease on a large journal. Do it unowned, then
      // verify the exact checkpoint generation after reacquiring before any mutation.
      const restored=this.store.loadEngineState()
      if(restored){if(restored.settings.connectionId!==this.connectionId)throw new Error('Engine checkpoint belongs to another connection');restored.settings=withDefaultExecProfile(restored.settings);this.engine=TradingEngine.fromOwnedCheckpoint(restored);this.engine.setMemoryGuard(getHeapStatistics().heap_size_limit);this.engine.observeLiveCloses(trade=>this.executor.recordSimulatedClose(this.connectionId,trade))}
      this.hydratedCheckpointToken=this.store.loadedCheckpointToken()
    }
    if(!acquired)throw new Error('Checkpoint changed repeatedly before execution ownership')
    this.leased=true
    this.leaseRenewedAt=Date.now()
    try{
      this.executor.recoverRetainedSimulatedCloses(this.connectionId,this.engine.retainedLiveCloses())
    }catch(error){
      // A failed repair must not make a second call bypass initial verification.
      this.leaseLost=true;this.leased=false;this.control.running=false
      this.store.releaseLease(this.owner)
      throw error
    }
    this.heartbeat=setInterval(()=>{try{this.ensureLease()}catch(error){this.control.lastError=error instanceof Error?error.message:'Ownership lost';clearInterval(this.heartbeat)}},5000)
    this.heartbeat.unref?.()
    this.control={...this.control,...this.store.get<Control>('control'),warmed:[]}
  }
  async quiesce(){
    let failure:unknown
    try{await this.serial(async()=>this.stop())}catch(error){failure=error}
    await this.executionTask
    await this.serial(async()=>{})
    if(failure)throw failure
  }
  assertOwnership(){this.ensureLease()}
  /** Offline observed-history preparation, with bounded work and a checkpoint
   * per symbol. It cannot enable entries or silently renew a lost lease. */
  async warmObservedHistory(symbol:string,candles:Candle[]){
    if(this.control.running||this.control.exchangeExecution)throw new Error('Offline history warmup requires a stopped runtime')
    validateObservedCandles(candles)
    const latest=Math.floor(Date.now()/60000)*60000
    if(candles.some((bar,i)=>bar.timestamp>latest||bar.timestamp%60000!==0||(i>0&&bar.timestamp-candles[i-1].timestamp!==60000)))throw new Error('Warmup requires complete contiguous one-minute observations')
    // This path is offline. Reuse each ported signal vector across a useful
    // batch while still yielding and renewing ownership between chunks.
    let batchSize=64
    for(let offset=0;offset<candles.length;){
      this.ensureLease()
      const chunk=candles.slice(offset,offset+batchSize), began=performance.now()
      this.engine.processCandles(symbol,chunk,{allowExecution:false,eventLimit:0})
      const elapsed=Math.max(1,performance.now()-began)
      batchSize=Math.max(1,Math.min(512,chunk.length*2,Math.floor(200*chunk.length/elapsed)))
      offset+=chunk.length
      await new Promise<void>(resolve=>setImmediate(resolve))
    }
    this.persist()
  }
  shutdown(){this.stopTradeStream();clearInterval(this.heartbeat);if(this.leased&&!this.leaseLost&&this.store.ownsLease(this.owner)){this.persist();this.store.releaseLease(this.owner)}clearTimeout(this.timer);clearTimeout(this.executionTimer);this.leased=false;this.leaseLost=true;this.control.running=false}
  serial<T>(operation:()=>Promise<T>): Promise<T> { const next=this.sequence.catch(()=>{}).then(operation); this.sequence=next; return next }
  private checkpointMs=0
  private persist(events: EngineEvent[] = [],force=true) {
    this.ensureLease();retainEvents(this.bufferedEvents,events)
    if(!force&&this.engine.intentRevision===this.checkpointIntentRevision){
      const elapsed=Date.now()-this.checkpointAt
      // A checkpoint blocks trading while it is written: space it by its own cost.
      if(elapsed<pollPause(this.checkpointMs,15_000))return
      const cold=this.control.warmed.length<this.engine.managedSymbols().length
      if(elapsed<30000&&cold&&!this.executor.lots?.().some(lot=>lot.quantity>1e-10))return
    }
    const began=performance.now()
    const metadata=this.engine.checkpointPayload(),settings=this.engine.settings
    if(this.store.hasLaneCheckpoint())this.store.saveLaneCheckpoint(metadata,this.engine.checkpointLanes(),this.bufferedEvents,settings,()=>this.ensureLease())
    else this.store.migrateLaneCheckpoint(metadata,this.engine.checkpointLanes(true),this.bufferedEvents,settings,()=>this.ensureLease())
    this.engine.checkpointSaved();this.store.set('control',this.control)
    this.bufferedEvents=[];this.checkpointAt=Date.now();this.checkpointMs=performance.now()-began;this.checkpointIntentRevision=this.engine.intentRevision
  }
  async start(options:{symbols?:string[]}={}) {
    this.ensureLease()
    const requested=options.symbols?.map(normalizeSymbol)
    if(requested&&(requested.length!==this.control.symbolCount||new Set(requested).size!==requested.length||requested.some(symbol=>!/^[A-Z0-9]{1,30}-USDT$/.test(symbol))))throw new Error('Explicit symbols must match the configured count and supported universe')
    if(!connectionCredentials(this.connectionId))throw new Error(`Dedicated ${connectionInfo(this.connectionId).name} credentials are unavailable on the server.`)
    this.quoteGeneration++;this.quoteResult=undefined;this.quoteError=null
    this.accountGeneration++;this.accountError=null;this.accountRetryAt=0
    this.client = this.createClient(this.connectionId,marketClientOptions(this.control.symbolCount))
    this.executor = new DemoExecutor(this.store,this.createClient(this.connectionId),{connectionId:this.connectionId,beforeSubmit:()=>this.ensureLease(),validateIntent:(intent)=>this.validateLiveIntent(intent)})
    const [balance,contracts,quotes] = await Promise.all([this.client.balance(),this.client.contracts(),this.client.quotes()])
    this.ensureLease()
    const liveBaseNotional=sizingNotionalFromBalance(balance)
    this.store.set('account',{...balance,updatedAt:Date.now(),source:connectionInfo(this.connectionId).environment})
    const available=new Set(quotes.filter(q=>q.price>0).map(q=>q.symbol))
    const priority=['BTC-USDT','ETH-USDT','SOL-USDT','XRP-USDT','BCH-USDT','DOGE-USDT']
    const supported=new Set(contracts.map(c=>c.symbol))
    if(requested?.some(symbol=>!supported.has(symbol)||!available.has(symbol)))throw new Error('Explicit symbols require current contract metadata and quotes for every symbol')
    // Automatic selection skips contracts that reject API orders or were listed inside the warm-up window: they cannot supply a full history.
    const historyStart=Date.now()-this.control.historyCandles*60_000
    // TradFi contracts (NCFX forex, NCSK stocks, NCCO commodities, NCSI indices) pause outside market hours, so their minute history has gaps.
    const unfit=new Set(contracts.filter(c=>/^NC(FX|SK|CO|SI)/.test(c.symbol)||c.apiOpen===false||(c.launchTime!==undefined&&c.launchTime>historyStart)).map(c=>c.symbol))
    const exchangeOrder=[...new Set([...priority,...contracts.map(c=>c.symbol)])].filter(s=>supported.has(s)&&available.has(s)&&(requested||!unfit.has(s)))
    // Tight ranges earn their cost back on volatile symbols (see core/universe.ts); the exchange order stays the fallback.
    let ranked:string[]|undefined
    if(!requested&&(this.control.symbolSelection??UNIVERSE_DEFAULTS.selection)==='volatility'){
      try{ranked=rankByVolatility(await this.client.tickers24h(),exchangeOrder,{count:this.control.symbolCount,minQuoteVolume:this.control.symbolMinQuoteVolume??UNIVERSE_DEFAULTS.minQuoteVolume})}catch{ranked=undefined}
    }
    const symbols=requested??(ranked?.length?ranked:exchangeOrder).slice(0,this.control.symbolCount)
    if(!symbols.length)throw new Error('No tradable contracts returned for this connection')
    this.ensureLease()
    const settings=this.engine.settings
    const symbolFees:NonNullable<EngineSettings['symbolFees']>={},feeReadFailures:string[]=[]
    for(const symbol of symbols)if(settings.symbolFees?.[symbol])symbolFees[symbol]=settings.symbolFees[symbol]
    try{
      const fee=await this.client.commission()
      for(const symbol of symbols)symbolFees[symbol]={makerFeePct:Math.max(0,fee.maker*100),takerFeePct:fee.taker*100}
    }catch{for(const symbol of symbols)feeReadFailures.push(symbol)}
    this.ensureLease()
    // Removed symbols remain managed until their owned paper positions close. Symbols and fees change in one step: each change rebuilds
    // every Set, which takes many seconds for a large book and stops trading meanwhile.
    this.engine.updateSettings({...settings,symbols,baseNotional:liveBaseNotional,symbolFees})
    this.control={...this.control,running:true,exchangeExecution:true,lastError:null,feeReadFailures,feeCheckedAt:Date.now()}
    this.persist()
    this.startTradeStream()
    this.scheduleExecution()
    this.schedule()
  }
  pause() { this.ensureLease();this.control.exchangeExecution=false; this.persist() }
  stop() { this.ensureLease();this.stopTradeStream();this.control.running=false;this.control.exchangeExecution=false;clearTimeout(this.timer);this.timer=undefined;clearTimeout(this.executionTimer);this.executionTimer=undefined;this.persist() }
  resume() { if(this.control.running){try{this.ensureLease();if(connectionCredentials(this.connectionId)){this.startTradeStream();this.scheduleExecution();this.schedule();}else{this.control.running=false;this.control.lastError=`${connectionInfo(this.connectionId).name} credentials unavailable after restart`;this.persist()}}catch(error){this.control.running=false;this.control.lastError=error instanceof Error?error.message:'Runtime ownership unavailable'}} }
  private startTradeStream(){
    this.stopTradeStream()
    if(this.engine.settings.catalog.microTradeStream!==true)return
    this.tradeStream=new BingxTradeStream(this.connectionId)
    this.tradeStream.start(this.engine.managedSymbols())
    this.scheduleTrades()
  }
  private stopTradeStream(){
    this.tradeStream?.stop()
    this.tradeStream=undefined
    clearTimeout(this.tradeTimer)
    this.tradeTimer=undefined
    this.tradeBatch=undefined
    this.tradeBars.reset()
  }
  private scheduleTrades(){
    if(this.tradeTimer||!this.control.running||!this.tradeStream)return
    this.tradeTimer=setTimeout(()=>{
      this.tradeTimer=undefined
      if(!this.tradeSerialPending){
        this.tradeSerialPending=true
        void this.serial(async()=>this.consumeTrades()).catch(error=>{this.control.lastError=error instanceof Error?error.message:'Trade processing failed'}).finally(()=>{this.tradeSerialPending=false;this.scheduleTrades()})
      }
    },this.tradeBatch&&!this.tradeBatch.bars.length?0:100)
    this.tradeTimer.unref?.()
  }
  private consumeTrades(){
    if(!this.control.running||!this.tradeStream)return
    this.ensureLease()
    if(this.tradeGeneration!==this.tradeStream.status.generation){
      this.tradeGeneration=this.tradeStream.status.generation
      this.tradeBatch=undefined
      this.tradeBars.reset()
    }
    const deadline=performance.now()+TRADE_SLICE_MS
    let batch=this.tradeBatch
    if(!batch){
      batch={trades:[],bars:[],offset:0}
      const latest=Date.now()+5000
      for(const trade of this.tradeStream.drain(1000)){
        if(trade.timestamp>latest)continue
        const observed=this.tradeBars.ingest(trade)
        if(!observed.accepted)continue
        batch.trades.push({trade,bar:observed.bar})
        if(observed.bar)batch.bars.push({symbol:trade.symbol,bar:observed.bar})
      }
      this.tradeBatch=batch
    }
    // An I/O failure leaves the batch pending. Bar evidence is durable before
    // any candle can open a risk intent, including on the retry.
    if(batch.bars.length){
      this.store.saveTradeBars(batch.bars)
      this.tradeBarsRecorded+=batch.bars.length
      batch.bars.length=0
    }
    const first=batch.offset,events:EngineEvent[]=[]
    while(batch.offset<batch.trades.length&&(batch.offset===first||performance.now()<deadline)){
      const {trade,bar}=batch.trades[batch.offset++]
      if(bar?.complete){
        // Each micro lane warms on its own observed bars and stage proofs.
        const fresh=Date.now()-trade.timestamp<=15000
        retainEvents(events,this.engine.processCandles(trade.symbol,[bar],{barSeconds:10,allowExecution:fresh&&this.control.exchangeExecution,eventLimit:fresh?5000:0}))
      }
      if((this.marks.get(trade.symbol)?.timestamp??0)<=trade.timestamp)this.marks.set(trade.symbol,{price:trade.price,timestamp:trade.timestamp})
      retainEvents(events,this.engine.processTick(trade.symbol,trade.price,trade.timestamp,true,this.control.warmed.includes(trade.symbol)?"all":"micro"))
    }
    if(batch.offset===batch.trades.length)this.tradeBatch=undefined
    if(events.length)this.persist(events,false)
    this.pumpExecution()
  }
  private scheduleExecution() {
    if (this.executionTimer || !this.control.running) return
    this.executionTimer = setTimeout(() => {
      this.executionTimer = undefined
      try { this.pumpExecution(Date.now() - this.reconciledAt >= RECONCILIATION_INTERVAL_MS) }
      catch (error) { this.control.lastError=error instanceof Error?error.message:"Executor unavailable" }
      finally { this.scheduleExecution() }
    }, EXECUTION_INTERVAL_MS)
    this.executionTimer.unref?.()
  }
  /** Wake execution on its own cadence and on market ticks.
   * One in-flight cycle; venue pacing and durable intent claims still apply. */
  private pumpExecution(reconcile=false){
    if(!this.control.running)return
    this.ensureLease()
    if(this.executionTask)return
    const intents=this.engine.pendingIntents()
    if(!reconcile&&!intents.length)return
    const submittedIntentIds=new Set(intents.filter(intent=>this.store.hasExecutionIntent(intent.connectionId,intent.id)).map(intent=>intent.id))
    const pending=intents.filter(intent=>this.control.exchangeExecution||intent.kind==='close'||submittedIntentIds.has(intent.id))
    const now=Date.now()
    const plan=planExecutionIntents(pending,{activePositionIds:this.engine.activeLivePositionIds(),submittedIntentIds,retryAt:this.executionRetryAt,now,limit:DEFAULT_INTENT_BATCH_LIMIT,perPositionLimit:1})
    const events:EngineEvent[]=[]
    const byId=new Map(pending.map(intent=>[intent.id,intent]))
    for(const rejection of plan.rejected){
      this.executionRetryAt.delete(rejection.id)
      this.engine.markExecution(rejection.id,{status:'rejected',error:rejection.error})
      const intent=byId.get(rejection.id)!
      events.push({type:'execution',laneId:intent.laneId,stage:'live',timestamp:now,status:'rejected',reason:rejection.error})
    }
    if(events.length)this.persist(events)
    const next=plan.ready[0]
    const maintenance=reconcile||plan.ready.some(intent=>submittedIntentIds.has(intent.id))
    if(!maintenance&&!next)return
    if(maintenance)this.reconciledAt=now
    this.executionTask=this.executor.process(plan.ready,maintenance).then(updates=>this.serial(async()=>{
      const pendingById=new Map(this.engine.pendingIntents().map(intent=>[intent.id,intent])),audit:EngineEvent[]=[]
      for(const update of updates){
        const intent=pendingById.get(update.id)
        if(!intent)continue
        if(update.status==='unknown'){
          // Periodic reconciliation must not postpone a waiting retry indefinitely.
          if(plan.ready.some(intent=>intent.id===update.id))this.executionRetryAt.set(update.id,Date.now()+RECONCILIATION_INTERVAL_MS)
          continue
        }
        this.executionRetryAt.delete(update.id)
        this.engine.markExecution(update.id,{...update,status:update.status})
        audit.push({type:'execution',laneId:intent.laneId,stage:'live',timestamp:Date.now(),status:update.status,reason:update.error})
      }
      if(audit.length)this.persist(audit)
    })).catch(error=>{this.control.lastError=error instanceof Error?error.message:'Executor unavailable'}).finally(()=>{this.executionTask=undefined})
  }
  private prefetchHistory() {
    if(!this.control.running)return
    const latest=Math.floor(Date.now()/60000)*60000
    const warmed = new Set(this.control.warmed)
    const needed=this.engine.managedSymbols().filter(symbol=>(!warmed.has(symbol)||(this.engine.lastProcessedAt(symbol)??latest)<latest)&&!this.warmJobs.has(symbol)&&(this.warmRetryAt.get(symbol)??0)<=Date.now())
    let reading = 0
    for (const job of this.warmJobs.values()) if (!job.data && !job.error) reading++
    const capacity = Math.max(0,Math.min(HISTORY_REQUESTS-reading,HISTORY_QUEUE_LIMIT-this.warmJobs.size))
    if (!capacity) return
    const cold = needed.filter(symbol=>!warmed.has(symbol))
    const overdue = Date.now()-latest>=POST_CLOSE_QUOTE_WAIT_MS
    const current = needed.filter(symbol=>warmed.has(symbol)&&(overdue||(this.engine.lastProcessedAt(symbol)??0)<latest-60_000||(this.marks.get(symbol)?.timestamp??0)>=latest))
    // Reserve room for recent candles without letting catch-up starve the next
    // cold symbol. Sequential warm-up keeps only one cold page in flight.
    const coldJobs = [...this.warmJobs.keys()].filter(symbol=>!warmed.has(symbol)).length
    const coldSlots = HISTORY_SEQUENTIAL ? Math.max(0,1-coldJobs) : Math.ceil(capacity/2)
    const available = [...cold.slice(0,coldSlots),...current,...(HISTORY_SEQUENTIAL ? [] : cold.slice(coldSlots))].slice(0,capacity)
    for(const symbol of available){
      const job:HistoryJob={};this.warmJobs.set(symbol,job)
      try {
        const plan=job.plan=planHistory(this.control.historyCandles,this.engine.lastProcessedAt(symbol))
        job.live=this.control.warmed.includes(symbol)&&plan.cursor===latest-60000
        if(plan.cursor===plan.cutoff)job.data=[]
        else void closedHistory(this.client,symbol,plan.count,plan.cutoff).then(data=>{
          job.data=data
          job.readyAt=Date.now()
        }).catch(error=>{job.error=error instanceof Error?error.message:'History unavailable'})
      } catch(error){job.error=error instanceof Error?error.message:'History unavailable'}
    }
  }
  private refreshAccount(){
    if(this.accountTask||Date.now()<this.accountRetryAt||Date.now()-(this.store.get<{updatedAt:number}>('account')?.updatedAt??0)<=30000)return
    const generation=this.accountGeneration
    this.accountTask=Promise.resolve().then(()=>this.client.balance()).then(balance=>this.serial(async()=>{
      if(generation!==this.accountGeneration||this.leaseLost||!this.leased||!this.control.running)return
      this.ensureLease()
      const liveBaseNotional=sizingNotionalFromBalance(balance)
      if(!sameSizingNotional(this.engine.settings.baseNotional,liveBaseNotional))this.engine.updateSettings({...this.engine.settings,baseNotional:liveBaseNotional})
      this.store.set('account',{...balance,updatedAt:Date.now(),source:connectionInfo(this.connectionId).environment})
      this.accountError=null
    })).catch(error=>{
      this.accountRetryAt=Date.now()+30000
      if(!this.leaseLost&&this.control.running)this.accountError=`Account refresh: ${error instanceof Error?error.message:'unavailable'}`
    }).finally(()=>{this.accountTask=undefined})
  }
  private verifiedQuote(symbol:string,cutoff:number|undefined):boolean{
    const mark=this.marks.get(symbol),now=Date.now()
    return cutoff!==undefined&&Boolean(mark&&mark.timestamp>=cutoff&&mark.timestamp<=now+5000&&now-mark.timestamp<=15000)
  }
  private consumeHistory(events:EngineEvent[],overlapOnly=false){
      const now = Date.now()
      const warmed=[...this.warmJobs.entries()].filter(([symbol,job])=>{
        if (job.error) return true
        if (!job.data) return false
        job.readyAt ??= now
        return !job.live || now-job.readyAt>=HISTORY_QUOTE_WAIT_MS || this.verifiedQuote(symbol,job.plan?.cutoff)
      }).sort((a,b)=>HISTORY_SEQUENTIAL?Number(b[1].live===true)-Number(a[1].live===true):0).slice(0,overlapOnly?3:8)
      const batchBegan=performance.now()
      // The longer slice applies only while no exchange lot is open; with exposure the slice stays at the 100 ms default.
      const slice=HISTORY_SLICE_MS>100&&this.executor.lots().some(lot=>lot.quantity>1e-10)?100:HISTORY_SLICE_MS
      for(const [symbol,job] of warmed){
        if(performance.now()-batchBegan>=slice)break
        this.ensureLease()
        try {
          if(job.error)throw new Error(job.error)
          if(job.data){
            if(!job.validated){
              validateObservedCandles(job.data)
              if(job.plan){
                if(this.engine.lastProcessedAt(symbol)!==job.plan.cursor)throw new Error('History cursor changed during recovery')
                validateHistory(symbol,job.data,job.plan)
              }
              job.cursor=this.engine.lastProcessedAt(symbol)
              const cursor=job.cursor
              job.data=job.data.filter(candle=>cursor===null||candle.timestamp>cursor)
              job.offset=0;job.validated=true
            }
            if(this.engine.lastProcessedAt(symbol)!==job.cursor)throw new Error('History cursor changed during a partial recovery')
            const end=Math.min(job.data.length,(job.offset??0)+(HISTORY_SEQUENTIAL?1_000_000:128))
            while((job.offset??0)<end&&performance.now()-batchBegan<slice){
              this.ensureLease()
              const offset=job.offset??0, chunk=job.data.slice(offset,Math.min(end,offset+(job.batchSize??1)))
              const fresh:boolean=job.live===true&&job.data.length===1&&job.plan?.cutoff===Math.floor(Date.now()/60000)*60000&&this.verifiedQuote(symbol,job.plan.cutoff)
              if(job.live!==undefined&&process.env.CTS_DIAG_FRESH){
                const why=fresh?'fresh':job.live!==true?'notLive':job.data.length!==1?'multi':job.plan?.cutoff!==Math.floor(Date.now()/60000)*60000?'cutoffStale':'noQuote'
                this.freshDiag[why]=(this.freshDiag[why]??0)+1
                if(Date.now()-this.freshDiagAt>60000){this.freshDiagAt=Date.now();process.stderr.write(JSON.stringify({freshDiag:this.freshDiag,at:new Date().toISOString()})+'\n')}
              }
              const began=performance.now()
              retainEvents(events,this.engine.processCandles(symbol,chunk,{allowExecution:fresh&&this.control.exchangeExecution,eventLimit:fresh?5000:0}))
              job.batchSize=historyBatchSize(chunk.length,performance.now()-began)
              job.offset=offset+chunk.length;job.cursor=this.engine.lastProcessedAt(symbol)
            }
            if((job.offset??0)>=job.data.length){
              this.warmJobs.delete(symbol)
              if((!job.plan||job.plan.cutoff>=Math.floor(Date.now()/60_000)*60_000)&&!this.control.warmed.includes(symbol))this.control.warmed.push(symbol)
            }else if(!HISTORY_SEQUENTIAL){this.warmJobs.delete(symbol);this.warmJobs.set(symbol,job)}
          }
        } catch(error) {this.warmJobs.delete(symbol);this.control.lastError=`${symbol}: ${error instanceof Error?error.message:'History unavailable'}`;this.warmRetryAt.set(symbol,Date.now()+30000)}
      }
      if(warmed.length)this.persist(events.splice(0),false)
  }
  private schedule() { if(this.timer||!this.control.running)return; const warming=this.control.warmed.length<this.engine.managedSymbols().length;this.timer=setTimeout(()=>{this.timer=undefined;void this.serial(()=>this.tick()).finally(()=>this.schedule())},warming?100:250);this.timer.unref?.() }
  private async tick() {
    if(!this.control.running)return
    try {
      this.ensureLease()
      const events:EngineEvent[]=[]
      this.prefetchHistory()
      if(!this.quoteTask){
        const generation=this.quoteGeneration
        this.quoteTask=this.client.quotes().then(quotes=>{
          if(generation===this.quoteGeneration){this.quoteResult=quotes;this.quoteError=null}
        }).catch(error=>{if(generation===this.quoteGeneration)this.quoteError=error instanceof Error?error:new Error('Quotes unavailable')}).finally(()=>{this.quoteTask=undefined})
      }
      await Promise.resolve()
      this.consumeTrades()
      const quotes=this.quoteResult??[];this.quoteResult=undefined
      const now=Date.now(), settings=this.engine.settings
      const managed=new Set(this.engine.managedSymbols())
      let dataGap=false
      this.ensureLease()
      for(const quote of quotes) {
        if(!this.control.warmed.includes(quote.symbol)||!managed.has(quote.symbol))continue
        if(!Number.isFinite(quote.price)||quote.price<=0||!Number.isSafeInteger(quote.timestamp)||quote.timestamp<=0||Date.now()-quote.timestamp>15_000||quote.timestamp>Date.now()+5000)continue
        if((this.marks.get(quote.symbol)?.timestamp??0)<=quote.timestamp)this.marks.set(quote.symbol,{price:quote.price,timestamp:quote.timestamp})
        const bucket=Math.floor(quote.timestamp/60_000)*60_000
        const previous=this.bars.get(quote.symbol)
        if(previous&&bucket>previous.bucket) {
          if(bucket-previous.bucket!==60_000||quote.timestamp-previous.lastObservation>=90_000){
            this.bars.delete(quote.symbol)
            this.control.warmed=this.control.warmed.filter(symbol=>symbol!==quote.symbol)
            this.control.lastError=`${quote.symbol}: market-data gap; recovering closed history`
            dataGap=true
            continue
          }
          // Signal candles come from native, closed OHLCV history, including real volume.
          this.bars.delete(quote.symbol)
        }
        const bar=this.bars.get(quote.symbol)
        if(!bar)this.bars.set(quote.symbol,{bucket,candle:{timestamp:bucket,open:quote.price,high:quote.price,low:quote.price,close:quote.price,volume:0},lastObservation:quote.timestamp})
        else if(quote.timestamp>bar.lastObservation){bar.candle.high=Math.max(bar.candle.high,quote.price);bar.candle.low=Math.min(bar.candle.low,quote.price);bar.candle.close=quote.price;bar.lastObservation=quote.timestamp}
        retainEvents(events,this.engine.processTick(quote.symbol,quote.price,quote.timestamp))
      }
      if(quotes.length)this.control.lastTick=now;if(!dataGap)this.control.lastError=this.quoteError?.message??null
      this.persist(events.splice(0),false)
      if (!this.executionTimer) this.pumpExecution(true)
      this.prefetchHistory()
      this.consumeHistory(events)
      this.pumpExecution()
      this.refreshAccount()
    } catch(error) {this.control.lastError=error instanceof Error?error.message:'Exchange processing unavailable';if(this.leased&&!this.leaseLost&&this.store.ownsLease(this.owner))this.store.set('control',this.control)}
  }
  saveFlatSettings(input:Record<string,unknown>) {
    this.ensureLease()
    const applied=applyFlatSettings(this.engine.settings,input,this.control)
    input=applied.input
    const next=applied.settings
    // A settings change may disable entry lanes; their open positions retain immutable exits.
    this.engine.updateSettings(next)
    if(input.symbolCount!==undefined)this.control.symbolCount=Number(input.symbolCount)
    if(input.historyCandles!==undefined)this.control.historyCandles=Number(input.historyCandles)
    if(input.symbolSelection!==undefined){if(!(UNIVERSE_SELECTIONS as readonly string[]).includes(String(input.symbolSelection)))throw new Error('Symbol selection must be volatility or exchange');this.control.symbolSelection=input.symbolSelection as UniverseSelection}
    if(input.symbolMinQuoteVolume!==undefined)this.control.symbolMinQuoteVolume=Number(input.symbolMinQuoteVolume)
    this.persist()
    if(this.control.running&&input.microTradeStream!==undefined)this.startTradeStream()
  }
  marketDataStatus(){return {...this.tradeStream?.status,barsRecorded:this.tradeBarsRecorded,duplicates:this.tradeBars.duplicates,lateTrades:this.tradeBars.late,gaps:this.tradeBars.gaps,barSeconds:10}}
  snapshot() { return this.describe(this.engine.snapshot(TERMINAL_VIEW)) }
  private terminalView?:Promise<ReturnType<TerminalRuntime['snapshot']>>
  /** For requests: trading continues while the report is built, and simultaneous requests share one. */
  snapshotInSlices() {
    return this.terminalView??=this.engine.snapshotInSlices(TERMINAL_VIEW).then(view=>this.describe(view)).finally(()=>{this.terminalView=undefined})
  }
  private describe(s:Awaited<ReturnType<TradingEngine['snapshotInSlices']>>) {
    const account=this.store.get<{equity:number;updatedAt:number}>('account')
    const exec = s.settings.stageGateMode === "exec-branches"
    const stages=Object.fromEntries(s.stages.filter(stage=>stage.stage!=="exec"||exec||stage.lanes).map(stage=>{
      const sampleSizes = exec ? {} : { required: stage.stage === "exec" ? undefined : s.settings.stageLastN[stage.stage === "live" ? "real" : stage.stage] }
      const candidates = stage.baseCandidates
      const eligibleForSampling = candidates?.observed ?? stage.currentLanes
      const enoughSamples = candidates?.enoughSamples ?? stage.currentEnoughSamples
      return [stage.stage,{sets:stage.currentLanes,allSets:stage.lanes,retiredSets:stage.lanes-stage.currentLanes,tpPf:stage.tpPf,endValidation:stage.endValidation,eligible:stage.stage==='live'&&!exec?stage.admissionReady:stage.currentQualified,enoughSamples,sampleSetCount:eligibleForSampling,samplesPercent:eligibleForSampling?100*enoughSamples/eligibleForSampling:null,pf:stage.closed?stage.profitFactor:null,pfState:stage.pfState,windowPF:stage.currentProfitFactor,windowPfState:stage.currentPfState,open:stage.open,closed:stage.closed,blockedByParent:stage.blockedByParent,admissionReady:stage.admissionReady,validatedWindow:stage.validatedWindow,admittedForward:stage.admittedForward,postStage:stage.postStage,continuation:stage.continuation,currentPostStage:stage.currentPostStage,currentLaterByRange:stage.currentLaterByRange,executed:stage.executed,fundedLive:exec?stage.fundedLive:undefined,execProfiles:stage.execProfiles,autoPf:stage.autoPf,...sampleSizes}]
    }))
    const settings=Object.fromEntries(Object.entries(flatEngineSettings(s.settings,this.control)).map(([k,v])=>[k,typeof v==='object'?JSON.stringify(v):String(v)]))
    const positions=s.positions.filter(p=>p.stage==='live')
    const trades=s.liveTrades, live=s.stages.find(stage=>stage.stage==='live')!.fundedLive!,ownedLots=this.executor.lots()
    const warmedCount=this.control.warmed.filter(symbol=>s.settings.symbols.includes(symbol)).length
    const latestClosedMinute = Math.floor(Date.now()/60_000)*60_000
    const observedCurrent = s.settings.symbols.filter(symbol=>(this.engine.lastProcessedAt(symbol)??0)>=latestClosedMinute).length
    const unrealized=(p:typeof positions[number])=>{const mark=this.marks.get(p.symbol);return mark&&Date.now()-mark.timestamp<=15_000?(mark.price-p.entryPrice)*p.quantity*(p.direction==='long'?1:-1):null}
    return {updatedAt:Date.now(),equity:account&&Date.now()-account.updatedAt<60_000?account.equity:null,paperEquity:s.equity,
      realizedPnl:live.netPnl,fees:live.fees,paperTotals:{closed:live.closed,wins:live.wins,winRate:live.closed&&live.wins!==null?100*live.wins/live.closed:null,longOpen:live.longOpen,shortOpen:live.shortOpen,retainedCloses:trades.length},
      openPositions:positions.map(p=>({id:p.id,connectionId:s.settings.connectionId,symbol:p.symbol,direction:p.direction,entryPrice:p.entryPrice,quantity:p.quantity,status:'paper-open',unrealizedPnl:unrealized(p),realizedPnl:0,fee:null,createdAt:p.openedAt,closedAt:null,source:'paper'})),
      closedPositions:trades.map(p=>({id:p.id,connectionId:s.settings.connectionId,symbol:p.symbol,direction:p.direction,entryPrice:p.entryPrice,quantity:p.quantity,status:'paper-closed',unrealizedPnl:0,realizedPnl:p.netPnl,fee:p.cost,createdAt:p.openedAt,closedAt:p.closedAt,source:'paper'})),
      stages,settings,connectionId:this.connectionId,connections:CONNECTIONS.map(c=>({...c,configured:Boolean(connectionCredentials(c.id)),enabled:c.id===this.connectionId&&this.control.running,liveEnabled:c.id===this.connectionId&&this.control.exchangeExecution})),
      events:this.store.events().map(e=>({timestamp:new Date(Number(e.timestamp)||Date.now()).toISOString(),level:e.status==='rejected'?'error':'info',phase:String(e.stage||'engine'),message:`${e.type}${e.status?' '+e.status:''}: ${e.reason||String(e.laneId||'').slice(0,240)}`,connectionId:this.connectionId})),
      readiness:{x02Configured:Boolean(connectionCredentials('bingx-x02')),configured:Boolean(connectionCredentials(this.connectionId)),environment:connectionInfo(this.connectionId).environment,status:this.control.lastError||this.accountError||(s.laneGuard?.engaged?`Memory guard engaged (${s.laneGuard.heapMB} of ${s.laneGuard.limitMB} MB heap): no new lanes are created, ${s.laneGuard.blockedSpawns} refused`:null)||(this.control.running?warmedCount>=s.symbolCount?`Monitoring ${s.symbolCount} symbols`:`Market warm-up ${warmedCount}/${s.symbolCount}`:connectionCredentials(this.connectionId)?`Configured; ready to verify ${connectionInfo(this.connectionId).environment}`:`Dedicated ${connectionInfo(this.connectionId).name} credentials required`),engineStatus:this.control.running?'running':'stopped',warmedSymbols:warmedCount,currentMinuteSymbols:observedCurrent,lastTick:this.control.lastTick},
      positionCount:live.open,positionDisplayLimit:1000,microMarketData:this.marketDataStatus(),metricScope:'Active sets use the current configuration and gates. Lifetime PF and Live-paper totals retain all recorded cohorts and losses. Recent Live-paper closes have a separate 1,000-row history. Legacy fees remain unavailable when the old checkpoint lacks complete totals. Exchange equity and owned fills are reported separately.',
      coordinationStats:s.coordinationStats,
      engine:{laneGuard:s.laneGuard,processedCandles:s.processedCandles,catalogCount:s.catalogCount,symbolCount:s.symbolCount,lanes:s.lanes.slice(0,500),maxDrawdownPct:s.maxDrawdownPct,equityHistory:s.equityHistory,symbolFees:s.settings.symbolFees??{},feeReadFailures:this.control.feeReadFailures,feeCheckedAt:this.control.feeCheckedAt,feeFallbackSymbols:s.settings.symbols.filter(symbol=>!s.settings.symbolFees?.[symbol])},
      execution:{lots:ownedLots,intents:this.store.intents(100),summary:{...this.executor.summary(ownedLots),dispatchIntervalMs:EXECUTION_INTERVAL_MS,dispatchBatchLimit:DEFAULT_INTENT_BATCH_LIMIT},comparison:this.executor.comparison(ownedLots)},lastReplay:this.store.get('lastReplay')}
  }
}
const shared=globalThis as typeof globalThis&{__ctscRuntimes?:Map<ConnectionId,TerminalRuntime>}
export function getRuntime(connectionId:ConnectionId='bingx-x02'):TerminalRuntime{connectionInfo(connectionId);const runtimes=shared.__ctscRuntimes??=new Map<ConnectionId,TerminalRuntime>();let runtime=runtimes.get(connectionId);if(!runtime){runtime=new TerminalRuntime(connectionId);runtimes.set(connectionId,runtime)}return runtime}
export function shutdownRuntimes(){for(const runtime of shared.__ctscRuntimes?.values()??[])runtime.shutdown()}
