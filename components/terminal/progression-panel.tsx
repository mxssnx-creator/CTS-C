"use client"

import { formatProfitFactor, type ProfitFactorState } from "./profit-factor"
import type { StageMetrics } from "@/core/types"
import { EXEC_PROFILES } from "@/core/exec-profile"
export interface StageTelemetry {continuation?:StageMetrics["continuation"];endValidation?:StageMetrics["endValidation"];currentPostStage?:StageMetrics["currentPostStage"];currentLaterByRange?:StageMetrics["currentLaterByRange"];tpPf?:StageMetrics["tpPf"];fundedLive?:StageMetrics["fundedLive"];autoPf?:StageMetrics["autoPf"];validatedWindow?:StageMetrics["validatedWindow"];admittedForward?:StageMetrics["admittedForward"];postStage?:StageMetrics["postStage"];executed?:StageMetrics["executed"];execProfiles?:StageMetrics["execProfiles"];directMirror?:boolean;sampleSetCount?:number;sets:number;allSets?:number;retiredSets?:number;eligible:number;enoughSamples:number|null;samplesPercent:number|null;pf:number|null;pfState?:ProfitFactorState;windowPF?:number|null;windowPfState?:ProfitFactorState;open?:number;closed?:number;blockedByParent?:number;admissionReady?:number;required?:number }
export const STAGE_NAMES = ["base","main","real","exec","live"] as const

export function formatForwardCashPF(row: StageMetrics["postStage"]): string {
  const cash = row?.cashPF
  const value = formatProfitFactor(cash?.profitFactor,cash?.pfState)
  return row && cash && cash.samples < row.closed
    ? `Unavailable for full history · ${cash.samples.toLocaleString()}/${row.closed.toLocaleString()} cash closes` : value
}

