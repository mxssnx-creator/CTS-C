import type { SeriesCache } from "./origin/indications/cache.ts"
import type { Bars } from "./origin/domain/types.ts"
import type { StreamMath } from "./origin/indications/stream-math.ts"

// Hypotheses, not optimized claims. Each scale and decision is a separate source.
const original = [
  ...[8,14,21].flatMap(n=>[
    {id:`ensemble-trend-reclaim-${n}`,label:`Combined · trend/RSI reclaim ${n}`,mode:"reclaim",n},
    {id:`ensemble-volume-break-${n}`,label:`Combined · volume/ATR breakout ${n}`,mode:"break",n},
    {id:`reverse-exhaustion-${n}`,label:`Reverse · ATR/RSI exhaustion ${n}`,mode:"reverse",n},
    {id:`reverse-failed-channel-${n}`,label:`Reverse · failed range break ${n}`,mode:"failure",n},
  ]),
  ...[3,5,8].flatMap(n=>[
    {id:`ensemble-pair-btc-lag-${n}`,label:`BTC related · delayed response ${n}`,mode:"lag",n},
    {id:`reverse-pair-btc-residual-${n}`,label:`BTC related · relative stretch reversal ${n}`,mode:"residual",n},
  ]),
] as const

// Higher-scale confirmation is a separate observable signal, never a rewrite
// of the previous signal's settled result. All decisions use prior bars only.
const variants = [
  ...original.map(v=>({...v,regime:"none" as const})),
  ...original.map(v=>({...v,id:v.id+"-regime",label:v.label+" · regime confirmation",regime:"aligned" as const})),
] as const
export const ENSEMBLE_SOURCES = variants.map(({id,label})=>({id,label,kind:"tactic" as const,timeframes:[1,5,15]}))
const byId=new Map<string,(typeof variants)[number]>(variants.map(v=>[v.id,v]))
export const ENSEMBLE_IDS=new Set(byId.keys())
export const ensembleUsesBtc=(id:string)=>id.includes("pair-btc-")&&byId.has(id)

/** Align ONLY the preceding fully observed BTC bar. Missing/stale reference is no signal.
 * This also makes symbol iteration order irrelevant at the current close. */
function laggedBtc(target:Bars,btc:Bars):Float64Array {
  const values=new Float64Array(target.n).fill(NaN),dt=target.tfMin*60_000
  for(let i=0,j=0;i<target.n;i++){
    const before=target.t[i]-dt
    while(j<btc.n&&btc.t[j]<before)j++
    if(j<btc.n&&btc.t[j]===before)values[i]=Math.log(btc.c[j])
  }
  return values
}

