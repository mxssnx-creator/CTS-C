import assert from 'node:assert/strict'
import {test} from 'node:test'
import {closedHistory,MAX_WARMUP_CANDLES,planHistory,validateHistory} from '../core/history'
import {DEFAULT_WARMUP_CANDLES,validWarmupCount} from '../core/history-policy.mjs'
import {DEFAULTS} from '../core/settings-schema'

test('three-day warmup uses capped venue pages and validates every completed minute',async()=>{
 const start=1700000040000,cutoff=start+4320*60000,source=Array.from({length:4320},(_,i)=>({time:start+i*60000,open:100,high:101,low:99,close:100,volume:1}))
 let reads=0
 const plan=planHistory(4320,null,cutoff),result=await closedHistory({async candles(_s,_tf,limit,end){reads++;assert.ok(limit<=1000);return source.filter(b=>b.time<=end!).slice(-Math.min(1000,limit)).reverse()}},'BTC-USDT',4320,cutoff)
 validateHistory('BTC-USDT',result,plan);assert.equal(reads,5);assert.equal(result.length,4320);assert.equal(result[0].timestamp,start+60000);assert.equal(result.at(-1)!.timestamp,cutoff)
 assert.throws(()=>planHistory(MAX_WARMUP_CANDLES+1,null,cutoff));assert.throws(()=>validateHistory('BTC-USDT',result.slice(1),plan))
})

test('mainnet backfill requests 1440-candle pages and tolerates a 1000-row response cap',async()=>{
 const start=1700000040000,cutoff=start+4320*60000,source=Array.from({length:4320},(_,i)=>({time:start+i*60000,open:100,high:101,low:99,close:100,volume:1}))
 let reads=0
 const result=await closedHistory({network:'mainnet',async candles(_s,_tf,limit,end){reads++;assert.ok(limit<=1440);return source.filter(b=>b.time<=end!).slice(-Math.min(1440,limit)).reverse()}},'BTC-USDT',4320,cutoff)
 assert.equal(reads,3);assert.equal(result.length,4320);assert.equal(result[0].timestamp,start+60000);assert.equal(result.at(-1)!.timestamp,cutoff)

 let cappedReads=0
 const capped=await closedHistory({network:'mainnet',async candles(_s,_tf,limit,end){cappedReads++;assert.ok(limit<=1440);return source.filter(b=>b.time<=end!).slice(-Math.min(1000,limit)).reverse()}},'BTC-USDT',4320,cutoff)
 assert.equal(cappedReads,5);assert.equal(capped.length,4320);assert.equal(capped[0].timestamp,start+60000);assert.equal(capped.at(-1)!.timestamp,cutoff)
})

test('extended cold warm-up requests oldest bounded pages and resumes with no overlap',()=>{
 const minute=60000, now=1700000040000
 const start=now-MAX_WARMUP_CANDLES*minute
 const first=planHistory(MAX_WARMUP_CANDLES,null,now)
 assert.equal(first.count,4320)
 assert.equal(first.cutoff-first.count*minute,start)
 let cursor=first.cutoff, count=first.count
 while(cursor<now){
  const next=planHistory(MAX_WARMUP_CANDLES,cursor,now)
  assert.equal(next.cutoff-next.count*minute,cursor)
  assert.ok(next.count<=4320)
  cursor=next.cutoff;count+=next.count
 }
 assert.equal(count,MAX_WARMUP_CANDLES)
})

test('initial history requires its full requested span while incremental recovery needs only the unseen gap',()=>{
 const cutoff=1700000640000,rows=Array.from({length:50},(_,i)=>({timestamp:cutoff-(49-i)*60000,open:100,high:100,low:100,close:100,volume:1}))
 assert.throws(()=>validateHistory('BTC-USDT',rows,{cursor:null,count:100,cutoff}),/50\/100/)
 assert.throws(()=>validateHistory('BTC-USDT',rows,{cursor:null,count:49,cutoff}),/50\/49/)
 assert.doesNotThrow(()=>validateHistory('BTC-USDT',rows,{cursor:cutoff-60000,count:100,cutoff}))
})

test('the default ninety-day prehistory uses the same bounds as the launchers and settings',()=>{
 const cutoff=1700000040000
 assert.equal(DEFAULTS.historyCandles,90*1440)
 assert.equal(DEFAULT_WARMUP_CANDLES,DEFAULTS.historyCandles)
 // Paging backwards from the cutoff must cover exactly the default window, with no gap or overlap.
 let cursor:number|null=null,covered=0
 for(let page=0;page<40;page++){
  const plan=planHistory(DEFAULT_WARMUP_CANDLES,cursor,cutoff)
  covered+=plan.count
  cursor=plan.cutoff
  if(covered>=DEFAULT_WARMUP_CANDLES)break
 }
 assert.equal(covered,DEFAULT_WARMUP_CANDLES)
 assert.ok(validWarmupCount(100)&&validWarmupCount(MAX_WARMUP_CANDLES))
 assert.ok(!validWarmupCount(99)&&!validWarmupCount(MAX_WARMUP_CANDLES+1)&&!validWarmupCount(100.5))
})

