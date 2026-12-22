import assert from "node:assert/strict"
import {test} from "node:test"
import {TradingEngine,DEFAULT_ENGINE_SETTINGS,validateEngineSettings} from "../core/engine"
import {checkCoordinationTuning} from "../core/coordination-tuning"
import {flatEngineSettings,hydrate,validateConfiguration} from "../core/settings-schema"
import {applyFlatSettings} from "../core/flat-settings"
import {DEFAULT_RELATE,relateAllocation,relateLevelEvidence} from "../core/relate"
import type {Candle,StrategyConfig,PaperPosition} from "../core/types"

const symbol="BTC-USDT"
const bars:Candle[]=Array.from({length:500},(_,i)=>{
 const close=100+5*Math.sin(i/9)
 return {timestamp:1790000040000+i*60000,open:close,high:close,low:close,close,volume:100}
})
const auto={enabled:true,lastN:10,minSamples:3,minPF:1.05}
const tuning=[
 {range:"Micro",tpStep:1,dca:{steps:2,budgetMode:"shared",distanceSlRatio:.2,multiplier:.5},block:{steps:1,ratio:.25,mode:"shared",triggerTpRatio:.4},axis:{previous:5,last:2,outcome:"positive"},relate:{evidenceMode:"level",auto:{...auto,confidence:1,inherit:false}}},
 {range:"Micro",tpStep:2,dca:{steps:1,budgetMode:"shared",distanceSlRatio:.4,multiplier:1}}
]
function make(){
 return validateEngineSettings({symbols:[symbol],catalog:{strategyGeometry:"steps",strategyEnabledRanges:["Micro"],strategyRangeTpSteps:{Micro:[1,2]},strategyRangeSlSteps:{Micro:[3]},strategyIndicationTypes:["MA_Cross"],strategyExitModes:["fixed"],strategyCoordinationTuning:tuning},
   coordinations:{...DEFAULT_ENGINE_SETTINGS.coordinations,relate:{...DEFAULT_RELATE,enabled:true}}})
}
test("exact range/TP policies round-trip, reject invalid/duplicate geometries and cannot toggle a global switch",()=>{
 assert.throws(()=>checkCoordinationTuning([...tuning,tuning[0]]),/Duplicate/)
 assert.throws(()=>checkCoordinationTuning([{range:"Micro",tpStep:7,dca:{steps:2}}]),/geometry/)
 assert.throws(()=>checkCoordinationTuning([{range:"Micro",tpStep:1,dca:{enabled:true}}]),/tuning/)
 assert.throws(()=>checkCoordinationTuning([{range:"Micro",tpStep:1,dca:{distanceSlRatio:1}}]),/DCA stop distance/)
 assert.throws(()=>checkCoordinationTuning([{range:"Micro",tpStep:1,block:{pyramidBudgetCap:.5}}]),/budget cap/)
 assert.throws(()=>checkCoordinationTuning([{range:"Micro",tpStep:1,relate:{evidenceMode:"pool"}}]),/evidence mode/)
 const settings=make(),flat=flatEngineSettings(settings,{symbolCount:1,historyCandles:300})
 assert.deepEqual(validateConfiguration(flat).strategyCoordinationTuning,tuning)
 assert.deepEqual(hydrate({strategyCoordinationTuning:JSON.stringify(tuning)}).strategyCoordinationTuning,tuning)
 const result=applyFlatSettings(settings,{strategyCoordinationTuning:[]},{symbolCount:1,historyCandles:300})
 assert.deepEqual(result.settings.catalog.strategyCoordinationTuning,[])
})
test("exact DCA risk budgets and distances survive restart and changing one step retires only that DCA cohort",()=>{
 const settings=make(),engine=new TradingEngine(settings)
 let first
 for(const candle of bars){
   engine.processCandles(symbol,[candle])
   first=engine.snapshot({laneLimit:0}).positions.find(p=>p.coordination==="dca"&&p.stage==="base"&&engine.exportState().lanes[p.laneId].config.tpStep===1)
   if(first)break
 }
 assert.ok(first)
 const state=engine.exportState(),pos=state.lanes[first.laneId].open!
 assert.equal(pos.sizing!.dca.distancePct,pos.stopLossPct*.2)
 assert.equal(pos.notional,pos.sizing!.baseBudget/2)
 const sign=pos.direction==="long"?1:-1
 const p1=pos.entryPrice*(1-sign*(pos.sizing!.dca.distancePct+.002)/100)
 const restored=TradingEngine.fromSerialized(engine.serializeState())
 restored.processTick(symbol,p1,pos.openedAt+1000)
 const p2=p1*(1-sign*(pos.sizing!.dca.distancePct+.002)/100)
 restored.processTick(symbol,p2,pos.openedAt+2000)
 const after=restored.exportState().lanes[first.laneId].open!
 assert.equal(after.fills.length,3)
 assert.ok(Math.abs(after.notional-after.sizing!.baseBudget)<1e-10)
 assert.ok(Math.abs(after.fills.reduce((n,f)=>n+f.price*f.quantity,0)-after.notional)<1e-10)
 assert.ok(Math.abs(after.entryPrice*after.quantity-after.notional)<1e-10)
 engine.processCandles(symbol,bars)
 const configs=engine.exportState().lanes
 const before=engine.snapshot().lanes.filter(l=>l.current)
 const changed=structuredClone(settings.catalog.strategyCoordinationTuning) as typeof tuning
 changed[0].dca!.distanceSlRatio=.3
 engine.updateSettings({catalog:{...settings.catalog,strategyCoordinationTuning:changed}})
 const later=new Map(engine.snapshot().lanes.map(l=>[l.id,l]))
 assert.ok(before.some(l=>l.coordination==="dca"&&configs[l.id].config.tpStep===1))
 assert.ok(before.some(l=>l.coordination==="dca"&&configs[l.id].config.tpStep===2))
 for(const l of before) assert.equal(later.get(l.id)!.current,!(l.coordination==="dca"&&configs[l.id].config.tpStep===1),l.id)
})
test("Relate level evidence matches only earlier matching streaks and does not inherit a sibling's good history",()=>{
 const policy={...DEFAULT_RELATE,enabled:true,steps:3,ratio:.4,stepMode:"loss" as const,evidenceMode:"level" as const,auto:{...auto,confidence:0,inherit:true}}
 // Every level-one entry loses. Highly profitable level-zero outcomes must
 // not approve the next actual level-one raise.
 const chronological=[1,-.1,-.2,2,1,-.1,-.2,2,1,-.1,-.2,2,1,-.1]
 const tape=chronological.slice().reverse()
 assert.deepEqual(relateLevelEvidence(tape,policy,tape.length),{level:1,returns:[-.2,-.2,-.2]})
 const config={takeprofit:.01,stoploss:.004} as StrategyConfig
 assert.equal(relateAllocation(tape,config,policy,tape.length,[4,4,4]),1)
 const wins=[1,-.1,.8,1,-.1,.8,1,-.1,.8,1,-.1].reverse()
 assert.equal(relateAllocation(wins,config,policy,wins.length),1.4)
 assert.equal(relateAllocation(wins,config,policy,0),1,"untimed imported data does not qualify")
 assert.equal(relateAllocation([-1,-1,-1],config,policy,3),1,"truncated loss streak has unknown level")
})