export function ensembleState(id:string,k:SeriesCache,btc?:Bars,stream?:StreamMath):Int8Array {
  const spec=byId.get(id)
  if(!spec)throw Error(`Unknown ensemble ${id}`)
  const {c,o,h,l,t,v,n,tfMin,sym}=k.b
  const span=spec.n,lookback=Math.max(42,3*span,spec.regime==="aligned"?Math.max(64,span*8):0),dt=tfMin*60_000
  const fast=k.ema(span),slow=k.ema(span*2),rsi=k.rsi(span),atr=k.atr(span)
  const broad=spec.regime==="aligned"?k.ema(Math.max(32,span*4)):undefined
  const broadSlow=spec.regime==="aligned"?k.ema(Math.max(64,span*8)):undefined
  const relative=ensembleUsesBtc(id)
  if(relative&&(!btc||sym===btc.sym))return new Int8Array(n)
  const ref=relative?k.memo("ensemble:lagged-btc",()=>laggedBtc(k.b,btc!)):undefined
  const decide=(i:number)=>{
    if(i<lookback||t[i]-t[i-lookback]!==lookback*dt||!(atr[i-1]>0)||!Number.isFinite(slow[i-1]))return 0
    const a=atr[i-1],move=c[i]-c[i-1],trend=fast[i-1]>slow[i-1]?1:fast[i-1]<slow[i-1]?-1:0
    const side=move>0?1:move<0?-1:0
    if(!side)return 0
    // Align with the longer local price regime rather than trading every
    // oscillation. The short rejection still has to trigger on this candle.
    if(broad&&broadSlow){
      const trendGap=(broad[i-1]-broadSlow[i-1])/a
      const slope=(broad[i-1]-broad[i-5])/a
      if(side*trendGap<.15||side*slope<.04||Math.abs(move)>3*a)return 0
    }
    if(ref){
      // Regression on disjoint prior observations, excluding the current
      // displacement window and the current bar. Avoid a fixed 1:1 hedge beta.
      let sx=0,sy=0,sxx=0,sxy=0,syy=0
      const end=i-span-1,start=end-24
      for(let j=start+1;j<=end;j++){
        const x=ref[j]-ref[j-1],y=Math.log(c[j]/c[j-1]);if(!Number.isFinite(x))return 0
        sx+=x;sy+=y;sxx+=x*x;sxy+=x*y;syy+=y*y
      }
      const varX=sxx-sx*sx/24,varY=syy-sy*sy/24,cov=sxy-sx*sy/24
      if(!(varX>1e-12&&varY>1e-12&&cov>0&&cov/Math.sqrt(varX*varY)>=.25))return 0
      const beta=Math.min(3,Math.max(.15,cov/varX)),btcMove=ref[i]-ref[i-span],own=Math.log(c[i]/c[i-span])
      if(spec.regime==="aligned"){
        for(let j=i-24;j<=i;j++)if(!Number.isFinite(ref[j]))return 0
        const macro=ref[i]-ref[i-24]
        if(!Number.isFinite(macro)||side*macro<.0008||side*btcMove<=0)return 0
      }
      const residual=beta*btcMove-own,threshold=Math.max(.0011,.65*a/c[i])
      if(!Number.isFinite(residual)||Math.abs(residual)<threshold)return 0
      const follow=Math.sign(residual)
      return spec.mode==="lag" ? (Math.sign(btcMove)===follow&&side===follow&&Math.abs(btcMove)>=.0008?follow:0)
        : (side===follow&&Math.sign(own)!==follow&&Math.abs(residual)>=1.25*threshold?follow:0)
    }
    let hi=-Infinity,lo=Infinity,vol=0
    for(let j=i-span;j<i;j++){hi=Math.max(hi,h[j]);lo=Math.min(lo,l[j]);vol+=v[j]}
    const activity=vol>0?v[i]/(vol/span):0,body=Math.abs(c[i]-o[i]),range=h[i]-l[i]
    if(spec.mode==="reclaim")return trend===side&&activity>=.65&&Math.abs(move)>=.15*a&&
      (side===1?rsi[i-1]<=49&&rsi[i]>49&&c[i]>fast[i]:rsi[i-1]>=51&&rsi[i]<51&&c[i]<fast[i])?side:0
    if(spec.mode==="break")return trend===side&&activity>=1.15&&Math.abs(move)>=.45*a&&
      (side===1?c[i]>hi&&c[i]-hi>=.05*a:c[i]<lo&&lo-c[i]>=.05*a)?side:0
    if(spec.mode==="reverse"){
      const stretch=c[i-1]-fast[i-1]
      return activity>=.6&&Math.abs(move)>=.2*a&&Math.abs(stretch)>=1.25*a&&Math.sign(stretch)===-side&&
        (side===1?rsi[i-1]<=35&&rsi[i]>rsi[i-1]:rsi[i-1]>=65&&rsi[i]<rsi[i-1])?side:0
    }
    // Prior range escape and rejection on this completed candle. Require a
    // real excursion, close back inside, and a directionally meaningful body.
    if(!(range>0&&body>=.15*a&&activity>=.8))return 0
    return side===1&&l[i]<lo-.1*a&&c[i]>lo ? 1 : side===-1&&h[i]>hi+.1*a&&c[i]<hi ? -1 : 0
  }
  if(stream)return stream.run<{value:Int8Array},null>(id,n,["value"],()=>null,(i,out)=>{out.value[i]=decide(i)},["value"]).value
  return Int8Array.from({length:n},(_,i)=>decide(i))
}
