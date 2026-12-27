import type { EngineSettings, LaneState } from './types'
import { blockStepVerdict } from './block-auto'

type Policy = EngineSettings['coordinations']['block']
/** Resolve an allocation from the current level's closed evidence only. */
export function blockRoundBudget(lane: LaneState, policy: Policy, opening = false): number {
  const state = lane.blockRound
  if (state?.pauseRemaining) return 0
  if (!state?.level) return 1
  const level = Math.min(state.level, policy.steps)
  const cap = policy.maxMultiplier ?? 3
  const maxRaise = Math.min(cap - 1, level * policy.ratio)
  if (level === policy.steps && state.recoveryMultiplier !== undefined)
    return Math.min(1 + maxRaise, state.recoveryMultiplier)
  if (!policy.auto?.enabled) return 1 + maxRaise
  const verdict = blockStepVerdict(lane, level, policy.auto)
  if (verdict.state !== "qualified" || verdict.profitFactor === null) return 1

  if (level === policy.steps) {
    // At the last level, keep the configured raise for this recovery cycle.
    // Later closes still update its evidence for the next cycle.
    if (opening && maxRaise > 0) state.recoveryMultiplier = 1 + maxRaise
    return 1 + maxRaise
  }
  // Begin at half the level's available raise at its PF floor. Scale to
  // the full raise at twice the floor, without exceeding either exposure cap.
  const fraction = Math.min(1, verdict.profitFactor / (2 * policy.auto.minPF))
  return 1 + maxRaise * fraction
}

/** A completed block is evaluated once, using net PnL after costs. */
export function settleBlockRound(lane: LaneState, netPnl: number, policy: Policy): void {
  const state = lane.blockRound ??= {closed:0,sum:0,net:0,level:0,pauseRemaining:0,rounds:0}
  state.closed++; state.sum += netPnl; state.net += netPnl
  if (state.closed < (policy.size ?? 3)) return
  state.rounds++
  if (state.net > 0) {
    state.level = 0; state.net = 0; state.pauseRemaining = policy.pauseRounds ?? 1
    delete state.recoveryMultiplier
  } else if (state.sum < 0) state.level = Math.min(policy.steps, state.level + 1)
  state.closed = 0; state.sum = 0
}

/** Pauses consume full blocks of subsequent eligible signals; no fictitious PnL. */
export function consumeBlockPause(lane: LaneState, policy: Policy): boolean {
  const state = lane.blockRound
  if (!state?.pauseRemaining) return false
  state.closed++
  if (state.closed >= (policy.size ?? 3)) { state.closed = 0; state.pauseRemaining-- }
  return true
}
