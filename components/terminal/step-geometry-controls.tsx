"use client"
import { MultiChoice } from "./multi-choice"
import { resolveTradingCostPct } from "@/core/metrics"
import { MAX_SL_TP_RATIO, STEP_DOMAIN, STEP_RANGES, STEP_UNIT_MAX_PCT, STEP_UNIT_MIN_PCT, TRAIL_BASE_DOMAIN, TRAIL_RATIO_DOMAIN, TRAIL_START_DOMAIN, slWithinCap } from "@/core/step-geometry"

type Change = (key: string, value: unknown) => void

/**
 * Static step geometry editor. One step is a configurable share of the market price (default 0.1 %), the modeled
 * round-trip cost is added on top of every distance, and each range owns its own take-profit and stop-loss steps.
 */
export function StepGeometryControls({ draft, change }: { draft: Record<string, unknown>; change: Change }) {
  const unit = Number(draft.stepUnitPct)
  const unitValid = Number.isFinite(unit) && unit >= STEP_UNIT_MIN_PCT && unit <= STEP_UNIT_MAX_PCT
  const addsCosts = draft.stepAddsCosts !== false
  const cost = resolveTradingCostPct({ makerFeePct: Number(draft.makerFeePct), takerFeePct: Number(draft.takerFeePct), slippagePctOfFees: Number(draft.slippagePctOfFees) })
  const extra = addsCosts ? cost : 0
  const pctOf = (steps: number | string) => Number(steps) * (unitValid ? unit : 0) + extra
  const distance = (steps: number | string) => `${pctOf(steps).toFixed(2)}%`
  const cap = Number(draft.strategyMaxSlTpRatio)
  const capValid = Number.isFinite(cap) && cap >= MAX_SL_TP_RATIO.min && cap <= MAX_SL_TP_RATIO.max
  const capUsed = capValid ? cap : MAX_SL_TP_RATIO.default
  const pairs = (range: string) => {
    const tps = tp[range] ?? [], sls = sl[range] ?? []
    return { total: tps.length * sls.length, passing: tps.reduce((n, t) => n + sls.filter(s => slWithinCap(pctOf(t), pctOf(s), capUsed)).length, 0) }
  }
  const tp = (draft.strategyRangeTpSteps ?? {}) as Record<string, number[]>
  const sl = (draft.strategyRangeSlSteps ?? {}) as Record<string, number[]>
  const enabled = new Set((draft.strategyEnabledRanges ?? []) as string[])
  const ranges = STEP_RANGES.filter(range => enabled.has(range))
  const list = (key: string) => ((draft[key] ?? []) as (string | number)[])
  return (
    <div className="space-y-7" aria-label="Static step geometry">
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Step size</legend>
        <p className="terminal-muted text-xs leading-relaxed">
          Step 1 = {unitValid ? unit.toFixed(2) : "?"} % of the market price. Every take-profit, stop-loss, trailing start and trailing distance below is a whole number of steps.
          {addsCosts ? ` The modeled round-trip cost (${cost.toFixed(3)} %) is added on top, so a TP of step 2 is ${distance(2)}.` : " Costs are not added, so a step is the whole distance."}
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <input type="range" aria-label="Step 1 = % of market price (slider)" className="h-2 min-w-[220px] flex-1 accent-cyan-400"
            min={STEP_UNIT_MIN_PCT} max={STEP_UNIT_MAX_PCT} step={0.01} value={unitValid ? unit : 0.1} onChange={event => change("stepUnitPct", Number(event.target.value))} />
          <label className="flex items-center gap-2 text-xs">
            <span className="terminal-muted">Step 1 = % of market price</span>
            <input aria-label="Step 1 = % of market price" className="terminal-input w-24" type="number" min={STEP_UNIT_MIN_PCT} max={STEP_UNIT_MAX_PCT} step={0.01}
              value={String(draft.stepUnitPct ?? "")} onChange={event => change("stepUnitPct", event.target.value)} />
          </label>
        </div>
        <label className="flex items-center gap-3 text-xs">
          <input type="checkbox" checked={addsCosts} onChange={event => change("stepAddsCosts", event.target.checked)} />
          Add the round-trip cost (fees and slippage) to every TP, SL and trailing distance
        </label>
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Stop-loss limit</legend>
        <p className="terminal-muted text-xs leading-relaxed">
          A stop is never wider than {capUsed.toFixed(1)} × its take-profit, both measured with costs: a take-profit of 1 % carries a stop of at most {capUsed.toFixed(1)} %. Wider pairs are not generated in any range.
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <input type="range" aria-label="Max SL ÷ TP ratio (slider)" className="h-2 min-w-[220px] flex-1 accent-cyan-400"
            min={MAX_SL_TP_RATIO.min} max={MAX_SL_TP_RATIO.max} step={MAX_SL_TP_RATIO.step} value={capUsed} onChange={event => change("strategyMaxSlTpRatio", Number(event.target.value))} />
          <label className="flex items-center gap-2 text-xs">
            <span className="terminal-muted">Max SL ÷ TP ratio</span>
            <input aria-label="Max SL ÷ TP ratio" className="terminal-input w-24" type="number" min={MAX_SL_TP_RATIO.min} max={MAX_SL_TP_RATIO.max} step={MAX_SL_TP_RATIO.step}
              value={String(draft.strategyMaxSlTpRatio ?? "")} onChange={event => change("strategyMaxSlTpRatio", event.target.value)} />
          </label>
        </div>
      </fieldset>
      {ranges.length === 0 && <p className="terminal-muted text-xs">Enable a range above to choose its take-profit and stop-loss steps.</p>}
      {ranges.map(range => (
        <div key={range} className="space-y-5 rounded-lg border border-[var(--terminal-border)] p-4">
          <MultiChoice title={`${range} · take-profit steps`} description={`${range} takes profit ${STEP_DOMAIN[range].tp[0]}–${STEP_DOMAIN[range].tp.at(-1)} steps from the entry.`}
            values={STEP_DOMAIN[range].tp} selected={tp[range] ?? []} onChange={value => change("strategyRangeTpSteps", { ...tp, [range]: value })} format={value => `${value} · ${distance(value)}`} />
          <MultiChoice title={`${range} · stop-loss steps`} description={`${range} stops ${STEP_DOMAIN[range].sl[0]}–${STEP_DOMAIN[range].sl.at(-1)} steps from the entry. Each TP and SL pair is its own configuration.`}
            values={STEP_DOMAIN[range].sl} selected={sl[range] ?? []} onChange={value => change("strategyRangeSlSteps", { ...sl, [range]: value })} format={value => `${value} · ${distance(value)}`} />
          <p className="terminal-muted text-xs" aria-label={`${range} pairs within the SL ÷ TP limit`}>{pairs(range).passing} of {pairs(range).total} TP and SL pairs fit the SL ÷ TP limit of {capUsed.toFixed(1)}.</p>
        </div>
      ))}
      <div className="space-y-5 rounded-lg border border-[var(--terminal-border)] p-4">
        <MultiChoice title="Trailing · base distance" description="The distance the trailing stop keeps from the peak. Every range uses the same trailing steps."
          values={TRAIL_BASE_DOMAIN} selected={list("strategyTrailBaseSteps")} onChange={value => change("strategyTrailBaseSteps", value)} format={value => `${value} · ${distance(value)}`} />
        <MultiChoice title="Trailing · start" description="The favourable move that arms the trailing stop. A start at or above a take-profit never produces a variant for that take-profit."
          values={TRAIL_START_DOMAIN} selected={list("strategyTrailStartSteps")} onChange={value => change("strategyTrailStartSteps", value)} format={value => `${value} · ${distance(value)}`} />
        <MultiChoice title="Dynamic trailing · ratio" description="The stop moves only after price advanced this share of the distance between peak and stop beyond its last update; the same share of the move from the open sets the minimum range. 0.5 is the default."
          values={TRAIL_RATIO_DOMAIN} selected={list("strategyTrailRatios")} onChange={value => change("strategyTrailRatios", value)} format={value => `${Math.round(Number(value) * 100)}%`} />
      </div>
    </div>
  )
}

