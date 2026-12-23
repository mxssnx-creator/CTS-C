import { stepVerdict, validateStepAuto } from "./step-evidence"
import { autoPfEvidence, autoPfMinimum } from "./auto-pf"
import type { RelateAutoSettings, RelateSettings, StrategyConfig } from "./types"

export const DEFAULT_RELATE: RelateSettings = {
  enabled: false, steps: 5, ratio: 2.5, stepMode: "loss", lastN: 250, minTrades: 60,
  minPF: 1.1, maxMultiplier: 97.65625, maxSlRatio: .5,
}
/**
 * Judge the newest 30 returns once 12 exist, and only with a positive mean 2.33 standard errors above zero (99%,
 * one-sided). Relate adds exposure, so a false activation costs real money. On 188 held-out symbol-days (12 symbols
 * over 9 days and 80 other symbols), where the Sets themselves lost, a loss series of N = 4 and X = 0.4 cost, against
 * no Relate on the 48 validation days: 0.25 with this gate (0.3% of orders raised), 1.8 with 8 returns and 1.64 standard
 * errors (2.7%), 12.6 with 6 returns and 1.0 (12.9%) and 16.5 with no gate (32.2%), on a base loss of 119.
 */
export const DEFAULT_RELATE_AUTO: RelateAutoSettings = { enabled: false, lastN: 30, minSamples: 12, minPF: 1.1, confidence: 2.33, inherit: true }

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
 * Ladder sizing for one Set. Loss mode with a ratio of at least 1 starts at minimum volume and multiplies
 * by that ratio after every losing close, then returns to the minimum after a win or after more losses
 * than `steps`. A ratio below 1 keeps the older additive series. Win mode still adds `ratio` per win.
 * Volume is raised only while the Set's own evidence clears its PF floor.
 * Volume is only raised while the relation's own evidence qualifies, so a relation that has stopped working is never
 * averaged into. Returns are net per-position percentages, newest first.
 *
 * Manual mode judges the Set's own 60+ returns. Auto mode needs only a handful: the newest `lastN` returns (own,
 * then older non-overlapping returns of the same trade stream in ancestor Sets) must have PF above the larger of
 * its own floor, the config floor and the Auto PF floor, and a positive mean that clears `confidence` standard
 * errors, so a few lucky trades cannot raise volume. Ancestor returns can qualify that gate. They never
 * climb the ladder: every Set starts at minimum volume and steps only on its own closes.
 */
export function relateAllocation(samples: readonly number[], config: StrategyConfig, policy: RelateSettings, timedCount = 0, inherited?: readonly number[]): number {
  if (!policy.enabled || !eligible(config, policy)) return 1
  if (policy.auto?.enabled) return autoAllocation(samples, inherited, config, policy, policy.auto, timedCount)
  const autoPf = autoPfMinimum(config.autoPfPolicy,autoPfEvidence(config.autoPfPolicy,samples,policy.lastN,timedCount))
  const verdict = stepVerdict(samples, 1, {
    enabled: true, lastN: policy.lastN, minSamples: policy.minTrades, minPF: Math.max(policy.minPF, config.autoPfFloor ?? 0, autoPf),
  })
  if (verdict.state !== "qualified") return 1
  return ladder(samples, samples.length, policy)
}

/**
 * "loss": every losing close multiplies the next order. A ratio of at least 1 multiplies the
 * minimum volume by `ratio` once per loss (default 2.5), for at most `steps` losses, and never
 * above `maxMultiplier`. The order after that streak, and the order after any win, is the minimum
 * again. A ratio below 1 keeps the older additive ladder (`1 + losses × ratio`) so a saved
 * fractional step still means the same thing. "wins" climbs the additive ladder on consecutive wins.
 */
function ladder(tape: readonly number[], limit: number, policy: RelateSettings): number {
  if (policy.stepMode === "loss") {
    let losses = 0
    while (losses < limit && tape[losses] < 0) losses++
    if (policy.ratio >= 1) {
      // One series only. A longer losing run goes back to the minimum instead of starting another raised series.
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
