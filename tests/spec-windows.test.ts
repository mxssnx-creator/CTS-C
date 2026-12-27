import assert from "node:assert/strict"
import { test } from "node:test"
import { checkExecWindows, execLastOutcomesForCount, execPathCount, execShortOutcomesForCount, EXEC_SHORT_MIN_WINS, SPEC_EXEC_WINDOWS, DEFAULT_EXEC_WINDOWS, type SelectedWindow } from "../core/last-n-grid"
import { blockPrefix, evaluateBlocks } from "../shared/cts-lastn/blocks"
import { ParentBranches } from "../core/stage-branches"
import { DEFAULT_ENGINE_SETTINGS, TradingEngine } from "../core/engine"
import { generateStrategyCatalog } from "../core/catalog"
import type { Candle } from "../core/types"

test("the stage-policy table includes the configured Short windows for every downstream stage", () => {
  const windows = checkExecWindows(SPEC_EXEC_WINDOWS)
  assert.deepEqual(windows.base.long, [10, 20, 30, 40, 50, 60])
  assert.deepEqual(windows.base.short, [4, 6, 8, 9, 12])
  assert.deepEqual(windows.base.shortOutcomesByCount, {4:["negative"],8:["negative"],12:["positive","negative"]})
  assert.deepEqual(windows.base.last, [0, 1, 2, 3, 4, 5, 6])
  for (const stage of ["main", "real", "exec"] as const) assert.deepEqual([windows[stage].long, windows[stage].short, windows[stage].last], [["none"], [5, 10, 20], [1]])
  assert.equal(6 * 6 * 7, 252)
  assert.equal(execPathCount(windows), 252 * 3 * 3 * 3)
})

test("the TP 2–4 grid keeps every Last, Pause and Next lane independent across Base/Main/Real",()=>{
  const stage=(longs:number[])=>{
    const selected=[] as {long:number;short:number;last:number;shortPolarity:"positive"|"negative";minimalPolarity:"positive"|"negative";pause?:number;next?:number}[]
    for(const long of longs)for(const [short,shortPolarity] of [[0,"positive"],[5,"positive"],[4,"negative"],[8,"negative"]] as const){
      selected.push({long,short,last:0,shortPolarity,minimalPolarity:"positive"})
      for(let last=1;last<=6;last++)for(const minimalPolarity of ["positive","negative"] as const){
        selected.push({long,short,last,shortPolarity,minimalPolarity})
        for(const pause of [1,2,3,4,5])selected.push({long,short,last,shortPolarity,minimalPolarity,pause})
        for(const next of [1,2,3,4,5])selected.push({long,short,last,shortPolarity,minimalPolarity,next})
      }
    }
    return selected
  }
  const windows=checkExecWindows({
    base:{selected:stage([20,30])},main:{selected:stage([12,16])},real:{selected:stage([12,16])},
    exec:{selected:[{long:0,short:0,last:0,shortPolarity:"positive",minimalPolarity:"positive"}]},
  },250)
  assert.equal(windows.base.selected?.length,1064)
  assert.equal(windows.main.selected?.length,1064)
  assert.equal(windows.real.selected?.length,1064)
  assert.deepEqual(windows.base.long,[20,30])
  for(const stage of [windows.base,windows.main,windows.real]){
    assert.equal(stage.selected?.filter(row=>row.pause).length,480)
    assert.equal(stage.selected?.filter(row=>row.next).length,480)
    assert.equal(new Set(stage.selected?.map(row=>JSON.stringify(row))).size,1064)
    for(let last=1;last<=6;last++)for(const minimalPolarity of ["positive","negative"] as const){
      const family:SelectedWindow[]=[...(stage.selected??[])].filter((row:SelectedWindow)=>row.last===last&&row.minimalPolarity===minimalPolarity)
      assert.equal(family?.filter(row=>row.pause).length,40)
      assert.equal(family?.filter(row=>row.next).length,40)
    }
  }
  assert.equal(execPathCount(windows),1_204_550_144)
  const [geometry]=generateStrategyCatalog("tp2-4-last-pause-next",{
    strategyGeometry:"steps",strategyEnabledRanges:["Micro"],strategyIndicationTypes:["Trend"],
    strategySignalPeriods:[20],strategyTpSteps:[2],strategySlRatios:[1],strategyExitModes:["fixed"],
  })
  const branches=new ParentBranches({strategyExecWindows:windows},true)
  const base=branches.variants(geometry,undefined,"base")
  const main=branches.variants(base.find(config=>config.branch?.windows?.base?.pause===5)!,"normal","main")
  const real=branches.variants(main.find(config=>config.branch?.windows?.main?.next===5)!,"normal","real")
  for(const rows of [base,main,real])assert.equal(new Set(rows.map(config=>config.id)).size,1064)
  assert.equal(base.length,1064);assert.equal(main.length,1064);assert.equal(real.length,1064)
})