/**
 * Optional minimum PF for each range. A range left empty uses the stage minimum; a filled range gates its own lanes with that
 * floor, so Micro can trade a lot at a low floor while Short stays strict.
 */
export function RangeMinPFControls({ draft, change }: { draft: Record<string, unknown>; change: Change }) {
  const map = (draft.rangeMinPF ?? {}) as Record<string, number>
  const enabled = new Set((draft.strategyEnabledRanges ?? []) as string[])
  const ranges = STEP_RANGES.filter(range => enabled.has(range))
  const set = (range: string, raw: string) => {
    const next = { ...map }
    if (raw.trim() === "") delete next[range]; else next[range] = raw as unknown as number
    change("rangeMinPF", next)
  }
  if (ranges.length === 0) return null
  return (
    <fieldset className="space-y-3" aria-label="Minimum PF by range">
      <legend className="text-sm font-semibold">Minimum PF by range</legend>
      <p className="terminal-muted text-xs leading-relaxed">Leave a range empty to use the stage minimum. A filled range gates its own lanes at that PF, from 1.01, and its Auto PF fallback drops to it when it is lower (weak recent history of a lane still raises that lane's floor). Micro trades many small closes, so a lower floor keeps it active; Short and Minimal can stay stricter.</p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {ranges.map(range => (
          <label key={range} className="space-y-2 text-xs">
            <span className="block terminal-muted">{range} minimum PF</span>
            <input aria-label={`${range} minimum PF`} className="terminal-input w-full" type="number" min={1.01} max={999} step={0.01} placeholder="Stage minimum"
              value={map[range] === undefined ? "" : String(map[range])} onChange={event => set(range, event.target.value)} />
          </label>
        ))}
      </div>
    </fieldset>
  )
}
