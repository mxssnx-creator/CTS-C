import type { LaneState } from "./types"

export type WindowEvidence = Pick<LaneState, "config" | "samples" | "closedCount" | "sampleTimes"> & { timedSampleCount?: number }
interface Row { at: number; laneId: string; value: number }
interface StreamRow extends Row { lane: LaneState; index: number }
interface Group {
  lanes: LaneState[]
  latest: number
  closedCount: number
  counts: Map<LaneState, number>
  unknownClock: boolean
  memo?: { before: number; limit: number; value: WindowEvidence }
}

function comesFirst(a:StreamRow,b:StreamRow):boolean {
  return a.at>b.at||(a.at===b.at&&a.laneId<b.laneId)
}
function push(heap:StreamRow[],row:StreamRow):void {
  let index=heap.length
  heap.push(row)
  while(index>0){
    const parent=(index-1)>>1
    if(!comesFirst(row,heap[parent]))break
    heap[index]=heap[parent]
    index=parent
  }
  heap[index]=row
}
function pop(heap:StreamRow[]):StreamRow|undefined {
  const first=heap[0]
  const last=heap.pop()
  if(!first||!last||!heap.length)return first
  let index=0
  while(true){
    const left=index*2+1,right=left+1
    if(left>=heap.length)break
    const child=right<heap.length&&comesFirst(heap[right],heap[left])?right:left
    if(!comesFirst(heap[child],last))break
    heap[index]=heap[child]
    index=child
  }
  heap[index]=last
  return first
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
  private membership = new WeakMap<LaneState, Group>()

  add(lane: LaneState, key: string): void {
    if (this.membership.has(lane)) return
    let group = this.groups.get(key)
    if (!group) {
      group = { lanes: [], latest: 0, closedCount: 0, counts:new Map(), unknownClock: false }
      this.groups.set(key, group)
    }
    group.lanes.push(lane)
    this.membership.set(lane, group)
    this.sync(lane)
  }

  settled(lane: LaneState, at: number): void {
    const group = this.membership.get(lane)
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
    const group = this.membership.get(lane)
    if (group) {
      const previous=group.counts.get(lane)??0
      group.closedCount+=lane.closedCount-previous
      group.counts.set(lane,lane.closedCount)
      const times=lane.sampleTimes??[]
      group.latest=Math.max(group.latest,times[0]??0)
      if(validateClock)group.unknownClock ||= times.length!==lane.samples.length || times.some((time,i)=>!Number.isFinite(time)||time<=0||(i>0&&time>times[i-1]))
      else if(settledAt!==undefined&&(!Number.isFinite(settledAt)||settledAt<=0||times.length!==lane.samples.length||times[0]!==settledAt||(times[1]!==undefined&&times[0]<times[1])))group.unknownClock=true
      group.memo = undefined
    }
  }

  evidence(lane: LaneState, before: number, limit: number): WindowEvidence | undefined {
    const group = this.membership.get(lane)
    if (!group) return
    const cutoff = before > group.latest ? Infinity : before
    if (group.memo?.before === cutoff && group.memo.limit === limit) return group.memo.value
    if(group.unknownClock){
      const value={config:lane.config,samples:[NaN],closedCount:0,timedSampleCount:0}
      group.memo={before:cutoff,limit,value}
      return value
    }
    // Merge the newest close from each lane with a bounded heap. The previous
    // repeated array merge allocated and copied `limit` rows for every lane at
    // every decision timestamp, dominating multi-symbol stage replay cost.
    const heap:StreamRow[]=[]
    for(const member of group.lanes){
      const times=member.sampleTimes
      if(!times?.length)continue
      const index=firstBefore(times,cutoff)
      if(index<times.length)push(heap,{at:times[index],laneId:member.id,value:member.samples[index],lane:member,index})
    }
    const rows:Row[]=[]
    while(rows.length<limit){
      const next=pop(heap)
      if(!next)break
      rows.push(next)
      const index=next.index+1,times=next.lane.sampleTimes!
      if(index<times.length&&times[index]<cutoff)
        push(heap,{at:times[index],laneId:next.laneId,value:next.lane.samples[index],lane:next.lane,index})
    }
    const samples=rows.map(row=>row.value)
    let excluded = 0
    if (cutoff!==Infinity) for (const member of group.lanes) {
      const times = member.sampleTimes ?? []
      excluded+=firstBefore(times,cutoff)
    }
    const closedCount=Math.max(0,group.closedCount-excluded)
    const value = {config: lane.config, samples, closedCount, timedSampleCount: samples.length}
    group.memo = {before: cutoff, limit, value}
    return value
  }
}
