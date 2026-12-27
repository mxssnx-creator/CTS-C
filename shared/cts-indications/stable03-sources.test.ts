import assert from "node:assert/strict"
import { test } from "node:test"
import { portedStates, StreamMath, type PortedBar } from "./index"
import { STABLE03_SOURCES } from "./stable03-sources"

const base = 1_800_000_000_000
const bars = (tf:number,length=120):PortedBar[] => Array.from({length},(_,i)=>{
  const open = 100+2*Math.sin(i/9)+i*.02
  const close = open+.2*Math.cos(i)
  return {timestamp:base+(i+1)*tf*60_000,open,close,high:Math.max(open,close)+.2,low:Math.min(open,close)-.2,volume:100+i%7}
})

test("Stable-03 sources stream the same closed prefixes and reset after data gaps",()=>{
  const ids = STABLE03_SOURCES.map(row=>row.id)
  assert.equal(new Set(ids).size, ids.length)
  for(const tf of [1,5,15,30]){
    const rows = bars(tf).map((bar,i)=>i>=93?{...bar,timestamp:bar.timestamp+tf*60_000}:bar)
    const full = portedStates("BTC-USDT",tf,rows,ids)
    const stream = new StreamMath()
    for(const n of [10,23,37,62,93,94,105,120]){
      const head=portedStates("BTC-USDT",tf,rows.slice(0,n),ids,[],stream)
      for(const id of ids)assert.deepEqual(head.states[id],full.states[id].slice(0,n), id)
    }
    for(const id of ids) {
      assert.equal(full.states[id][93],0,id)
      assert.equal(full.available[id],tf===1||!id.startsWith("g03-quarter"),id)
    }
  }
})

test("quarter-hour follow and fade only use the observed first minute and carry six closes",()=>{
  const rows=bars(1,40).map(bar=>({...bar,open:100,close:100.1,high:100.2,low:99.9,volume:100}))
  rows[29]={...rows[29],high:104,close:103,volume:300}
  rows[30]={...rows[30],high:104,close:103,volume:300}
  const ids=["g03-quarter-follow","g03-quarter-fade"]
  const {states}=portedStates("BTC-USDT",1,rows,ids)
  assert.equal(states[ids[0]][29],0)
  assert.deepEqual([...states[ids[0]].slice(30,37)],[1,1,1,1,1,1,0])
  assert.deepEqual([...states[ids[1]].slice(30,37)],[-1,-1,-1,-1,-1,-1,0])
})

test("wick reversal compares only earlier extremes and the volume arm has its own condition",()=>{
  const rows=bars(1,17).map(bar=>({...bar,open:100,close:100,high:102,low:98,volume:100}))
  rows[13]={...rows[13],low:94,high:104,close:103}
  const ids=["g03-wick","wick-volume-reversal"]
  const run=()=>portedStates("BTC-USDT",1,rows,ids).states
  assert.equal(run()[ids[0]][13],1)
  assert.equal(run()[ids[1]][13],0)
  rows[13].volume=200
  assert.equal(run()[ids[1]][13],1)
})
