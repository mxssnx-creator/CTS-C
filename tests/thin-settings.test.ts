import assert from "node:assert/strict"
import {test} from "node:test"
import {DEFAULTS,hydrate,validateConfiguration} from "../core/settings-schema"
import {THIN_COORDINATIONS,squeezeDraft,SQUEEZE_RESEARCH,thinWindows,squeezeWindows} from "../core/thin-settings"
import {execPathCount} from "../core/last-n-grid"
import {generateStrategyCatalog} from "../core/catalog"
import {advanceSignal,newSignalState} from "../core/replay"
import {ACTIVE_INDICATIONS} from "../core/indications"

test("thin presets survive settings validation and preserve independent exact paths",()=>{
  for(const preset of Object.values(THIN_COORDINATIONS)){
    const result=validateConfiguration({...DEFAULTS,...preset})
    for(const [key,value] of Object.entries(preset))assert.equal(result[key],value)
  }
  for(const plan of [squeezeWindows(),thinWindows()]){
    const result=validateConfiguration({...DEFAULTS,strategyExecWindows:plan})
    assert.deepEqual(result.strategyExecWindows,plan)
    assert.equal(execPathCount(plan),plan.base.selected!.length*27)
  }
  const settings=validateConfiguration({...DEFAULTS,...SQUEEZE_RESEARCH})
  assert.deepEqual(generateStrategyCatalog("test",settings).map(c=>[c.type,c.tpStep,c.slStep]),
    [["Active_Squeeze_Release",10,6],["Active_Squeeze_Release",8,8]])
})

test("one-step TP and SL always add modeled costs",()=>{
  for(const stepAddsCosts of [false,true]){
    const result=generateStrategyCatalog("test",{strategyGeometry:"steps",strategyEnabledRanges:["Micro"],
      strategyIndicationTypes:["CMF_Trend"],strategyRangeTpSteps:{Micro:[1]},strategyRangeSlSteps:{Micro:[1]},
      stepAddsCosts,strategyTrailStartSteps:[1],strategyTrailBaseSteps:[1]})
    assert.equal(result.length,1)
    assert.equal(result[0].exitMode,"fixed")
    assert.equal(result[0].takeprofit,.0021)
    assert.equal(result[0].stoploss,.0021)
    assert.ok(Math.abs(result[0].roundTripCostPct!-.11)<1e-12)
  }
})

test("active filters use the prior volatility and do not self-trigger on a current spike",()=>{
  for(const type of ACTIVE_INDICATIONS){
    const state=newSignalState()
    for(let i=0;i<30;i++){
      const close=i===29?120:100
      assert.equal(advanceSignal(state,close,type,10,{timestamp:i+1,open:100,high:close,low:100,close,volume:10}),undefined)
    }
  }
})

test("squeeze draft selects 192 exact paths and preserves stricter funding controls",()=>{
  const draft=squeezeDraft({...DEFAULTS,execEndWindow:25,execMinPF:1.75})
  const settings=validateConfiguration(draft)
  assert.equal(settings.execEndWindow,25)
  assert.equal(settings.execMinPF,1.75)
  assert.equal(settings.strategyTrendDcaEnabled,false)
  assert.equal(execPathCount(draft.strategyExecWindows),192)
  assert.deepEqual(settings.strategyStageCoordinations,draft.strategyStageCoordinations)
})

test("legacy step overrides migrate and custom fees affect both sides of the bracket",()=>{
  const legacy={stepUnitPct:.12,stepAddsCosts:false}
  for(const settings of [hydrate({stepUnitPct:"0.12",stepAddsCosts:"false"}),validateConfiguration(legacy,{partial:true})]){
    assert.equal(settings.stepUnitPct,.1)
    assert.equal(settings.stepAddsCosts,true)
  }
  const [config]=generateStrategyCatalog("test",{...legacy,strategyGeometry:"steps",strategyEnabledRanges:["Micro"],
    strategyIndicationTypes:["CMF_Trend"],strategyRangeTpSteps:{Micro:[1]},strategyRangeSlSteps:{Micro:[2]},
    takerFeePct:.04,slippagePctOfFees:25})
  assert.equal(config.takeprofit,.002)
  assert.equal(config.stoploss,.003)
})
