import { STABLE03_SOURCES } from "./stable03-sources"
import { FLOW_SOURCES } from "./flow-sources"
import { trendBreakoutProfile } from "../cts-trend-breakout/signals.mjs"
import { PARABOLIC_SAR_VARIANTS, RSI_VARIANTS, RSI_CONTINUATION_SOURCES, SAR_CONTINUATION_SOURCES } from "./oscillator-sources"
import { RANGE_COMPRESSION_SOURCES } from "./range-compression"
import { MICRO_ADX_PULLBACK } from "./adx-pullback"

import { ENSEMBLE_SOURCES } from "./ensemble-sources"
import { STRUCTURE_SOURCES } from "./structure-sources"

export const SIGNAL_TIMEFRAMES = [1/6, 1, 5, 15, 30, 60] as const

const classicVariants = [
  ["trend-ema","EMA 9/21 trend"], ["ema-21-55","EMA 21/55 trend"], ["ema-pullback","EMA 21 pullback"],
  ["macd-cross","MACD 12/26/9 cross"], ["macd-cross-8-21-5","MACD 8/21/5 cross"], ["macd-hist-8-21-5","MACD 8/21/5 histogram"],
  ["bb-bounce","Bollinger 20/2 bounce"], ["bb-bounce-20-2.5","Bollinger 20/2.5 bounce"], ["bb-walk-50","Bollinger 50 band walk"],
  ["srsi-14-10","Stochastic RSI 14 · 10/90"],
  ["srsi-14-20","Stochastic RSI 14 · 20/80"], ["obv-20","OBV vs EMA 20"], ["obv-50","OBV vs EMA 50"],
  ["mfi-14-10","Money Flow Index 14 · 10/90"], ["mfi-14-20","Money Flow Index 14 · 20/80"],
  ["act-burst-1.5","Range burst · 1.5×"], ["act-burst","Range burst · 1.8×"], ["act-burst-2.5","Range burst · 2.5×"],
  ["act-hf","ATR momentum · 3 bars"], ["act-hf-5","ATR momentum · 5 bars"], ["act-hf-8","ATR momentum · 8 bars"],
  ["act-shift","Range shift · 20/60"], ["act-chop","Low-ADX RSI fade"],
  ["move-impulse-4-1.2","Price impulse · 4 bars / 1.2 ATR"], ["move-impulse","Price impulse · 6 bars / 1.5 ATR"],
] as const

/**
 * CTS-A-O micro-contrarian family: fades of an exhausted run, a spike, an activity climax or a failed break, Bollinger excursion turns
 * and short RSI extremes. These are the members that stand alone (no peer symbol needed) and scored best on 21 days of one-minute
 * candles at the tight ranges; the numbers are in `docs/cross-project-review.md`. Every id is computed by the vendored registry.
 */
const microContrarian = [
  ["mc-spike-2.5","Micro spike 2.5× fade"], ["mc-spike-2","Micro spike 2× fade"],
  ["mc-exh-4-5","Micro 4-bar run of 5 ATR stalls: fade"], ["mc-exh-4-3","Micro 4-bar run of 3 ATR stalls: fade"], ["mc-exh-12-5","Micro 12-bar run of 5 ATR stalls: fade"],
  ["mc-climax-3","Micro 3× activity climax rejected: fade"], ["mc-climax-4","Micro 4× activity climax rejected: fade"],
  ["mc-bbx-25","Micro BB 2.5 turn"], ["mc-bbx-20","Micro BB 2 turn"],
  ["mc-fbo-96","Micro failed 96-bar break: fade"], ["mc-fbo-48","Micro failed 48-bar break: fade"],
  ["mc-rsi4-10","Micro RSI4 10/90"], ["mc-rsi7-15","Micro RSI7 15/85"], ["mc-rsi9-15","Micro RSI9 15/85"],
  ["mc-streak-4","Micro streak 4 fade"],
] as const
export const MICRO_CONTRARIAN_SOURCES: readonly { id:string; label:string; kind:"tactic"; timeframes:readonly number[] }[] =
  microContrarian.map(([id,label])=>({id,label,kind:"tactic" as const,timeframes:[1,5,15]}))

/** Existing CTS-X RSI momentum and CTS-A-O quarter-hour candidates, exposed as independent sources. */
export const RESEARCH_TACTIC_SOURCES: readonly { id:string; label:string; kind:"tactic"; timeframes:readonly number[] }[] = [
  ...classicVariants.map(([id,label])=>({id,label,kind:"tactic" as const,timeframes:SIGNAL_TIMEFRAMES})),
  ...[...RSI_VARIANTS,...PARABOLIC_SAR_VARIANTS,...RSI_CONTINUATION_SOURCES,...SAR_CONTINUATION_SOURCES]
    .map(({id,label})=>({id,label,kind:"tactic" as const,timeframes:SIGNAL_TIMEFRAMES})),
  {id:"r-qh-flow",kind:"tactic",label:"Quarter-hour order flow · short",timeframes:[1,5,15]},
  {id:"r-qh-flow-m",kind:"tactic",label:"Quarter-hour order flow · medium",timeframes:[1,5,15]},
  {id:"r-qh-rev",kind:"tactic",label:"Quarter-hour burst reversal · short",timeframes:[1,5,15]},
  {id:"r-qh-rev-m",kind:"tactic",label:"Quarter-hour burst reversal · medium",timeframes:[1,5,15]},
  {id:"r-nr-break-m",kind:"tactic",label:"Narrow-range breakout · NR4",timeframes:[1,5,15,30]},
  {id:"r-nr-break",kind:"tactic",label:"Narrow-range breakout · NR7",timeframes:[1,5,15,30]},
  ...RANGE_COMPRESSION_SOURCES,
  MICRO_ADX_PULLBACK,
  ...STRUCTURE_SOURCES,
  ...FLOW_SOURCES,
  ...STABLE03_SOURCES,
  ...ENSEMBLE_SOURCES,
  ...MICRO_CONTRARIAN_SOURCES,
]

const framesById = new Map(RESEARCH_TACTIC_SOURCES.map(source => [source.id,source.timeframes]))
export const isResearchTacticSource = (id:string) => framesById.has(id)
export const supportsTacticTimeframe = (id:string,minutes:number) => trendBreakoutProfile(id) ? minutes === 1 : (framesById.get(id)?.includes(minutes) ?? minutes <= 30)
