// Offline paper replay. Run with node --import tsx scripts/qualified-continuation.mjs DIR [preset.json]
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { TradingEngine, DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG } from '../core/engine.ts'
import { applyFlatSettings } from '../core/flat-settings.ts'

const [, , directory, preset = new URL('../research-data/qualified-trend.json', import.meta.url)] = process.argv
if (!directory) throw Error('A directory of SYMBOL-USDT.json minute tapes is required')
const input = JSON.parse(readFileSync(preset,'utf8'))
const files = readdirSync(directory).filter(name=>/^[A-Z0-9]+-USDT\.json$/.test(name)).sort()
if (!files.length) throw Error('No market tapes found')
const minutes = 20 * 1440
const totals = {}, markets = [], steps = {}
let start
function record(table,key,value) {
  const row = table[key] ??= {closed:0,profit:0,loss:0}
  row.closed++
  row.profit += Math.max(0,value)
  row.loss += Math.max(0,-value)
  row.pf = row.loss ? row.profit / row.loss : row.profit ? 'infinite' : null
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
    const {stage,admission,openedAt,closedAt,entryPrice,exitPrice,quantity,cost,notional,direction} = trade
    if (stage!=='base' && (!trade.parentPositionId || !admission?.length ||
        admission.some(p=>!p.qualified || !p.count || p.count!==p.required || p.checkedAt!==openedAt ||
          !Number.isFinite(p.profitFactor) || p.profitFactor<p.minPF))) throw Error('Bad parent admission '+trade.id)
    const gross = (direction==='long'?1:-1)*(exitPrice-entryPrice)*quantity
    const net = (gross-cost)*100/notional
    if (!Number.isFinite(net) || Math.abs(net-trade.netReturnPct)>1e-8) throw Error('Settlement mismatch '+trade.id)
    const add=(key,value)=>{record(book,key,value);record(totals,key,value)}
    if (trade.progressionProof) {
      if (!trade.progressionProof.qualified) throw Error('Unqualified transfer')
      add(stage+' gross',gross*100/notional)
      add(stage+' later',net)
    }
    if (!trade.executed) return
    add(stage+' funded',net)
    if (stage!=='exec') return
    const tp = /_tp(\d+)_/.exec(trade.configId)?.[1] ?? 'other'
    record(steps,tp,net)
    add(closedAt<start+minutes*30000?'first ten days':'last ten days',net)
    // Supplemental concentration diagnostic. Never deduplicate the actual book.
    const key=[direction,tp,openedAt,closedAt].join('/')
    if (!distinct.has(key)) {distinct.add(key);add('distinct timed trades',net)}
  })
  engine.processCandles(symbol,bars,{eventLimit:0})
  const {stages,catalogCount} = engine.snapshot()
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
console.log(JSON.stringify({start,minutes,totals,steps,markets}))
