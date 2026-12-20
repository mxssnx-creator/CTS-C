// Project individual fixed-size trades after a closed-only Base 10 gate.
// Run with node --import tsx scripts/thin-screen.mjs SYMBOL-USDT.json
import {readFileSync} from 'node:fs'
import {FLOW_INDICATIONS,ACTIVE_INDICATIONS} from '../core/indications.ts'
import {technicalSignal} from '../core/technical-signals.ts'
import {observedExitInto} from '../core/exits.ts'
const bars=JSON.parse(readFileSync(process.argv[2]))
if(bars.length!==43200||bars.some((b,i)=>b.timestamp!==bars[0].timestamp+60000*i))throw Error('Missing minutes')
const rows={}
const cost=.11
for(const type of process.argv[3]==='active'?ACTIVE_INDICATIONS:[...FLOW_INDICATIONS,'Trend','Break','Break_Volume','Trend_Efficiency']){
 const state={count:0}, signals=[[],[]]
 bars.forEach((b,i)=>{
  const d=technicalSignal(state,b,type,10)
  if(d)signals[Number(d==='long')].push(i)
 })
 for(const [range,targets,stops,hold] of [['Micro',[1,2,4,6],[1,2,4],15],['Minimal',[5,7,10],[3,6],30],['Short',[8,11,14],[4,8],60]])
 for(const step of targets)for(const sl of stops)for(const extra of [cost]){
  const tp=step/10+extra,stop=sl/10+extra
  if(stop>tp*2.5)continue
  for(const [exitMode,start,gap] of [['fixed',0,0],['bracket-trail-fixed',1,1],['bracket-trail-dynamic',2,2]]){
   if(start>=step)continue
   const key=[type,range,step,sl,extra,exitMode].join('|')
   const result=rows[key]=[0,1].map(()=>({n:0,post:0,g:0,l:0}))
   for(const side of [0,1]){
    let busy=-1
    const history=[],out={}
    const pos={direction:side?'long':'short',exitMode,takeProfitPct:tp,stopLossPct:stop,maxHoldMinutes:hold,trailStartPct:start/10+extra,trailDistancePct:gap/10+extra,trailRatio:.5}
    for(const i of signals[side]){
     if(i<=busy)continue
     const entry=bars[i].close
     pos.entryPrice=pos.peak=entry;pos.openedAt=bars[i].timestamp
     pos.trailingActive=false;pos.trailingStopPrice=pos.trailingAnchor=undefined
     busy=bars.length
     for(let j=i+1;j<bars.length;j++){
      const b=bars[j]
      observedExitInto(out,pos,b.close,b.timestamp,true,'peak')
      pos.peak=out.peak;pos.trailingActive=out.trailingActive
      if(out.trailingActive){pos.trailingStopPrice=out.stop;pos.trailingAnchor=out.anchor}
      if(!out.reason)continue
      const ret=(side?1:-1)*(b.close-entry)/entry*100-cost
      if(i>=7200&&(j<28800||i>=28800)){
       const r=result[Number(i>=28800)];r.n++
       if(history.length===10){
        let g=0,l=0
        for(const v of history)if(v>0)g+=v;else l-=v
        if(g>0&&g>=l*(1+step*.02)){r.post++;r.g+=Math.max(0,ret);r.l+=Math.max(0,-ret)}
       }
      }
      history.push(ret);if(history.length>10)history.shift()
      busy=j;break
     }
    }
   }
  }
 }
}
console.log(JSON.stringify(rows))
