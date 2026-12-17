import type { LaneState } from "./types"

export type WindowEvidence = Pick<LaneState, "config" | "samples" | "closedCount" | "sampleTimes"> & { timedSampleCount?: number }
interface Row { at: number; laneId: string; value: number }
interface Group {
  lanes: LaneState[]
  latest: number
  closedCount: number
  counts: Map<LaneState, number>
  unknownClock: boolean
  memo?: { before: number; limit: number; value: WindowEvidence }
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
      this.sync(lane)
    }
  }

  /** Reconcile a lane whose retained history or lifetime counters were copied in bulk. */
  sync(lane: LaneState): void {
    const group = this.membership.get(lane)
    if (group) {
      const previous=group.counts.get(lane)??0
      group.closedCount+=lane.closedCount-previous
      group.counts.set(lane,lane.closedCount)
      const times=lane.sampleTimes??[]
      group.latest=Math.max(group.latest,times[0]??0)
      group.unknownClock ||= times.length!==lane.samples.length || times.some((time,i)=>!Number.isFinite(time)||time<=0||(i>0&&time>times[i-1]))
      group.memo = undefined
    }
  }

  evidence(lane: LaneState, before: number, limit: number): WindowEvidence | undefined {
    const group = this.membership.get(lane)
    if (!group) return
    const cutoff = before > group.latest ? Infinity : before
    if (group.memo?.before === cutoff && group.memo.limit === limit) return group.memo.value
    let rows: Row[] = []
    if (!group.unknownClock) for (const member of group.lanes) {
      const times = member.sampleTimes
      if (!times?.length) continue
      // Each exact lane is sorted newest-first. Exclude settlements at the
      // decision clock, including on another symbol processed first.
      let from = times.findIndex(time => time < cutoff)
      if (from < 0) continue
      if (rows.length === limit && times[from] < rows[limit - 1].at) continue
      const merged: Row[] = []
      let i = 0
      while (merged.length < limit && (i < rows.length || from < times.length)) {
        const prior = rows[i], at = times[from]
        if (prior && (from === times.length || prior.at > at || (prior.at === at && prior.laneId < member.id))) {
          merged.push(prior)
          i++
        } else {
          merged.push({at, laneId: member.id, value: member.samples[from]})
          from++
        }
      }
      rows = merged
    }
    const samples = group.unknownClock ? [NaN] : rows.map(row => row.value)
    let excluded = 0
    if (!group.unknownClock && cutoff!==Infinity) for (const member of group.lanes) {
      const times = member.sampleTimes ?? []
      for (const time of times) { if(time<cutoff)break; excluded++ }
    }
    const closedCount=group.unknownClock?0:Math.max(0,group.closedCount-excluded)
    const value = {config: lane.config, samples, closedCount, timedSampleCount: samples.length}
    group.memo = {before: cutoff, limit, value}
    return value
  }
}
