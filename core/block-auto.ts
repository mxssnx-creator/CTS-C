import { recordStepReturn, stepVerdict } from "./step-evidence"
import type { EngineSettings, LaneState, PaperPosition, StepAutoPolicy } from "./types"

type BlockSettings = EngineSettings["coordinations"]["block"]

export function blockStepVerdict(lane: LaneState, step: number, policy: StepAutoPolicy) {
  return stepVerdict(lane.blockStepReturns?.[step - 1] ?? [], step, policy)
}

/** Auto treats the configured Block ratio as a ceiling: half at the PF floor,
 * linearly rising to the full ratio at twice the floor. */
export function blockPyramidStepRatio(lane: LaneState, step: number, settings: BlockSettings): number {
  if (!settings.auto?.enabled) return settings.ratio
  const verdict = blockStepVerdict(lane, step, settings.auto)
  if (verdict.state !== "qualified" || verdict.profitFactor === null) return 0
  const fraction = Math.min(1, verdict.profitFactor / (2 * settings.auto.minPF))
  return settings.ratio * fraction
}

export function checkBlockPyramidAdd(lane: LaneState, position: PaperPosition, price: number, settings: BlockSettings): boolean {
  const probes = position.blockProbePrices
  const reference = probes?.at(-1) ?? position.lastAddPrice
  const sign = position.direction === "long" ? 1 : -1
  const favorableMove = sign * (price - reference) / reference * 100
  if (!(favorableMove >= (settings.triggerTpRatio===undefined?position.takeProfitPct/(settings.steps+1):position.takeProfitPct*settings.triggerTpRatio))) return false
  if (!settings.auto?.enabled) return true
  const step=position.addedSteps+1
  if(step>settings.steps)return false
  // A probe is evidence for the next reachable level only. If its evidence
  // does not qualify, retain that single shadow fill for settlement and do
  // not fabricate observations for higher levels that were never reached.
  if(probes&&probes.length>=step)return false
  const activeProbes=position.blockProbePrices??=[]
  activeProbes.push(price)
  return blockStepVerdict(lane,step,settings.auto).state==="qualified"
}

export function settleBlockSteps(lane: LaneState, position: PaperPosition, exitPrice: number, netReturnPct: number): void {
  const policy = position.sizing?.block.auto
  if (!policy?.enabled) return
  const level = position.blockRoundLevel
  if (level !== undefined && level > 0) {
    // A held round raise observes the same unit return at its base size.
    recordStepReturn(lane.blockStepReturns ??= [], level, netReturnPct, policy.lastN)
  }
  if (!position.blockProbePrices?.length) return
  const sign = position.direction === "long" ? 1 : -1
  const returns = lane.blockStepReturns ??= []
  for (const [index, price] of position.blockProbePrices.entries()) {
    const value = sign * (exitPrice - price) / price * 100 - position.costPct
    recordStepReturn(returns, index + 1, value, policy.lastN)
  }
}
