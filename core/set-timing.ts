// One accumulator per set. No trade history scan or symbol-wide timing cache.
type Bucket = { n:number; net:number }
export interface SetTiming {
  count:number
  wins:number
  winMinutes:number
  afterWin:Bucket
  afterLoss:Bucket
  lastClose:number
  won:boolean
  hold:number
  winPause:number
  lossPause:number
}
const minute = 60_000
export const TIMING_BATCH = 32
function bucket():Bucket { return { n:0, net:0 } }

export function newTiming(hold:number):SetTiming {
  return { count:0,wins:0,winMinutes:0,afterWin:bucket(),afterLoss:bucket(),
    lastClose:0,won:false,hold,winPause:0,lossPause:0 }
}

export function coolingDown(t:SetTiming|undefined, now:number) {
  return !!t && now < t.lastClose + (t.won ? t.winPause : t.lossPause)*minute
}

// Learn only from settled, non-overlapping trades. A fast repeat that
// loses money across at least six observations gets a bounded cooldown.
// Release it on the next batch without evidence so the set can sample again.
export function settleTiming(t:SetTiming, base:number, step:number, opened:number, closed:number, net:number) {
  const gap = Math.min(15,Math.ceil(step/2)+1)
  if (t.lastClose && opened>t.lastClose && opened-t.lastClose<gap*minute) {
    const b=t.won?t.afterWin:t.afterLoss
    b.n++
    b.net+=net
  }
  t.won=net>0
  t.lastClose=closed
  if (t.won) {
    t.wins++
    t.winMinutes+=(closed-opened)/minute
  }
  if (++t.count<TIMING_BATCH) return
  const pause=(b:Bucket)=>b.n>=6 && b.net<0 ? gap : 0
  t.winPause=pause(t.afterWin)
  t.lossPause=pause(t.afterLoss)
  // Stay inside the configured cap. Recover the native hold if wins are sparse.
  t.hold=t.wins>=8?Math.min(base,Math.ceil(Math.max(base/2,2*t.winMinutes/t.wins))):base
  t.count=t.wins=t.winMinutes=0
  t.afterWin=bucket()
  t.afterLoss=bucket()
}
