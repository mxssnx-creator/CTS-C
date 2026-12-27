import { STABLE03_IDS, stable03State } from "./stable03-sources.ts";
import { FLOW_IDS, flowState } from "./flow-sources.ts";
import { REVERSAL_BY_ID, trendReversalAt, trendReversalSeries } from "../cts-reversal/reversal.ts";
import { directionFor, observeMinute, trendBreakoutProfile } from "../cts-trend-breakout/signals.mjs";
import {StreamMath} from "./origin/indications/stream-math.ts";
export {StreamMath};
import {INDICATIONS,indicationState} from "./origin/indications/registry.ts";
import {SeriesCache} from "./origin/indications/cache.ts";
import {MarketSource} from "./origin/indications/market.ts";
import type {Bars} from "./origin/domain/types.ts";
import {SIGNALS_BY_ID} from './signals-catalog.ts';
import { LOW_RANGE_IDS, LOW_RANGE_TIMEFRAMES } from "./low-range-catalog.ts";
import { isResearchTacticSource, SIGNAL_TIMEFRAMES, supportsTacticTimeframe } from "./research-sources.ts";
import { oscillatorContinuationBase } from "./oscillator-sources.ts";
import { inverseContinuationBase } from "./inverse-sources.ts";
import { RANGE_COMPRESSION_BY_ID, rangeCompressionState } from "./range-compression.ts";
import { MICRO_ADX_PULLBACK, microAdxPullbackState } from "./adx-pullback.ts";

import { ENSEMBLE_IDS, ensembleState, ensembleUsesBtc } from "./ensemble-sources.ts";
import { STRUCTURE_IDS, structureState } from "./structure-sources.ts";
import { isRelateInd } from "./origin/indications/relate-ids.ts";
import { isBreakRelInd } from "./origin/indications/break-config.ts";
import { RANGE_FAMILY_PREFIXES } from "./origin/indications/range-families.ts";

const TREND_BREAKOUT_PREFIX = "trend-breakout-v1/";
const registryFamily = (id: string) => isRelateInd(id) || isBreakRelInd(id) || RANGE_FAMILY_PREFIXES.some((prefix) => id.startsWith(prefix));

