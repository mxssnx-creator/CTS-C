// Research only: independent fixed-distance Base tapes for every selected source/TP.
// A/B are disjoint measured intervals, with a preceding warmup. No orders.
import {readFileSync,readdirSync,mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {historicalPortedSignals,marketReferenceBars,newSignalState} from '../core/replay.ts'
import {ENSEMBLE_SOURCES} from '../shared/cts-indications/ensemble-sources.ts'
import {DEFAULT_ENGINE_SETTINGS,STEP_ENGINE_CATALOG,TradingEngine} from '../core/engine.ts'
import {applyFlatSettings} from '../core/flat-settings.ts'
import {stageMinimumPf} from '../core/stage-pf.ts'
const [input,preset,out,...args]=process.argv.slice(2)
const [shard=0,workers=1,warm=5,days=15,offset=0]=args.map(Number)
const width=(warm+2*days)*1440, files=readdirSync(input).filter(x=>/^[A-Z0-9]+-USDT\.json$/.test(x)).sort()
const read=file=>JSON.parse(readFileSync(join(input,file),'utf8')).slice(-width-offset*1440,offset?-offset*1440:undefined)
const btc=read('BTC-USDT.json'),refs=new Map()
const overrides=JSON.parse(readFileSync(preset,'utf8'))
mkdirSync(out,{recursive:true})
const empty=()=>({ownN:0,ownG:0,ownL:0,laterN:0,laterG:0,laterL:0})
for(const file of files.filter((_,i)=>i%workers===shard)){
 const symbol=file.slice(0,-5),bars=read(file),settings=applyFlatSettings({...DEFAULT_ENGINE_SETTINGS,symbols:[symbol],catalog:structuredClone(STEP_ENGINE_CATALOG)},overrides,{symbolCount:files.length,historyCandles:width}).settings
 assert(bars.length===width&&bars.every((b,i)=>b.timestamp===btc[i].timestamp))
 const configs=new TradingEngine(settings).configs,events=new Map()
 const ids=[...new Set(configs.map(x=>x.indicationSourceId))].filter(id=>ENSEMBLE_SOURCES.some(x=>x.id===id))
 for(const frame of new Set(configs.map(c=>c.signalTimeframeMinutes))){
  if(!refs.has(frame))refs.set(frame,[{symbol:'BTC-USDT',bars:marketReferenceBars(undefined,btc,frame)}])
  const signals=historicalPortedSignals(newSignalState(),bars,frame,ids,symbol,refs.get(frame))
  for(const id of ids)events.set(frame+'/'+id,[])
  for(let i=0;i<bars.length;i++){const m=signals.get(bars[i].timestamp);if(!m)continue;for(const [id,side] of m)if(side)events.get(frame+'/'+id).push([i,side==='long'?1:-1])}
 }
 const results=[]
 for(const c of configs){
  const tape=events.get(c.signalTimeframeMinutes+'/'+c.indicationSourceId);if(!tape)continue
  const minPF=stageMinimumPf(c,'base',settings),cost=c.roundTripCostPct,hold=c.maxHoldMinutes
  const folds=[empty(),empty()], state=[{last:-1,samples:[]},{last:-1,samples:[]}],cut=warm*1440,split=(warm+days)*1440
  let opened=0,qualified=0
  for(const [i,side] of tape){const s=state[side===1?0:1];if(i<=s.last)continue
   let g=0,l=0,n=0;for(const x of s.samples){if(x.at>=i)continue;g+=Math.max(0,x.r);l+=Math.max(0,-x.r);if(++n===20)break}
   const pass=n>=12&&g>0&&g>=minPF*l;opened++;qualified+=Number(pass)
   const entry=bars[i].close,limit=Math.min(bars.length-1,i+hold);let j=i+1,r
   for(;j<=limit;j++){const x=side*(bars[j].close-entry)/entry;if(x>=c.takeprofit-1e-14||x<=-c.stoploss+1e-14||j===i+hold){r=x*100-cost;break}}
   if(r===undefined){s.last=bars.length-1;continue}
   s.last=j;s.samples.unshift({at:j,r});if(s.samples.length>21)s.samples.pop()
   if(i<cut||i<split&&j>=split)continue
   const f=folds[Number(i>=split)];f.ownN++;f.ownG+=Math.max(r,0);f.ownL+=Math.max(-r,0)
   if(pass){f.laterN++;f.laterG+=Math.max(r,0);f.laterL+=Math.max(-r,0)}
  }
  results.push({source:c.indicationSourceId,timeframe:c.signalTimeframeMinutes,range:c.range,tp:c.tpStep,sl:c.slRatio,floor:minPF,opened,qualified,folds})
 }
 writeFileSync(join(out,file),JSON.stringify({symbol,first:bars[0].timestamp,end:bars.at(-1).timestamp,warm,days,results}));console.log(symbol,configs.length,results.length)
}
