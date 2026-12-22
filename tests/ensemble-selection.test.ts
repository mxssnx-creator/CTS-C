import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateStrategyCatalog,generateEngineCatalog} from '../core/catalog'
import {DEFAULTS,configurationCount,validateConfiguration,hydrate,flatEngineSettings} from '../core/settings-schema'
import {applyFlatSettings} from '../core/flat-settings'
import {DEFAULT_ENGINE_SETTINGS,STEP_ENGINE_CATALOG} from '../core/engine'
import {checkEnsembleSelections} from '../core/ensemble-selection'

const a='ensemble-trend-reclaim-8-regime',b='reverse-exhaustion-14',other='mc-spike-2.5'
const rows=[{source:a,range:'Micro',tp:5,sl:2,frame:1},{source:b,range:'Minimal',tp:5,sl:3,frame:5}]
const input={...DEFAULTS,strategyGeometry:'steps',strategyIndicationTypes:['Tactic'],strategyIndicationSources:[a,b,other],
 strategyEnabledRanges:['Micro','Minimal'],strategyRangeTpSteps:{Micro:[5,6],Minimal:[5,6]},strategyRangeSlSteps:{Micro:[2,3],Minimal:[3]},
 strategySignalTimeframes:[1,5],strategyExitModes:['fixed'],strategyEnsembleSelections:rows}
test('exact ensemble profiles restrict only named family, preserve overlapping range and every other source',()=>{
 const checked=validateConfiguration(input), configs=generateStrategyCatalog('x',checked)
 const restricted=configs.filter(c=>[a,b].includes(c.indicationSourceId!))
 assert.equal(restricted.length,2)
 assert.deepEqual(restricted.map(c=>[c.indicationSourceId,c.range,c.tpStep,c.signalTimeframeMinutes]),[[a,'Micro',5,1],[b,'Minimal',5,5]])
 assert.equal(configs.length,configurationCount(checked))
 const control=generateStrategyCatalog('x',{...checked,strategyEnsembleSelections:[]})
 assert.deepEqual(configs.filter(c=>c.indicationSourceId===other).map(c=>c.id),control.filter(c=>c.indicationSourceId===other).map(c=>c.id))
 assert.deepEqual(hydrate(Object.fromEntries(Object.entries(checked).map(([k,v])=>[k,typeof v==='object'?JSON.stringify(v):String(v)]))).strategyEnsembleSelections,rows)
 const {settings}=applyFlatSettings({...DEFAULT_ENGINE_SETTINGS,catalog:structuredClone(STEP_ENGINE_CATALOG)},input,{symbolCount:1,historyCandles:7200})
 assert.deepEqual(flatEngineSettings(settings,{symbolCount:1,historyCandles:7200}).strategyEnsembleSelections,rows)
 assert.equal(generateEngineCatalog(settings).filter(c=>[a,b].includes(c.indicationSourceId!)).length,2)
})
test('invalid or duplicate exact profile rows fail; old settings inherit empty allowlist',()=>{
 assert.throws(()=>checkEnsembleSelections([...rows,rows[0]]))
 assert.throws(()=>checkEnsembleSelections([{...rows[0],range:'Long'}]))
 assert.throws(()=>checkEnsembleSelections([{...rows[0],frame:30}]))
 assert.throws(()=>checkEnsembleSelections([{...rows[0],source:other}]))
 const old={...DEFAULTS};delete old.strategyEnsembleSelections
 assert.deepEqual(validateConfiguration(old).strategyEnsembleSelections,[])
})
