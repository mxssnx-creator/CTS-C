"use client"
import { MIN_HOLD_STEPS, type HoldByTp } from "../../core/min-hold"
import { useState } from "react"
import { MultiChoice } from "./multi-choice"
import { AUTO_PF_DEFAULTS, AUTO_PF_STEP_FIELDS, type AutoPfByTp } from "@/core/auto-pf"
import { AUTO_PF_FIELDS } from "@/core/settings-schema"
import { resolveTradingCostPct } from "@/core/metrics"
import { MAX_SL_TP_RATIO, STEP_DOMAIN, STEP_RANGES, STEP_UNIT_DEFAULT_PCT, TRAIL_BASE_DOMAIN, TRAIL_RATIO_DOMAIN, TRAIL_START_DOMAIN, slWithinCap } from "@/core/step-geometry"

type Change = (key: string, value: unknown) => void

/**
 * Static step geometry editor. One step is 0.1 % of the market price, the modeled
 * round-trip cost is added on top of every distance, and each range owns its own take-profit and stop-loss steps.
 */
export function StepGeometryControls({ draft, change }: { draft: Record<string, unknown>; change: Change }) {
  const cost = resolveTradingCostPct({ makerFeePct: Number(draft.makerFeePct), takerFeePct: Number(draft.takerFeePct), slippagePctOfFees: Number(draft.slippagePctOfFees) })
  const pctOf = (steps: number | string) => Number(steps) * STEP_UNIT_DEFAULT_PCT + cost
  const distance = (steps: number | string) => `${pctOf(steps).toFixed(2)}%`
  const cap = Number(draft.strategyMaxSlTpRatio)
  const capValid = Number.isFinite(cap) && cap >= MAX_SL_TP_RATIO.min && cap <= MAX_SL_TP_RATIO.max
  const capUsed = capValid ? cap : MAX_SL_TP_RATIO.default
  const pairs = (range: string) => {
    const tps = tp[range] ?? [], sls = sl[range] ?? []
    const counts = tps.map(t => sls.filter(s => slWithinCap(pctOf(t), pctOf(s), capUsed)).length)
    return { total: tps.length * sls.length, passing: counts.reduce((a,b) => a+b, 0), blocked: tps.filter((_,i) => !counts[i]) }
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
          Each step adds 0.1% of entry price. TP, SL, trailing start and trailing gap each include
          the modeled round-trip cost once ({cost.toFixed(3)}%). Step 1 for both TP and SL is {distance(1)}.
          Trading costs also apply when computing realized P&amp;L.
        </p>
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
      {ranges.map(range => {
        const coverage = pairs(range)
        return (
        <div key={range} className="space-y-5 rounded-lg border border-[var(--terminal-border)] p-4">
          <MultiChoice title={`${range} · take-profit steps`} description={`${range} takes profit ${STEP_DOMAIN[range].tp[0]}–${STEP_DOMAIN[range].tp.at(-1)} steps from the entry.`}
            values={STEP_DOMAIN[range].tp} selected={tp[range] ?? []} onChange={value => change("strategyRangeTpSteps", { ...tp, [range]: value })} format={value => `${value} · ${distance(value)}`} />
          <MultiChoice title={`${range} · stop-loss steps`} description={`${range} stops ${STEP_DOMAIN[range].sl[0]}–${STEP_DOMAIN[range].sl.at(-1)} steps from the entry. Each TP and SL pair is its own configuration.`}
            values={STEP_DOMAIN[range].sl} selected={sl[range] ?? []} onChange={value => change("strategyRangeSlSteps", { ...sl, [range]: value })} format={value => `${value} · ${distance(value)}`} />
          <p className="terminal-muted text-xs" aria-label={`${range} pairs within the SL ÷ TP limit`}>{coverage.passing} of {coverage.total} TP and SL pairs fit the SL ÷ TP limit of {capUsed.toFixed(1)}.</p>
          {coverage.blocked.length > 0 && <p role="status" className="text-xs text-amber-500">
            {range} TP {coverage.blocked.join(", ")} cannot run with the selected stops and SL ÷ TP limit. Choose a smaller stop where available.
          </p>}
        </div>
      )})}
      <div className="space-y-5 rounded-lg border border-[var(--terminal-border)] p-4">
        <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={draft.strategyTrailFit === true} onChange={event => change("strategyTrailFit", event.target.checked)} />
          <span><span className="block font-semibold">Fit trailing to each take-profit and stop</span>
            <span className="terminal-muted">The trailing stop starts at half of the Set&apos;s own take-profit and keeps its own stop distance. Turn this off to choose fixed steps for every range.</span></span></label>
        {draft.strategyTrailFit !== true && <><MultiChoice title="Trailing · base distance" description="The distance the trailing stop keeps from the peak. Every range uses the same trailing steps."
          values={TRAIL_BASE_DOMAIN} selected={list("strategyTrailBaseSteps")} onChange={value => change("strategyTrailBaseSteps", value)} format={value => `${value} · ${distance(value)}`} />
        <MultiChoice title="Trailing · start" description="The favourable move that arms the trailing stop. A start at or above a take-profit never produces a variant for that take-profit."
          values={TRAIL_START_DOMAIN} selected={list("strategyTrailStartSteps")} onChange={value => change("strategyTrailStartSteps", value)} format={value => `${value} · ${distance(value)}`} /></>}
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
      <p className="terminal-muted text-xs leading-relaxed">Leave a range empty to use the progressive stage minimum. A filled range raises its own floor when it exceeds that minimum; Auto PF history can raise the floor further.</p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {ranges.map(range => (
          <label key={range} className="space-y-2 text-xs">
            <span className="block terminal-muted">{range} minimum PF</span>
            <input aria-label={`${range} minimum PF`} className="terminal-input w-full" type="number" min={1} max={999} step={0.01} placeholder="Stage minimum"
              value={map[range] === undefined ? "" : String(map[range])} onChange={event => set(range, event.target.value)} />
          </label>
        ))}
      </div>
    </fieldset>
  )
}

