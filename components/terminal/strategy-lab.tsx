"use client"
import { TREND_BREAKOUT_SOURCES } from "../../shared/cts-trend-breakout/signals.mjs"
import { REVERSAL_SOURCES } from "@/shared/cts-reversal/reversal"
import {BlockPolicyFields} from "../../shared/cts-lastn/fields";
import type {BlockPolicy} from "../../shared/cts-lastn/blocks";
import {PORTED_CATALOG,DEFAULT_TACTIC_SOURCES,DEFAULT_INVERSE_SOURCES} from "@/shared/cts-indications/catalog"
import { RESEARCH_TACTIC_SOURCES, SIGNAL_TIMEFRAMES } from "@/shared/cts-indications/research-sources"
import { INVERSE_CONTINUATION_SOURCES } from "@/shared/cts-indications/inverse-sources"
import { EXEC_PROFILES } from "@/core/exec-profile"
import type { TpEndWindows } from "@/core/tp-end"
import execDcaTrendPreset from "@/research-data/exec-dca-trend-preset.json"
import cash10 from "@/research-data/CTS-C-Cash-L10-S-2.json"
import cash5 from "@/research-data/CTS-C-Cash-L5-S-1.json"
import allTight from "@/research-data/all-tight-steps.json"
import qualifiedTrend from "@/research-data/qualified-trend.json"
import trendSarReference from "@/research-data/exec-trend-sar-reference.json"
import { PARABOLIC_SAR_VARIANTS, RSI_VARIANTS, RSI_CONTINUATION_SOURCES, SAR_CONTINUATION_SOURCES, THIN_OSCILLATOR_SOURCE_IDS } from "@/shared/cts-indications/oscillator-sources"
import {SIGNALS_CATALOG,DEFAULT_SIGNALS_SOURCES,SIGNAL_SOURCES} from '@/shared/cts-indications/signals-catalog'
import { DEFAULT_LOW_RANGE_SOURCES, LOW_RANGE_CATALOG } from "@/shared/cts-indications/low-range-catalog"
import {VolumeRatioSliders} from "../../shared/cts-volume/sliders.tsx";
import {SYSTEM_VOLUME_DIVISOR} from "../../shared/cts-volume/ratios.ts"

import { useEffect, useMemo, useRef, useState } from "react"
import { Check, Download, Layers3, RotateCcw, Save, SlidersHorizontal, Upload } from "lucide-react"
import { ReplayStudy } from "./replay-study"
import { CORE_INDICATIONS, CORE_SIGNAL_PERIODS } from "@/core/indications"
import {formatProfitFactor} from './profit-factor'
import { MultiChoice } from "./multi-choice"
import { RangeMinPFControls, StepGeometryControls } from "./step-geometry-controls"
import { allTpBrackets, STEP_EXIT_MODES, STEP_PRESETS } from "@/core/step-geometry"
import { DEFAULT_EXIT_MODES, LEGACY_EXIT_MODES, type ProfitFactorState, type Stage, type Coordination, type ExitMode } from '@/core/types'

import { RANGES, STEPS, RATIOS, BALANCED_STEPS, BALANCED_RATIOS, MODES, INDICATIONS, DEFAULTS, NUMERIC_FIELDS, EXEC_PF_FIELD, EXEC_END_FIELDS, PF_POLICY_FIELDS, ALL_NUMERIC_FIELDS, AUTO_PF_FIELDS, COST_FIELDS, COORDINATION_FIELDS, EXECUTION_FIELDS, FACTOR_FIELDS, configurationCount, validateConfiguration, hydrate } from "@/core/settings-schema"
import { SELECTABLE_STOP_DISTANCE_PCTS, SELECTABLE_TRAIL_DISTANCE_PCTS } from "@/core/protection-grid"
import { timingKeys, type TpTiming } from "@/core/tp-timing"
import { EXEC_END_COUNT_OPTIONS } from "@/core/tp-end"
import { BRANCH_COORDINATIONS, type StageCoordinations } from "@/core/stage-branches"
import { THIN_COORDINATIONS, thinWindows, squeezeDraft } from "@/core/thin-settings"
import { signedWindow, checkExecWindows, editableGridRows, type SelectedWindow, comparisonWindows, DEFAULT_EXEC_WINDOWS, LEGACY_MEASURED_WINDOWS, SPEC_EXEC_WINDOWS, EXEC_EVALUATION_STAGES, EXEC_LONG_COUNTS, EXEC_LAST_COUNTS, EXEC_LONG_MODES, EXEC_OUTCOMES, POSITIVE_EXEC_OUTCOME, LAST_N_STAGES, execPathCount, stageShortCounts, type ExecWindows, type LastNGrid } from "@/core/last-n-grid"

const EXIT_LABELS: Record<ExitMode, string> = {
  fixed: "Fixed TP and SL",
  trailing: "Dynamic trailing",
  "trailing-only": "Dynamic trailing-only",
  "trailing-fixed": "Fixed-distance trailing",
  "trailing-only-fixed": "Fixed-distance trailing-only",
  "bracket-trail-fixed": "TP/SL + trailing stop, fixed gap",
  "bracket-trail-dynamic": "TP/SL + trailing stop, dynamic gap",
}
/** Controls of the cost-ratio geometry. Static steps ignore them and reject changed factors. */
const STEP_ONLY_HIDDEN = new Set(["strategyTpFactor", "strategySlFactor", "strategyTrailRatio", "microMinSlDistancePct", "microMinTrailDistancePct", "microTrailRatio"])
const STRATEGY_SOURCES = [...PORTED_CATALOG,...RESEARCH_TACTIC_SOURCES,...INVERSE_CONTINUATION_SOURCES,...REVERSAL_SOURCES,...TREND_BREAKOUT_SOURCES]
const OSCILLATOR_FAMILIES = [["RSI configurations",[...RSI_VARIANTS,...RSI_CONTINUATION_SOURCES]],["Parabolic SAR configurations",[...PARABOLIC_SAR_VARIANTS,...SAR_CONTINUATION_SOURCES]]] as const
const OSCILLATOR_IDS = new Set<string>(OSCILLATOR_FAMILIES.flatMap(([,sources])=>sources.map(source=>source.id)))

interface CoordinationOutcome {closed:number;profitFactor:number;pfState:ProfitFactorState;cashPF?:{samples:number;profitFactor:number|null;pfState:ProfitFactorState}}
export interface CoordinationRow {stage:Stage;coordination:Coordination;lanes:number;closed:number;profitFactor:number;pfState:ProfitFactorState;netPnl:number;samplesPercent:number|null;normalPF:number;normalPfState:ProfitFactorState;normalCloses:number;pfRatio:number|null;notionalFactor:number;validated?:{sets:number;samples:number;profitFactor:number;pfState:ProfitFactorState;minPF:number|null;maxPF:number|null};later?:CoordinationOutcome;executed?:CoordinationOutcome}
function CoordinationTuningEditor({value,onChange}:{value:unknown;onChange:(value:unknown)=>void}){
  const serialized=JSON.stringify(value??[],null,2)
  const [text,setText]=useState(serialized)
  const [error,setError]=useState<string|null>(null)
  useEffect(()=>{setText(serialized);setError(null)},[serialized])
  return <details className="rounded border border-[var(--terminal-border)] p-3 text-xs space-y-3">
    <summary className="cursor-pointer font-semibold">Per-range / TP coordination policies ({Array.isArray(value)?value.length:0})</summary>
    <p className="terminal-muted">Each row can override Axis, Block, DCA, Relate and stage choices for one exact range and TP step. Unlisted steps keep global settings. Global enable switches and dedicated legacy DCA profiles remain unchanged.</p>
    <label className="block space-y-2"><span>Coordination tuning JSON</span><textarea className="terminal-input block w-full min-h-40 font-mono" aria-label="Coordination tuning JSON" value={text} onChange={e=>{setText(e.target.value);setError(null)}} spellCheck={false}/></label>
    {error&&<p role="alert" className="text-red-500">{error}</p>}
    <div className="flex flex-wrap gap-2"><button type="button" className="terminal-button" onClick={()=>{try{onChange(validateConfiguration({strategyCoordinationTuning:JSON.parse(text)},{partial:true}).strategyCoordinationTuning);setError(null)}catch(e){setError(e instanceof Error?e.message:"Invalid tuning JSON")}}}>Apply to draft</button>
    <button type="button" className="terminal-button" onClick={()=>{setText("[]");setError(null);onChange([])}}>Clear policies</button></div>
  </details>
}
function CoordinationComparison({rows}:{rows:CoordinationRow[]}){
  const [stage,setStage]=useState<Stage>('base')
  return <section className="terminal-panel p-5"><div className="flex flex-wrap items-center justify-between gap-3"><h3 className="text-sm font-semibold">Coordination versus Normal</h3><select className="terminal-input" aria-label="Coordination comparison stage" value={stage} onChange={e=>setStage(e.target.value as Stage)}>{['base','main','real','exec','live'].map(s=><option key={s} value={s}>{s.toUpperCase()}</option>)}</select></div><p className="terminal-muted my-4 text-xs leading-relaxed">Current configuration cohorts, net of modeled costs. Validated PF covers qualifying windows only. Later PF includes all subsequently closed forwarded entries (Live: continuation); cash PF includes actual modeled sizes. Executed PF is paper execution, not confirmed exchange settlement.</p><div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-left text-xs"><thead className="terminal-muted"><tr>{['Lane','Closes','Own PF','Gate PF / sets','Min PF range','Later PF / closes','Later cash PF',...(['exec','live'].includes(stage)?['Executed PF / closes','Executed cash PF']:[]),'Normal PF / closes','PF ratio','Enough samples','Budget ratio'].map(c=><th key={c} className="px-3 py-3">{c}</th>)}</tr></thead><tbody>{rows.filter(r=>r.stage===stage).map(r=><tr key={r.coordination} className="border-t border-[var(--terminal-border)]"><th className="px-3 py-3 capitalize">{r.coordination}</th><td className="px-3 py-3">{r.closed}</td><td className="px-3 py-3">{formatProfitFactor(r.profitFactor,r.pfState)}</td><td className="px-3 py-3">{formatProfitFactor(r.validated?.profitFactor,r.validated?.pfState)} / {r.validated?.sets??0}</td><td className="px-3 py-3">{r.validated?.minPF==null?"—":`${r.validated.minPF.toFixed(2)}–${r.validated.maxPF?.toFixed(2)}`}</td><td className="px-3 py-3">{formatProfitFactor(r.later?.profitFactor,r.later?.pfState)} / {r.later?.closed??0}</td><td className="px-3 py-3">{formatProfitFactor(r.later?.cashPF?.profitFactor,r.later?.cashPF?.pfState)}</td>{['exec','live'].includes(stage)&&<><td className="px-3 py-3">{formatProfitFactor(r.executed?.profitFactor,r.executed?.pfState)} / {r.executed?.closed??0}</td><td className="px-3 py-3">{formatProfitFactor(r.executed?.cashPF?.profitFactor,r.executed?.cashPF?.pfState)}</td></>}<td className="px-3 py-3">{formatProfitFactor(r.normalPF,r.normalPfState)} / {r.normalCloses}</td><td className="px-3 py-3">{r.pfRatio===null?'—':r.pfRatio.toFixed(2)+'×'}</td><td className="px-3 py-3">{r.samplesPercent===null?'—':r.samplesPercent.toFixed(1)+'%'}</td><td className="px-3 py-3">{r.notionalFactor}×</td></tr>)}</tbody></table></div>{!rows.length&&<p className="terminal-muted py-4 text-xs">No coordination evidence has been recorded.</p>}</section>
}

