// Offline paper replay. Run with node --import tsx scripts/qualified-continuation.mjs DIR [preset.json]
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { TradingEngine, DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG } from '../core/engine.ts'
import { applyFlatSettings } from '../core/flat-settings.ts'

const [, , directory, preset = new URL('../research-data/qualified-trend.json', import.meta.url), durationDaysRaw = '20'] = process.argv
if (!directory) throw Error('A directory of SYMBOL-USDT.json minute tapes is required')
const durationDays=Number(durationDaysRaw)
if(!Number.isSafeInteger(durationDays)||durationDays<1||durationDays>60)throw Error('Replay duration must be an integer from 1 to 60 days')
const input = JSON.parse(readFileSync(preset,'utf8'))
const files = readdirSync(directory).filter(name=>/^[A-Z0-9]+-USDT\.json$/.test(name)).sort()
if (!files.length) throw Error('No market tapes found')
const minutes = durationDays * 1440
const totals = {}, markets = [], steps = {}, laterByTp = {}, laterByWindow = {}, laneInventory = {}
const runStarted = performance.now()
let start
function record(table,key,value,cash=value) {
  const row = table[key] ??= {closed:0,profit:0,loss:0,cashProfit:0,cashLoss:0,netCashPnl:0}
  row.closed++
  row.profit += Math.max(0,value)
  row.loss += Math.max(0,-value)
  row.cashProfit += Math.max(0,cash)
  row.cashLoss += Math.max(0,-cash)
  row.netCashPnl += cash
  row.pf = row.loss ? row.profit / row.loss : row.profit ? 'infinite' : null
  row.cashPf = row.cashLoss ? row.cashProfit / row.cashLoss : row.cashProfit ? 'infinite' : null
}
for (const file of files) {
  const symbol = file.slice(0,-5)
  const bars = JSON.parse(readFileSync(join(directory,file),'utf8')).slice(-minutes)
  start ??= bars[0]?.timestamp
  if (bars.length!==minutes || bars.some((b,i)=>b.timestamp!==start+i*60000)) throw Error('Incomplete or unaligned tape for '+symbol)
  const {settings} = applyFlatSettings({...DEFAULT_ENGINE_SETTINGS, symbols:[symbol],catalog:structuredClone(STEP_ENGINE_CATALOG)},
    input,{symbolCount:files.length,historyCandles:minutes})
  const engine = new TradingEngine(settings)
  const book = {}, decisions = {}, distinct = new Set()
  engine.observeStageDecisions(({stage,reason})=>{
    const key=stage+' '+reason
    decisions[key]=(decisions[key]??0)+1
  })
  engine.observeStageCloses(trade=>{
    const lane=engine.state.lanes[trade.laneId]
    const {stage,admission,openedAt,closedAt,entryPrice,exitPrice,quantity,cost,notional,direction} = trade
    if(!lane)throw Error('Closed trade has no owning lane '+trade.id)
    if (stage!=='base' && (!trade.parentPositionId || !admission?.length ||
        admission.some(p=>{
          const parent=engine.state.lanes[p.laneId]
          return !p.qualified || !p.count || p.count!==p.required || p.checkedAt!==openedAt ||
            !Number.isFinite(p.profitFactor) || p.profitFactor<p.minPF || !Number.isInteger(p.pfSampleCount) || p.pfSampleCount<(settings.stageMinSamples??12) ||
            !parent || parent.symbol!==lane.symbol || parent.direction!==lane.direction ||
            parent.config.branch?.geometryId!==lane.config.branch?.geometryId
        }))) throw Error('Bad parent admission '+trade.id)
    const gross = (direction==='long'?1:-1)*(exitPrice-entryPrice)*quantity
    const fillGross=trade.fills.reduce((sum,fill)=>sum+(direction==='long'?1:-1)*(exitPrice-fill.price)*fill.quantity,0)
    if(!Number.isFinite(cost)||cost<0||!Number.isFinite(notional)||notional<=0||Math.abs(fillGross-gross)>1e-8)throw Error('Fill/cost settlement mismatch '+trade.id)
    const net = (gross-cost)*100/notional
    if (!Number.isFinite(net) || Math.abs(net-trade.netReturnPct)>1e-8 || Math.abs(gross-cost-trade.netPnl)>1e-8) throw Error('Settlement mismatch '+trade.id)
    const add=(key,value,cash=value)=>{record(book,key,value,cash);record(totals,key,value,cash)}
    if (trade.progressionProof) {
      const proof=trade.progressionProof
      if (!proof.qualified || proof.laneId!==trade.laneId || proof.checkedAt!==openedAt || proof.count!==proof.required ||
          !Number.isInteger(proof.pfSampleCount) || proof.pfSampleCount<(settings.stageMinSamples??12) || !Number.isFinite(proof.profitFactor) || proof.profitFactor<proof.minPF)
        throw Error('Unqualified or unrelated transfer '+trade.id)
      add(stage+' gross',gross*100/notional,gross)
      add(stage+' later',net,trade.netPnl)
      const tp=lane.config.tpStep??0
      record(laterByTp,`${stage}/${tp}`,net,trade.netPnl)
      const window=lane.config.branch?.windows?.[stage]
      const windowKey=window?JSON.stringify([window.long,window.short,window.minimal,window.shortPolarity,window.minimalPolarity,window.pause??0,...(window.next?["next",window.next]:[])]):'context'
      record(laterByWindow,`${stage}/${lane.config.range}/${tp}/${lane.coordination}/${lane.direction}/${windowKey}`,net,trade.netPnl)
    }
    if (!trade.executed) return
    add(stage+' funded',net,trade.netPnl)
    if (stage!=='exec') return
    const tp=String(lane.config.tpStep??0)
    record(steps,tp,net,trade.netPnl)
    add(closedAt<start+minutes*30000?'first half':'last half',net,trade.netPnl)
    // Supplemental concentration diagnostic. Never deduplicate the actual book.
    const key=[direction,tp,openedAt,closedAt].join('/')
    if (!distinct.has(key)) {distinct.add(key);add('distinct timed trades',net,trade.netPnl)}
  })
  engine.processCandles(symbol,bars,{eventLimit:0})
  const {stages,catalogCount,lanes} = engine.snapshot({positionLimit:0,sharedReadOnly:true})
  const validatedIds=new Set(lanes.filter(l=>l.validated).map(l=>l.id))
  for (const lane of Object.values(engine.state.lanes)) {
    const stage = lane.stage
    const window = lane.config.branch?.windows?.[stage==="live"?"exec":stage]
    if (!window) continue
    const windowKey = JSON.stringify([window.long,window.short,window.minimal,window.shortPolarity,window.minimalPolarity,window.pause??0,...(window.next?["next",window.next]:[])])
    const key = `${stage}/${lane.config.range}/${lane.config.tpStep??0}/${lane.coordination}/${lane.direction}/${windowKey}`
    const row = laneInventory[key] ??= {lanes:0,open:0,closed:0,qualified:0}
    row.lanes++
    row.open += lane.open ? 1 : 0
    row.closed += lane.closedCount
    row.qualified += validatedIds.has(lane.id) ? 1 : 0
  }
  for (const stage of stages) {
    const row=book[stage.stage+' later']
    if ((row?.closed??0)!==(stage.postStage?.closed??0)) throw Error('Later count mismatch')
    if (row?.loss && Math.abs(row.pf-stage.postStage.profitFactor)>1e-8) throw Error('Later PF mismatch')
  }
  for(const field of ['closed','profit','loss']){
    if(Math.abs((book['exec funded']?.[field]??0)-(book['live funded']?.[field]??0))>1e-8)throw Error('Live mirror mismatch')
  }
  markets.push({symbol,catalogCount,book,decisions,validated:stages.map(s=>({stage:s.stage,window:s.validatedWindow,steps:s.tpPf}))})
}
console.log(JSON.stringify({start,minutes,durationDays,symbolCount:files.length,totals,steps,laterByTp,laterByWindow,laneInventory,
  elapsedMs:performance.now()-runStarted,peakRssKb:process.resourceUsage().maxRSS,markets}))
