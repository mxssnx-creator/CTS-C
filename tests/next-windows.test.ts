import assert from "node:assert/strict"
import {test} from "node:test"
import {DEFAULT_ENGINE_SETTINGS as defaults, TradingEngine, windowMetrics} from "../core/engine"
import {checkExecWindows, EXEC_EVALUATION_STAGES, execBlockPolicy, researchWindows, signedWindow, type SelectedWindow} from "../core/last-n-grid"
import {generateStrategyCatalog} from "../core/catalog"
import {ParentBranches} from "../core/stage-branches"
import {compactLaneV4,expandLaneV4} from "../core/lane-checkpoint-codec"
import {blockPolicyKey,checkBlockPolicy} from "../shared/cts-lastn/blocks"

const direct=signedWindow(0,0,0)
const next=(last:number,n:number)=>signedWindow(10,0,last,0,n)
const all=[1,2,3,4,5].flatMap(n=>[1,2,3,4,5,-1,-2,-3,-4,-5].map(last=>next(last,n)))
const windows=(selection:SelectedWindow[])=>checkExecWindows(Object.fromEntries(
  EXEC_EVALUATION_STAGES.map(stage=>[stage,{selected:selection}])))

test("signed Last and Next retain all 50 identities under every parent on restore",()=>{
  const strategyExecWindows=windows([direct,...all,signedWindow(10,0,1,1),...all])
  const plan=new ParentBranches({strategyExecWindows},true)
  const restored=new ParentBranches({strategyExecWindows},true)
  const geometry=generateStrategyCatalog("next-test",{strategyIndicationTypes:["MA_Cross"],strategySignalPeriods:[20],strategyTpSteps:[3],strategySlRatios:[1],strategyExitModes:["fixed"],strategyEnabledRanges:["Micro"]})[0]
  let parent=geometry
  for(const stage of EXEC_EVALUATION_STAGES){
    const choices=plan.variants(parent,stage==="base"?undefined:"normal",stage)
    assert.equal(choices.length,52)
    assert.equal(new Set(choices.map(c=>c.id)).size,52)
    assert.equal(new Set(choices.map(c=>blockPolicyKey(c.branch!.windows![stage]!))).size,52)
    for(const c of choices)assert.equal(restored.restore(c,geometry,()=>true)?.id,c.id)
    parent=choices.find(c=>c.branch!.windows![stage]!.next===4)!
    assert.equal(researchWindows(stage,false,true).filter(w=>w.next).length,stage==="base"?1500:900)
  }
  for(const n of [0,-1,6,2.4,NaN,"2",true,null]){
    assert.throws(()=>windows([{...next(1,1),next:n as number}]))
    assert.throws(()=>checkBlockPolicy({...execBlockPolicy(10,0,1),next:n as number}))
  }
  assert.throws(()=>windows([{...direct,next:1}]))
  assert.throws(()=>windows([{...next(1,1),pause:1}]))
})

function engine(rows:SelectedWindow[],end=0){
  return new TradingEngine({...defaults,symbols:["BTC-USDT"],stageGateMode:"exec-branches",stageWindowScope:"context",
    execEndWindow:end,stageMinPF:{base:1,main:1,real:1},
    coordinations:{axis:{...defaults.coordinations.axis,enabled:false},block:{...defaults.coordinations.block,enabled:false},
      dca:{...defaults.coordinations.dca,enabled:false},relate:{...defaults.coordinations.relate!,enabled:false}},
    catalog:{...defaults.catalog,strategyEnabledRanges:["Micro"],strategyIndicationTypes:["Trend"],
      strategySignalPeriods:[10],strategyTpSteps:[3],strategySlRatios:[1],strategyExitModes:["fixed"],autoPfEnabled:false,
      strategyExecWindows:windows(rows)}})
}
function tick(e:TradingEngine,i:number,loss=false){
  const close=100*1.004**i,timestamp=1790000000000+i*60000
  e.processCandles("BTC-USDT",[{timestamp,open:close,high:close,low:close,close,volume:1}],{eventLimit:0,allowExecution:false})
  e.processTick("BTC-USDT",close*(loss?.98:1.02),timestamp+1000)
}

