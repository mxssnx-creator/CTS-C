import type { LaneState } from "./types"

export type WindowEvidence = Pick<LaneState, "config" | "samples" | "closedCount" | "sampleTimes"> & { timedSampleCount?: number }
interface Group {
  owner: ConfigStageWindows
  lanes: LaneState[]
  latest: number
  closedCount: number
  unknownClock: boolean
  memo?: { before: number; limit: number; value: WindowEvidence }
}

// A lane belongs to one group at a time. Symbol keys keep the link out of checkpoints, exports and clones.
const WINDOW_GROUP = Symbol("config window group"), WINDOW_COUNT = Symbol("counted closes")
type Member = LaneState & { [WINDOW_GROUP]?: Group; [WINDOW_COUNT]?: number }

/** Newest close first; closes of one clock follow the lane identity. */
const heapLanes:LaneState[]=[], heapTimes:number[]=[], heapRows:number[]=[]
function comesFirst(at:number,id:string,slot:number):boolean {
  const other=heapTimes[slot]
  return at>other||(at===other&&id<heapLanes[slot].id)
}
/** Place one lane head at `slot` or below it. The caller owns the hole at `slot`. */
function sink(slot:number,size:number,lane:LaneState,at:number,row:number):void {
  for(;;){
    let child=slot*2+1
    if(child>=size)break
    if(child+1<size&&comesFirst(heapTimes[child+1],heapLanes[child+1].id,child))child++
    if(comesFirst(at,lane.id,child)||(at===heapTimes[child]&&lane===heapLanes[child]))break
    heapLanes[slot]=heapLanes[child];heapTimes[slot]=heapTimes[child];heapRows[slot]=heapRows[child]
    slot=child
  }
  heapLanes[slot]=lane;heapTimes[slot]=at;heapRows[slot]=row
}
function firstBefore(times:number[],cutoff:number):number {
  let low=0,high=times.length
  while(low<high){
    const middle=(low+high)>>>1
    if(times[middle]>=cutoff)low=middle+1
    else high=middle
  }
  return low
}

/** Only current lanes with identical config, coordination, policy and source stage are members. */
export class ConfigStageWindows {
  private groups = new Map<string, Group>()

  private groupOf(lane: LaneState): Group | undefined {
    const group = (lane as Member)[WINDOW_GROUP]
    return group?.owner === this ? group : undefined
  }

  add(lane: LaneState, key: string): void {
    if (this.groupOf(lane)) return
    let group = this.groups.get(key)
    if (!group) {
      group = { owner: this, lanes: [], latest: 0, closedCount: 0, unknownClock: false }
      this.groups.set(key, group)
    }
    group.lanes.push(lane)
    ;(lane as Member)[WINDOW_GROUP] = group
    ;(lane as Member)[WINDOW_COUNT] = 0
    this.sync(lane)
  }

  settled(lane: LaneState, at: number): void {
    const group = this.groupOf(lane)
    if (group) {
      group.latest = Math.max(group.latest, at)
      // close() prepends exactly one timestamped sample before notifying this
      // book. Reconcile the lifetime counter and validate only that new head;
      // rescanning every retained timestamp on every settlement was quadratic
      // in close count for large replay sets.
      this.sync(lane,false,at)
    }
  }

  /** Reconcile a lane whose retained history or lifetime counters were copied in bulk. */
  sync(lane: LaneState, validateClock=true, settledAt?:number): void {
    const group = this.groupOf(lane)
    if (group) {
      const member=lane as Member
      group.closedCount+=lane.closedCount-(member[WINDOW_COUNT]??0)
      member[WINDOW_COUNT]=lane.closedCount
      const times=lane.sampleTimes??[]
      group.latest=Math.max(group.latest,times[0]??0)
      if(validateClock)group.unknownClock ||= times.length!==lane.samples.length || times.some((time,i)=>!Number.isFinite(time)||time<=0||(i>0&&time>times[i-1]))
      else if(settledAt!==undefined&&(!Number.isFinite(settledAt)||settledAt<=0||times.length!==lane.samples.length||times[0]!==settledAt||(times[1]!==undefined&&times[0]<times[1])))group.unknownClock=true
      group.memo = undefined
    }
  }

  evidence(lane: LaneState, before: number, limit: number): WindowEvidence | undefined {
    const group = this.groupOf(lane)
    if (!group) return
    const cutoff = before > group.latest ? Infinity : before
    if (group.memo?.before === cutoff && group.memo.limit === limit) return group.memo.value
    if(group.unknownClock){
      const value={config:lane.config,samples:[NaN],closedCount:0,timedSampleCount:0}
      group.memo={before:cutoff,limit,value}
      return value
    }
    // Merge the newest closes of every lane with one heap of lane heads. The parallel arrays are reused, so a decision allocates only the
    // window it returns instead of one object per close.
    let size=0,excluded=0
    for(const member of group.lanes){
      const times=member.sampleTimes
      if(!times?.length)continue
      const row=cutoff===Infinity?0:firstBefore(times,cutoff)
      excluded+=row
      if(row<times.length){heapLanes[size]=member;heapTimes[size]=times[row];heapRows[size]=row;size++}
    }
    for(let slot=(size>>1)-1;slot>=0;slot--)sink(slot,size,heapLanes[slot],heapTimes[slot],heapRows[slot])
    const samples:number[]=[]
    while(size>0&&samples.length<limit){
      const next=heapLanes[0],row=heapRows[0],times=next.sampleTimes!
      samples.push(next.samples[row])
      if(row+1<times.length)sink(0,size,next,times[row+1],row+1)
      else if(--size>0)sink(0,size,heapLanes[size],heapTimes[size],heapRows[size])
    }
    heapLanes.length=0
    const closedCount=Math.max(0,group.closedCount-excluded)
    const value = {config: lane.config, samples, closedCount, timedSampleCount: samples.length}
    group.memo = {before: cutoff, limit, value}
    return value
  }
}