test("Main includes the independent Long-12 lane and each qualifying parent gets its complete Main window set",()=>{
  const raw=structuredClone(DEFAULT_EXEC_WINDOWS)
  raw.main.selected=[...raw.main.selected!,{long:12,short:0,last:0,shortPolarity:"positive",minimalPolarity:"positive"}]
  const windows=checkExecWindows(raw)
  assert.ok(windows.main.selected!.some(row=>row.long===12&&row.short===0&&row.last===0))
  const plan=new ParentBranches({strategyExecWindows:windows},true)
  const [geometry]=generateStrategyCatalog("x",{strategyGeometry:"steps",strategyEnabledRanges:["Micro"],strategyIndicationTypes:["Trend"],strategySignalPeriods:[10],strategyTpSteps:[3],strategySlRatios:[1],strategyExitModes:["fixed"]})
  const roots=plan.variants(geometry,undefined,"base")
  const children=plan.variants(roots[0],"normal","main")
  assert.equal(children.length,windows.main.selected!.filter(row=>row.tpStep===undefined||row.tpStep===3).length)
  assert.ok(children.some(child=>child.branch!.windows!.main!.long===12))
  assert.ok(children.every(child=>child.branch!.ancestors.at(-1)?.configId===roots[0].id))
})

test("the Exec short block of 10 also needs two wins, and a block without the rule is unchanged", () => {
  const policy = { long: 0, short: 10, minimal: 0, shortPolarity: "positive" as const, minimalPolarity: "positive" as const, lastRequiresPF: true }
  // newest first: one big win and nine small losses still clears PF 1.1 on the short block, but has a single win
  const oneWin = [5, ...Array<number>(9).fill(-0.1)]
  const twoWins = [3, 2.5, ...Array<number>(8).fill(-0.1)]
  assert.equal(evaluateBlocks(blockPrefix(oneWin), policy, 1.1).state, "qualified")
  assert.equal(evaluateBlocks(blockPrefix(oneWin), { ...policy, shortMinWins: EXEC_SHORT_MIN_WINS }, 1.1).state, "failed")
  assert.equal(evaluateBlocks(blockPrefix(twoWins), { ...policy, shortMinWins: EXEC_SHORT_MIN_WINS }, 1.1).state, "qualified")
  assert.throws(() => evaluateBlocks(blockPrefix(oneWin), { ...policy, shortMinWins: 11 }, 1.1))
  assert.notEqual(evaluateBlocks(blockPrefix(oneWin), policy, 1.1).key, evaluateBlocks(blockPrefix(oneWin), { ...policy, shortMinWins: 2 }, 1.1).key)
})

