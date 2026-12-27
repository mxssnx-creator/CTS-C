import assert from "node:assert/strict"
import { test } from "node:test"
import { portedStates, StreamMath, type PortedBar } from "./index"
import { FLOW_SOURCES } from "./flow-sources"

test("flow sources keep independent identities and use closed prefixes at each supported timeframe", () => {
  const ids = FLOW_SOURCES.map(source => source.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const timeframe of [1, 5, 15]) {
    const bars: PortedBar[] = Array.from({ length: 180 }, (_, i) => {
      const open = 100 + 2 * Math.sin(i / 11) + i * .022
      const close = open + Math.sin(i * 3.2) * .3
      return { timestamp: (30_000_000 + i) * timeframe * 60_000, open, close,
        high: Math.max(open, close) + .1, low: Math.min(open, close) - .1, volume: 100 }
    })
    const full = portedStates("BTC-USDT", timeframe, bars, ids).states
    const stream = new StreamMath()
    for (let n = 36; n <= bars.length; n += 3) {
      const prefix = portedStates("BTC-USDT", timeframe, bars.slice(0, n), ids, [], stream).states
      for (const id of ids) assert.deepEqual(prefix[id], full[id].slice(0, n), id)
    }
    const gapped = bars.map((bar, i) => i >= 175 ? { ...bar, timestamp: bar.timestamp + timeframe * 60_000 } : bar)
    const gap = portedStates("BTC-USDT", timeframe, gapped, ids).states
    for (const id of ids) assert.ok(gap[id].slice(175).every(direction => direction === 0), id)
    for (const id of ids) assert.equal(portedStates("BTC-USDT", 30, bars, [id]).available[id], false)
  }
})

test("streak fades once and the channel excludes the decision bar and requires volume",()=>{
  const bars=Array.from({length:25},(_,i)=>({timestamp:(30000000+i)*60000,open:100+i,high:101+i,low:100+i,close:101+i,volume:10}))
  const ids=["g02-streak","flow-channel"]
  const run=(input:PortedBar[])=>portedStates("BTC-USDT",1,input,ids).states
  const states=run(bars)
  assert.equal(states["g02-streak"][6],-1)
  assert.equal(states["g02-streak"][7],0)
  assert.equal(states["flow-channel"][19],0)
  assert.equal(states["flow-channel"][20],1)
  assert.equal(run(bars.map(b=>({...b,volume:0})))["flow-channel"][20],0)
  assert.equal(run(bars.map(b=>({...b,high:b.close,low:b.close,open:b.close})))["flow-channel"][20],0)
})