export type PortedBar={timestamp:number;open:number;high:number;low:number;close:number;volume:number};
export const PORTED_INDICATIONS=INDICATIONS.filter(s=>s.kind==="inverse"||s.kind==="tactic");
export const PORTED_BY_ID=new Map(PORTED_INDICATIONS.map(s=>[s.id,s]));
const lowRangeIds = new Set(LOW_RANGE_IDS);
export const DEFAULT_TACTIC_SOURCES=["tactic-dca-bounce-8-percent-0.5-1-0.25","tactic-dca-trend-20-atr-1-2-0.5","tactic-dca-vwap-40-atr-1-3-0.5","tactic-dca-sweep-20-percent-0.5-2-0.25"];
export const DEFAULT_INVERSE_SOURCES=["inverse-known-ema-9-21","inverse-turn-ema-9-21","inverse-zscore-20","inverse-impulse-20","inverse-failed-break-20","inverse-rsi2-turn-20"];
export function portedBars(symbol:string,tfMin:number,rows:readonly PortedBar[]):Bars{
 if(!SIGNAL_TIMEFRAMES.some(minutes=>minutes===tfMin))throw new Error("Unsupported indication timeframe");
 let prev=-Infinity;
 const n=rows.length,t=new Float64Array(n),o=new Float64Array(n),h=new Float64Array(n),l=new Float64Array(n),c=new Float64Array(n),v=new Float64Array(n);
 for(let i=0;i<n;i++){const r=rows[i],ts=r.timestamp,op=r.open,hi=r.high,lo=r.low,cl=r.close,vo=r.volume;
  if(!(Number.isFinite(ts)&&Number.isFinite(op)&&Number.isFinite(hi)&&Number.isFinite(lo)&&Number.isFinite(cl)&&Number.isFinite(vo))||ts<=prev||ts<=0||lo<=0||hi<Math.max(op,cl)||lo>Math.min(op,cl)||vo<0)throw new Error("Invalid closed-bar indication data");
  prev=ts;t[i]=ts;o[i]=op;h[i]=hi;l[i]=lo;c[i]=cl;v[i]=vo;}
 return {sym:symbol,tfMin,n,t,o,h,l,c,v};
}
/** Exact CTS-A-O source states; inversion occurs before entry, never on a settled return. */
export function portedStates(symbol:string,tfMin:number,rows:readonly PortedBar[],ids:readonly string[],peers:readonly {symbol:string;bars:readonly PortedBar[]}[]=[], stream?:StreamMath){
 const b=portedBars(symbol,tfMin,rows),k=new SeriesCache(b);if(stream)k.enableStreaming(stream);
 const unique=new Set<string>([symbol]);
 const marketBars:Bars[]=[b];
 for(const peer of peers){if(!peer.bars.length)continue;if(unique.has(peer.symbol))throw new Error("Duplicate market reference symbol");unique.add(peer.symbol);marketBars.push(portedBars(peer.symbol,tfMin,peer.bars));}
 k.setMarket(new MarketSource(marketBars));
 const states:Record<string,Int8Array>={},available:Record<string,boolean>={};
 const requested = [...new Set(ids)];
 const breakoutIds = requested.filter((id) => id.startsWith(TREND_BREAKOUT_PREFIX));
 if (breakoutIds.length && tfMin === 1) {
   const tape = { frames: {} as Record<number, unknown>, lastTimestamp: undefined as number | undefined };
   const profiles = breakoutIds.map((id) => [id, trendBreakoutProfile(id.slice(TREND_BREAKOUT_PREFIX.length))] as const);
   const dirs = new Map(breakoutIds.map((id) => [id, new Int8Array(b.n)]));
   for (let i = 0; i < b.n; i++) {
     observeMinute(tape, { timestamp: b.t[i], open: b.o[i], high: b.h[i], low: b.l[i], close: b.c[i], volume: b.v[i] });
     for (const [id, profile] of profiles) if (profile) dirs.get(id)![i] = directionFor(tape, profile);
   }
   for (const id of breakoutIds) { available[id] = true; states[id] = dirs.get(id)!; }
 }
 for(const id of requested){
   if (states[id]) continue;
   if (id.startsWith(TREND_BREAKOUT_PREFIX)) {
     available[id] = false;
     states[id] = new Int8Array(b.n);
     continue;
   }
   if (registryFamily(id)) {
     available[id] = tfMin === 1 || tfMin === 5 || tfMin === 15;
     states[id] = available[id] ? indicationState(id, k) ?? new Int8Array(b.n) : new Int8Array(b.n);
     continue;
   }
   if (id === MICRO_ADX_PULLBACK.id) {
     available[id] = supportsTacticTimeframe(id, tfMin);
     states[id] = microAdxPullbackState(k);
     continue;
   }
   if (ENSEMBLE_IDS.has(id)) {
     const btc=marketBars.find(peer=>peer.sym==="BTC-USDT"&&peer.sym!==symbol);
     available[id]=supportsTacticTimeframe(id,tfMin)&&(!ensembleUsesBtc(id)||!!btc);
     states[id]=available[id]?ensembleState(id,k,btc,stream):new Int8Array(b.n);
     continue;
   }
   if (STABLE03_IDS.has(id)) {
     available[id] = supportsTacticTimeframe(id, tfMin);
     states[id] = available[id] ? stable03State(id,k,stream) : new Int8Array(b.n);
     continue;
   }
   if (FLOW_IDS.has(id)) {
     available[id] = supportsTacticTimeframe(id, tfMin);
     states[id] = available[id] ? flowState(id, k, stream) : new Int8Array(b.n);
     continue;
   }
   if (STRUCTURE_IDS.has(id)) {
     available[id] = supportsTacticTimeframe(id, tfMin);
     states[id] = available[id] ? structureState(id, k, stream) : new Int8Array(b.n);
     continue;
   }
   const compression = RANGE_COMPRESSION_BY_ID.get(id);
   if (compression) {
     available[id] = supportsTacticTimeframe(id, tfMin);
     states[id] = available[id] ? rangeCompressionState(compression, k) : new Int8Array(b.n);
     continue;
   }
   const reversal = REVERSAL_BY_ID.get(id.startsWith("sig-trend-reversal-") ? id.slice(4) : id);
   if (reversal) {
     available[id] = [1, 5, 15, 30].includes(tfMin);
     states[id] = !available[id] ? new Int8Array(b.n) : stream ? stream.run<{ value: Int8Array }, null>(
       id, b.n, ["value"], () => null,
       (i, out) => { out.value[i] = trendReversalAt(b, i, reversal.period, reversal.tactic, tfMin * 60_000); },
       ["value"],
     ).value : trendReversalSeries(b, reversal.period, reversal.tactic, tfMin * 60_000);
     continue;
   }
   const lowRange = lowRangeIds.has(id);
   const inverse = inverseContinuationBase(id);
   if(!PORTED_BY_ID.has(id)&&!SIGNALS_BY_ID.has(id)&&!lowRange&&!isResearchTacticSource(id)&&!inverse)throw new Error(`Unknown indication source ${id}`);
   const pair=/^inverse-pair-(btc|eth)-/.exec(id);
   available[id]=lowRange ? LOW_RANGE_TIMEFRAMES.some(tf => tf === tfMin) : isResearchTacticSource(id)||PORTED_BY_ID.get(id)?.kind==="tactic" ? supportsTacticTimeframe(id,tfMin) : ![1,5,15].includes(tfMin)&&id.startsWith("inverse-")?false:pair?symbol!==pair[1].toUpperCase()+"-USDT"&&unique.has(pair[1].toUpperCase()+"-USDT")
     :id.includes("market-")?marketBars.length>1:true;
   states[id]=available[id]?indicationState(inverse??oscillatorContinuationBase(id)??id,k)??new Int8Array(b.n):new Int8Array(b.n);
 }
 return {states,available};
}

/** Emit a direction once at its onset; inversion is already calculated in the source. */
export function entryOnsets(states:Int8Array):Int8Array{const out=new Int8Array(states.length);for(let i=1;i<states.length;i++)if(states[i]!==0&&states[i]!==states[i-1])out[i]=states[i];return out;}

export function sourceEntryAt(id:string,states:Int8Array,index:number):number {
  const direction=states[index]??0
  if(index<1||direction===0)return 0
  if(direction!==states[index-1])return direction
  return inverseContinuationBase(id)||oscillatorContinuationBase(id)?direction:0
}