function NextWindowEditor({stage,rows,update,preferTp=false}:{stage:keyof ExecWindows;rows:readonly SelectedWindow[];update:(rows:SelectedWindow[])=>void;preferTp?:boolean}){
  const [mode,setMode]=useState<"Next"|"Pause">("Next")
  const [long,setLong]=useState(10)
  const [short,setShort]=useState(0)
  const [last,setLast]=useState(1)
  const [count,setCount]=useState(1)
  const [tp,setTp]=useState(0)
  const label=stage[0].toUpperCase()+stage.slice(1)
  const candidate={...signedWindow(long,short,last,mode==="Pause"?count:0,mode==="Next"?count:0),...(tp?{tpStep:tp}:{})}
  const duplicate=rows.some(row=>row.next===candidate.next && row.pause===candidate.pause && row.long===long && row.short===candidate.short &&
    row.shortPolarity===candidate.shortPolarity && row.last===candidate.last && row.minimalPolarity===candidate.minimalPolarity &&
    ((!preferTp&&row.tpStep===undefined) || row.tpStep===candidate.tpStep))
  const field=(title:string,value:number,set:(value:number)=>void,values:readonly number[])=>
    <label className="grid gap-1">{title}
      <select aria-label={label+" "+mode+" "+title} className="terminal-input" value={value} onChange={e=>set(Number(e.target.value))}>
        {values.map(n=><option key={n} value={n}>{!n&&title==="TP"?"All":n}</option>)}
      </select>
    </label>
  return <fieldset className="mt-4 rounded border border-[var(--terminal-border)] p-3">
    <legend>{mode} · {label}</legend>
    <select aria-label={label+" window type"} className="terminal-input" value={mode} onChange={e=>setMode(e.target.value as "Next"|"Pause")}>
      <option>Next</option><option>Pause</option>
    </select>
    {mode==="Pause"?<p>Skip the next eligible entries on this lane after a signed Last signal. The signal must clear before Pause can restart.</p>:
    <p>A signed Last signal starts one run. Each entry must still pass Long, Short and the current PF checks. After the limit, Last must clear before another run. Other windows continue independently.</p>}
    <div className="mt-2 flex flex-wrap items-end gap-2">
      {field("Long",long,setLong,stage==="base"?EXEC_LONG_COUNTS:[0,...EXEC_LONG_COUNTS,...(stage==="main"?[12]:[])])}
      {field("Short",short,setShort,stageShortCounts(stage).flatMap(n=>n?[n,-n]:[0]))}
      {field("Last",last,setLast,[1,2,3,4,5,-1,-2,-3,-4,-5])}
      {field("Count",count,setCount,[1,2,3,4,5])}
      {field("TP",tp,setTp,Array.from({length:41},(_,i)=>i))}
      <button type="button" className="underline disabled:opacity-50" disabled={duplicate}
        onClick={()=>update([...rows,candidate])}>{duplicate?"Already selected":"Add "+label+" "+mode}</button>
    </div>
  </fieldset>
}

