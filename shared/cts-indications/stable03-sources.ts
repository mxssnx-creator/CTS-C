import type { SeriesCache } from "./origin/indications/cache"
import { StreamMath } from "./origin/indications/stream-math"

const definitions = [
  ["g03-supertrend", "CTS-G Stable-03 · Supertrend 10/3"],
  ["g03-tema", "CTS-G Stable-03 · TEMA 5/10 cross"],
  ["g03-wick", "CTS-G Stable-03 · 10-bar wick rejection"],
  ["g03-narrow", "CTS-G Stable-03 · narrow-range breakout"],
  ["g03-activity", "CTS-G Stable-03 · activity breakout"],
  ["g03-confirmed", "CTS-G Stable-03 · EMA-confirmed breakout"],
  ["g03-efficiency", "CTS-G Stable-03 · trend efficiency"],
  ["g03-quarter-fade", "CTS-G Stable-03 · quarter-hour impulse fade"],
  ["g03-quarter-follow", "CTS-G Stable-03 · quarter-hour impulse follow"],
  ["overlap-volume-break", "Overlapping range · volume-confirmed breakout"],
  ["wick-volume-reversal", "Wick rejection · volume confirmation"],
] as const

export const STABLE03_SOURCES = definitions.map(([id,label])=>({id,label,kind:"tactic" as const,
  timeframes: id.startsWith("g03-quarter") ? [1] : [1,5,15,30]}))
export const STABLE03_IDS = new Set<string>(definitions.map(([id])=>id))

type Ema = { count: number; value: number }
const ema = ():Ema => ({ count:0,value:0 })
function advance(state:Ema, sample:number, period:number):number {
  if (!Number.isFinite(sample)) return NaN
  state.count++
  if (state.count <= period) {
    state.value += sample
    if (state.count < period) return NaN
    state.value /= period
  } else state.value += 2/(period+1)*(sample-state.value)
  return state.value
}
const tema = () => [ema(),ema(),ema()] as const
function triple(st:ReturnType<typeof tema>, sample:number, period:number):number {
  const a=advance(st[0],sample,period), b=advance(st[1],a,period), c=advance(st[2],b,period)
  return 3*a-3*b+c
}

export function stable03State(id:string,cache:SeriesCache,stream?:StreamMath) {
  const { t,o,h,l,c,v,n,tfMin }=cache.b
  const lookback=10
  const width=(i:number)=>h[i]-l[i]
  const trueRange=(i:number)=>Math.max(h[i],c[i-1])-Math.min(l[i],c[i-1])
  const isQuarter=id.startsWith("g03-quarter")
  const held=id==="g03-activity"||id==="g03-confirmed"||isQuarter
  const create=(from:number)=>({from, trend:ema(), previousTrend:NaN, fast:tema(),slow:tema(),
    atr:0,upper:0,lower:0,side:0,carry:0,direction:0})
  const initial=()=>({current:create(0)})
  function decide(i:number,st:ReturnType<typeof create>):number {
    const age=i-st.from
    if(id==="g03-supertrend"){
      const mid=(h[i]+l[i])/2
      if(!age){
        st.atr=width(i);st.upper=mid+3*st.atr;st.lower=mid-3*st.atr
        return 0
      }
      st.atr+=(trueRange(i)-st.atr)/lookback
      const upper=mid+3*st.atr, lower=mid-3*st.atr
      if(upper<st.upper||c[i-1]>st.upper)st.upper=upper
      if(lower>st.lower||c[i-1]<st.lower)st.lower=lower
      st.side=c[i]>st.upper?1:c[i]<st.lower?-1:st.side
      return age>=2*lookback?st.side:0
    }
    if(id==="g03-tema"){
      const fast=triple(st.fast,c[i],5),slow=triple(st.slow,c[i],10)
      return age>=3*lookback ? (fast>slow?1:fast<slow?-1:0) : 0
    }
    if(id==="g03-confirmed"||id==="g03-efficiency"){
      const trend=advance(st.trend,c[i],id==="g03-confirmed"?30:20)
      const slope=Math.sign(trend-st.previousTrend)
      st.previousTrend=trend
      if(!Number.isFinite(slope)||slope===0||age<lookback)return 0
      if(id==="g03-efficiency"){
        let path=0
        for(let j=i-lookback+1;j<=i;j++)path+=Math.abs(c[j]-c[j-1])
        const move=c[i]-c[i-lookback]
        return path>0&&move*slope>=.5*path?slope:0
      }
      if((c[i]-trend)*slope<=0)return 0
      for(let j=i-lookback;j<i;j++)if(slope>0?c[i]<=h[j]:c[i]>=l[j])return 0
      return slope
    }
    if(isQuarter){
      if(age<20 || (t[i]-60_000)%900_000!==0)return 0
      let absBody=0,volume=0
      for(let j=i-20;j<i;j++){absBody+=Math.abs(c[j]-o[j]);volume+=v[j]}
      const body=c[i]-o[i]
      return absBody>0&&volume>0&&Math.abs(body)>2*absBody/20&&v[i]>1.5*volume/20
        ? Math.sign(body)*(id==="g03-quarter-fade"?-1:1) : 0
    }
    if(id==="g03-narrow"){
      if(age<lookback+1||width(i-1)<=0)return 0
      for(let j=i-1-lookback;j<i-1;j++) if(width(j)<width(i-1))return 0
      return c[i]>h[i-1]?1:c[i]<l[i-1]?-1:0
    }
    if(age<=lookback)return 0
    let upper=-Infinity,lower=Infinity,volume=0,range=0,recentRange=0,recentVolume=0,overlap=0
    for(let j=i-lookback;j<i;j++){
      upper=Math.max(upper,h[j]);lower=Math.min(lower,l[j])
      volume+=v[j];range+=trueRange(j)
      if(j>=i-2){recentRange+=trueRange(j);recentVolume+=v[j]}
      if(j>i-lookback && Math.min(h[j],h[j-1])>Math.max(l[j],l[j-1]))overlap++
    }
    if(id==="g03-wick"||id==="wick-volume-reversal"){
      if(width(i)<=0||id==="wick-volume-reversal"&&!(volume>0&&v[i]>1.5*volume/lookback))return 0
      const location=(2*c[i]-h[i]-l[i])/width(i)
      return l[i]<lower&&c[i]>lower&&location>.5?1:h[i]>upper&&c[i]<upper&&location<-.5?-1:0
    }
    const breakout=c[i]>upper?1:c[i]<lower?-1:0
    if(id==="g03-activity")
      return volume>0&&(recentRange+trueRange(i))/3>1.2*range/lookback&&(recentVolume+v[i])/3>1.2*volume/lookback?breakout:0
    return volume>0&&overlap>=8&&v[i]>1.5*volume/lookback&&width(i)>1.2*range/lookback?breakout:0
  }
  return (stream??new StreamMath()).run<{value:Int8Array},ReturnType<typeof initial>>(
    id,n,["value"],initial,(i,out,frame)=>{
      if(i && t[i]-t[i-1]!==tfMin*60_000) frame.current=create(i)
      const st=frame.current
      const signal=decide(i,st)
      if(!held){out.value[i]=signal;return}
      if(signal){st.direction=signal;st.carry=6}
      out.value[i]=st.carry>0?st.direction:0
      if(st.carry>0)st.carry--
    },["value"],
  ).value
}
