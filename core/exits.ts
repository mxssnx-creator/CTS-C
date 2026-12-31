import type { Direction, ExitMode } from "./types"
type ExitReason="trailing_stop"|"stop_loss"|"take_profit"|"max_hold"
type ExitInput={ direction: Direction; entryPrice: number; peak: number; price: number; takeProfitPct: number; stopLossPct: number; exitMode: ExitMode; openedAt: number; timestamp: number; maxHoldMinutes: number; minHoldMinutes?: number; trailingBasis?: "peak" | "entry";trailingReferencePrice?:number;trailDistancePct?:number;trailingActive?:boolean;trailingStopPrice?:number;trailingEnabled?:boolean;trailStartPct?:number;trailRatio?:number;trailingAnchor?:number }
type Observation=Pick<ExitInput,'price'|'timestamp'|'trailingEnabled'|'trailingBasis'>
type ExitResult={peak:number;stop:number;trailingActive:boolean;reason:ExitReason|undefined;/** Price of the last dynamic stop update; 0 for every other mode. */anchor:number}

/** A minimum hold delays the take-profit only. */
const takeProfitDue=(input:{minHoldMinutes?:number;openedAt:number},timestamp:number)=>
  !input.minHoldMinutes||timestamp-input.openedAt>=input.minHoldMinutes*60_000

export function isFixedTrailing(mode: ExitMode): boolean {
  return mode === "trailing-fixed" || mode === "trailing-only-fixed"
}

/** One observed-price exit policy for replay, closed bars and live quote ticks. */
export function observedExit(input:ExitInput):ExitResult
export function observedExit(input:Omit<ExitInput,'price'|'timestamp'>,observation:Observation):ExitResult
export function observedExit(input:Omit<ExitInput,'price'|'timestamp'>&Partial<ExitInput>,observation?:Observation):ExitResult {
  const price=observation?.price??input.price!,timestamp=observation?.timestamp??input.timestamp!,trailingEnabled=observation?.trailingEnabled??input.trailingEnabled,basis=observation?.trailingBasis??input.trailingBasis
  return evaluateExit({peak:0,stop:0,trailingActive:false,reason:undefined,anchor:0},input,price,timestamp,trailingEnabled,basis)
}
/** Same policy as observedExit without allocating: `out` is overwritten and returned. For the per-candle hot path only. */
export function observedExitInto(out:ExitResult,input:Omit<ExitInput,'price'|'timestamp'>,price:number,timestamp:number,trailingEnabled:boolean,basis:"peak"|"entry"|undefined):ExitResult {
  return evaluateExit(out,input,price,timestamp,trailingEnabled,basis)
}
/**
 * Bracket trailing: TP and SL stay in force, and a trailing stop arms once the peak move reaches `trailStartPct`.
 * The stop only ratchets toward the price and never sits beyond the initial stop. Distances are percent of the
 * (weighted) entry price.
 *  - fixed:   the stop follows every new peak at the constant distance `trailDistancePct`.
 *  - dynamic: the stop sits `trailRatio` x the favourable move from the open (peak - open; at least the base distance)
 *             behind the peak. It is recalculated from an anchor (the peak of the last calculation) only after price
 *             advanced past it by DYNAMIC_UPDATE_RATIO (50 %) of the distance between that peak and its stop.
 */
/** Dynamic trailing is recalculated once price moved this share of the peak-to-stop distance past the last peak. */
export const DYNAMIC_UPDATE_RATIO=0.5