export function StrategyLab({ settings, onSave, busy,connectionName='x02',coordinationStats=[],symbolFees={},feeReadFailures=[],feeCheckedAt=null }: { settings: Record<string, string>; onSave: (settings: Record<string, unknown>) => Promise<void>; busy: boolean;connectionName?:string;coordinationStats?:CoordinationRow[];symbolFees?:Record<string,{makerFeePct:number;takerFeePct:number}>;feeReadFailures?:string[];feeCheckedAt?:number|null }) {
  const [draft, setDraft] = useState<Record<string, unknown>>(() => hydrate(settings))
  const [timingKey,setTimingKey]=useState(timingKeys[0])
  const timing=(draft.timingByTp??{}) as TpTiming
  const [pfStep,setPfStep]=useState(1)
  const pfOverrides=(draft.tpStepPfMultipliers??{}) as Record<string,number>
  const tpDdOverrides=(draft.tpStepMaxWindowDrawdownPct??{}) as Record<string,number>
  const tpStagePfOverrides=(draft.tpStepStagePfFloors??{}) as Record<string,Partial<Record<"base"|"main"|"real",number>>>
  const tpFactor=Number(pfOverrides[pfStep]??draft.tpStepMinPfMultiplier??3)
  const tpLift=pfStep*.1*tpFactor/10
  const tpGrowth=Number(draft.stageMinPfGrowthFactor??1)/10
  const customBase=pfStep<=4 ? .8+tpLift : 1+tpLift
  const customMain=1+tpLift
  const customReal=customMain+(customMain-1)*tpGrowth
  const [endStep,setEndStep]=useState(1)
  const endWindows=(draft.tpEndWindows??{}) as TpEndWindows
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [importing, setImporting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sourceFilter,setSourceFilter]=useState('')
  const [signalsFilter,setSignalsFilter]=useState('')
  const dirtyRef = useRef(false)
  const importInput = useRef<HTMLInputElement>(null)
  const serverFingerprint = JSON.stringify(settings)
  useEffect(() => {
    if (!dirtyRef.current) setDraft(hydrate(JSON.parse(serverFingerprint) as Record<string, string>))
  }, [serverFingerprint])
  const change = (key: string, value: unknown) => {
    dirtyRef.current = true; setDirty(true); setMessage(null); setError(null)
    setDraft(current => ({ ...current, [key]: value }))
  }
  const selected = (key: string) => draft[key] as (string | number)[]
  const coreCount = useMemo(() => configurationCount(draft), [draft])
  const execEnabled = draft.stageGateMode === "exec-branches"
  const execWindows = draft.strategyExecWindows as ExecWindows
  const budget = Number(draft.baseNotional) * Number(draft.volumeFactor) / SYSTEM_VOLUME_DIVISOR
  const updateExecBlock = (stage: keyof ExecWindows, block: "long" | "short" | "last" | "shortOutcomes" | "lastOutcomes", value: (string | number)[]) => {
    const current=execWindows[stage]
    // Exact rows carry Pause, fixed child Long and TP-step identities. Never
    // flatten them into a Cartesian grid as a side effect of another edit.
    if (current.selected) return
    const shortOutcomesByCount=block==="short"&&current.shortOutcomesByCount
      ? Object.fromEntries(Object.entries(current.shortOutcomesByCount).filter(([count])=>value.includes(Number(count)))) : current.shortOutcomesByCount
    const lastOutcomesByCount=block==="last"&&current.lastOutcomesByCount
      ? Object.fromEntries(Object.entries(current.lastOutcomesByCount).filter(([count])=>value.includes(Number(count)))) : current.lastOutcomesByCount
    change("strategyExecWindows", { ...execWindows, [stage]: { ...current, [block]: value, ...(shortOutcomesByCount?{shortOutcomesByCount}:{}), ...(lastOutcomesByCount?{lastOutcomesByCount}:{}) } })
  }
  const updateExecShortOutcomes = (stage: keyof ExecWindows, count: number, value: (string | number)[]) => {
    const current = execWindows[stage]
    if (current.selected) return
    change("strategyExecWindows", { ...execWindows, [stage]: { ...current,
      shortOutcomesByCount: { ...(current.shortOutcomesByCount ?? {}), [count]: value } } })
  }
  const updateExecLastOutcomes = (stage: keyof ExecWindows, count: number, value: (string | number)[]) => {
    const current = execWindows[stage]
    if (current.selected) return
    change("strategyExecWindows", { ...execWindows, [stage]: { ...current,
      lastOutcomesByCount: { ...(current.lastOutcomesByCount ?? {}), [count]: value } } })
  }
  const sourceChoices=useMemo(()=>{const q=sourceFilter.trim().toLowerCase(),selected=new Set(draft.strategyIndicationSources as string[]);return STRATEGY_SOURCES.filter(s=>selected.has(s.id)||!q||`${s.id} ${s.label}`.toLowerCase().includes(q))},[sourceFilter,draft.strategyIndicationSources])
  const updateSourceFamily = (family: readonly {id:string}[], sources: string[]) => {
    const familyIds = new Set(family.map(source=>source.id))
    change("strategyIndicationSources",[...(draft.strategyIndicationSources as string[]).filter(id=>!familyIds.has(id)),...sources])
    if (sources.length && !selected("strategyIndicationTypes").includes("Tactic")) change("strategyIndicationTypes",[...selected("strategyIndicationTypes"),"Tactic"])
  }
  const reset = () => {
    dirtyRef.current = false; setDirty(false); setDraft(hydrate(settings)); setError(null); setMessage(null)
  }
  const stepGeometry = draft.strategyGeometry !== "cost-ratio"
  const changeGeometry = (value: string) => {
    dirtyRef.current = true; setDirty(true); setMessage(null); setError(null)
    setDraft(current => ({ ...current, strategyGeometry: value, strategyExitModes: value === "steps" ? [...STEP_EXIT_MODES] : [...DEFAULT_EXIT_MODES] }))
  }
  const preset = (kind: "micro" | "balanced" | "full") => {
    const name = kind === "micro" ? "Micro + Low-Range" : kind === "balanced" ? "Balanced" : "Full catalog"
    dirtyRef.current = true; setDirty(true); setError(null); setMessage(`${name} preset prepared. Save to apply it to ${connectionName}.`)
    setDraft(current => ({ ...current, strategyEnabledRanges: kind === "micro" ? ["Micro", "Low-Range"] : kind === "balanced" ? RANGES.filter(r=>r!=="Low-Range") : [...RANGES],
      strategyPriceDistancesEnabled: false, strategyLastNGrid: {},
      ...(stepGeometry
        ? { ...STEP_PRESETS[kind], strategyExitModes: [...STEP_EXIT_MODES] }
        : { strategyTpSteps: kind === "micro" ? [2, 3, 4, 5] : kind === "balanced" ? [...BALANCED_STEPS] : [...STEPS],
            strategySlRatios: kind === "balanced" ? [...BALANCED_RATIOS] : kind === "micro" ? RATIOS.filter(r=>r<=1.6) : [...RATIOS], strategyExitModes: kind === "full" ? [...LEGACY_EXIT_MODES] : [...DEFAULT_EXIT_MODES] }),
      strategyIndicationTypes: kind==="full"?INDICATIONS.filter(type=>type!=="Trend-Reversal"||(current.strategyIndicationSources as string[]).some(id=>id.startsWith("trend-reversal-"))):[...CORE_INDICATIONS],
      mainEvalPosCount: 8, realEvalPosCount: 8, prevPosWindow: 20, ...(kind==="micro"?{autoPfEnabled:true,blockBehavior:"rounds",microTradeStream:true,strategySignalTimeframes:[1/6,1],microTrailRatio:.5}:{} ) }))
  }
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setError(null); setMessage(null)
    let output: Record<string, unknown>
    try { output = validateConfiguration(draft, { formNumbers: true }) }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Invalid configuration."); return }
    setSaving(true)
    try { await onSave(output); dirtyRef.current = false; setDirty(false); setMessage(`Strategy configuration saved to ${connectionName}.`) }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save strategy configuration.") }
    finally { setSaving(false) }
  }
  const exportConfiguration = () => {
    setError(null); setMessage(null)
    try {
      const output = validateConfiguration(draft, { formNumbers: true })
      const url = URL.createObjectURL(new Blob([JSON.stringify(output, null, 2)], { type: "application/json" }))
      const anchor = document.createElement("a")
      anchor.href = url; anchor.download = `cts-c-strategy-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(anchor); anchor.click(); anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setMessage("Current strategy draft exported. Only editable configuration values are included.")
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not export configuration.") }
  }
  const importConfiguration = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    setImporting(true); setError(null); setMessage(null)
    try {
      if (file.size > 2_097_152) throw new Error("Configuration file must be 2 MB or smaller.")
      let parsed: unknown
      try { parsed = JSON.parse(await file.text()) }
      catch { throw new Error("Could not read valid JSON from this configuration file.") }
      const imported = validateConfiguration(parsed, { partial: true })
      const next = validateConfiguration({ ...draft, ...imported }, { formNumbers: true })
      dirtyRef.current = true; setDirty(true); setDraft(next)
      setMessage(`Imported ${Object.keys(imported).length} settings into the draft. Review the unsaved configuration, then choose Save configuration to apply it.`)
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not import configuration.") }
    finally { input.value = ""; setImporting(false) }
  }
  const numberField = (field: (typeof ALL_NUMERIC_FIELDS)[number]) => (
    <label key={field.key} className="space-y-2 text-xs">
      <span className="block terminal-muted">{field.label}</span>
      <input aria-label={field.label} className="terminal-input w-full" type="number" min={field.min} max={field.max} step={field.step} required value={String(draft[field.key] ?? "")} onChange={event => change(field.key, event.target.value)} />
      {settings[field.key] === undefined && <span className="block text-[10px] terminal-muted">Default · {String(DEFAULTS[field.key])}</span>}
    </label>
  )
  const enumField = (key: string, label: string, options: { value: string; label: string }[], onChoose?: (value: string) => void) => (
    <label className="space-y-2 text-xs"><span className="block terminal-muted">{label}</span><select aria-label={label} className="terminal-input w-full" value={String(draft[key])} onChange={event => onChoose ? onChoose(event.target.value) : change(key, event.target.value)}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>{settings[key] === undefined && <span className="block text-[10px] terminal-muted">Default · {String(DEFAULTS[key])}</span>}</label>
  )
  const windowOptions = [
    { value: "context", label: "Exact symbol and side" },
    { value: "config", label: "Same configuration and side across symbols" },
    { value: "both", label: "Require both windows" },
  ]
  return (
    <>
    <form onSubmit={save} className="space-y-5">
      <fieldset disabled={busy || saving || importing} className="min-w-0 space-y-5">
      <section className="terminal-panel space-y-3 p-5"><h3 className="text-sm font-semibold">Tactic, Inverse and Trend-Reversal sources</h3><p className="terminal-muted text-xs">Tactic includes conventional indicators, RSI momentum, quarter-hour order flow and DCA recovery. Inverse qualifies its own results. Market and pair sources require observed reference symbols.</p>
        <button type="button" className="terminal-button" onClick={()=>{change('strategyIndicationTypes',[...new Set([...(draft.strategyIndicationTypes as string[]),'Tactic','Inverse'])]);change('strategyIndicationSources',[...DEFAULT_TACTIC_SOURCES,...DEFAULT_INVERSE_SOURCES,...(draft.strategyIndicationSources as string[]).filter(id=>id.startsWith("trend-reversal-"))])}}>Prepare Tactic + Inverse</button>
        <button type="button" className="terminal-button ml-2" onClick={()=>{change('strategyIndicationTypes',[...new Set([...(draft.strategyIndicationTypes as string[]),'Tactic'])]);change('strategyIndicationSources',[...new Set([...(draft.strategyIndicationSources as string[]),...RESEARCH_TACTIC_SOURCES.filter(source=>!OSCILLATOR_IDS.has(source.id)).map(source=>source.id)])])}}>Add indicator variants</button>
        <label className="block text-xs">Search source configurations<input className="terminal-input mt-2 w-full" value={sourceFilter} onChange={e=>setSourceFilter(e.target.value)} placeholder="Decline, recovery, trend, pair…" /></label>
        <label className="block text-xs">Independent source configurations<select multiple size={7} className="terminal-input mt-2 w-full" aria-label="Independent indication source configurations" value={draft.strategyIndicationSources as string[]} onChange={e=>change('strategyIndicationSources',Array.from(e.target.selectedOptions,o=>o.value))}>{sourceChoices.map(s=><option key={s.id} value={s.id}>{s.label} · {s.id}</option>)}</select></label>
        <p className="terminal-muted text-xs">{(draft.strategyIndicationSources as string[]).length} selected · {STRATEGY_SOURCES.length} available. Conventional and RSI momentum variants also support 60m. Inverse and quarter-hour sources use 1/5/15m.</p>
        <CoordinationTuningEditor value={draft.strategyCoordinationTuning} onChange={value=>change("strategyCoordinationTuning",value)}/>
        {Array.isArray(draft.strategyEnsembleSelections)&&draft.strategyEnsembleSelections.length>0&&<div className="rounded border border-[var(--terminal-border)] p-3 text-xs">
          <div className="font-semibold">{draft.strategyEnsembleSelections.length} exact Ensemble / Reverse / BTC profiles</div>
          <p className="terminal-muted my-2">Only the imported source, range, TP, SL and timeframe combinations run for these families. Other indications keep their selected grid.</p>
          <button type="button" className="terminal-button" onClick={()=>change("strategyEnsembleSelections",[])}>Clear exact profile filter</button>
        </div>}
        <details className="space-y-3 border-t border-[var(--terminal-border)] pt-4">
          <summary className="cursor-pointer text-sm font-semibold">RSI and Parabolic SAR</summary>
          <p className="terminal-muted text-xs">RSI Reclaim signals on a return through an extreme threshold. RSI Momentum signals on the move into an extreme. Parabolic SAR signals when a direction begins. Continuation sources can signal after a previous position closed while the direction is still confirmed.</p>
          <div className="grid gap-3 sm:grid-cols-2">{OSCILLATOR_FAMILIES.map(([label,sources])=><label key={label} className="text-xs">{label}
            <select multiple size={6} aria-label={label} className="terminal-input mt-2 w-full"
              value={(draft.strategyIndicationSources as string[]).filter(id=>sources.some(source=>source.id===id))}
              onChange={event=>updateSourceFamily(sources,Array.from(event.target.selectedOptions,option=>option.value))}>
              {sources.map(source=><option key={source.id} value={source.id}>{source.label}</option>)}
            </select>
          </label>)}</div>
          <button type="button" className="terminal-button" onClick={()=>{
            dirtyRef.current=true; setDirty(true); setError(null)
            setDraft(current=>({...current,stageGateMode:"exec-branches",strategyIndicationTypes:["Tactic"],strategyIndicationSources:[...THIN_OSCILLATOR_SOURCE_IDS],
              strategyEnabledRanges:["Micro","Low-Range","Minimal"],strategyTpSteps:[3,6,8],strategySignalTimeframes:[1],
              strategyPriceDistancesEnabled:true,strategyStopDistancePcts:[.10,.15],strategyTrailDistancePcts:[.05,.10],
              strategyExitModes:["fixed","trailing-fixed"],microMinSlDistancePct:.01,microMinTrailDistancePct:.05}))
            setMessage("RSI and Parabolic SAR draft prepared. Save it to use it in the replay.")
          }}>Prepare RSI and SAR thin preset</button>
        </details>
      </section>
      <section className="terminal-panel space-y-4 p-5">
        <h3 className="text-sm font-semibold">Low-Range indications</h3>
        <p className="terminal-muted text-xs">Each source, timeframe and protection variant evaluates its own Low-Range Set.</p>
        <button type="button" className="terminal-button" onClick={() => {
          change("strategyIndicationTypes", ["Low-Range"])
          change("strategyEnabledRanges", ["Low-Range"])
          change("strategyTpSteps", [2, 3, 4, 5, 6])
          change("strategySignalTimeframes", [1, 5, 15])
          change("strategyLowRangeSources", [...DEFAULT_LOW_RANGE_SOURCES])
        }}>Prepare Low-Range indications</button>
        <label className="block text-xs">Low-Range source configurations
          <select multiple size={7} className="terminal-input mt-2 w-full" aria-label="Low-Range source configurations" value={draft.strategyLowRangeSources as string[]}
            onChange={event => change("strategyLowRangeSources", [...event.target.selectedOptions].map(option => option.value))}>
            {LOW_RANGE_CATALOG.map(source => <option value={source.id} key={source.id}>{source.label}</option>)}
          </select>
        </label>
      </section>
      <section className="terminal-panel space-y-4 p-5" aria-label="Relational volume"><h3 className="text-sm font-semibold">Relational volume · Indications</h3><VolumeRatioSliders overall value={draft.relationalVolumeRatios} onChange={v=>change('relationalVolumeRatios',v)} buckets={{indicationTypes:INDICATIONS,indications:[...(draft.strategyIndicationSources as string[]), ...(draft.strategyLowRangeSources as string[])]}}/></section>
      <section className="terminal-panel space-y-4 p-5"><h3 className="text-sm font-semibold">Relational volume · Strategies & Ranges</h3><VolumeRatioSliders value={draft.relationalVolumeRatios} onChange={v=>change('relationalVolumeRatios',v)} buckets={{strategies:['normal','axis','block','dca','relate'],configurations:[],ranges:RANGES}}/></section>
      {Object.keys(symbolFees).length>0&&<section className="terminal-panel space-y-4 p-5"><h3 className="text-sm font-semibold">Relational volume · Symbols</h3><VolumeRatioSliders value={draft.relationalVolumeRatios} onChange={v=>change('relationalVolumeRatios',v)} buckets={{symbols:Object.keys(symbolFees)}}/></section>}
      <section className="terminal-panel space-y-4 p-5" aria-label="Signals settings">
        <h3 className="text-sm font-semibold">Signals · sources &amp; independent voting bands</h3>
        <p className="terminal-muted text-xs">{SIGNAL_SOURCES.length} computed source families, short/medium variants and independent category coordinators. Each source votes once; conflicting variants abstain. These use observed exchange candles, not third-party trade recommendations.</p>
        <button type="button" className="terminal-button" onClick={()=>{dirtyRef.current=true;setDirty(true);setDraft(current=>({...current,strategyIndicationTypes:['Signals'],strategySignalsSources:[...DEFAULT_SIGNALS_SOURCES],strategyEnabledRanges:['Micro','Low-Range','Minimal','Short'],strategyTpSteps:[2,3,5,8,12],strategySlRatios:[.6,1],strategyExitModes:[...DEFAULT_EXIT_MODES],strategySignalTimeframes:[1],signalsMaxWindowDrawdownPct:3}));setMessage('Signals draft prepared. Save to apply it. Research results do not guarantee profitable execution.')}}>Prepare Signals preset</button>
        <label className="block text-xs">Filter Signals sources<input className="terminal-input mt-2 w-full" aria-label="Filter Signals sources" value={signalsFilter} onChange={e=>setSignalsFilter(e.target.value)} placeholder="Trend, breakout, volume, research, minimum 3..."/></label>
        <label className="block text-xs">Signals source configurations<select multiple size={8} className="terminal-input mt-2 w-full" aria-label="Signals source configurations" value={draft.strategySignalsSources as string[]} onChange={e=>change('strategySignalsSources',Array.from(e.target.selectedOptions,o=>o.value))}>{SIGNALS_CATALOG.filter(s=>(draft.strategySignalsSources as string[]).includes(s.id)||`${s.category} ${s.label}`.toLowerCase().includes(signalsFilter.toLowerCase())).map(s=><option key={s.id} value={s.id}>{s.category} · {s.label}</option>)}</select></label>
        <p className="terminal-muted text-xs">{(draft.strategySignalsSources as string[]).length} selected / {SIGNALS_CATALOG.length} available. Gate return-drawdown limit below uses cumulative net-return percentage points in each own Last-N window. It is a qualification filter, not a future account-drawdown guarantee.</p>
        <VolumeRatioSliders value={draft.relationalVolumeRatios} onChange={v=>change('relationalVolumeRatios',v)} buckets={{indications:draft.strategySignalsSources as string[]}}/>
      </section>
      <section className="terminal-panel space-y-4 p-5" aria-label="Strategy processing">
        <h3 className="text-sm font-semibold">Strategy processing · Normal & Trailing</h3>
        <p className="terminal-muted text-xs">Normal off keeps calculation and Axis/Block/DCA progression, including their fixed exits. Plain Normal and plain Trailing lanes cannot enter Live. Trailing off excludes every new trailing configuration. Both the overall and range switch must be on.</p>
        <div className="flex flex-wrap gap-5">{([['strategyNormalEnabled','Normal · overall'],['strategyTrailingEnabled','Trailing · overall']] as const).map(([key,label]) => <label key={key} className="flex items-center gap-2 text-xs"><input type="checkbox" checked={draft[key] !== false} onChange={e=>change(key,e.target.checked)} />{label}</label>)}</div>
        <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr><th>Coordination / Range</th><th>Normal</th><th>Trailing</th></tr></thead><tbody>{RANGES.map(range => <tr key={range}><th className="py-2 font-normal">{range}</th>{(['normal','trailing'] as const).map(key => {
          const byRange = (draft.strategyProcessingByRange ?? {}) as Record<string, {normal?:boolean;trailing?:boolean}>
          return <td key={key}><input type="checkbox" aria-label={`${range} ${key} processing`} checked={byRange[range]?.[key] !== false} onChange={e=>change('strategyProcessingByRange',{...byRange,[range]:{...byRange[range],[key]:e.target.checked}})} /></td>
        })}</tr>)}</tbody></table></div>
      </section>
      <div className="terminal-panel flex flex-wrap items-center justify-between gap-4 p-5">
        <div><p className="terminal-muted text-[10px] uppercase tracking-[.2em]">{connectionName.toUpperCase()} / Configuration studio</p><h2 className="mt-1 text-xl font-semibold">Independent strategy combinations</h2><p className="terminal-muted mt-2 max-w-2xl text-xs leading-relaxed">Ranges, distances, exit modes, and indications generate separate core configurations. Axis, Block, and DCA coordinate their progression.</p></div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="terminal-button" disabled={busy || saving} onClick={()=>{
            dirtyRef.current=true; setDirty(true); setError(null)
            setDraft(current=>({...current,...structuredClone(qualifiedTrend)}))
            setMessage("Paper replay defaults prepared for Trend TP 10, 12, 16 and 20 with Long 5 on Exec End and Live. Other steps retain the global Long windows. Review before saving.")
          }}>Prepare qualified Trend replay</button>
          <button type="button" className="terminal-button" disabled={busy || saving} onClick={()=>{
            dirtyRef.current=true; setDirty(true); setError(null)
            setDraft(current=>({...current,...structuredClone(allTight)}))
            setMessage("Research selection prepared for all 19 tight range and TP pairs. This also sets adaptive timing and Long 5 on Exec End and Live. Review before saving.")
          }}>Prepare all tight TP steps</button>
          {[cash10,cash5].map(preset=>{
            const end = "Long " + preset.tpEndWindows["1"].exec + " / Short " + preset.execEndShort
            return <button key={end} type="button" className="terminal-button" disabled={busy || saving} onClick={()=>{
              dirtyRef.current=true; setDirty(true); setError(null)
              setDraft(current=>({...current,...structuredClone(preset)}))
              setMessage("Prepared a research draft for DCA with cash PF gates, Exec End " + end + " and Live Long 5. All 19 tight pairs use two possible additions of twice the initial amount each. Review sizing and fees before saving.")
            }}>Prepare cash DCA · {end}</button>
          })}
          <button type="button" className="terminal-button" disabled={busy || saving} onClick={()=>{
            dirtyRef.current=true; setDirty(true); setError(null)
            setDraft(current=>({...current,...structuredClone(execDcaTrendPreset)}))
            setMessage("Trend + DCA replay draft prepared with 10 days of warm-up. Review the settings before saving.")
          }}>Prepare Trend + DCA replay preset</button>
          <button type="button" className="terminal-button" disabled={busy || saving} onClick={()=>{
            dirtyRef.current=true; setDirty(true); setError(null)
            setDraft(current=>({...current,...structuredClone(trendSarReference)}))
            setMessage("Trend + SAR reference prepared with 10 days of warm-up. Save to apply the draft.")
          }}>Prepare Trend + SAR reference</button>
          <button type="button" onClick={() => preset("balanced")} className="terminal-button" disabled={busy || saving}>Balanced · 252</button>
          <button type="button" onClick={() => preset("micro")} className="terminal-button" disabled={busy || saving}><Layers3 className="mr-2 inline h-4 w-4" />Micro + Low-Range</button>
          {stepGeometry && <button type="button" className="terminal-button" disabled={busy || saving} onClick={() => {
            dirtyRef.current = true; setDirty(true); setError(null)
            setDraft(current => ({ ...current, ...allTpBrackets() }))
            setMessage("TP 1–40 prepared across all seven ranges with the smallest fixed stop in each range. Existing SL/TP limits still apply. Save to apply.")
          }}>All TP steps · 1–40</button>}
          <button type="button" onClick={() => preset("full")} className="terminal-button" disabled={busy || saving}>Full catalog</button>
          <button type="button" onClick={exportConfiguration} className="terminal-button"><Download className="h-4 w-4" />Export JSON</button>
          <button type="button" onClick={() => importInput.current?.click()} className="terminal-button"><Upload className="h-4 w-4" />{importing ? "Importing…" : "Import JSON"}</button>
          <input ref={importInput} type="file" accept="application/json,.json" onChange={importConfiguration} className="hidden" aria-label="Import strategy configuration JSON" />
          <button type="button" onClick={reset} className="terminal-button" disabled={!dirty || busy || saving} aria-label="Discard unsaved strategy changes"><RotateCcw className="h-4 w-4" /></button>
          <button type="submit" className="terminal-button border-cyan-400/40 bg-cyan-400/10 text-[var(--terminal-blue)]" disabled={busy || saving}><Save className="mr-2 inline h-4 w-4" />{saving ? "Saving…" : "Save configuration"}</button>
        </div>
      </div>
      {(message || error) && <p role={error ? "alert" : "status"} className={`rounded-lg border p-3 text-sm ${error ? "border-rose-500/30 bg-rose-500/10 text-[var(--terminal-red)]" : "border-cyan-400/30 bg-cyan-400/10 text-[var(--terminal-blue)]"}`}>{error || message}</p>}
      <div className="grid gap-5 xl:grid-cols-[1.6fr_1fr]">
        <div className="space-y-5">
          <section className="terminal-panel space-y-7 p-5">
            <MultiChoice title="Strategy ranges" description="Each enabled range uses its own take-profit and stop-loss settings." values={RANGES} selected={selected("strategyEnabledRanges")} onChange={value => change("strategyEnabledRanges", value)} />
            {enumField("strategyGeometry", "Distance geometry", [{ value: "steps", label: "Static steps · 1 step = 0.1% of entry price plus costs (default)" }, { value: "cost-ratio", label: "Cost-ratio · TP = cost × multiplier, SL = TP × ratio (earlier model)" }], changeGeometry)}
            {stepGeometry ? <StepGeometryControls draft={draft} change={change} /> : <>
            <MultiChoice title="Take-profit cost multiples" description="TP distance = estimated round-trip position cost × selected multiplier. Only steps within enabled ranges produce configurations." values={STEPS} selected={selected("strategyTpSteps")} onChange={value => change("strategyTpSteps", value)} />
            <label className="flex items-center gap-3 text-xs"><input type="checkbox" checked={draft.strategyPriceDistancesEnabled === true} onChange={event => change("strategyPriceDistancesEnabled", event.target.checked)} />Use price percentages for stop-loss and trailing</label>
            {draft.strategyPriceDistancesEnabled === true ? <>
              <MultiChoice title="Stop-loss price distance" description="Each selected distance creates its own Set. Micro and Low-Range enforce their configured minimum distance." values={SELECTABLE_STOP_DISTANCE_PCTS} selected={selected("strategyStopDistancePcts")} onChange={value => change("strategyStopDistancePcts", value)} format={value => Number(value).toFixed(2) + "%"} />
              <MultiChoice title="Trailing price gap" description="Each selected gap has independent dynamic and fixed-distance Sets when those exit modes are enabled." values={SELECTABLE_TRAIL_DISTANCE_PCTS} selected={selected("strategyTrailDistancePcts")} onChange={value => change("strategyTrailDistancePcts", value)} format={value => Number(value).toFixed(2) + "%"} />
            </> : <MultiChoice title="Stop-loss / take-profit ratio" description="Each ratio creates an independent configuration. SL distance = TP distance × ratio. Fine ratios from 0.1–0.5 use 0.05 steps; the rest use 0.1 steps. Micro and Low-Range minimum SL defaults to 0.01% of entry." values={RATIOS} selected={selected("strategySlRatios")} onChange={value => change("strategySlRatios", value)} format={value => Number(value).toFixed(2).replace(/0+$/, "").replace(/\.$/, "") + "×"} />}
            </>}
            <MultiChoice title="Exit modes" description={stepGeometry ? "Fixed TP and SL, or TP and SL with a trailing stop that keeps a fixed gap from the peak or moves in dynamic steps. Trailing variants use the trailing steps above." : "Fixed-distance trailing keeps the original entry-price offset. Dynamic trailing recalculates the gap from each new peak."} values={stepGeometry ? STEP_EXIT_MODES : LEGACY_EXIT_MODES} selected={selected("strategyExitModes")} onChange={value => change("strategyExitModes", value)} format={mode => EXIT_LABELS[mode as ExitMode]} />
            <MultiChoice title="Indications" description="Each selected indication evaluates its own configuration history." values={INDICATIONS} selected={selected("strategyIndicationTypes")} onChange={value => change("strategyIndicationTypes", value)} format={value => String(value).replaceAll("_", " ")} />
            <MultiChoice title="Trend & Break lookbacks" description="Each lookback has an independent Set." values={[10,14,20,40,60]} selected={selected('strategySignalPeriods')} onChange={value=>change('strategySignalPeriods',value)} />
            <MultiChoice title="Common indicator lookbacks" description="Separate settings for MA, RSI, MACD and Bollinger families. Original uses 14 for RSI Band and 20 for the others." values={CORE_SIGNAL_PERIODS} selected={selected('strategyCoreSignalPeriods')} onChange={value=>change('strategyCoreSignalPeriods',value)} format={value=>value===0?'Original':String(value)} />
            <MultiChoice title="Signal timeframes" description="10s lanes use recorded WebSocket trades. Longer frames use completed native minutes. Exits also process observed trades." values={SIGNAL_TIMEFRAMES} selected={selected('strategySignalTimeframes')} onChange={value=>change('strategySignalTimeframes',value)} format={value=>Number(value)<1?'10s':value+'m'} />
          </section>
          <section className="terminal-panel p-5">
            <div className="mb-5 flex items-center gap-2"><SlidersHorizontal className="h-4 w-4 text-[var(--terminal-accent)]" /><h3 className="text-sm font-semibold">Stage gates & completed evidence</h3></div>
            <p className="terminal-muted mb-5 text-xs">PF 1.0 is neutral. Each stage uses its own most recent completed samples. Exec accepts a fresh entry after its own blocks qualify. Live mirrors that entry using the same allocation and exit policy.</p>
            <div className="mb-5">{enumField("stageGateMode", "Stage progression", [{ value: "exec-branches", label: "Exec with independent Last N blocks" }, { value: "parent-branches", label: "Parent branches through Real" }, { value: "processed-sets", label: "Independent processed sets" }, { value: "continuous-ancestors", label: "Recheck all ancestor windows" }])}</div>
            <div className="mb-3 grid gap-5 sm:grid-cols-2">
              {enumField("stageWindowScope", "Stage evidence scope", windowOptions)}
              {enumField("microStageWindowScope", "Micro and Low-Range evidence scope", [{ value: "inherit", label: "Use stage evidence scope" }, ...windowOptions])}
            </div>
            <p className="terminal-muted mb-5 text-xs">The default checks prior closes for the exact market lane. Configuration and Both also check all symbols with the same configuration, coordination, stage and direction. Each market must still qualify on its own. Exec End follows the selected scope. A failed gate stops new child entries while existing positions continue to their own exits.</p>
            {!execEnabled&&<><div className="mb-5">{enumField("liveEntryMode", "Live entries", [{ value: "independent", label: "Independent signal entries · legacy baseline" }, { value: "real-mirror", label: "Mirror fresh qualified Real entries" }])}</div>
            <p className="terminal-muted mb-5 text-xs">Real remains the final current PF gate. Mirroring links each new Live position to its fresh Real entry and uses Real evidence for Axis, without another Live evidence gate. Independent processed sets always mirror Real. These progression modes use Real as their final gate.</p></>}
            <div className="mb-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              <label className="space-y-2 text-xs">
                <span className="block terminal-muted">TP-relative minimum PF Factor · 1–10 in 0.2 steps · default 3</span>
                <input aria-label="TP-relative minimum PF Factor; default 3" className="w-full accent-[var(--terminal-accent)]" type="range" min={1} max={10} step={0.2} value={Number(draft.tpStepMinPfMultiplier ?? 3)} onChange={event => change("tpStepMinPfMultiplier", Number(event.target.value))} />
                <span className="block terminal-muted">{Number(draft.tpStepMinPfMultiplier ?? 3) * 10}% of TP move · TP1–4 Base starts at 0.80 + lift; Main starts above 1.00 (TP3 defaults: 0.89 / 1.09).</span>
              </label>
              {PF_POLICY_FIELDS.map(numberField)}
              {(execEnabled ? [...NUMERIC_FIELDS.slice(0,3),EXEC_PF_FIELD,...EXEC_END_FIELDS] : NUMERIC_FIELDS).map(numberField)}
              {execEnabled&&<label className="text-xs"><input type="checkbox" checked={draft.stageEdgeEnabled===true} onChange={e=>change("stageEdgeEnabled",e.target.checked)}/> Edge · also require 12 lifetime closes and the same TP-specific effective minimum PF for each Set</label>}
              {execEnabled&&<label className="text-xs"><input type="checkbox" checked={draft.cashPfGates===true} onChange={e=>change("cashPfGates",e.target.checked)}/> Cash PF gates · weight closes against each set’s first budget</label>}
              {execEnabled&&<MultiChoice title="Exec End Long windows" description="Every selected closed-position count is evaluated independently per Set. Short uses the newest closes, Long the preceding closes. Each Long and the combined PF must pass. Live retains its own Long window." values={EXEC_END_COUNT_OPTIONS} selected={selected("execEndCounts")} onChange={value=>change("execEndCounts",value.map(Number))}/>}
            </div>
            {stepGeometry && <details className="mt-4 text-xs">
              <summary className="cursor-pointer">Individual TP minimum PF settings</summary>
              <p className="my-2">Each Factor replaces the global TP-relative Factor for one TP step. TP1–4 Base uses 0.80 plus the TP lift; Main uses 1.00 plus that lift. Higher explicit range floors still apply. Auto PF can raise each Set’s minimum using its own older closes.</p>
              <label>Target step <input className="terminal-input w-20" type="number" min={1} max={40} value={pfStep} onChange={e=>setPfStep(Number(e.target.value))}/></label>
              <button type="button" className="ml-3 underline" disabled={!Number.isInteger(pfStep)||pfStep<1||pfStep>40||!!pfOverrides[pfStep]}
                onClick={()=>change("tpStepPfMultipliers",{...pfOverrides,[pfStep]:Number(draft.tpStepMinPfMultiplier??3)})}>Customize minimum</button>
              {Object.entries(pfOverrides).map(([step,value])=><div key={step} className="mt-2 flex flex-wrap items-center gap-3">
                <label>TP {step} Factor <select className="terminal-input" value={value}
                  onChange={e=>change("tpStepPfMultipliers",{...pfOverrides,[step]:Number(e.target.value)})}>
                  {Array.from({length:46},(_,i)=>Math.round((1+i*.2)*10)/10).map(n=><option key={n} value={n}>{n.toFixed(1)}</option>)}
                </select></label>
                <span>Main floor {(1+Number(step)*value/100).toFixed(3)}{Number(step)<=4?` · Base ${(0.8+Number(step)*value/100).toFixed(3)}`:""}</span>
                <button type="button" className="underline" onClick={()=>{const next={...pfOverrides};delete next[step];change("tpStepPfMultipliers",next)}}>Use global slope</button>
              </div>)}
              <div className="mt-4 border-t border-[var(--terminal-border)] pt-3">
                <p className="mb-2">Per-TP Last-N maximum drawdown · percentage points</p>
                <button type="button" className="underline" disabled={!Number.isInteger(pfStep)||pfStep<1||pfStep>40||Object.hasOwn(tpDdOverrides,String(pfStep))}
                  onClick={()=>change("tpStepMaxWindowDrawdownPct",{...tpDdOverrides,[pfStep]:Number(draft.signalsMaxWindowDrawdownPct??3)})}>Customize TP {pfStep} cap</button>
                {Object.entries(tpDdOverrides).map(([step,value])=><label key={step} className="ml-3 inline-flex items-center gap-2">TP {step}
                  <input aria-label={`TP ${step} maximum Last-N drawdown percentage points`} className="terminal-input w-24" type="number" min={0} max={50} step={0.1} value={value}
                    onChange={event=>change("tpStepMaxWindowDrawdownPct",{...tpDdOverrides,[step]:Number(event.target.value)})}/>
                  <button type="button" className="underline" onClick={()=>{const next={...tpDdOverrides};delete next[step];change("tpStepMaxWindowDrawdownPct",next)}}>Use source default</button>
                </label>)}
              </div>
              <div className="mt-4 border-t border-[var(--terminal-border)] pt-3">
                <p className="mb-2">Per-TP Base/Main/Real minimum PF · 0.5–999</p>
                <button type="button" className="underline" disabled={!Number.isInteger(pfStep)||pfStep<1||pfStep>40||Object.hasOwn(tpStagePfOverrides,String(pfStep))}
                  onClick={()=>change("tpStepStagePfFloors",{...tpStagePfOverrides,[pfStep]:{base:Number(customBase.toFixed(3)),main:Number(customMain.toFixed(3)),real:Number(customReal.toFixed(3))}})}>Customize TP {pfStep} stage floors</button>
                {Object.entries(tpStagePfOverrides).map(([step,floors])=><div key={step} className="mt-2 flex flex-wrap items-center gap-3">
                  <span>TP {step}</span>
                  {(["base","main","real"] as const).map(stage=><label key={stage} className="inline-flex items-center gap-1">{stage}
                    <input aria-label={`TP ${step} ${stage} minimum PF`} className="terminal-input w-24" type="number" min={0.5} max={999} step={0.01} value={floors[stage]??1}
                      onChange={event=>change("tpStepStagePfFloors",{...tpStagePfOverrides,[step]:{...floors,[stage]:Number(event.target.value)}})}/>
                  </label>)}
                  <button type="button" className="underline" onClick={()=>{const next={...tpStagePfOverrides};delete next[step];change("tpStepStagePfFloors",next)}}>Use global stage floors</button>
                </div>)}
                <p className="mt-2 terminal-muted">Effective stage floors stay nondecreasing. Explicit range floors can raise them; Exec keeps its separate minimum PF gate.</p>
              </div>
            </details>}
            <div className="mt-5"><RangeMinPFControls draft={draft} change={change} /></div>
            {execEnabled && <details className="mt-4 text-xs">
              <summary className="cursor-pointer">Exec End and Live continuation by TP step</summary>
              <p className="my-2">Unlisted steps evaluate every selected global count independently. Each TP can use its own Exec Long, signed Short and Live Long. Optional PF floors can only raise the effective minimum. The Live evidence minimum defaults to the stage minimum; the configured Long window is always required unless Live is 0. Live 0 disables only that TP's Live continuation evaluation; Exec End stays enabled. Global End 0 disables both gates.</p>
              <div className="flex items-center gap-2">
                <label>TP step <input className="terminal-input w-20" type="number" min={1} step={1} value={endStep} onChange={e=>setEndStep(Number(e.target.value))}/></label>
                <button type="button" className="underline" disabled={!Number.isSafeInteger(endStep)||endStep<1||!!endWindows[endStep]}
                  onClick={()=>{const n=Number(draft.execEndWindow)||20;change("tpEndWindows",{...endWindows,[endStep]:{exec:n,live:n}})}}>Add step</button>
              </div>
              {Object.entries(endWindows).map(([step,pair])=><div key={step} className="my-2 flex flex-wrap items-center gap-3">
                <span>TP {step}</span>
                {(["exec","live"] as const).map(gate=>gate==="exec"
                  ? <div key={gate} className="w-full"><MultiChoice title={`TP ${step} Exec End Long windows`} description="Every selected Last-N Long is evaluated independently; the TP proceeds only when all selected counts pass." values={EXEC_END_COUNT_OPTIONS} selected={Array.isArray(pair.exec)?pair.exec:[pair.exec]} onChange={value=>change("tpEndWindows",{...endWindows,[step]:{...pair,exec:value.map(Number)}})}/></div>
                  : <label key={gate}>Live (0 = no eval) <input className="terminal-input w-20" type="number" min={0} max={250} step={1}
                    aria-label={`TP ${step} live samples`} value={pair.live} onChange={e=>change("tpEndWindows",{...endWindows,[step]:{...pair,live:Number(e.target.value)}})}/></label>)}
                <label>Exec Short <select className="terminal-input" aria-label={`TP ${step} Exec End Short`} value={pair.short??""}
                  onChange={event=>{
                    const next={...pair}
                    if(event.target.value==="")delete next.short
                    else next.short=Number(event.target.value)
                    change("tpEndWindows",{...endWindows,[step]:next})
                  }}>
                  <option value="">Global</option>
                  {Array.from({length:17},(_,i)=>i-8).map(n=><option key={n} value={n}>{n>0?"+":""}{n}</option>)}
                </select></label>
                {([['endMinPF','End PF',1,999,.01],['liveMinPF','Live PF',1,999,.01],['liveMinSamples','Live evidence min.',5,250,1]] as const).map(([field,label,min,max,stepSize])=><label key={field}>{label} <input className="terminal-input w-24" type="number" min={min} max={max} step={stepSize}
                  placeholder="Global" aria-label={`TP ${step} ${label}`} value={pair[field]??""} onChange={event=>{
                    const next={...pair}
                    if(event.target.value==="")delete next[field]
                    else next[field]=Number(event.target.value)
                    change("tpEndWindows",{...endWindows,[step]:next})
                  }}/></label>)}
                <button type="button" className="underline" onClick={()=>{const next={...endWindows};delete next[step];change("tpEndWindows",next)}}>Use global</button>
              </div>)}
            </details>}
            {execEnabled && <p className="terminal-muted mt-4 text-xs">Every qualified Exec configuration continues into its own Live lane. Live keeps each Set’s closed-outcome PF and funding decision independent, including while a lane is gathering its continuation window.</p>}
            {!execEnabled&&(["base","main","real"] as const).map(stage=><BlockPolicyFields key={stage} label={stage+" Last-N blocks"} value={(draft.stageBlocks as Partial<Record<string,BlockPolicy>>|undefined)?.[stage]} onChange={policy=>{const next={...(draft.stageBlocks as Partial<Record<string,BlockPolicy>>??{})};if(policy)next[stage]=policy;else delete next[stage];change("stageBlocks",next)}}/>)}
            <details className="mt-5 space-y-4">
              <summary className="cursor-pointer text-sm font-semibold">Independent Last-N Sets</summary>
              <p className="terminal-muted text-xs">{execEnabled ? "Every combination gets its own Set under each qualifying parent. Long uses the oldest block, Short follows it, and Last uses the newest completed positions." : "Each combination of selected stage sizes runs in its own Set. An empty stage selection uses that stage’s existing window policy."}</p>
              {execEnabled && <div className="space-y-2 text-xs">
                <p>Load a Last-N preset into the draft. Saving changes the active windows. Expanded grids use more memory.</p>
                <div className="flex flex-wrap gap-3">
                  <button type="button" className="underline" onClick={()=>change("strategyExecWindows",structuredClone(DEFAULT_EXEC_WINDOWS))}>Stage shortlist</button>
                  <button type="button" className="underline" onClick={()=>{
                    dirtyRef.current=true
                    setDirty(true)
                    setError(null)
                    setDraft(squeezeDraft)
                    setMessage("Research draft only. Minimal and Short squeeze signals, DCA-only paths, per-market gates, at least 20 End closes. Other profiles and Auto PF are off. Review before saving.")
                  }}>Squeeze + thin DCA research draft</button>
                  <button type="button" className="underline" onClick={()=>change("strategyExecWindows",thinWindows())}>Experimental signed windows</button>
                  <button type="button" className="underline" onClick={()=>change("strategyExecWindows",structuredClone(LEGACY_MEASURED_WINDOWS))}>Previous measured windows</button>
                  <button type="button" className="underline" onClick={()=>change("strategyExecWindows",structuredClone(SPEC_EXEC_WINDOWS))}>Stable-05 grid</button>
                  <button type="button" className="underline" onClick={()=>change("strategyExecWindows",comparisonWindows())}>Expanded comparison</button>
                </div>
              </div>}
              {(execEnabled || draft.stageGateMode === "parent-branches") && (execEnabled ? EXEC_EVALUATION_STAGES : (["main","real"] as const)).map(stage => {
                const map = (draft.strategyStageCoordinations ?? {}) as StageCoordinations
                return <MultiChoice key={stage} title={stage==="base"?"Base coordinations":stage[0].toUpperCase()+stage.slice(1)+" child coordinations"}
                  description={stage==="base"?"Select which enabled coordinations can start an ordinary Base Set. An empty selection runs all enabled coordinations.":execEnabled?"Each eligible parent creates the selected enabled coordinations. An empty selection runs all enabled coordinations.":"Each eligible parent creates the selected enabled coordinations. An empty selection inherits its coordination."}
                  values={[...BRANCH_COORDINATIONS]} selected={[...(map[stage] ?? [])]} optional
                  onChange={value => change("strategyStageCoordinations", { ...map, [stage]: value })} />
              })}
              {execEnabled ? EXEC_EVALUATION_STAGES.map(stage => {
                const label = stage[0].toUpperCase()+stage.slice(1)
                const windows = execWindows[stage]
                const editableRows = windows.selected ? undefined : editableGridRows(execWindows,stage)
                const preferTp=stage==="base"&&Boolean(execWindows.base.preferTpWindows)
                const updateRows=(selected:SelectedWindow[])=>change("strategyExecWindows",
                  checkExecWindows({...execWindows,[stage]:{selected,...(preferTp?{preferTpWindows:true}:{})}}))
                return <section key={stage} className="grid gap-4 border-t border-[var(--terminal-border)] pt-4 sm:grid-cols-2">
                  <h4 className="text-sm font-semibold sm:col-span-2">{label}</h4>
                  {windows.selected ? <div className="text-xs sm:col-span-2">
                    <p className="terminal-muted mb-2">Each row creates an independent Set for the listed TP steps, window lengths and signs.</p>
                    {stage==="base"&&<label className="flex items-center gap-2 my-3"><input type="checkbox" checked={preferTp} onChange={event=>change("strategyExecWindows",checkExecWindows({...execWindows,base:{...execWindows.base,preferTpWindows:event.target.checked}}))}/>Prefer exact TP Base rows when listed (other steps keep shared fallback)</label>}
                    <details>
                    <summary className="cursor-pointer">{windows.selected.length} exact windows · Pause and Next</summary>
                    <p className="my-2">Direct 0/0/0 accepts new entries from a qualified parent immediately. Each Set needs at least {Number(draft.stageMinSamples??12)} of its own prior closes to forward. Last uses the newest closes, Short the preceding ones and Long the oldest. Each block must pass independently. A negative-only pattern also needs a wider profitable PF window. Exec End and Live checks still apply. Pause skips eligible opens once per matching streak.</p>
                    {windows.selected.map((row,index)=><div key={index} className="flex flex-wrap items-center justify-between gap-2 py-1">
                      {row.tpStep ? `TP ${row.tpStep} (0.1% steps)` : "All TP steps"} · Long {row.long} · Short {row.short} {row.shortPolarity} · Last {row.last} {row.minimalPolarity}
                      {row.next?<div className="flex items-center gap-3"><strong>Next {row.next}</strong>
                        <button type="button" className="underline" disabled={windows.selected!.length===1 ||
                          (stage==="base"&&!row.tpStep&&!windows.selected!.some((r,i)=>i!==index&&!r.tpStep))}
                          onClick={()=>updateRows(windows.selected!.filter((_,i)=>i!==index))}>Remove {label} Next {index+1}</button>
                      </div>:<select className="terminal-input" disabled={!row.last} value={row.pause??0} aria-label={label+" Pause "+(index+1)}
                        onChange={event=>{
                          const pause=Number(event.target.value)||undefined
                          const selected=windows.selected!.map((item,i)=>i===index?{...item,pause}:item)
                          change("strategyExecWindows",{...execWindows,[stage]:{...windows,selected}})
                        }}>
                        {[0,1,2,3,4,5].map(n=><option key={n} value={n}>{n?"Pause "+n:"Off"}</option>)}
                      </select>}
                      {row.pause && <button type="button" className="underline" disabled={windows.selected!.length===1 ||
                        (stage==="base"&&!row.tpStep&&!windows.selected!.some((r,i)=>i!==index&&!r.tpStep))}
                        onClick={()=>updateRows(windows.selected!.filter((_,i)=>i!==index))}>Remove {label} Pause {index+1}</button>}
                    </div>)}
                    <NextWindowEditor stage={stage} rows={windows.selected} update={updateRows} preferTp={preferTp}/>
                    </details>
                    <p className="terminal-muted mt-3">Switching to a grid replaces this stage's exact rows, including fixed Long, Pause, Next and TP-step selections. It does not change other stages.</p>
                    <button type="button" className="underline mt-2" onClick={()=>change("strategyExecWindows",{...execWindows,[stage]:structuredClone(SPEC_EXEC_WINDOWS[stage])})}>Replace {label} exact windows with Stable-05 grid</button>
                  </div> : <>
                  {editableRows && <div className="sm:col-span-2">
                    <button type="button" className="underline" onClick={()=>updateRows([...editableRows])}>Edit {label} as exact rows</button>
                    <p className="terminal-muted text-xs">Exact rows support Pause, Next and TP selections. For profiled signals, exact rows replace this stage's profile windows.</p>
                  </div>}
                  <MultiChoice title={label+" Long"} description={stage==="base"?"Zero adds one direct Base lane. Positive lengths combine with Short and Last.":"Inherit the originating Base Set’s Long count or omit the block."} values={stage==="base"?[0,...EXEC_LONG_COUNTS]:[...EXEC_LONG_MODES]} selected={[...windows.long]} onChange={value=>updateExecBlock(stage,"long",value)} format={value=>value==="none"?"No Long":value==="inherit"?"Base Long":String(value)}/>
                  <MultiChoice title={label+" Short"} description="Completed positions immediately before Last." values={[...stageShortCounts(stage)]} selected={[...windows.short]} onChange={value=>updateExecBlock(stage,"short",value)}/>
                  <MultiChoice title={label+" Last"} description="Most recent completed positions." values={[...EXEC_LAST_COUNTS]} selected={[...windows.last]} onChange={value=>updateExecBlock(stage,"last",value)}/>
                  {windows.short.filter(short=>short>0).map(short=><MultiChoice key={`${stage}-short-${short}-outcome`} title={`${label} Short ${short} outcomes`} description="Each size and outcome is an independent Set. Negative Short requires a negative block; the complete Long + Short + Last window must still pass its PF floor." values={EXEC_OUTCOMES} selected={[...(windows.shortOutcomesByCount?.[short]??windows.shortOutcomes??POSITIVE_EXEC_OUTCOME)]} onChange={value=>updateExecShortOutcomes(stage,short,value)}/>)}
                  <MultiChoice title={label+" Last outcomes"} description="Default outcomes for Last counts without an override. Short and Last can both be negative when Long supplies enough profit for the full window to pass." values={EXEC_OUTCOMES} selected={[...(windows.lastOutcomes??POSITIVE_EXEC_OUTCOME)]} onChange={value=>updateExecBlock(stage,"lastOutcomes",value)}/>
                  {windows.last.filter(last=>last>0).map(last=><MultiChoice key={`${stage}-last-${last}-outcome`} title={`${label} Last ${last} outcomes`} description="Each selected outcome has its own Set for this Last count." values={EXEC_OUTCOMES} selected={[...(windows.lastOutcomesByCount?.[last]??windows.lastOutcomes??POSITIVE_EXEC_OUTCOME)]} onChange={value=>updateExecLastOutcomes(stage,last,value)}/>)}
                  </>}
                </section>
              }) : LAST_N_STAGES.map(stage => {
                const grid = (draft.strategyLastNGrid ?? {}) as LastNGrid
                const sizes = [...(grid[stage] ?? [])]
                const options = [...new Set([1, 3, 5, 8, 10, 12, 15, 20, 25, 30, 35, 40, 50, 60, 75, 100, 150, 250, ...sizes])].sort((a, b) => a - b)
                return <MultiChoice key={stage} title={`${stage[0].toUpperCase() + stage.slice(1)} Set window sizes`} description="Number of completed returns per window." values={options} selected={sizes} optional onChange={value => change("strategyLastNGrid", { ...grid, [stage]: value })} />
              })}
            </details>

            {execEnabled&&<div className="mt-5 space-y-2">
              {EXEC_PROFILES.map(profile=><div key={profile.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <label className="flex items-center gap-3 text-xs"><input type="checkbox" checked={draft[profile.setting]===true} onChange={e=>change(profile.setting,e.target.checked)}/>{profile.label} execution profile</label>
                <small className="terminal-muted text-[11px]">Base Long {profile.windows.base.long.join(" / ")} · {profile.windows.base.shortOutcomes?.includes("negative") ? "Signed Short and Last" : "Signed Last"}</small>
              </div>)}
              <p className="terminal-muted text-xs">Enabled profiles add independent 1m configurations with their own Auto PF and Exec Short 4, 8 and 12. The DCA coordination switch applies to all profiles.</p>
            </div>}
            <label className="mt-5 flex items-center gap-3 text-xs"><input type="checkbox" checked={draft.adaptiveSetTiming===true} onChange={e=>change('adaptiveSetTiming',e.target.checked)}/>Adaptive hold and re-entry pauses (step geometry)</label>
            <p className="terminal-muted text-xs">Every 32 closes, each set updates its hold cap and separate pauses after wins and losses. Existing positions keep their original deadline.</p>
            {draft.strategyGeometry==="steps"&&<fieldset className="mt-4 space-y-3 text-xs">
              <legend>Hold and pauses by range and TP step</legend>
              <p className="terminal-muted">Each direction and strategy learns separately. Auto updates every 32 closes. A fixed pause of zero allows immediate re-entry on the next eligible signal.</p>
              <label>Range and TP step <select className="terminal-input" value={timingKey} onChange={e=>setTimingKey(e.target.value)}>
                {timingKeys.map(key=><option key={key} value={key}>{key.replace(":"," TP ")}{timing[key]?" · customized":""}</option>)}
              </select></label>
              <div className="flex flex-wrap gap-3">
                {(["max","winPause","lossPause"] as const).map(field=>{
                  const label={max:"Maximum hold",winPause:"Pause after win",lossPause:"Pause after loss"}[field]
                  const value=timing[timingKey]?.[field]
                  const update=(v:number|"auto"|undefined)=>{
                    const next={...timing}, row={...next[timingKey]}
                    if(v===undefined)delete row[field]
                    else row[field]=v
                    if(Object.keys(row).length)next[timingKey]=row
                    else delete next[timingKey]
                    change("timingByTp",next)
                  }
                  return <div key={field}><label>{label} <select className="terminal-input" value={typeof value==="number"?"fixed":value??"inherit"}
                    onChange={e=>update(e.target.value==="inherit"?undefined:e.target.value==="auto"?"auto":field==="max"?30:0)}>
                    <option value="inherit">Use global</option><option value="auto">Auto</option><option value="fixed">Minutes</option>
                  </select></label>
                  {typeof value==="number"&&<input className="terminal-input w-20" aria-label={label+" minutes"} type="number" min={field==="max"?1:0} max={10080} step={1} value={value} onChange={e=>update(Number(e.target.value))}/>}</div>
                })}
              </div>
            </fieldset>}
            <label className="mt-5 flex items-center gap-3 text-xs"><input type="checkbox" checked={draft.autoPfEnabled===true} onChange={e=>change('autoPfEnabled',e.target.checked)}/>Auto PF</label>
            {draft.autoPfEnabled === true && <div className="mt-3 space-y-3">
              {enumField("autoPfMode", "Auto PF method", [{value:"set-history",label:"Independent Set history"},{value:"tp-distance",label:"Legacy TP distance"}])}
              <p className="terminal-muted text-xs">{draft.autoPfMode === "tp-distance"
                ? "The TP-based floor depends on the configuration's target distance and slope."
                : "Each Set uses its older completed returns to raise the PF requirement when its history is weak. The fallback applies while history is sparse. Every Last-N block still needs its full sample count."}</p>
              <div className="grid gap-5 sm:grid-cols-2">{AUTO_PF_FIELDS.filter(field => field.key === "autoPfMax" || (field.key === "autoPfRatio") === (draft.autoPfMode === "tp-distance")).map(numberField)}</div>
            </div>}
            <label className="mt-5 flex items-center gap-3 text-xs"><input type="checkbox" checked={draft.microTradeStream===true} onChange={e=>change('microTradeStream',e.target.checked)}/>Record trades and 10-second history</label>
          </section>
        </div>
        <div className="space-y-5">
          <section className="terminal-panel p-5">
            <p className="terminal-muted text-[10px] uppercase tracking-[.18em]">Configuration preview</p><p className="mt-3 font-mono text-4xl font-semibold text-[var(--terminal-blue)]">{coreCount.toLocaleString()}</p><p className="terminal-muted mt-2 text-xs">Core configurations per symbol, before direction and coordination lanes.</p>{execEnabled&&<p className="terminal-muted mt-2 text-xs">Up to {execPathCount(execWindows).toLocaleString()} Exec paths per geometry and coordination path. Descendants start as their parents qualify.</p>}
            <div className="mt-5 space-y-2 border-t border-[var(--terminal-border)] pt-4 text-xs"><p>{(draft.strategyEnabledRanges as string[]).join(" / ")}</p><p className="terminal-muted">{draft.strategyPriceDistancesEnabled === true ? `${selected("strategyStopDistancePcts").length} stop distances · ${selected("strategyTrailDistancePcts").length} trailing gaps` : `${selected("strategySlRatios").length} stop ratios`} · {selected("strategyExitModes").length} exits · {selected("strategyIndicationTypes").length} indications</p><p className={dirty ? "text-[var(--terminal-amber)]" : "terminal-muted"}>{dirty ? "Unsaved configuration" : "Saved values or labeled defaults"}</p></div>
          </section>
          <section className="terminal-panel space-y-5 p-5">
            <div><h3 className="text-sm font-semibold">Coordination lanes</h3><p className="terminal-muted mt-1 text-xs">Enable each additional evaluator independently.</p></div>
            <div className="space-y-2 text-xs">
              <p>Thin sizing presets enable the chosen evaluator in this draft. Check stage selections before saving.</p>
              <div className="flex flex-wrap gap-3">
                {(["dca","block","relate"] as const).map(name=><button type="button" className="terminal-button" key={name}
                  onClick={()=>{
                    dirtyRef.current=true
                    setDirty(true)
                    setError(null)
                    setDraft(current=>({...current,...THIN_COORDINATIONS[name]}))
                    setMessage("Thin "+name+" settings prepared. Review the draft before saving.")
                  }}>{name==="dca"?"DCA · 2 × 0.25 at 0.25%":name==="block"?"Block · 2 × 0.10 shared":"Relate · wins up to 1.4×"}</button>)}
              </div>
            </div>
            {[
              ["axisPrevEnabled", "Axis", "History and outcome coordination"],
              ["variantBlockEnabled", "Block", "Block-based volume coordination"],
              ["variantDcaEnabled", "DCA", "Independent accumulation variant"],
              ["relateEnabled", "Relate", "Separate post-Base sizing with its own winning returns"],
            ].map(([key, label, description]) => <label key={key} className="flex cursor-pointer items-center justify-between gap-4 border-b border-[var(--terminal-border)] pb-3 last:border-0 last:pb-0"><span><span className="block text-xs font-medium">{label}</span><span className="terminal-muted mt-1 block text-[11px]">{description}{settings[key] === undefined ? " · default" : ""}</span></span><input type="checkbox" aria-label={label} className="h-4 w-4 accent-cyan-400" checked={draft[key] === true} onChange={event => change(key, event.target.checked)} /></label>)}
            <div className="space-y-4 border-t border-[var(--terminal-border)] pt-5"><h4 className="text-xs font-semibold">Axis windows</h4><p className="terminal-muted text-xs leading-relaxed">Previous samples must meet the stage PF gate. The separate recent window must match the selected outcome. Both windows use the exact configuration and direction of the selected reference, or the validated parent Set. Axis still needs its own completed evidence at every stage.</p><div className="grid gap-4 sm:grid-cols-2">{COORDINATION_FIELDS.filter(field => field.key.startsWith("axis")).map(numberField)}</div>{enumField("axisReferenceStage","Axis reference stage",[{value:'same-stage',label:'Matching stage'},{value:'base',label:'Continuous Base history'},{value:'parent',label:'Exact qualified parent (Exec branches)'}])}{enumField("axisOutcome", "Recent net outcome", [{ value: "any", label: "Any outcome" }, { value: "positive", label: "Positive net result" }, { value: "negative", label: "Negative net result" }])}</div>
            <div className="space-y-4 border-t border-[var(--terminal-border)] pt-5">
              <h4 className="text-xs font-semibold">Block allocation</h4>
              <p className="terminal-muted text-xs leading-relaxed">Rounds evaluate completed positions independently per lane. Losing rounds can raise the budget by the configured ratio, up to the step and multiplier caps. Net recovery resets the budget and pauses the configured number of rounds. Pyramid mode adds on favorable moves.</p>
              <div className="grid gap-4 sm:grid-cols-2">{COORDINATION_FIELDS.filter(field => field.key.startsWith("block") && !field.key.startsWith("blockAuto")).map(numberField)}</div>
              {enumField("blockBehavior", "Block calculation", [{ value: "rounds", label: "Completed position rounds" }, { value: "pyramid", label: "Favorable-move additions" }])}
              {draft.blockBehavior === "pyramid" && enumField("blockMode", "Pyramid allocation mode", [{ value: "shared", label: "Shared budget" }, { value: "additive", label: "Additive exposure" }])}
              <label className="flex items-center justify-between gap-4">
                <span className="text-xs font-medium">Evaluate each Block increase automatically</span>
                <input type="checkbox" className="h-4 w-4 accent-cyan-400" checked={draft.blockAutoEnabled === true} onChange={event => change("blockAutoEnabled", event.target.checked)} />
              </label>
              {draft.blockAutoEnabled === true && <>
                <p className="terminal-muted text-xs leading-relaxed">Each increase needs its own newest net returns for this Set, symbol, direction, coordination, stage and step. Pyramid mode scores observed add triggers at the parent’s exit; Auto scales each eligible add from half the configured ratio at its PF floor to the full ratio at twice the floor. Rounds score each budget level on positions that reached it, including positions held at base size. A qualified final round level keeps its capped raise until a completed round brings the lane’s cumulative net P&L above zero.</p>
                <div className="grid gap-4 sm:grid-cols-2">{COORDINATION_FIELDS.filter(field => field.key.startsWith("blockAuto")).map(numberField)}</div>
              </>}
            </div>
            <div className="space-y-4 border-t border-[var(--terminal-border)] pt-5">
              <h4 className="text-xs font-semibold">DCA allocation</h4>
              <p className="terminal-muted text-xs leading-relaxed">Adds after the configured adverse move. Each addition uses the base sizing budget × multiplier, up to the selected count.</p>
              <div className="grid gap-4 sm:grid-cols-2">{COORDINATION_FIELDS.filter(field => field.key.startsWith("dca") && !field.key.startsWith("dcaAuto")).map(numberField)}</div>
              <label className="flex items-center justify-between gap-4">
                <span className="text-xs font-medium">Evaluate each DCA add step automatically</span>
                <input type="checkbox" className="h-4 w-4 accent-cyan-400" checked={draft.dcaAutoEnabled === true} onChange={event => change("dcaAutoEnabled", event.target.checked)} />
              </label>
              {draft.dcaAutoEnabled === true && <>
                <p className="terminal-muted text-xs leading-relaxed">Each step needs its own recent net returns for this config, stage and direction. The engine observes trigger prices while a step is held and scores them at the parent’s modeled exit. A held step prevents deeper adds in that position.</p>
                <div className="grid gap-4 sm:grid-cols-2">{COORDINATION_FIELDS.filter(field => field.key.startsWith("dcaAuto")).map(numberField)}</div>
              </>}
            </div>
          </section>
          {draft.relateEnabled === true && <section className="terminal-panel space-y-4 p-5">
            <h3 className="text-sm font-semibold">Relate allocation</h3>
            <p className="terminal-muted text-xs leading-relaxed">Loss series: after every losing order a relation (one Set's consecutive positions) raises its next order by the volume factor X until a win ends the series, for at most N rounds and never above the maximum multiplier. A series that loses all N rounds restarts at base volume. Raising happens only while the relation's own recent returns still qualify. Win run: the same ladder climbed by consecutive wins.</p>
            {enumField("relateStepMode", "Step rule", [{ value: "loss", label: "Loss series: raise after each loss until a win, N rounds at most" }, { value: "wins", label: "Win run: raise after each consecutive win, N steps at most" }])}
            <div className="grid gap-4 sm:grid-cols-2">{COORDINATION_FIELDS.filter(field => field.key.startsWith("relate") && !field.key.startsWith("relateAuto")).map(numberField)}</div>
            <div className="space-y-4 border-t border-[var(--terminal-border)] pt-5">
              <label className="flex items-center justify-between gap-4">
                <span className="text-xs font-medium">Size from a few recent returns (Auto)</span>
                <input type="checkbox" className="h-4 w-4 accent-cyan-400" checked={draft.relateAutoEnabled === true} onChange={event => change("relateAutoEnabled", event.target.checked)} />
              </label>
              {draft.relateAutoEnabled === true && <>
                <p className="terminal-muted text-xs leading-relaxed">Volume follows the step rule above in every qualifying relation. A relation qualifies once it has the minimum returns, a PF above the larger of this minimum, the config floor and its Auto PF floor, and a positive mean that clears the confidence in standard errors. It applies to every relation, including stops larger than half the target, and the manual 60-return window and stop cap are not used.</p>
                <div className="grid gap-4 sm:grid-cols-2">{COORDINATION_FIELDS.filter(field => field.key.startsWith("relateAuto")).map(numberField)}</div>
                <label className="flex items-center justify-between gap-4">
                  <span className="text-xs font-medium">Extend a short tape with older returns of the ancestor Sets</span>
                  <input type="checkbox" className="h-4 w-4 accent-cyan-400" checked={draft.relateAutoInherit !== false} onChange={event => change("relateAutoInherit", event.target.checked)} />
                </label>
              </>}
            </div>
          </section>}
          <section className="terminal-panel p-5"><h3 className="mb-2 text-sm font-semibold">Market universe & position sizing</h3><p className="terminal-muted mb-5 text-xs leading-relaxed">Scan up to this many available contracts: the most volatile by 24-hour range among those that trade at least the minimum value, or the exchange order. A fixed round-trip cost takes a larger share of a quiet symbol's tight targets. The model divides the configured volume factor by five before applying coordination adjustments. Live base sizing follows the latest verified USDT wallet balance; offline studies use the configured base notional. Exchange minimums can raise small entries above factor sizing; exact-ratio adds below the minimum are rejected. No per-order or aggregate notional caps are applied.</p><div className="mb-5">{enumField("symbolSelection", "Symbol selection", [{ value: "volatility", label: "Most volatile first · 24-hour range, liquid symbols" }, { value: "exchange", label: "Exchange contract order" }])}</div><div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-1">{EXECUTION_FIELDS.map(numberField)}</div><p className="terminal-muted mt-5 border-t border-[var(--terminal-border)] pt-4 text-xs">Initial sizing budget at the displayed balance: <span className="font-mono text-[var(--terminal-fg)]">{Number.isFinite(budget) ? budget.toLocaleString(undefined, { maximumFractionDigits: 6 }) : "—"} USDT</span></p></section>
          <section className="terminal-panel p-5"><h3 className="mb-2 text-sm font-semibold">Fee & slippage estimate</h3><p className="terminal-muted mb-5 text-xs leading-relaxed">Default taker 0.05% per side gives 0.10% round-trip fees; 10% fee-relative slippage gives 0.11% total modeled cost. The account’s exchange commission pair applies to the selected perpetual symbols. A failed refresh retains the last verified pair. Fee fields below apply when no verified pair is available. Slippage applies to the fee sum. Open positions retain their entry cost model.</p><div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-1">{COST_FIELDS.map(numberField)}</div><details className="mt-5 text-xs"><summary className="cursor-pointer">Exchange fee coverage · {Object.keys(symbolFees).length} symbols</summary><p className="terminal-muted my-3">{!feeCheckedAt?"No startup commission check has been recorded.":feeReadFailures.length?`${feeReadFailures.length} symbol reads failed at the latest refresh. Cached pairs are labeled below; symbols without a known pair use configured fallbacks.`:"Latest startup commission reads completed without errors."}</p><div className="mt-3 max-h-60 overflow-auto"><table className="w-full text-left"><thead><tr><th>Symbol</th><th>Maker %</th><th>Taker %</th><th>Source</th></tr></thead><tbody>{Object.entries(symbolFees).map(([symbol,fee])=><tr key={symbol}><th className="py-1 font-normal">{symbol}</th><td>{fee.makerFeePct}</td><td>{fee.takerFeePct}</td><td>{feeReadFailures.includes(symbol)?"Last verified":feeCheckedAt?"Latest refresh":"Recorded"}</td></tr>)}</tbody></table></div></details></section>
          <section className="terminal-panel p-5"><h3 className="mb-2 text-sm font-semibold">Ratios & distance factors</h3><p className="terminal-muted mb-5 text-xs leading-relaxed">Lane budget = base notional × (volume factor ÷ 5) × lane ratio. With static steps TP, SL and trailing distances come only from the step lists above. In the cost-ratio geometry TP = cost × multiplier × TP factor, SL = TP × selected SL ratio × SL factor and trail = SL × trail ratio. Existing positions retain their captured sizing and exit settings. Live base notional follows verified wallet balance; exchange minimums and quantity precision still apply.</p><div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-1">{FACTOR_FIELDS.filter(field => !stepGeometry || !STEP_ONLY_HIDDEN.has(field.key)).map(numberField)}</div></section>
        </div>
      </div>
      </fieldset>
    </form>
    <CoordinationComparison rows={coordinationStats}/>
    <ReplayStudy key={connectionName} connectionId={connectionName==='x01'?'bingx-x01':'bingx-x02'} />
    </>
  )
}