test("Next spends once per eligible parent, locks a sustained signal, keeps sampling and restarts exactly",()=>{
  const e=engine([direct,...[1,2,3,4,5].map(n=>next(1,n))])
  let resumed:TradingEngine|undefined
  for(let i=0;i<120;i++){
    tick(e,i)
    if(resumed)tick(resumed,i)
    else if(Object.values(e.exportState().lanes).some(l=>l.nextLeft===4)){
      const sample=Object.values(e.exportState().lanes).find(l=>l.nextLeft===4)!
      assert.equal(expandLaneV4(compactLaneV4(sample),sample.id,sample.config).nextLeft,4)
      e.snapshot();e.snapshot()
      assert.equal(e.exportState().lanes[sample.id].nextLeft,4)
      resumed=TradingEngine.fromSerialized(e.serializeState())
    }
  }
  assert.ok(resumed)
  const view=(source:TradingEngine)=>Object.values(source.exportState().lanes).map(l=>[l.id,l.closedCount,l.nextLeft,l.postStage?.closed]).sort()
  assert.deepEqual(view(resumed),view(e))
  for(const stage of EXEC_EVALUATION_STAGES){
    const own=Object.values(e.exportState().lanes).filter(l=>l.stage===stage && l.direction==="long" && l.config.branch)
    for(const n of [1,2,3,4,5]){
      const sibling=own.find(l=>l.config.branch!.windows![stage]!.next===n && l.closedCount>30)
      assert.ok(sibling,stage+" "+n)
      assert.equal(sibling.nextLeft,0)
      assert.equal(sibling.postStage?.closed,n)
    }
  }
  const invalid=e.exportState()
  Object.values(invalid.lanes).find(l=>l.nextLeft===0)!.nextLeft=6
  assert.throws(()=>TradingEngine.fromSerialized(JSON.stringify(invalid)),/Next checkpoint/)
})

test("negative Last can release multiple following positions and rearm after a new loss",()=>{
  const e=engine([direct,next(-1,3)])
  const observed=new Map<string,number[]>()
  e.observeStageDecisions(({stage,reason,direction,configId})=>{
    if(direction!=="long"||!reason.startsWith("next-"))return
    const key=stage+configId, runs=observed.get(key)??[]
    if(reason==="next-start")runs.push(1)
    if(reason==="next-continue")runs[runs.length-1]++
    observed.set(key,runs)
  })
  for(let i=0;i<180;i++)tick(e,i,i%25===24)
  for(const stage of EXEC_EVALUATION_STAGES){
    const runs=[...observed].filter(([key])=>key.startsWith(stage)).map(([,r])=>r)
    assert.ok(runs.some(r=>r.filter(count=>count===3).length>=2),stage)
    assert.ok(runs.every(r=>r.every(n=>n>=1&&n<=3)))
  }
})

test("a retained Last trigger cannot waive current Long, Short, net PF or the evidence minimum",()=>{
  const p=execBlockPolicy(10,4,1,"positive","negative",undefined,undefined,5)
  const config=generateStrategyCatalog("next-test",{strategyIndicationTypes:["MA_Cross"],strategySignalPeriods:[20],strategyTpSteps:[3],strategySlRatios:[1],strategyExitModes:["fixed"],strategyEnabledRanges:["Micro"]})[0]
  const check=(samples:number[])=>windowMetrics({samples,closedCount:samples.length,config},15,1.3,p,undefined,16)
  const valid=Array(16).fill(1)
  assert.equal(check(valid).qualified,false)
  assert.equal(check(valid).nextEligible,true)
  assert.equal(check(valid.slice(1)).nextEligible,false)
  assert.equal(check(valid.map((x,i)=>i===1?-4:x)).nextEligible,false)
  assert.equal(check(valid.map((x,i)=>i===9?-10:x)).nextEligible,false)
  assert.equal(check(valid.map((x,i)=>i===15?-15:x)).nextEligible,false)
})

test("every eligible parent expands its own TP rules, independent of coordination and cache order",()=>{
  const strategyExecWindows=windows([direct,{...next(-1,2),tpStep:3},{...signedWindow(10,0,1,1),tpStep:4}])
  const plan=new ParentBranches({strategyExecWindows},true)
  const template=generateStrategyCatalog("fanout",{strategyIndicationTypes:["MA_Cross"],strategySignalPeriods:[20],strategyTpSteps:[3],strategySlRatios:[1],strategyExitModes:["fixed"],strategyEnabledRanges:["Micro"]})[0]
  for(const tpStep of [4,3,5]){
    const geometry={...template,id:"tp"+tpStep,tpStep,stepUnitPct:.1}
    const width=tpStep===5?1:2
    let parents=[...plan.variants(geometry,undefined,"base")]
    assert.equal(parents.length,width)
    for(const stage of ["main","real","exec"] as const){
      const children=parents.flatMap(parent=>(["normal","axis","block","dca","relate"] as const).flatMap(coord=>{
        const rows=plan.variants(parent,coord,stage)
        assert.equal(rows,plan.variants(parent,coord,stage))
        assert.equal(rows.length,width)
        for(const row of rows){
          assert.deepEqual(row.branch!.ancestors.at(-1),{configId:parent.id,coordination:coord})
          const rule=row.branch!.windows![stage]!
          assert.ok(!rule.next||tpStep===3)
          assert.ok(!rule.pause||tpStep===4)
        }
        return rows
      }))
      assert.equal(new Set(children.map(c=>c.id)).size,parents.length*5*width)
      parents=children
    }
  }
})