test("quantity-based additions retain the configured ratio at changed prices and shared notional is capped",()=>{
 const settings=make()
 const rows=structuredClone(settings.catalog.strategyCoordinationTuning) as any[]
 rows[0].dca.addBasis="quantity";rows[0].dca.steps=1
 const engine=new TradingEngine({...settings,catalog:{...settings.catalog,strategyCoordinationTuning:rows}})
 let p
 for(const candle of bars){
   engine.processCandles(symbol,[candle])
   const state=engine.exportState()
   p=Object.values(state.lanes).find(l=>l.stage==="base"&&l.coordination==="dca"&&l.direction==="long"&&l.config.tpStep===1&&l.open)?.open
   if(p)break
 }
 assert.ok(p)
 const price=p.entryPrice*(1-(p.sizing!.dca.distancePct+.002)/100)
 engine.processTick(symbol,price,p.openedAt+1000)
 const after=Object.values(engine.exportState().lanes).find(l=>l.open?.id===p!.id)!.open!
 assert.equal(after.fills.length,2)
 assert.equal(after.fills[1].quantity,after.fills[0].quantity*.5)
 assert.ok(after.notional<=after.sizing!.baseBudget)
})

test("per-TP stage choices expand all requested enabled coordinations, independently of sibling TP",async()=>{
 const {ParentBranches}=await import("../core/stage-branches")
 const {generateEngineCatalog}=await import("../core/catalog")
 const settings=make()
 const rows=structuredClone(settings.catalog.strategyCoordinationTuning) as any[]
 rows[0].stages={base:["normal"],real:["block","axis","relate"],exec:["dca"]}
 rows[1].stages={base:["normal","dca"],real:["normal","dca"],exec:["normal","relate"]}
 const catalog={...settings.catalog,strategyCoordinationTuning:rows}
 const plan=new ParentBranches(catalog,true),configs=generateEngineCatalog({...settings,catalog})
 const a=configs.find(x=>x.tpStep===1)!,b=configs.find(x=>x.tpStep===2)!
 assert.deepEqual(plan.baseChoices(a),["normal"])
 assert.deepEqual(plan.baseChoices(b),["normal","dca"])
 assert.deepEqual(plan.choices("real","normal",a),["block","axis","relate"])
 assert.deepEqual(plan.choices("real","normal",b),["normal","dca"])
 assert.deepEqual(plan.choices("exec","normal",a),["dca"])
 assert.deepEqual(plan.choices("exec","normal",b),["normal","relate"])
})

