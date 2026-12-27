import { FLOW_INDICATIONS } from "./indications"
import type {Candle,Direction,SignalState} from './types'

const flowTypes = new Set<string>(FLOW_INDICATIONS)

/** Completed prior bars define the reference. The current close only triggers the decision. */
function flowSignal(bars:Candle[], bar:Candle, type:string, fast:number, atr:number, trend:number):Direction|undefined {
  const prior=bars[bars.length-1]
  if(!(atr>0))return
  const side=(up:boolean,down:boolean)=>up?"long":down?"short":undefined
  if(type==="Keltner_Reclaim"){
    return side(prior.close<fast-atr && bar.close>=fast-atr,prior.close>fast+atr && bar.close<=fast+atr)
  }
  if(type==="Keltner_Impulse"){
    return side(trend>0 && bar.close>fast+1.5*atr,trend<0 && bar.close<fast-1.5*atr)
  }
  let volume=0,weighted=0,flow=0,mean=0,m2=0,n=0
  for(const b of bars){
    const spread=b.high-b.low
    volume+=b.volume
    weighted+=b.volume*((b.high+b.low+b.close)/3)
    if(spread>0)flow+=b.volume*(2*b.close-b.high-b.low)/spread
    const delta=b.close-mean
    mean+=delta/++n
    m2+=delta*(b.close-mean)
  }
  if(type==="Squeeze_Release"){
    const width=2*Math.sqrt(Math.max(0,m2/n))
    if(Math.abs(mean-fast)+width>1.5*atr)return
    return side(bar.close>fast+1.5*atr,bar.close<fast-1.5*atr)
  }
  if(!(volume>0))return
  const vwap=weighted/volume,cmf=flow/volume
  switch(type){
    case "VWAP_Reclaim": return side(prior.close<=vwap&&bar.close>vwap,prior.close>=vwap&&bar.close<vwap)
    case "VWAP_Fade": return side(prior.close<vwap-atr&&bar.close>prior.close,prior.close>vwap+atr&&bar.close<prior.close)
    case "CMF_Trend": return side(trend>0&&cmf>.1&&bar.close>vwap,trend<0&&cmf<-.1&&bar.close<vwap)
    case "CMF_Reversal": return side(cmf<-.15&&bar.close>prior.high,cmf>.15&&bar.close<prior.low)
    case "Volume_Exhaustion":
      if(bar.volume>2*volume/n)return side(bar.low<vwap-2*atr&&bar.close>bar.open,bar.high>vwap+2*atr&&bar.close<bar.open)
  }
}

