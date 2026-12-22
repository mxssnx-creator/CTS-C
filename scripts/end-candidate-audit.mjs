// Project End and Live windows over fixed-size, fixed-exit Normal Exec tapes.
// Upstream entries are frozen. Live candidates own the outcomes of every
// corresponding End admission, including outcomes of unfunded entries.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync,readdirSync,writeFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {windowMetrics} from '../core/engine.ts'
import {execBlockPolicy} from '../core/last-n-grid.ts'

const [input,output,index='0',shards='1']=process.argv.slice(2)
assert(Number.isInteger(+index)&&+index>=0&&+index<+shards)
// Research only: change the Live evidence minimum, never the upstream/End minimum.
const liveMinimum=process.env.CTS_LIVE_MIN_SAMPLES===undefined?undefined:Number(process.env.CTS_LIVE_MIN_SAMPLES)
assert(liveMinimum===undefined||(Number.isInteger(liveMinimum)&&liveMinimum>=5&&liveMinimum<=250))
const liveFloor=process.env.CTS_LIVE_MIN_PF===undefined?undefined:Number(process.env.CTS_LIVE_MIN_PF)
assert(liveFloor===undefined||(Number.isFinite(liveFloor)&&liveFloor>=1&&liveFloor<=999))
const counts=[5,10,12,15,20,30]
const shorts=[-8,-4,0,4,8]
const floors=[1,1.1,1.2,1.4,1.6,2]
const policies=new Map()
function policy(long,short){
  const key=long+'/'+short
  if(!policies.has(key))policies.set(key,Object.freeze(execBlockPolicy(long,Math.abs(short),0,short<0?'negative':'positive')))
  return policies.get(key)
}
function history(config){
  const samples=[],times=[]
  let total=0
  return {
    add(t){samples.unshift(t[2]);times.unshift(t[1]);total++;if(samples.length>250){samples.pop();times.pop()}},
    before(at){
      let skip=0
      while(skip<times.length&&times[skip]>=at)skip++
      return {config,samples:skip?samples.slice(skip):samples,closedCount:total-skip,timedSampleCount:times.length-skip}
    }
  }
}
function passes(book,long,short,floor,minimum){
  const n=long+Math.abs(short)
  return book.samples.length>=Math.max(n,minimum)&&windowMetrics(book,n,floor,policy(long,short),book,minimum).qualified
}
function add(rows,key,t,funded){
  const row=rows[key]??=[0,0,0,0,0,0,0,0]
  row[0]++;row[1]+=Math.max(0,t[3]);row[2]+=Math.max(0,-t[3])
  if(funded){row[3]++;row[4]+=Math.max(0,t[3]);row[5]+=Math.max(0,-t[3]);row[6]+=Math.max(0,t[2]);row[7]+=Math.max(0,-t[2])}
}
mkdirSync(output,{recursive:true})
for(const file of readdirSync(input).filter(x=>x.endsWith('-USDT.json')).sort().filter((_,i)=>i%+shards===+index)){
  const run=JSON.parse(readFileSync(join(input,file),'utf8')),p=run.plan
  assert(run.endTapes && p.execEndWindow>0 && p.execEndCounts.length===1 && p.execEndCounts[0]===5 &&
    (p.execEndShort??0)===0 && (p.execEndMinPF??1)===1 && !Object.keys(p.tpEndWindows??{}).length)
  assert(p.strategyExecWindows.exec.selected.every(row=>!row.next))
  const rows={},bySource={},min=run.minStageSamples,first=run.split-run.days*86400000
  for(const [id,tape] of Object.entries(run.endTapes)){
    const {tpStep,trades,floor,...config}=tape
    const geometry=JSON.parse(id)[1].split('.branch2.')[0]
    const source=run.sources[geometry]
    assert(source,geometry)
    let previous=-Infinity
    const base=history(config),candidates=[]
    for(const f of floors)for(const l of counts)for(const s of shorts)candidates.push({f,l,s,live:history(config)})
    for(const t of trades){
      assert(t[0]>=previous&&t[0]<t[1]&&t[2]*t[3]>=0,id)
      previous=t[1]
      const own=base.before(t[0])
      const include=t[0]>first&&!(t[0]<=run.split&&t[1]>run.split)
      const fold=Number(t[0]>run.split)
      for(const row of candidates){
        const {f,l,s,live}=row
        const pf=Math.max(floor,f)
        const admitted=!!t[4]&&passes(own,l,s,pf,min)
        const baseline=f===1&&l===5&&s===0
        if(baseline)assert.equal(admitted,!!t[5],id+' '+t[0]+' End')
        if(!admitted){if(baseline)assert.equal(t[6],0);continue}
        const evidence=live.before(t[0])
        for(const n of counts){
          const funded=passes(evidence,n,0,Math.max(floor,liveFloor??f),liveMinimum??min)
          if(baseline&&n===5&&(liveMinimum===undefined||liveMinimum===min)&&(liveFloor===undefined||liveFloor===1))assert.equal(funded,!!t[6],id+' '+t[0]+' Live')
          if(include){
            const key=[tpStep,f,l,s,n,fold].join('|')
            add(rows,key,t,funded)
            if(process.env.CTS_END_BY_SOURCE==='1')add(bySource,[source,key].join('|'),t,funded)
          }
        }
        live.add(t)
      }
      base.add(t)
    }
  }
  writeFileSync(join(output,file),JSON.stringify({symbol:run.symbol,end:run.end,split:run.split,minimum:min,liveMinimum:liveMinimum??min,liveFloor:liveFloor??null,profile:createHash('sha256').update(JSON.stringify(p)).digest('hex'),rows,...(Object.keys(bySource).length?{bySource}:{})}))
  console.log(run.symbol,Object.keys(run.endTapes).length,Object.keys(rows).length)
}