const AUTO_PF_LABELS: Record<keyof typeof AUTO_PF_STEP_FIELDS, string> = {
  fallback: "Floor", adjustment: "Adjustment", minSamples: "Minimum closes", history: "Closes used", recalcEvery: "Recalculate every", max: "Maximum",
}
/**
 * Auto PF of one range or one TP step. An empty value uses the range's own value and then the global one. Every Set keeps
 * calculating from its own closes: a row changes the calculation of its own range and step only.
 */
export function AutoPfByTpControls({ draft, change }: { draft: Record<string, unknown>; change: Change }) {
  const [range, setRange] = useState<string>(STEP_RANGES[0])
  const [step, setStep] = useState("")
  const rows = (draft.autoPfByTp ?? {}) as AutoPfByTp
  const key = step.trim() === "" ? range : `${range}:${Number(step)}`
  const set = (row: string, field: string, raw: string) => {
    const next: Record<string, number> = { ...rows[row] }
    if (raw.trim() === "") delete next[field]; else next[field] = Number(raw)
    const all: AutoPfByTp = { ...rows }
    if (Object.keys(next).length) all[row] = next; else delete all[row]
    change("autoPfByTp", all)
  }
  return (
    <fieldset className="space-y-3 text-xs" aria-label="Auto PF by TP step">
      <legend className="font-semibold">Auto PF by range and TP step</legend>
      <p className="terminal-muted">Each range and TP step can use its own Auto PF. Leave a value empty to use the range value, then the global one.</p>
      <div className="flex flex-wrap items-center gap-3">
        <label>Range <select className="terminal-input" aria-label="Auto PF range" value={range} onChange={event => setRange(event.target.value)}>
          {STEP_RANGES.map(value => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <label>TP step <input className="terminal-input w-20" aria-label="Auto PF TP step" type="number" min={1} step={1} placeholder="All" value={step} onChange={event => setStep(event.target.value)} /></label>
        <button type="button" className="underline disabled:opacity-50" disabled={key in rows || step.trim() !== "" && (!Number.isInteger(Number(step)) || Number(step) < 1)}
          onClick={() => change("autoPfByTp", { ...rows, [key]: { adjustment: Number(draft.autoPfAdjustment ?? AUTO_PF_DEFAULTS.autoPfAdjustment) } })}>Add</button>
      </div>
      {Object.entries(rows).map(([row, values]) => <div key={row} className="flex flex-wrap items-end gap-3">
        <span className="font-semibold">{row.replace(":", " TP ")}</span>
        {(Object.keys(AUTO_PF_LABELS) as (keyof typeof AUTO_PF_LABELS)[]).map(field => {
          const bounds = AUTO_PF_FIELDS.find(item => item.key === AUTO_PF_STEP_FIELDS[field])!
          return <label key={field}><span className="block terminal-muted">{AUTO_PF_LABELS[field]}</span>
            <input className="terminal-input w-24" aria-label={`${row} Auto PF ${AUTO_PF_LABELS[field].toLowerCase()}`} type="number" min={bounds.min} max={bounds.max} step={bounds.step}
              placeholder="Global" value={values[field] ?? ""} onChange={event => set(row, field, event.target.value)} /></label>
        })}
        <button type="button" className="underline" onClick={() => { const next = { ...rows }; delete next[row]; change("autoPfByTp", next) }}>Remove</button>
      </div>)}
    </fieldset>
  )
}

/** Maximum and minimum hold for one range or TP step. */
export function HoldByTpControls({ draft, change }: { draft: Record<string, unknown>; change: Change }) {
  const [range, setRange] = useState<string>(STEP_RANGES[0])
  const [step, setStep] = useState("")
  const rows = (draft.holdByTp ?? {}) as HoldByTp
  const key = step.trim() === "" ? range : `${range}:${Number(step)}`
  const set = (row: string, value: HoldByTp[string]) => {
    const next = { ...rows }
    if (Object.keys(value).length) next[row] = value; else delete next[row]
    change("holdByTp", next)
  }
  return (
    <fieldset className="mt-5 space-y-3 text-xs" aria-label="Hold times by TP step">
      <legend className="font-semibold">Hold times by range and TP step</legend>
      <p className="terminal-muted">The minimum hold delays only the take-profit. Stop loss and trailing stop act from the first bar. With Automatic, every Set picks 0, 5, 10, 20 or 30 minutes from its own closed trades, up to half the maximum. An automatic maximum lets every Set pick one, two or four times the native hold of its range. On an account the engine closes such a take-profit itself. Only the stop rests on the exchange.</p>
      <div className="flex flex-wrap items-center gap-3">
        <label>Range <select className="terminal-input" aria-label="Hold range" value={range} onChange={event => setRange(event.target.value)}>
          {STEP_RANGES.map(value => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <label>TP step <input className="terminal-input w-20" aria-label="Hold TP step" type="number" min={1} step={1} placeholder="All" value={step} onChange={event => setStep(event.target.value)} /></label>
        <button type="button" className="underline disabled:opacity-50" disabled={key in rows || step.trim() !== "" && (!Number.isInteger(Number(step)) || Number(step) < 1)}
          onClick={() => set(key, { min: "auto" })}>Add hold times</button>
      </div>
      {Object.entries(rows).map(([row, values]) => <div key={row} className="flex flex-wrap items-end gap-3">
        <span className="font-semibold">{row.replace(":", " TP ")}</span>
        <label><span className="block terminal-muted">Maximum (minutes)</span>
          <input className="terminal-input w-24" aria-label={`${row} maximum hold`} type="number" min={1} max={10080} step={1} disabled={values.max === "auto"}
            placeholder={values.max === "auto" ? "Auto" : "Range"} value={typeof values.max === "number" ? values.max : ""}
            onChange={event => { const { max: _max, ...rest } = values; set(row, event.target.value === "" ? rest : { ...rest, max: Number(event.target.value) }) }} /></label>
        <label className="flex items-center gap-1 pb-1"><input type="checkbox" aria-label={`${row} automatic maximum hold`} checked={values.max === "auto"}
          onChange={event => { const { max: _max, ...rest } = values; set(row, event.target.checked ? { ...rest, max: "auto" } : rest) }} />Automatic per Set</label>
        <label><span className="block terminal-muted">Minimum</span>
          <select className="terminal-input" aria-label={`${row} minimum hold`} value={values.min === undefined ? "" : String(values.min)}
            onChange={event => { const { min: _min, ...rest } = values, raw = event.target.value; set(row, raw === "" ? rest : { ...rest, min: raw === "auto" ? "auto" : Number(raw) }) }}>
            <option value="">{row.includes(":") ? "Same as range" : "None"}</option><option value="auto">Automatic per Set</option>
            {[...new Set([...MIN_HOLD_STEPS, ...(typeof values.min === "number" ? [values.min] : [])])].sort((a, b) => a - b).map(minutes => <option key={minutes} value={minutes}>{minutes} minutes</option>)}
          </select></label>
        <button type="button" className="underline" onClick={() => set(row, {})}>Remove</button>
      </div>)}
    </fieldset>
  )
}
