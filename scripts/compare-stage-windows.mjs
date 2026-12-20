/** Offline paper comparison. Run with node --import tsx after extracting the CTS-C minute archive. */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { TradingEngine, DEFAULT_ENGINE_SETTINGS as defaults } from "../core/engine.ts"
import { comparisonWindows, DEFAULT_EXEC_WINDOWS, SPEC_EXEC_WINDOWS, execPathCount } from "../core/last-n-grid.ts"

const [, , directory, preset, ...symbols] = process.argv
const plans = new Map([["main",DEFAULT_EXEC_WINDOWS],["stable",SPEC_EXEC_WINDOWS],["expanded",comparisonWindows()]])
const windows = plans.get(preset)
if (!windows || !symbols.length || new Set(symbols).size !== symbols.length) {
  throw new Error("Usage: node --import tsx scripts/compare-stage-windows.mjs DIRECTORY main|stable|expanded BTC-USDT ...")
}
const engine = new TradingEngine({
  ...defaults, symbols, stageGateMode:"exec-branches", stageWindowScope:"context",
  coordinations:Object.fromEntries(Object.entries(defaults.coordinations).map(([key,value])=>[key,{...value,enabled:key==="dca"}])),
  catalog:{...defaults.catalog,strategyEnabledRanges:["Micro","Minimal","Short"],strategyIndicationTypes:["Trend","Break"],
    strategySignalPeriods:[10],strategyTpSteps:[3,5,7,10],strategySlRatios:[1,2],strategyExitModes:["fixed"],strategyExecWindows:windows}
})
let bars=0
for (const symbol of symbols) {
  if (!/^[A-Z0-9]+-USDT$/.test(symbol)) throw new Error("Invalid symbol")
  const data = JSON.parse(readFileSync(join(directory,symbol+".json"),"utf8"))
  if (!data.length || data.some((bar,i)=>i && bar.timestamp-data[i-1].timestamp!==60000)) throw new Error("Incomplete minutes for "+symbol)
  engine.processCandles(symbol,data,{eventLimit:0,allowExecution:false})
  bars+=data.length
}
if (engine.pendingIntents().length) throw new Error("Unexpected execution intent")
const snapshot=engine.snapshot({laneLimit:0,positionLimit:0,sharedReadOnly:true})
const pf=row=>row?.pfState==="finite"?row.profitFactor:row?.pfState??null
const stages=snapshot.stages.map(row=>({
  stage:row.stage, lanes:row.lanes, closes:row.closed, allPF:pf(row), validated:row.validatedWindow.sets,
  gatePF:pf(row.validatedWindow), postCloses:row.postStage?.closed, postPF:pf(row.postStage),
  executed:row.executed?.closed, executedPF:pf(row.executed)
}))
console.log(JSON.stringify({symbols,bars,preset,paths:execPathCount(windows),catalog:snapshot.catalogCount,stages},null,2))