test("only the Exec stage gets the two-win rule, in the id, the policy and a restored path", () => {
  const settings = { ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"], stageGateMode: "exec-branches" as const,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10], strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"], strategyExecWindows: SPEC_EXEC_WINDOWS } }
  const plan = new ParentBranches(settings.catalog, true)
  const [geometry] = generateStrategyCatalog("x", settings.catalog)
  const base = plan.variants(geometry, undefined, "base")
  assert.equal(base.length, 252)
  assert.ok(base.filter(config=>config.branch!.windows!.base!.short===4||config.branch!.windows!.base!.short===8).every(config=>config.branch!.windows!.base!.shortPolarity==="negative"))
  assert.ok(base.filter(config=>config.branch!.windows!.base!.short===12).some(config=>config.branch!.windows!.base!.shortPolarity==="positive"))
  assert.ok(base.filter(config=>config.branch!.windows!.base!.short===12).some(config=>config.branch!.windows!.base!.shortPolarity==="negative"))
  const real = plan.variants(plan.variants(plan.variants(base[0], "normal", "main")[0], "normal", "real")[0], "normal", "exec")
  assert.equal(real.length, 3)
  assert.ok(real.filter(config=>config.branch!.windows!.exec!.short===10).every(config => config.branch!.windows!.exec!.shortMinWins === 2 && config.id.includes("-w2")))
  assert.ok(real.filter(config=>config.branch!.windows!.exec!.short!==10).every(config => config.branch!.windows!.exec!.shortMinWins === undefined))
  assert.ok(plan.variants(base[0], "normal", "main").every(config => config.branch!.windows!.main!.shortMinWins === undefined))
})

test("the requested long/short/last grid signs only short 4 and 8 and last 1-3 as negative", () => {
  const signed = {
    short: [0, 4, 8, 12], last: [0, 1, 2, 3, 4, 5], lastOutcomes: ["positive"],
    shortOutcomesByCount: { 4: ["positive", "negative"], 8: ["positive", "negative"], 12: ["positive"] },
    lastOutcomesByCount: { 1: ["positive", "negative"], 2: ["positive", "negative"], 3: ["positive", "negative"] },
  }
  const raw = { base: { long: [10, 20, 30, 40, 50], ...signed }, main: { long: ["none"], ...signed }, real: { long: ["none"], ...signed }, exec: { long: ["none"], ...signed } }
  const windows = checkExecWindows(raw)
  assert.deepEqual(execShortOutcomesForCount(windows.base, 0), ["positive"])
  assert.deepEqual(execShortOutcomesForCount(windows.base, 4), ["positive", "negative"])
  assert.deepEqual(execShortOutcomesForCount(windows.base, 8), ["positive", "negative"])
  assert.deepEqual(execShortOutcomesForCount(windows.base, 12), ["positive"])
  assert.deepEqual(execLastOutcomesForCount(windows.base, 0), ["positive"])
  assert.deepEqual(execLastOutcomesForCount(windows.base, 2), ["positive", "negative"])
  assert.deepEqual(execLastOutcomesForCount(windows.base, 5), ["positive"])
  const settings = { ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"], stageGateMode: "exec-branches" as const,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10], strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"], strategyExecWindows: raw } }
  const plan = new ParentBranches(settings.catalog, true)
  const [geometry] = generateStrategyCatalog("x", settings.catalog)
  assert.equal(plan.baseWindows(geometry).length, 5 * (1 + 2 + 2 + 1) * (1 + 2 + 2 + 2 + 1 + 1))
})

test("the table grid runs end to end on a rising tape", () => {
  const bars: Candle[] = Array.from({ length: 260 }, (_, index) => {
    const close = 100 * 1.006 ** index
    return { timestamp: 1790000000000 + index * 60_000, open: close, high: close, low: close, close, volume: 1 }
  })
  const engine = new TradingEngine({ ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"], stageGateMode: "exec-branches", execEndWindow: 0, baseNotional: 100, volumeFactor: 1,
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10], strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"], strategyExecWindows: SPEC_EXEC_WINDOWS } })
  engine.processCandles("BTC-USDT", bars, { eventLimit: 0 })
  const lanes = Object.values(engine.exportState().lanes)
  assert.ok(lanes.some(lane => lane.stage === "base" && !lane.baseObservation))
  assert.ok(lanes.every(lane => lane.stage !== "exec" || lane.config.branch!.windows!.exec!.shortMinWins === 2))
  const restored = TradingEngine.fromSerialized(engine.serializeState())
  assert.deepEqual(Object.keys(restored.exportState().lanes).sort(), Object.keys(engine.exportState().lanes).sort(), "every lane of the table grid survives a restart")
})