export function ProgressionDetails({stages}:{stages:Record<string,StageTelemetry>}){
  return <section className="terminal-panel">
    <header className="terminal-panel-heading"><h2>Stage diagnostics</h2></header>
    <div className="terminal-table-wrap"><table className="terminal-table">
      <thead><tr>{["Stage","Current / retired Sets","Enough samples","Auto PF","Validated PF","Later PF","Executed paper PF","Parent gate holds","Paper open / closed"].map(label=><th scope="col" key={label}>{label}</th>)}</tr></thead>
      <tbody>{STAGE_NAMES.map(name=>{
        const stage = stages[name]
        const s = stage && {...stage,executed:stage.executed??stage.fundedLive}
        if (!s) return null
        return <tr key={name}>
          <th scope="row" className="uppercase">{name}</th>
          <td>{s.sets.toLocaleString()} / {(s.retiredSets??0).toLocaleString()}</td>
          <td>{s.directMirror ? "Direct mirror" : `${(s.enoughSamples??0).toLocaleString()} / ${(s.sampleSetCount??s.sets).toLocaleString()}`}{s.samplesPercent!=null&&<small>{s.samplesPercent.toFixed(1)}%{s.required!=null&&` · N=${s.required}`}</small>}</td>
          <td>{s.autoPf ? <>{s.autoPf.minThreshold.toFixed(2)}–{s.autoPf.maxThreshold.toFixed(2)}<small>{s.autoPf.historySets.toLocaleString()} history · {s.autoPf.fallbackSets.toLocaleString()} fallback</small></> : "—"}</td>
          <td>{formatProfitFactor(s.validatedWindow?.profitFactor,s.validatedWindow?.pfState)}{s.validatedWindow&&<><small>{s.validatedWindow.sets.toLocaleString()} Sets · {s.validatedWindow.samples.toLocaleString()} samples · pooled PF</small><small>Set PF {s.validatedWindow.minSetPF===null?(s.validatedWindow.pfState==="no-losses"?"∞":"—"):`${s.validatedWindow.minSetPF.toFixed(3)}–${s.validatedWindow.maxSetPF===null?"∞":s.validatedWindow.maxSetPF?.toFixed(3)??"—"}`} · floors {s.validatedWindow.minPF===null?"—":`${s.validatedWindow.minPF.toFixed(3)}–${s.validatedWindow.maxPF?.toFixed(3)}`} · {s.validatedWindow.meetsMinPF===null?"not evaluated":s.validatedWindow.meetsMinPF?"PASS":"FAIL"}</small>{s.validatedWindow.configWindow&&<small>Both-scope config PF {formatProfitFactor(s.validatedWindow.configWindow.profitFactor,s.validatedWindow.configWindow.pfState)} · set PF {s.validatedWindow.configWindow.minSetPF===null?(s.validatedWindow.configWindow.pfState==="no-losses"?"∞":"—"):`${s.validatedWindow.configWindow.minSetPF.toFixed(3)}–${s.validatedWindow.configWindow.maxSetPF===null?"∞":s.validatedWindow.configWindow.maxSetPF?.toFixed(3)??"—"}`} · floor {s.validatedWindow.configWindow.minPF?.toFixed(3)}–{s.validatedWindow.configWindow.maxPF?.toFixed(3)} · {s.validatedWindow.configWindow.meetsMinPF?"PASS":"FAIL"}</small>}</>}</td>
          <td>{s.continuation && <><b>Live continuation PF {formatProfitFactor(s.continuation.profitFactor,s.continuation.pfState)}</b><small>Cash PF {formatForwardCashPF(s.continuation)} · {s.continuation.closed.toLocaleString()} settled</small></>}{s.currentPostStage && <><b>Current cash PF {formatForwardCashPF(s.currentPostStage)}</b><small>{s.currentPostStage.closed.toLocaleString()} settled · {s.currentPostStage.open.toLocaleString()} active</small></>}
            {s.postStage ? <><small>Lifetime PF {formatProfitFactor(s.postStage.profitFactor,s.postStage.pfState)} · Cash PF {formatForwardCashPF(s.postStage)}</small><small>{s.postStage.closed.toLocaleString()} settled · {s.postStage.open.toLocaleString()} active</small></> : s.continuation ? null : "—"}</td>
          <td>{formatProfitFactor(s.executed?.profitFactor,s.executed?.pfState)}{s.executed&&<><small>Cash PF {formatForwardCashPF(s.executed)}</small><small>{s.executed.open.toLocaleString()} active · {s.executed.closed.toLocaleString()} settled</small></>}
            {EXEC_PROFILES.map(profile=>{const row=s.execProfiles?.[profile.id];return row&&<small key={profile.id}>{profile.label} {formatProfitFactor(row.profitFactor,row.pfState)} · Cash PF {formatForwardCashPF(row)} · {row.closed.toLocaleString()} settled</small>})}</td>
          <td>{s.directMirror?"—":(s.blockedByParent??0).toLocaleString()}</td>
          <td>{(s.open??0).toLocaleString()} / {(s.closed??0).toLocaleString()}</td>
        </tr>
      })}</tbody>
    </table></div>
    {stages.exec?.endValidation&&<details open>
      <summary>Exec End and Live continuation by TP step</summary>
      <p className="terminal-ledger-note">Current Sets with their own Stage, End and Live continuation proof. The End PF pools the longest configured End window of each qualifying Set. This is separate from realized execution PF.</p>
      <div className="terminal-table-wrap"><table className="terminal-table">
        <thead><tr>{["TP step","Stage qualified","End samples ready","End qualified","Live ready","End PF","End floors"].map(label=><th key={label}>{label}</th>)}</tr></thead>
        <tbody>{[{tpStep:null,end:stages.exec.endValidation},...stages.exec.endValidation.byTp].map(({tpStep,end},index)=>
          <tr key={index}><th scope="row">{index===0?"All":tpStep??"Legacy"}</th>
            <td>{end.stageQualified.toLocaleString()}</td><td>{end.enoughSamples.toLocaleString()}</td>
            <td>{end.qualified.toLocaleString()}</td><td>{end.liveReady.toLocaleString()}</td>
            <td>{formatProfitFactor(end.profitFactor,end.pfState)}</td>
            <td>{end.minPF?.toFixed(3)??"—"}–{end.maxPF?.toFixed(3)??"—"}</td></tr>)}</tbody>
      </table></div>
    </details>}
    <details>
      <summary>PF by stage and TP step</summary>
      <div className="terminal-table-wrap"><table className="terminal-table">
        <thead><tr>{["Stage","TP step","Validated sets","History Auto PF sets","Mean default floor","Mean effective floor","Loss-weighted floor","Validated PF","Later PF · closes","Executed paper PF · closes"].map(label=><th key={label}>{label}</th>)}</tr></thead>
        <tbody>{STAGE_NAMES.map(name=>stages[name]?.tpPf?.map(row=>
          <tr key={name+"-"+row.tpStep}>
            <th scope="row">{name}</th><td>{row.tpStep??"Legacy"}</td>
            <td>{row.sets.toLocaleString()}</td><td>{row.historySets.toLocaleString()}</td>
            <td>{row.defaultMean?.toFixed(4)??"—"}</td><td>{row.effectiveMean?.toFixed(4)??"—"}</td>
            <td>{row.lossWeightedFloor?.toFixed(4)??"—"}</td>
            <td>{formatProfitFactor(row.profitFactor,row.pfState)}</td>
            {[row.later,row.executed].map((book,i)=><td key={i}>{formatProfitFactor(book.profitFactor,book.pfState)} · {book.closed.toLocaleString()}<small>Cash PF {formatForwardCashPF(book)}</small></td>)}
          </tr>))}</tbody>
      </table></div>
    </details>
    <details>
      <summary>Later PF by current range and TP step</summary>
      <p className="terminal-ledger-note">Current includes all promoted trades from the selected lanes, even when a set subsequently fails validation. Lifetime also includes retired lanes. A parent trade counts once across its children.</p>
      <div className="terminal-table-wrap"><table className="terminal-table">
        <thead><tr>{["Stage","Range","TP step","Active","Settled","Return PF","Cash PF","Net P&L"].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{STAGE_NAMES.map(name=>stages[name]?.currentLaterByRange?.map(({range,tpStep,later})=>
          <tr key={name+"-"+range+"-"+tpStep}><th scope="row">{name}</th><td>{range}</td><td>{tpStep??"Legacy"}</td>
            <td>{later.open}</td><td>{later.closed}</td><td>{formatProfitFactor(later.profitFactor,later.pfState)}</td>
            <td>{formatForwardCashPF(later)}</td><td>{later.netPnl.toFixed(6)}</td></tr>))}</tbody>
      </table></div>
    </details>
    <p className="terminal-ledger-note">Each validated set contributes once to the mean floors. The effective floor includes Auto PF. Compare pooled PF with the floor weighted by each window’s losses. Later PF retains every settled promoted position, including losses after qualification expires. Executed paper PF includes funded simulations only. Exchange fills appear in the execution ledger.</p>
  </section>
}

export function PaperEquity({history}:{history:{equity:number}[]}){
  if(history.length<2)return null
  const values=history.filter((_,i)=>i%Math.max(1,Math.floor(history.length/300))===0||i===history.length-1).map(p=>p.equity)
  const low=Math.min(...values),high=Math.max(...values),span=high-low||1
  const path=values.map((v,i)=>`${i?"L":"M"}${(i/(values.length-1)*680+10).toFixed(2)},${(150-(v-low)/span*130).toFixed(2)}`).join(" ")
  return <section className="terminal-panel"><header className="terminal-panel-heading"><div><p className="terminal-kicker">REALIZED LIVE-STAGE PAPER OUTCOMES</p><h2>Paper equity by close sequence</h2></div><span className="terminal-tag">{history.length.toLocaleString()} retained points</span></header><svg className="w-full h-44 px-4" viewBox="0 0 700 170" role="img" aria-label={`Paper equity changed from ${values[0].toFixed(2)} to ${values.at(-1)!.toFixed(2)} in recorded close order`}><path d={path} fill="none" stroke="var(--terminal-accent)" strokeWidth="2" vectorEffect="non-scaling-stroke"/></svg><p className="terminal-ledger-note">Settlement sequence across correlated paper lanes; excludes unrealized P&amp;L and funding. This is separate from exchange account equity.</p></section>
}
