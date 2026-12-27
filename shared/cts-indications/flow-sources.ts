import type {SeriesCache} from "./origin/indications/cache"
import type {StreamMath} from "./origin/indications/stream-math"

// Explicit candidates only. A source from another study has no inherited PF.
const rows=[
  ["g02-ddresume","CTS-G-02 · drawdown resumption 8"],
  ["g02-thrust","CTS-G-02 · volume thrust 8"],
  ["g02-trendflag","CTS-G-02 · tight flag 8"],
  ["g02-streak","CTS-G-02 · six-close fade"],
  ["g02-spike","CTS-G-02 · rejected spike 2.5×"],
  ["g02-rsi","CTS-G-02 · RSI 14 extreme onset"],
  ["h-band","CTS-H · outer Bollinger reversal"],
  ["h-reclaim","CTS-H · RSI 35/65 reclaim"],
  ["flow-channel","Channel 20 · money flow confirmation"],
  ["flow-trap","Channel 20 · rejected breakout with opposing flow"],
  ["flow-retest","Efficient trend · midpoint retest with flow"],
] as const
export const FLOW_SOURCES=rows.map(([id,label])=>({id,label,kind:"tactic" as const,timeframes:[1,5,15]}))
export const FLOW_IDS=new Set<string>(FLOW_SOURCES.map(r=>r.id))

export function flowState(id:string,cache:SeriesCache,stream?:StreamMath){
  const {c,h,l,o,t,v,n,tfMin}=cache.b
  const rsi=id==="g02-rsi"||id==="h-reclaim"?cache.rsi(14):undefined
  const warm=id==="g02-ddresume"?15:id==="g02-thrust"?27:id==="g02-trendflag"?18:
    id==="g02-streak"?6:id==="g02-rsi"?42:20
  function range(a:Float64Array,i:number,len:number,high:boolean){
    let x=a[i]
    for(let j=i-1;j>i-len;j--)x=high?Math.max(x,a[j]):Math.min(x,a[j])
    return x
  }
  const tr=(i:number)=>Math.max(h[i],c[i-1])-Math.min(l[i],c[i-1])
  function meanTr(i:number,len:number){
    let sum=0
    for(let j=i;j>i-len;j--)sum+=tr(j)
    return sum/len
  }
  function raw(i:number):number{
    if(i<warm||t[i]-t[i-warm]!==warm*tfMin*60000)return 0
    if(rsi){
      if(id==="h-reclaim")return rsi[i-1]<=35&&rsi[i]>35?1:rsi[i-1]>=65&&rsi[i]<65?-1:0
      return rsi[i]>75?1:rsi[i]<25?-1:0
    }
    const width=h[i]-l[i],pos=width>0?(c[i]-l[i])/width:.5
    if(id==="g02-streak"){
      const side=Math.sign(c[i]-c[i-1])
      for(let j=i-1;j>i-6;j--)if(Math.sign(c[j]-c[j-1])!==side)return 0
      return -side
    }
    if(id==="g02-spike"){
      let total=0
      for(let j=i-20;j<i;j++)total+=h[j]-l[j]
      if(width<=0||width<2.5*total/20)return 0
      return c[i]<o[i]&&pos>.6?1:c[i]>o[i]&&pos<.4?-1:0
    }
    if(id==="g02-thrust"){
      const atr=meanTr(i-1,8)
      let vol=0
      for(let j=i-8;j<i;j++)vol+=v[j]
      return atr>0&&vol>0&&tr(i)>=2*atr&&v[i]>=1.3*vol/8&&atr<=meanTr(i-9,16)
        ?pos>=.8?1:pos<=.2?-1:0:0
    }
    if(id==="g02-trendflag"){
      const impulse=c[i-4]-c[i-8],atr=meanTr(i-5,8)
      const top=range(h,i-1,4,true),bottom=range(l,i-1,4,false)
      if(!atr||Math.abs(impulse)<2*atr||top-bottom>.6*Math.abs(impulse))return 0
      return impulse>0&&c[i]>top?1:impulse<0&&c[i]<bottom?-1:0
    }
    if(id==="g02-ddresume"){
      const a=meanTr(i,8)/c[i],prior=c[i-2]/c[i-7]-1
      if(!(a>0)||Math.abs(prior)<=a)return 0
      const up=prior>0
      const depth=(j:number)=>Math.abs(1-c[j]/range(c,j,8,up))
      const pull=depth(i)
      return pull>=.25*a&&pull<=2.5*a&&pull<depth(i-1)&&(up?c[i]>c[i-2]:c[i]<c[i-2])?Math.sign(prior):0
    }
    if(id==="h-band"){
      let sum=0,variance=0
      for(let j=i-19;j<=i;j++)sum+=c[j]
      for(let j=i-19;j<=i;j++)variance+=(c[j]-sum/20)**2
      return Math.abs(c[i]-sum/20)>2*Math.sqrt(variance/20)?Math.sign(sum/20-c[i]):0
    }
    // Channel excludes the deciding bar. Flow and path include its close.
    const top=range(h,i-1,20,true),bottom=range(l,i-1,20,false),mid=(top+bottom)/2
    let money=0,volume=0,path=0
    for(let j=i-19;j<=i;j++){
      if(h[j]>l[j])money+=v[j]*(2*c[j]-l[j]-h[j])/(h[j]-l[j])
      volume+=v[j];path+=Math.abs(c[j]-c[j-1])
    }
    if(!(volume>0&&path>0))return 0
    const flow=money/volume,eff=(c[i]-c[i-20])/path
    if(id==="flow-channel")return c[i]>top&&flow>.05?1:c[i]<bottom&&flow<-.05?-1:0
    if(id==="flow-trap")return l[i]<bottom&&c[i]>bottom&&pos>.7&&flow>0?1:h[i]>top&&c[i]<top&&pos<.3&&flow<0?-1:0
    return eff>.25&&flow>0&&l[i]<=mid&&c[i]>mid?1:eff<-.25&&flow<0&&h[i]>=mid&&c[i]<mid?-1:0
  }
  const onset=id.startsWith("g02-")&&id!=="g02-spike"
  function decide(i:number){
    const value=raw(i)
    return onset&&value&&value===raw(i-1)?0:value
  }
  return stream?stream.run<{value:Int8Array},null>(id,n,["value"],()=>null,(i,out)=>{out.value[i]=decide(i)},["value"]).value:
    Int8Array.from({length:n},(_,i)=>decide(i))
}