/** Causal OHLCV calculations. Channels and confirmation baselines exclude the current bar. */
export function technicalSignal(state:SignalState,bar:Candle,type:string,period:number):Direction|undefined{
  const active=type.startsWith("Active_")
  if(active)type=type.slice(7)
  const s=state.technical??={count:0,bars:[],fast:bar.close,slow:bar.close,trSum:0,plusSum:0,minusSum:0,dxSum:0,dxCount:0}
  const prior=s.bars.at(-1),fast=s.fast,slow=s.slow,atr=s.atr
  const channelReady=s.bars.length>=period
  const channelStart=s.bars.length-period
  if(prior){
    const tr=Math.max(bar.high-bar.low,Math.abs(bar.high-prior.close),Math.abs(bar.low-prior.close))
    const up=bar.high-prior.high,down=prior.low-bar.low,plus=up>down&&up>0?up:0,minus=down>up&&down>0?down:0
    if(s.atr===undefined){
      s.trSum+=tr;s.plusSum+=plus;s.minusSum+=minus
      if(s.count===period){s.atr=s.trSum/period;s.plus=s.plusSum/period;s.minus=s.minusSum/period}
    }else{s.atr=(s.atr*(period-1)+tr)/period;s.plus=(s.plus!*(period-1)+plus)/period;s.minus=(s.minus!*(period-1)+minus)/period}
    if(s.atr!==undefined){
      const denominator=s.plus!+s.minus!,dx=denominator?100*Math.abs(s.plus!-s.minus!)/denominator:0
      if(s.adx===undefined){s.dxSum+=dx;s.dxCount++;if(s.dxCount===period)s.adx=s.dxSum/period}
      else s.adx=(s.adx*(period-1)+dx)/period
    }
  }
  s.fast+=2/(period+1)*(bar.close-s.fast);s.slow+=2/(2*period+1)*(bar.close-s.slow)
  let signal:Direction|undefined
  // Volatility condition uses only the prior completed ATR and reference close.
  if(channelReady&&prior&&(!active||atr!==undefined&&atr>=.0035*prior.close&&atr<=.025*prior.close)){
    let upper=-Infinity,lower=Infinity,volume=0
    if(type.startsWith('Break')&&type!=='Break_ATR')for(let i=channelStart;i<s.bars.length;i++){
      const previous=s.bars[i]
      upper=Math.max(upper,previous.high);lower=Math.min(lower,previous.low);volume+=previous.volume
    }
    const long=s.fast>s.slow&&s.slow>slow&&bar.close>s.fast,short=s.fast<s.slow&&s.slow<slow&&bar.close<s.fast
    if(flowTypes.has(type)&&atr!==undefined)signal=flowSignal(s.bars,bar,type,fast,atr,fast-slow)
    if(type==='Trend'){if(long)signal='long';else if(short)signal='short'}
    if(type==='Trend_ADX'&&s.adx!==undefined&&s.adx>=20){if(long&&s.plus!>s.minus!)signal='long';else if(short&&s.minus!>s.plus!)signal='short'}
    if ((type==='Micro_Wick'||type==='Micro_Drive') && atr!==undefined && atr>=prior.close*.0035 &&
        bar.volume>prior.volume && prior.volume>0 && bar.high>bar.low) {
      // Only a completed bar can reclaim a prior extreme or confirm expansion.
      const location=(bar.close-bar.low)/(bar.high-bar.low)
      if(type==='Micro_Wick'){
        if(bar.low<prior.low-atr*.25 && bar.close>prior.low && bar.close>bar.open && location>=.75)signal='long'
        if(bar.high>prior.high+atr*.25 && bar.close<prior.high && bar.close<bar.open && location<=.25)signal='short'
      }else if(bar.high-bar.low>=1.5*atr){
        if(long && bar.close>prior.high && location>=.85)signal='long'
        if(short && bar.close<prior.low && location<=.15)signal='short'
      }
    }
    // Two completed bars define the shortest Micro breakout channel. Keep the
    // current candle out of the reference so a wick cannot move its own gate.
    // The signal uses the close and candle location; variants add trend and
    // observed-activity confirmation independently.
    if((type==='Micro_Break_2'||type==='Micro_TrendBreak_2'||type==='Micro_ActivityBreak_2')&&atr!==undefined&&
        atr>=prior.close*.0005&&atr<=prior.close*.04&&s.bars.length>=2&&bar.high>bar.low){
      const microChannel=s.bars.slice(-2),microUpper=Math.max(...microChannel.map(b=>b.high)),microLower=Math.min(...microChannel.map(b=>b.low))
      const averageVolume=microChannel.reduce((sum,b)=>sum+b.volume,0)/microChannel.length
      const activity=averageVolume>0&&bar.volume>=1.25*averageVolume
      if(type!=='Micro_ActivityBreak_2'||activity){
        if(bar.close>microUpper&&(type!=='Micro_TrendBreak_2'||long))signal='long'
        else if(bar.close<microLower&&(type!=='Micro_TrendBreak_2'||short))signal='short'
      }
    }
    if(type==='Trend_Efficiency'){
      let distance=0
      for(let i=channelStart+1;i<s.bars.length;i++)distance+=Math.abs(s.bars[i].close-s.bars[i-1].close)
      distance+=Math.abs(bar.close-prior.close)
      const efficiency=distance?Math.abs(bar.close-s.bars[channelStart].close)/distance:0
      if(efficiency>=.3){if(long)signal='long';else if(short)signal='short'}
    }
    // Adapted from CTS-G trend fade / reversal-break research. No imported training claims.
    if(type==='Trend_Fade'||type==='Break_Reversal'){
      const priorCloses=s.bars.map(b=>b.close),sample=priorCloses.slice(-31),returns=sample.slice(1).map((c,i)=>Math.log(c/sample[i]))
      const mean=returns.reduce((sum,v)=>sum+v,0)/Math.max(1,returns.length),sigma=Math.sqrt(returns.reduce((sum,v)=>sum+(v-mean)**2,0)/Math.max(1,returns.length))
      if(sigma>0&&returns.length>=Math.min(30,period)){
        if(type==='Trend_Fade'){
          const spread=(s.fast-s.slow)/bar.close,turn=[...priorCloses.slice(-3),bar.close],falling=turn.slice(1).every((c,i)=>c<turn[i]),rising=turn.slice(1).every((c,i)=>c>turn[i])
          if(Math.abs(spread)/sigma>=1.5){if(spread>0&&falling)signal='short';else if(spread<0&&rising)signal='long'}
        }else if(s.bars.length>=60){
          const context=bar.close/s.bars.at(-60)!.close-1,priorChannel=s.bars.slice(-period-1,-1)
          if(bar.close>upper&&prior.close<=Math.max(...priorChannel.map(b=>b.high))&&context/sigma<=-6)signal='long'
          else if(bar.close<lower&&prior.close>=Math.min(...priorChannel.map(b=>b.low))&&context/sigma>=6)signal='short'
        }
      }
    }
    if(type==='Break'||type==='Break_Volume'){
      const averageVolume=volume/period
      const volumeReady=type!=='Break_Volume'||(averageVolume>0&&bar.volume>=1.5*averageVolume)
      if(volumeReady){if(bar.close>upper&&long)signal='long';else if(bar.close<lower&&short)signal='short'}
    }
    if(type==='Break_ATR'&&atr!==undefined&&atr>0){
      if(prior.close<=fast+2*atr&&bar.close>fast+2*atr&&long)signal='long'
      else if(prior.close>=fast-2*atr&&bar.close<fast-2*atr&&short)signal='short'
    }
    if(type==='Break_Retest'){
      const pending=s.retest
      if(pending&&s.count<=pending.expires){
        if(pending.direction==='long'&&bar.low<=pending.level&&bar.close>pending.level&&long)signal='long'
        else if(pending.direction==='short'&&bar.high>=pending.level&&bar.close<pending.level&&short)signal='short'
        if(signal)s.retest=undefined
      }else s.retest=undefined
      if(!s.retest&&!signal){if(bar.close>upper&&long)s.retest={direction:'long',level:upper,expires:s.count+period};else if(bar.close<lower&&short)s.retest={direction:'short',level:lower,expires:s.count+period}}
    }
    if(type==='Break_Continuation'){
      if(bar.close>upper&&long)s.retest={direction:'long',level:upper,expires:s.count+period}
      else if(bar.close<lower&&short)s.retest={direction:'short',level:lower,expires:s.count+period}
      const breakout=s.retest
      if(breakout&&s.count<=breakout.expires&&
          (breakout.direction==='long'?long&&bar.close>breakout.level:short&&bar.close<breakout.level))signal=breakout.direction
      else s.retest=undefined
    }
  }
  const retained=type==='Break_Reversal'?Math.max(period+1,60):type==='Trend_Fade'?Math.max(period+1,31):period
  s.bars.push({...bar});if(s.bars.length>retained)s.bars.shift();s.count++;state.count++
  return signal
}