test('restart history uses retained cursors without dropping the unseen closed tail',async()=>{
  const start=1700000040000,now=start+1600*60000
  assert.deepEqual(planHistory(1440,null,now),{count:1440,cutoff:now,cursor:null})
  assert.equal(planHistory(1440,now-3*60000,now).count,3)
  assert.equal(planHistory(1440,now-60000,now).count,1)
  assert.equal(planHistory(1440,now-200*60000,now).count,200)
  assert.equal(planHistory(1440,now-2000*60000,now).cutoff,now-560*60000)
  assert.equal(planHistory(100,now-200*60000,now).cutoff,now-100*60000)
  const cursor=now-200*60000
  const candles=Array.from({length:1600},(_,i)=>({time:start+i*60000,open:100,high:101,low:99,close:100,volume:1}))
  let requests=0
  const plan=planHistory(1440,cursor,now)
  const result=await closedHistory({async candles(_s,_i,limit,endTime){requests++;return candles.filter(c=>c.time<=endTime!).slice(-limit)}},'BTC-USDT',plan.count,plan.cutoff)
  validateHistory('BTC-USDT',result,plan)
  assert.equal(requests,1)
  assert.equal(result.filter(c=>c.timestamp>cursor).length,200)
  assert.equal(result.at(-1)?.timestamp,now)
})

test('multi-day recovery applies every missing minute in chronological chunks',async()=>{
  const start=1700000040000, now=start+3300*60000, rows=Array.from({length:3300},(_,i)=>({time:start+i*60000,open:100,high:101,low:99,close:100,volume:1}))
  let cursor=start, recovered:number[]=[]
  while(cursor<now){
    const plan=planHistory(1440,cursor,now)
    const batch=await closedHistory({async candles(_s,_i,limit,endTime){return rows.filter(c=>c.time<=endTime!).slice(-Math.min(limit,1000))}},'BTC-USDT',plan.count,plan.cutoff)
    validateHistory('BTC-USDT',batch,plan)
    recovered.push(...batch.filter(c=>c.timestamp>cursor).map(c=>c.timestamp))
    cursor=plan.cutoff
  }
  assert.equal(recovered.length,3300)
  assert.equal(recovered[0],start+60000)
  assert.equal(recovered.at(-1),now)
  assert.ok(recovered.every((t,i)=>i===0||t-recovered[i-1]===60000))
})

test('missing or stale history cannot advance a restored cursor',()=>{
  const cursor=1700000040000, plan=planHistory(100,cursor,cursor+3*60000)
  const candle=(timestamp:number)=>({timestamp,open:100,high:100,low:100,close:100,volume:1})
  assert.throws(()=>validateHistory('BTC-USDT',[candle(cursor+60000),candle(cursor+180000)],plan),/Missing observed history/)
  assert.throws(()=>validateHistory('BTC-USDT',[candle(cursor+60000)],plan),/Incomplete observed history/)
  assert.throws(()=>planHistory(100,cursor+60000,cursor),/future history cursor/)
})

test('history backfills capped venue pages without duplicating or inventing bars',async()=>{
  const start=1700000040000
  const candles=Array.from({length:1600},(_,i)=>({time:start+i*60000,open:100,high:101,low:99,close:100,volume:1}))
  const calls:number[]=[]
  const source={async candles(_s:string,_i:string,limit:number,endTime?:number){calls.push(endTime!);return candles.filter(c=>c.time<=endTime!).slice(-Math.min(limit,1000)).reverse()}}
  const result=await closedHistory(source,'BTC-USDT',1440,start+1600*60000)
  assert.equal(result.length,1440);assert.equal(calls.length,2)
  assert.equal(result[0].timestamp,candles[160].time+60000)
  assert.equal(result.at(-1)!.timestamp,start+1600*60000)
  assert.equal(new Set(result.map(c=>c.timestamp)).size,1440)
})
test('a short listing stays explicitly short and an ignored cursor cannot loop forever',async()=>{
  const data=Array.from({length:10},(_,i)=>({time:1700000040000+i*60000,open:100,high:101,low:99,close:100,volume:1}))
  let calls=0
  const result=await closedHistory({async candles(){calls++;return data}},'BTC-USDT',1440,1700000640000)
  assert.equal(result.length,10);assert.ok(calls<=3)
})
