import { stepVerdict, validateStepAuto } from "./step-evidence"
import { autoPfEvidence, autoPfMinimum } from "./auto-pf"
import type { RelateAutoSettings, RelateSettings, StrategyConfig } from "./types"

/** Losses in a row a Relate Set can wait for; 0 opens every entry. */
export const RELATE_START_LOSSES = [0, 1, 2, 3, 4, 5] as const
export function checkRelateStarts(raw: unknown): number[] {
  if (raw === undefined) return [0]
  if (!Array.isArray(raw) || !raw.length || new Set(raw).size !== raw.length || raw.some(n => !(RELATE_START_LOSSES as readonly unknown[]).includes(n))) {
    throw new Error("Relate start needs unique loss counts from 0 to 5")
  }
  return [...raw as number[]].sort((a, b) => a - b)
}
/** Consecutive losing closes, newest first. Break-even and unknown returns end the series. */
export function losingRun(samples: readonly number[], limit: number): number {
  let run = 0
  while (run < limit && run < samples.length && samples[run] < 0) run++
  return run
}

export const DEFAULT_RELATE: RelateSettings = {
  enabled: false, steps: 5, ratio: .2, stepMode: "loss", lastN: 250, minTrades: 60,
  minPF: 1.01, maxMultiplier: 2, maxSlRatio: .5,
}
/**
 * Judge the newest 30 returns once 12 exist, and only with a positive mean 2.33 standard errors above zero (99%,
 * one-sided). Relate adds exposure, so a false activation costs real money. On 188 held-out symbol-days (12 symbols
 * over 9 days and 80 other symbols), where the Sets themselves lost, a loss series of N = 4 and X = 0.4 cost, against
 * no Relate on the 48 validation days: 0.25 with this gate (0.3% of orders raised), 1.8 with 8 returns and 1.64 standard
 * errors (2.7%), 12.6 with 6 returns and 1.0 (12.9%) and 16.5 with no gate (32.2%), on a base loss of 119.
 */
export const DEFAULT_RELATE_AUTO: RelateAutoSettings = { enabled: false, lastN: 30, minSamples: 12, minPF: 1.01, confidence: 2.33, inherit: true }

export function validateRelateAuto(policy: RelateAutoSettings): RelateAutoSettings {
  const base = validateStepAuto(policy, "Relate")
  if (!Number.isFinite(policy.confidence) || policy.confidence < 0 || policy.confidence > 3) throw new Error("Invalid Relate Auto evaluation settings")
  if (typeof policy.inherit !== "boolean") throw new Error("Invalid Relate Auto evaluation settings")
  return { ...base, confidence: policy.confidence, inherit: policy.inherit }
}

/**
 * Trailing-only exits have no fixed target. Manual sizing also needs the stop inside `maxSlRatio` of the target. Auto
 * sizing applies to every relation, including the default 0.6, 1.0 and 1.4 stop ratios that the manual cap (at most
 * 0.5) can never admit: its PF and confidence gate already prices a large stop into the realized returns.
 */
function eligible(config: StrategyConfig, policy: RelateSettings): boolean {
  if (config.exitMode === "trailing-only" || config.exitMode === "trailing-only-fixed" || !(config.takeprofit > 0 && config.stoploss > 0)) return false
  return Boolean(policy.auto?.enabled) || config.stoploss <= config.takeprofit * policy.maxSlRatio + 1e-12
}

/**
 * Ladder sizing for one specific relation (a Set's consecutive positions). With `stepMode` "loss" every losing order
 * raises the next order of that relation by `ratio` (X) of the base allocation until a win ends the series, for at
 * most `steps` (N) rounds, never above `maxMultiplier`; a series that loses all N rounds ends and restarts at base.
 * "wins" climbs the same ladder on consecutive wins instead, and a policy without `stepMode` keeps that older behavior.
 *
 * Volume is only raised while the relation's own evidence qualifies, so a relation that has stopped working is never
 * averaged into. Returns are net per-position percentages, newest first.
 *
 * Manual mode judges the Set's own 60+ returns. Auto mode needs only a handful: the newest `lastN` returns (own,
 * then older non-overlapping returns of the same trade stream in ancestor Sets) must have PF above the larger of
 * its own floor, the config floor and the Auto PF floor, and a positive mean that clears `confidence` standard
 * errors, so a few lucky trades cannot raise volume.
 */
export function relateAllocation(samples: readonly number[], config: StrategyConfig, policy: RelateSettings, timedCount = 0, inherited?: readonly number[]): number {
  if (!policy.enabled || !eligible(config, policy)) return 1
  if(policy.evidenceMode==="level")return levelAllocation(samples,config,policy,timedCount)
  if (policy.auto?.enabled) return autoAllocation(samples, inherited, config, policy, policy.auto, timedCount)
  const autoPf = autoPfMinimum(config.autoPfPolicy,autoPfEvidence(config.autoPfPolicy,samples,policy.lastN,timedCount))
  const verdict = stepVerdict(samples, 1, {
    enabled: true, lastN: policy.lastN, minSamples: policy.minTrades, minPF: Math.max(policy.minPF, config.autoPfFloor ?? 0, autoPf),
  })
  if (verdict.state !== "qualified") return 1
  return ladder(samples, samples.length, policy)
}

