import allSteps from "../research-data/qualified-all-steps.json"
import assert from "node:assert/strict"
import {test} from "node:test"
import preset from "../research-data/qualified-trend.json"
import {DEFAULT_ENGINE_SETTINGS,STEP_ENGINE_CATALOG,TradingEngine} from "../core/engine"
import {applyFlatSettings} from "../core/flat-settings"
import {DEFAULTS,validateConfiguration} from "../core/settings-schema"
import {endCounts} from "../core/tp-end"
import {generateEngineCatalog} from "../core/catalog"

test("qualified Trend paper defaults round-trip through the studio without changing global Long windows",()=>{
  const control={symbolCount:50,historyCandles:28800}
  const engineSettings={...DEFAULT_ENGINE_SETTINGS,catalog:structuredClone(STEP_ENGINE_CATALOG)}
  for(const input of [preset,validateConfiguration({...DEFAULTS,...preset})]){
    const {settings}=applyFlatSettings(engineSettings,input,control)
    const engine=new TradingEngine(settings)
    assert.equal(engine.snapshot().catalogCount,4)
    const configs=generateEngineCatalog(engine.settings)
    assert.deepEqual(configs.map(c=>c.tpStep).sort((a,b)=>a!-b!),[10,12,16,20])
    for(const stage of ["exec","live"] as const){
      for(const config of configs)assert.deepEqual(endCounts(settings,config,stage),[5])
      assert.deepEqual(endCounts(settings,{tpStep:3},stage),[5,10,20])
    }
    assert.ok(Object.values(settings.coordinations).every(c=>!c.enabled))
  }
})


test("the all-steps replay alternative covers all forty TP steps with no per-step overrides",()=>{
  const {settings}=applyFlatSettings({...DEFAULT_ENGINE_SETTINGS,catalog:structuredClone(STEP_ENGINE_CATALOG)},
    validateConfiguration({...DEFAULTS,...allSteps}),{symbolCount:50,historyCandles:28800})
  const configs=generateEngineCatalog(settings)
  assert.equal(configs.length,55)
  assert.deepEqual(new Set(configs.map(c=>c.tpStep)),new Set(Array.from({length:40},(_,i)=>i+1)))
  assert.deepEqual(settings.tpEndWindows,{})
  assert.deepEqual(settings.execEndCounts,[5])
})
