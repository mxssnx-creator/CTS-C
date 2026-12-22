// node --import tsx scripts/stage-audit.mjs INPUT_DIR PRESET OUTPUT_DIR [shard] [shards] [warmup days] [days per fold] [days before tape end]
// Each shard handles disjoint markets. Cross-market signals require processMarketCandles and are refused here.
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { TradingEngine, DEFAULT_ENGINE_SETTINGS, STEP_ENGINE_CATALOG } from '../core/engine.ts'
import { applyFlatSettings } from '../core/flat-settings.ts'
import { endEvidenceMinimum, tpEndFloor } from '../core/tp-end.ts'
import assert from 'node:assert/strict'
import {historicalPortedSignals,marketReferenceBars,newSignalState} from '../core/replay.ts'
import {ensembleUsesBtc} from '../shared/cts-indications/ensemble-sources.ts'
import {proofAudit} from './proof-audit.mjs'

const [input,preset,output,...args]=process.argv.slice(2)
const [index=0,workers=1,warmup=5,days=3,offset=0]=args.map(Number)
assert([index,workers,warmup,days,offset].every(Number.isSafeInteger)&&index>=0&&workers>index&&days>0&&warmup>=0&&offset>=0)
const files=readdirSync(input).filter(x=>/^[A-Z0-9]+-USDT\.json$/.test(x)).sort()
assert(files.length)
// Explicit independent oracle for full coordination fan-out studies.
const exportEnd=process.env.CTS_END_TAPES==='1'
const auditFanout=process.env.CTS_FULL_FANOUT==='1'
const coordDetail=process.env.CTS_COORD_DETAIL==='1'
const identity=(stage,id,coord,side)=>JSON.stringify([stage,id,coord,side])
const overrides=JSON.parse(readFileSync(preset,'utf8'))
// Offline control only. Keep the production Auto PF, costs, and sample rules.
class FixedFloorControl extends TradingEngine { stageMinimum(){return 1.10} }
const control=process.env.CTS_STAGE_CONTROL??'progressive'
assert(['progressive','fixed-1.10'].includes(control))
// Optional offline comparison. Record the outcome of every originally
// qualified entry, even when the added filter blocks promotion. The next
// decision therefore has fresh evidence after losses instead of freezing.
const widthGate=Number(process.env.CTS_LATER_SAMPLES??0)
assert(Number.isSafeInteger(widthGate) && widthGate>=0 && widthGate<=250)
const gateStages=widthGate?(process.env.CTS_LATER_STAGES??'base,main,real').split(','):[]
assert(new Set(gateStages).size===gateStages.length&&gateStages.every(s=>['base','main','real'].includes(s)))
class ForwardControl extends TradingEngine {
  signalTime=new WeakMap()
  signalCloses=new WeakMap()
  stageWindow(lane,stage,time,exact){
    const gate=super.stageWindow(lane,stage,time,exact)
    if(!lane||!gateStages.includes(stage)||lane.stage!==stage||!gate.qualified)return gate
    if(Number.isFinite(time))this.signalTime.set(lane,time)
    const tape=this.signalCloses.get(lane)??[]
    let profit=0,loss=0,count=0
    for(const [stamp,x]of tape){
      if(stamp>=time)continue
      profit+=Math.max(x,0);loss+=Math.max(-x,0)
      if(++count===widthGate)break
    }
    return count===widthGate&&profit>0&&profit>=gate.minPF*loss?gate:{...gate,qualified:false}
  }
  settleStudy(lane,t){
    if(this.signalTime.get(lane)!==t.openedAt)return
    const tape=this.signalCloses.get(lane)??[]
    tape.unshift([t.closedAt,t.netReturnPct])
    tape.length=Math.min(widthGate+1,tape.length)
    this.signalCloses.set(lane,tape)
  }
}
if(widthGate){
  assert(control==='progressive' && !process.env.CTS_STAGE_TAPES)
  for(const stage of gateStages){
    const w=overrides.strategyExecWindows?.[stage]
    const direct=w?.selected?.length===1 && ['long','short','last'].every(k=>w.selected[0][k]===0)
    const grid=w && !w.selected && JSON.stringify(w.long)==='[0]' && JSON.stringify(w.short)==='[0]' && JSON.stringify(w.last)==='[0]'
    assert(direct||grid,'Continuation control requires a direct upstream book')
  }
}
const Engine=widthGate?ForwardControl:control==='progressive'?TradingEngine:FixedFloorControl
const width=1440*(warmup+2*days)
mkdirSync(output,{recursive:true})
const stages=['base','main','real','exec','live']
const label=p=>p?[p.long,p.short*(p.shortPolarity==='negative'?-1:1),p.minimal*(p.minimalPolarity==='negative'?-1:1),p.pause??0,...(p.next?['n'+p.next]:[])].join('/'):'mirror'
const inc=(table,key,n=1)=>table[key]=(table[key]??0)+n
const near=(x,y)=>assert(Math.abs(x-y)<=1e-8*Math.max(1,Math.abs(y)),x+' != '+y)
function add(table,key,net,cash,cost=0){
  const r=table[key]??={post:0,g:0,l:0,cg:0,cl:0,fees:0,wins:0}
  r.post++; r.wins+=Number(net>0); r.g+=Math.max(0,net);r.l+=Math.max(0,-net)
  r.cg+=Math.max(0,cash);r.cl+=Math.max(0,-cash);r.fees+=cost
}
let end
const useBtc=process.env.CTS_BTC_REFERENCE==='1',auditProofs=process.env.CTS_PROOF_AUDIT==='1'
const btcReference=useBtc?JSON.parse(readFileSync(join(input,'BTC-USDT.json'),'utf8')).slice(-width-offset*1440,offset?-offset*1440:undefined):undefined
const referenceFrames=new Map()
for(const file of files.filter((_,i)=>i%workers===index)){
  const start=performance.now(),symbol=file.slice(0,-5),bars=JSON.parse(readFileSync(join(input,file),'utf8')).slice(-width-offset*1440,offset?-offset*1440:undefined)
  end??=bars.at(-1).timestamp
  assert(bars.length===width&&bars.every((b,i)=>b.timestamp===end-(width-i-1)*60000))
  const {settings}=applyFlatSettings({...DEFAULT_ENGINE_SETTINGS,symbols:[symbol],catalog:structuredClone(STEP_ENGINE_CATALOG)},overrides,{symbolCount:files.length,historyCandles:width})
  assert(settings.stageWindowScope==='context' && ['inherit','context'].includes(settings.microStageWindowScope))
  const engine=new Engine(settings)
  const groups=engine.signalsBySymbol.get(symbol).catalog.minute.ported
  assert(groups.every(g=>!g.usesReferences||useBtc&&g.ids.every(id=>!/pair-|market-/.test(id)||ensembleUsesBtc(id))), 'Reference-dependent signal requires synchronised replay or explicit lagged BTC-only reference')
  if(useBtc)assert(btcReference.length===bars.length&&btcReference.every((b,i)=>b.timestamp===bars[i].timestamp))
  const proofChecks=auditProofs?proofAudit(engine):undefined
  const minStageSamples=settings.stageMinSamples, split=end-days*86400000, first=split-days*86400000
  const rows={},laneRows={},baseSets=[],decisions={},validated={},counts={},funnel={},inventory={},symbolsByStep={},opened=new Set()
  const tapes=process.env.CTS_STAGE_TAPES==='1'?{}:undefined
  if(tapes)assert(!settings.coordinations.axis.enabled&&!settings.coordinations.dca.enabled&&!settings.coordinations.block.enabled&&!settings.coordinations.relate.enabled,'Use one Normal coordination per projected tape')
  const endTapes=exportEnd?{}:undefined, endSignals=new Map()
  if(exportEnd){
    assert(control==='progressive' && !widthGate && !tapes && !auditFanout)
    assert(!settings.coordinations.axis.enabled&&!settings.coordinations.dca.enabled&&!settings.coordinations.block.enabled&&!settings.coordinations.relate.enabled)
    assert(settings.maxSamples>=100 && settings.catalog.strategyNormalEnabled!==false)
    assert(!settings.catalog.adaptiveSetTiming && !settings.catalog.cashPfGates && !settings.stageEdgeEnabled)
    assert(overrides.strategyExecWindows.exec.selected.every(row=>!row.next))
    assert(engine.configs.every(c=>c.exitMode==='fixed' && !c.execProfile))
  }
  const coordinationDetail=coordDetail?{}:undefined, allocations=coordDetail?new Map():undefined, fundedEvents=coordDetail?[]:undefined, validatedCoordination=coordDetail?{}:undefined
  let checked=0,peak=0,balance=0,drawdown=0
  const promoted=new Set()
  engine.observeStageDecisions(({stage,reason,timestamp,configId,coordination,direction})=>{
    if(exportEnd&&stage==='exec'&&reason==='qualified')
      endSignals.set(identity(stage,configId,coordination,direction),timestamp)
    if(auditFanout&&reason==='qualified'&&stage!=='exec')promoted.add(identity(stage,configId,coordination,direction))
    if(timestamp>first)inc(decisions,[Number(timestamp>split),stage,reason].join('|'))
    assert(reason!=='capacity'&&reason!=='lineage')
  })
  const check=(p,t)=>{
    assert(p.qualified && p.checkedAt===t && p.required===p.count && p.count>0 && p.pfSampleCount>=minStageSamples)
    assert(Number.isFinite(p.profitFactor)&&p.profitFactor>=p.minPF&&p.minPF>=1)
    if(settings.stageEdgeEnabled)assert(p.edge.count>=12&&p.edge.profit>=p.minPF*p.edge.loss&&p.edge.profit>0)
  }
  engine.observeStageCloses(t=>{
    proofChecks?.close(t)
    const lane=engine.state.lanes[t.laneId],c=lane.config,stage=t.stage
    if(widthGate)engine.settleStudy(lane,t)
    const gross=t.fills.reduce((sum,f)=>sum+(t.exitPrice-f.price)*f.quantity,0)*(t.direction==='long'?1:-1)
    assert(t.cost>=0 && t.notional>0 && lane.symbol===symbol && lane.stage===stage)
    near(gross-t.cost,t.netPnl);near(100*t.netPnl/t.notional,t.netReturnPct)
    if(stage!=='base'){
      assert(t.parentPositionId && t.admission.length===stages.indexOf(stage))
      for(const [i,p] of t.admission.entries()){
        const a=engine.state.lanes[p.laneId]
        check(p,t.openedAt)
        assert(a.stage===stages[i]&&a.direction===lane.direction&&a.symbol===symbol&&a.config.branch.geometryId===c.branch.geometryId)
        const ancestor=c.branch.ancestors[i]
        assert(ancestor?ancestor.configId===a.configId&&ancestor.coordination===a.coordination:stage==='live'&&a.configId===lane.configId&&a.coordination===lane.coordination)
      }
    }
    if(tapes && stage!=='live' && !lane.calculationOnly){
      const tape=tapes[JSON.stringify([stage,t.configId,t.direction])]??=[]
      tape.push([(t.openedAt-bars[0].timestamp)/60000,(t.closedAt-bars[0].timestamp)/60000,t.netReturnPct,t.notional])
    }
    if(t.executed && (stage==='exec'||stage==='live')){
      const proof=t.executionProof
      const exec=stage==='exec'?lane:engine.state.lanes[proof?.laneId]
      assert(proof&&exec?.stage==='exec'&&proof.laneId===exec.id)
      assert(proof.checkedAt===t.openedAt&&engine.validGateProof(proof,exec.config,'exec',engine.stageScope(exec.config)))
      assert(!settings.execEndWindow||proof.endGate?.qualified&&proof.continuation?.qualified)
      if(settings.execEndWindow){
        const e=proof.endGate,live=proof.continuation
        assert(e.pfSampleCount>=Math.max(e.required,endEvidenceMinimum(settings,c,'exec'))&&e.profitFactor>=tpEndFloor(settings,c,'exec'))
        assert(live.pfSampleCount>=Math.max(live.required,endEvidenceMinimum(settings,c,'live'))&&live.profitFactor>=tpEndFloor(settings,c,'live'))
      }
      if(stage==='live')assert.deepEqual(proof,t.admission.at(-1))
    }
    if(endTapes && stage==='exec'){
      const id=identity(stage,c.id,t.coordination,t.direction)
      const gate=endSignals.get(id)===t.openedAt
      if(gate)endSignals.delete(id)
      const tape=endTapes[id]??={tpStep:c.tpStep,range:c.range,
        floor:engine.stageMinimum(c,'exec'),autoPfPolicy:c.autoPfPolicy,autoPfFloor:c.autoPfFloor,
        maxWindowDrawdownPct:c.maxWindowDrawdownPct,trades:[]}
      tape.trades.push([t.openedAt,t.closedAt,t.netReturnPct,t.netPnl,Number(gate),Number(!!t.progressionProof),Number(!!t.executed)])
    }
    const reserved=allocations?.get(t.id)
    if(allocations){
      assert(reserved?.budget>0)
      allocations.delete(t.id)
      if(reserved.ceiling!==undefined)assert(t.notional<=reserved.budget*reserved.ceiling+1e-8,'Reserved coordination budget exceeded')
    }
    checked++
    if(t.progressionProof){
      check(t.progressionProof,t.openedAt)
      assert(t.progressionProof.laneId===lane.id)
      inc(counts,stage)
    }
    if(t.openedAt<=first||t.openedAt<=split&&t.closedAt>split)return
    const fold=Number(t.openedAt>split),prefix=fold+'|'+stage+'|'
    const record=key=>add(rows,prefix+key,t.netReturnPct,t.netPnl,t.cost)
    record('all')
    if(coordinationDetail){
      const suffix=[t.coordination,c.range,c.tpStep].join('/')
      const addDetail=cohort=>{
        const key=prefix+cohort+'/'+suffix
        add(coordinationDetail,key,t.netReturnPct,t.netPnl,t.cost)
        const r=coordinationDetail[key]
        r.adds=(r.adds??0)+t.fills.length-1
        r.orders=(r.orders??0)+t.fills.length+1
        r.maxBudgetMultiple=Math.max(r.maxBudgetMultiple??0,t.notional/reserved.budget)
      }
      addDetail('all')
      if(t.progressionProof||stage==='live')addDetail('later')
      if(t.executed)addDetail('funded')
      if(t.executed&&stage==='exec')fundedEvents.push([t.closedAt,t.netPnl,t.netReturnPct,c.range,c.tpStep,t.coordination,t.fills.length+1])
    }
    if(t.progressionProof||stage==='live'){
      record('later')
      record('tp/'+c.tpStep)
      record('coord/'+t.coordination)
      record('source/'+(c.indicationSourceId??c.type))
      record('source-tp/'+(c.indicationSourceId??c.type)+'/'+c.tpStep)
      record('window/'+label(c.branch.windows[stage]))
      record('tp-window/'+c.tpStep+'/'+label(c.branch.windows[stage]))
      record('range/'+c.range)
      if(stage==='base')add(laneRows,[fold,stage,c.id,t.direction,t.coordination].join('|'),t.netReturnPct,t.netPnl,t.cost)
    }
    if(t.executed){
      record('funded')
      record('funded-tp/'+c.tpStep)
      record('funded-source/'+(c.indicationSourceId??c.type))
      record('funded-source-tp/'+(c.indicationSourceId??c.type)+'/'+c.tpStep)
      record('funded-path/'+c.tpStep+'/'+stages.slice(0,4).map(s=>label(c.branch.windows[s])).join(':'))
      if(stage==='exec'){
        const id=[t.direction,t.openedAt,t.closedAt].join('/')
        if(!opened.has(id)){record('distinct');opened.add(id)}
        inc(symbolsByStep,c.tpStep)
        if(fold){balance+=t.netPnl;peak=Math.max(balance,peak);drawdown=Math.max(drawdown,peak-balance)}
      }
    }
  })
  const eventObserver=coordDetail?ev=>{
    proofChecks?.event(ev)
    if(ev.type!=='opened')return
    const l=engine.state.lanes[ev.laneId],p=l.open,policy=p.sizing
    assert(policy?.baseBudget>0)
    const ceiling=l.coordination==='dca'&&policy.dca.budgetMode==='shared'?1:
      l.coordination==='block'&&policy.block.behavior!=='rounds'?(policy.block.mode==='shared'?1:policy.block.pyramidBudgetCap):undefined
    allocations.set(p.id,{budget:policy.baseBudget,ceiling})
  }:proofChecks?.event
  const options={eventLimit:0,allowExecution:false,eventObserver}
  if(useBtc && groups.some(g=>g.usesReferences)){
    const prepared=new Map(),source=engine.signalsBySymbol.get(symbol)
    for(const g of groups){
      const state=engine.state.signals[source.portedKeys.get(g.minutes)]??=newSignalState()
      let ref=referenceFrames.get(g.minutes)
      if(!ref){ref=marketReferenceBars(undefined,btcReference,g.minutes);referenceFrames.set(g.minutes,ref)}
      prepared.set(g.minutes,historicalPortedSignals(state,bars,g.minutes,g.ids,symbol,[{symbol:'BTC-USDT',bars:ref}]))
    }
    engine.processObservedCandles(symbol,bars,options,prepared)
  }else engine.processCandles(symbol,bars,options)
  const snap=engine.snapshot({positionLimit:0,sharedReadOnly:true})
  const proofAuditTotals=proofChecks?.finish(snap)
  const parents=new Map()
  for(const l of snap.lanes){
    const lane=engine.state.lanes[l.id],stage=l.stage
    const key=[stage,l.coordination,label(lane.config.branch?.windows?.[stage])].join('|')
    const entry=inventory[key]??={sets:0,closed:0,validated:0}
    entry.sets++;entry.closed+=lane.closedCount
    if(stage!=='base'){
      const id=lane.parentProof.at(-1).laneId
      const children=parents.get(id)??new Set()
      assert(!children.has(key));children.add(key);parents.set(id,children)
    }
    if(!l.validated)continue
    entry.validated++
    const min=stage==='live'&&settings.execEndWindow?endEvidenceMinimum(settings,lane.config,'live'):minStageSamples
    assert(l.profit>0&&l.loss>=0&&l.profit+1e-10>=l.loss*l.minPF&&l.pfSampleCount>=min)
    const v=validated[stage]??={sets:0,g:0,l:0,min:Infinity,max:0,samples:0}
    v.sets++;v.g+=l.profit;v.l+=l.loss;v.samples+=l.pfSampleCount;v.min=Math.min(v.min,l.minPF);v.max=Math.max(v.max,l.minPF)
    if(validatedCoordination){
      const key=[stage,l.coordination,lane.config.range,lane.config.tpStep].join("/")
      const r=validatedCoordination[key]??={sets:0,g:0,l:0,samples:0,min:Infinity,max:0}
      r.sets++;r.g+=l.profit;r.l+=l.loss;r.samples+=l.pfSampleCount;r.min=Math.min(r.min,l.minPF);r.max=Math.max(r.max,l.minPF)
    }
    if(stage==='base')baseSets.push({config:l.configId,coordination:l.coordination,side:l.direction,id:l.id,count:l.pfSampleCount,profit:l.profit,loss:l.loss,floor:l.minPF})
  }
  if(auditFanout){
    for(const l of snap.lanes){
      const stage={base:'main',main:'real',real:'exec'}[l.stage]
      if(!stage)continue
      const eligible=promoted.delete(identity(l.stage,l.configId,l.coordination,l.direction))
      const expected=new Set()
      if(eligible){
        const {tpStep}=engine.state.lanes[l.id].config
        for(const row of overrides.strategyExecWindows[stage].selected){
          if(row.tpStep!=null&&row.tpStep!==tpStep)continue
          const window=label({...row,minimal:row.last})
          for(const coord of ['normal','axis','block','dca','relate'])expected.add([stage,coord,window].join('|'))
        }
        assert(expected.size>0)
      }
      assert.deepEqual(parents.get(l.id)??new Set(),expected,l.id)
    }
    assert.equal(promoted.size,0)
  }
  for(const [id,children] of parents)inc(funnel,engine.state.lanes[id].stage+'|'+children.size)
  for(const s of snap.stages){
    assert.equal(s.postStage?.closed??0,counts[s.stage]??0)
    assert.equal(s.validatedWindow.sets,validated[s.stage]?.sets??0)
    near(s.validatedWindow.profit,validated[s.stage]?.g??0);near(s.validatedWindow.loss,validated[s.stage]?.l??0)
  }
  for(const f of [0,1])for(const field of ['post','g','l','cg','cl'])near(rows[f+'|exec|funded']?.[field]??0,rows[f+'|live|funded']?.[field]??0)
  const sources=Object.fromEntries(engine.configs.map(c=>[c.id,c.indicationSourceId??c.type]))
  const data={symbol,control,...(proofAuditTotals?{proofAudit:proofAuditTotals}:{}),...(useBtc?{reference:"BTC preceding completed bar"}:{}),...(widthGate?{widthGate,gateStages}:{}),offset,sources,end,warmup,days,split,minStageSamples,plan:overrides,checked,baseSets,laneRows,rows,decisions,validated,funnel,inventory,symbolsByStep,drawdown,
    catalogCount:snap.catalogCount,costPct:engine.configs[0].roundTripCostPct,elapsed:performance.now()-start,peakKb:process.resourceUsage().maxRSS}
  if(snap.stages.find(row=>row.stage==='exec')?.endValidation)Object.assign(data,{endValidation:snap.stages.find(row=>row.stage==='exec').endValidation})
  if(coordDetail)Object.assign(data,{coordinationDetail,validatedCoordination,fundedEvents})
  if(endTapes)Object.assign(data,{endTapes})
  if(tapes)Object.assign(data,{tapes,coord:'normal',warmup:warmup*1440,split:(warmup+days)*1440,
    candleCount:width,firstClose:bars[0].timestamp,geometries:engine.configs.map(c=>c.id),lookbacks:settings.catalog.strategySignalPeriods,
    endWindow:settings.execEndWindow,autoPf:settings.catalog.autoPfEnabled})
  writeFileSync(join(output,file),JSON.stringify(data))
  console.log(symbol,checked,Math.round(data.elapsed),snap.catalogCount)
}