/**
 * "loss": a series. Every losing order raises the next one by X until a win ends the series; after N losing rounds
 * without a win the series is over and the next order restarts at base, so the exposure of one series is bounded.
 * "wins": consecutive winning orders climb the same ladder, at most N steps.
 */
function ladder(tape: readonly number[], limit: number, policy: RelateSettings): number {
  if (policy.stepMode === "loss") {
    let losses = 0
    while (losses < limit && tape[losses] < 0) losses++
    // A ratio of at least 1 multiplies (2.5, then 6.25). A ratio below 1 keeps the additive ladder.
    if (policy.ratio >= 1) {
      if (losses === 0 || losses > policy.steps) return 1
      return Math.min(policy.maxMultiplier, policy.ratio ** losses)
    }
    return Math.min(policy.maxMultiplier, 1 + (losses % (policy.steps + 1)) * policy.ratio)
  }
  let wins = 0
  while (wins < policy.steps && wins < limit && tape[wins] > 0) wins++
  return Math.min(policy.maxMultiplier, 1 + wins * policy.ratio)
}

function autoAllocation(own: readonly number[], inherited: readonly number[] | undefined, config: StrategyConfig, policy: RelateSettings, auto: RelateAutoSettings, timedCount: number): number {
  const older = auto.inherit && inherited?.length ? inherited : undefined
  const tape = older ? [...own, ...older] : own
  const window = Math.min(tape.length, auto.lastN)
  if (window < auto.minSamples) return 1
  let profit = 0, loss = 0, sum = 0
  for (let i = 0; i < window; i++) {
    const value = tape[i]
    if (!Number.isFinite(value)) return 1
    profit += Math.max(0, value); loss += Math.max(0, -value); sum += value
  }
  if (!(profit > 0) || !(sum > 0) || !Number.isFinite(profit + loss)) return 1
  // Dated evidence only: older untimed returns never calibrate a floor.
  const timed = timedCount < own.length ? timedCount : timedCount + (older?.length ?? 0)
  const floor = Math.max(auto.minPF, config.autoPfFloor ?? 0, autoPfMinimum(config.autoPfPolicy, autoPfEvidence(config.autoPfPolicy, tape, window, timed)))
  if (loss > 0 && profit / loss < floor) return 1
  if (auto.confidence > 0 && window > 1) {
    const mean = sum / window
    let squares = 0
    for (let i = 0; i < window; i++) squares += (tape[i] - mean) ** 2
    const standardError = Math.sqrt(squares / (window - 1) / window)
    if (standardError > 0 && mean / standardError < auto.confidence) return 1
  }
  return ladder(own, Math.min(own.length, auto.lastN), policy)
}

/** Match the exact next ladder state, using only earlier dated results of this
 * Set. A truncated oldest streak is unknown until its first reset; no
 * borrowing from another parent, side, stage or TP. O(window), bounded by 250. */
export function relateLevelEvidence(samples:readonly number[],policy:RelateSettings,timedCount:number){
  const count=Math.min(samples.length,policy.lastN,timedCount)
  const groups:number[][]=Array.from({length:policy.steps+1},()=>[])
  let level:number|undefined
  const losses=policy.stepMode==="loss"
  for(let i=count-1;i>=0;i--){
    const value=samples[i]
    if(!Number.isFinite(value))return {level:0,returns:[]}
    if(level!==undefined)groups[level].push(value)
    const matching=losses?value<0:value>0
    if(!matching)level=0
    else if(level!==undefined)level=losses?(level+1)%(policy.steps+1):Math.min(policy.steps,level+1)
  }
  return {level:level??0,returns:groups[level??0].reverse()}
}
function levelAllocation(samples:readonly number[],config:StrategyConfig,policy:RelateSettings,timedCount:number):number{
  const {level,returns}=relateLevelEvidence(samples,policy,timedCount)
  if(!level)return 1
  const auto=policy.auto?.enabled?policy.auto:undefined
  const lastN=auto?.lastN??policy.lastN
  const count=Math.min(returns.length,lastN)
  const minPF=Math.max(policy.minPF,auto?.minPF??0,config.autoPfFloor??0,
    autoPfMinimum(config.autoPfPolicy,autoPfEvidence(config.autoPfPolicy,samples,Math.min(samples.length,policy.lastN),timedCount)))
  const verdict=stepVerdict(returns,level,{enabled:true,lastN,minSamples:auto?.minSamples??policy.minTrades,minPF})
  if(verdict.state!=="qualified")return 1
  if(auto?.confidence&&count>1){
    let sum=0,squares=0
    for(let i=0;i<count;i++){const value=returns[i];sum+=value;squares+=value*value}
    const mean=sum/count,variance=Math.max(0,(squares-sum*sum/count)/(count-1))
    if(!(mean>0)||mean<auto.confidence*Math.sqrt(variance/count))return 1
  }
  return Math.min(policy.maxMultiplier,1+level*policy.ratio)
}