test("parent Axis is only available to verified parent branches and uses its own ancestor rather than a Normal sibling",()=>{
 const settings=make(),tuning=structuredClone(settings.catalog.strategyCoordinationTuning) as any[]
 tuning[0].axis.reference="parent"
 assert.throws(()=>validateEngineSettings({...settings,catalog:{...settings.catalog,strategyCoordinationTuning:tuning}}),/requires Exec branches/)
 // Runtime branch oracle is verified on full historical cohorts by stage-audit.
 const next=validateEngineSettings({...settings,stageGateMode:"exec-branches",catalog:{...settings.catalog,strategyCoordinationTuning:tuning}})
 assert.equal((next.catalog.strategyCoordinationTuning as any[])[0].axis.reference,"parent")
})

test("shared quantity budgets reserve upward-price headroom for both long Block and short DCA",()=>{
 for(const [coord,direction] of [["block","long"],["dca","short"]] as const){
  const settings=make(),rows=structuredClone(settings.catalog.strategyCoordinationTuning) as any[]
  rows[0][coord].addBasis="quantity";rows[0][coord].steps=1
  const engine=new TradingEngine({...settings,catalog:{...settings.catalog,strategyCoordinationTuning:rows}})
  let position:PaperPosition|undefined
  for(const candle of bars){
   engine.processCandles(symbol,[candle])
   position=Object.values(engine.exportState().lanes).find(l=>l.stage==="base"&&l.coordination===coord&&l.direction===direction&&l.config.tpStep===1&&l.open)?.open
   if(position)break
  }
  assert.ok(position)
  const move=coord==="block"?position.takeProfitPct*.41:position.sizing!.dca.distancePct+.002
  engine.processTick(symbol,position.entryPrice*(1+move/100),position.openedAt+1000)
  const after:PaperPosition=Object.values(engine.exportState().lanes).find(l=>l.open?.id===position!.id)!.open!
  assert.equal(after.fills.length,2,coord+" must not lose adds merely because price rises")
  assert.equal(after.fills[1].quantity,after.fills[0].quantity*(coord==="block"?.25:.5))
  assert.ok(after.notional<=after.sizing!.baseBudget+1e-10)
 }
})

test("coordination reporting separates validated windows, realized forward results and cash-sized funding",()=>{
 const settings=make()
 const selected=[{long:0,short:0,last:0}]
 const catalog={...settings.catalog,strategyExecWindows:Object.fromEntries(["base","main","real","exec"].map(stage=>[stage,{selected}])),
   strategyCoordinationTuning:[],cashPfGates:true,
   strategyTrendDcaEnabled:false,strategySarDcaEnabled:false,strategyRsiContinuationDcaEnabled:false,
   strategyBreakoutContinuationDcaEnabled:false,strategyTrendRecoveryDcaEnabled:false,
   strategyBreakoutRecoveryDcaEnabled:false,strategySar04DcaEnabled:false,
   strategyActivityMomentumDcaEnabled:false,strategyInverseRecoveryDcaEnabled:false}
 const engine=new TradingEngine({...settings,catalog,stageGateMode:"exec-branches",stageMinSamples:3,execEndWindow:0})
 engine.processCandles(symbol,bars)
 const snapshot=engine.snapshot({includeCoordinationStats:true,laneLimit:0,positionLimit:0})
 for(const stage of snapshot.stages){
  const rows=snapshot.coordinationStats.filter(r=>r.stage===stage.stage)
  assert.equal(rows.reduce((n,r)=>n+r.validated.sets,0),stage.validatedWindow?.sets??0)
  assert.equal(rows.reduce((n,r)=>n+r.later.closed,0),stage.stage==="live"?stage.continuation?.closed??0:stage.postStage?.closed??0)
  for(const row of rows){
   if(row.validated.sets)assert.ok(row.validated.profitFactor>=row.validated.minPF!)
   assert.equal(row.later.cashPF.samples,row.later.closed)
  }
 }
 assert.ok(snapshot.coordinationStats.some(r=>r.later.closed>0))
})