function evaluateBracketExit(out:ExitResult,input:Omit<ExitInput,'price'|'timestamp'>&Partial<ExitInput>,price:number,timestamp:number,trailingEnabled:boolean|undefined):ExitResult {
  const sign=input.direction==="long"?1:-1,entry=input.entryPrice
  const peak=trailingEnabled===false?input.peak:sign===1?Math.max(input.peak,price):Math.min(input.peak,price)
  const move=sign*(price-entry)/entry*100
  const peakMove=sign*(peak-entry)/entry*100
  const start=input.trailStartPct??input.takeProfitPct
  const trailingActive=trailingEnabled===false?input.trailingActive===true:(input.trailingActive===true||peakMove+1e-12>=start)
  const initial=entry*(1-sign*input.stopLossPct/100)
  const base=input.trailDistancePct??input.stopLossPct
  const previous=input.trailingStopPrice??initial
  const held=sign===1?Math.max(initial,previous):Math.min(initial,previous)
  let stop=trailingEnabled===false?held:initial,anchor=input.trailingAnchor??0
  if(trailingEnabled!==false&&trailingActive){
    let candidate=held
    if(input.exitMode==="bracket-trail-dynamic"){
      const ratio=input.trailRatio??.5
      const rangeAt=(at:number)=>Math.max(base,ratio*Math.max(0,sign*(at-entry)/entry*100))
      // A position that has no anchor yet (first arm) updates immediately from its peak.
      if(!(anchor>0)||sign*(peak-anchor)+entry*1e-14>=entry*rangeAt(anchor)/100*DYNAMIC_UPDATE_RATIO){
        anchor=peak
        const next=peak-sign*entry*rangeAt(peak)/100
        candidate=sign===1?Math.max(held,next):Math.min(held,next)
      }
    } else {
      const next=peak-sign*entry*base/100
      candidate=sign===1?Math.max(held,next):Math.min(held,next)
    }
    stop=candidate
  }
  const reason:ExitReason|undefined=sign*(price-stop)<=input.entryPrice*1e-14?(trailingActive?"trailing_stop":"stop_loss")
    :move+1e-12>=input.takeProfitPct&&takeProfitDue(input,timestamp)?"take_profit"
    :input.maxHoldMinutes>0&&timestamp-input.openedAt>=input.maxHoldMinutes*60_000?"max_hold":undefined
  out.peak=peak;out.stop=stop;out.trailingActive=trailingActive;out.reason=reason;out.anchor=anchor
  return out
}
function evaluateExit(out:ExitResult,input:Omit<ExitInput,'price'|'timestamp'>&Partial<ExitInput>,price:number,timestamp:number,trailingEnabled:boolean|undefined,basis:"peak"|"entry"|undefined):ExitResult {
  if(input.exitMode==="bracket-trail-fixed"||input.exitMode==="bracket-trail-dynamic")return evaluateBracketExit(out,input,price,timestamp,trailingEnabled)
  const sign=input.direction==="long"?1:-1
  const peak=trailingEnabled===false?input.peak:sign===1?Math.max(input.peak,price):Math.min(input.peak,price)
  const move=sign*(price-input.entryPrice)/input.entryPrice*100
  const peakMove=sign*(peak-input.entryPrice)/input.entryPrice*100
  const immediate = input.exitMode === "trailing-only" || input.exitMode === "trailing-only-fixed"
  const trailingActive=input.exitMode!=="fixed"&&(trailingEnabled===false?input.trailingActive===true:(input.trailingActive===true||immediate||peakMove+1e-12>=input.takeProfitPct))
  const initial=input.entryPrice*(1-sign*input.stopLossPct/100)
  const gapReference = isFixedTrailing(input.exitMode)
    ? input.trailingReferencePrice ?? input.entryPrice
    : basis === "entry" ? input.entryPrice : peak
  const trail=peak-sign*gapReference*(input.trailDistancePct??input.stopLossPct)/100
  const previous=input.trailingStopPrice??initial
  const stop=trailingEnabled===false?(sign===1?Math.max(initial,previous):Math.min(initial,previous)):trailingActive?(sign===1?Math.max(initial,trail,previous):Math.min(initial,trail,previous)):initial
  const reason:ExitReason|undefined=sign*(price-stop)<=input.entryPrice*1e-14?(trailingActive?"trailing_stop":"stop_loss")
    :input.exitMode==="fixed"&&move+1e-12>=input.takeProfitPct&&takeProfitDue(input,timestamp)?"take_profit"
    :input.maxHoldMinutes>0&&timestamp-input.openedAt>=input.maxHoldMinutes*60_000?"max_hold":undefined
  out.peak=peak;out.stop=stop;out.trailingActive=trailingActive;out.reason=reason;out.anchor=0
  return out
}
