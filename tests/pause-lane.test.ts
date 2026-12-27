import assert from "node:assert/strict"
import { test } from "node:test"
import { TradingEngine, DEFAULT_ENGINE_SETTINGS } from "../core/engine"
import { checkExecWindows, DEFAULT_EXEC_WINDOWS, EXEC_EVALUATION_STAGES } from "../core/last-n-grid"
import type { Candle } from "../core/types"

test("default stages keep independent Pause lanes and cover Pause lengths 1–5",()=>{
  const windows=checkExecWindows(DEFAULT_EXEC_WINDOWS)
  const allPauses=new Set<number>()
  for(const stage of EXEC_EVALUATION_STAGES){
    const pauseRows=windows[stage].selected!.filter(row=>row.pause)
    assert.ok(pauseRows.length>0,stage+" has at least one separate Pause lane")
    assert.ok(pauseRows.every(row=>row.last>0),stage+" only pauses a nonzero Last lane")
    for(const row of pauseRows)allPauses.add(row.pause!)
  }
  assert.deepEqual(allPauses,new Set([1,2,3,4,5]))
})

test("Pause skips the next 1–5 eligible opens on that lane and does not rearm inside the same streak", () => {
  const selected = [1, 2, 3, 4, 5].map(pause => ({ long: 10, short: 0, last: 1, shortPolarity: "positive" as const, minimalPolarity: "positive" as const, pause }))
  const child = { long: ["none"], short: [4], last: [1], lastOutcomes: ["positive"] }
  const windows = checkExecWindows({ base: { selected }, main: child, real: child, exec: child })
  const engine = new TradingEngine({
    ...DEFAULT_ENGINE_SETTINGS, symbols: ["BTC-USDT"], stageGateMode: "exec-branches", execEndWindow: 0,
    coordinations: {
      axis: { ...DEFAULT_ENGINE_SETTINGS.coordinations.axis, enabled: false },
      block: { ...DEFAULT_ENGINE_SETTINGS.coordinations.block, enabled: false },
      dca: { ...DEFAULT_ENGINE_SETTINGS.coordinations.dca, enabled: false },
      relate: { ...DEFAULT_ENGINE_SETTINGS.coordinations.relate!, enabled: false },
    },
    catalog: { ...DEFAULT_ENGINE_SETTINGS.catalog, strategyEnabledRanges: ["Micro"], strategyIndicationTypes: ["Trend"], strategySignalPeriods: [10], strategyTpSteps: [3], strategySlRatios: [1], strategyExitModes: ["fixed"], strategyExecWindows: windows },
  })
  const opens = new Map<number, number>()
  for (let i = 0; i < 80; i++) {
    const close = 100 * 1.004 ** i
    const bar: Candle = { timestamp: 1_790_000_000_000 + i * 60_000, open: close, high: close, low: close, close, volume: 1 }
    engine.processCandles("BTC-USDT", [bar], { eventLimit: 0 })
    if (engine.hasOpenPositions()) engine.processTick("BTC-USDT", close * 1.02, bar.timestamp + 1_000)
  }
  for (const lane of Object.values(engine.exportState().lanes)) {
    const pause = lane.config.branch?.windows?.base?.pause
    if (!pause || lane.baseObservation || lane.stage !== "base") continue
    opens.set(pause, (opens.get(pause) ?? 0) + lane.closedCount)
  }
  for (const pause of [1, 2, 3, 4, 5]) {
    const count = opens.get(pause) ?? 0
    assert.ok(count >= 2, `pause ${pause} opened ${count}`)
    const slower = opens.get(pause + 1)
    if (slower !== undefined) assert.ok(count >= slower, `pause ${pause} (${count}) should open at least as often as pause ${pause + 1} (${slower})`)
  }
  assert.equal(opens.get(1)! - opens.get(5)!, 4, "a continuous streak must only arm once even beyond retention")
  const pauses = engine.snapshot({ laneLimit: 0, positionLimit: 0, includeLastNPolicies: true, sharedReadOnly: true }).lastNPolicies!
    .filter(row => row.stage === "base" && row.pause).map(row => row.pause).sort((a, b) => a! - b!)
  assert.deepEqual(pauses, [1, 2, 3, 4, 5])
})

test("negative Last consumes exactly N eligible opens and survives restart mid-pause", () => {
  const selected = [1,2,3,4,5].map(pause=>({long:10,short:0,last:1,minimalPolarity:"negative",pause}))
  const child = {long:["none"],short:[4],last:[0]}
  const windows = checkExecWindows({base:{selected},main:child,real:child,exec:child})
  let engine = new TradingEngine({...DEFAULT_ENGINE_SETTINGS,symbols:["BTC-USDT"],stageGateMode:"exec-branches",
    catalog:{...DEFAULT_ENGINE_SETTINGS.catalog,strategyEnabledRanges:["Micro"],strategyIndicationTypes:["Trend"],
      strategySignalPeriods:[10],strategyTpSteps:[3],strategySlRatios:[1],strategyExitModes:["fixed"],
      strategyStageCoordinations:{base:["normal"],main:["normal"]},strategyExecWindows:windows}})
  let armed = -1
  const resumed = new Map<number,number>()
  for (let i=0;i<60;i++) {
    const close=100*1.004**i,timestamp=1790000000000+i*60000
    engine.processCandles("BTC-USDT",[{timestamp,open:close,high:close,low:close,close,volume:1}],{eventLimit:0})
    const state=engine.exportState()
    for (const lane of Object.values(state.lanes)) {
      const pause=lane.config.branch?.windows?.base?.pause
      if (lane.stage!=="base" || !pause || lane.direction!=="long" || lane.pauseRun===undefined) continue
      if (armed<0) armed=i
      if (lane.open && !resumed.has(pause)) resumed.set(pause,i-armed)
    }
    if (i===armed && armed>=0) {
      const bad=structuredClone(state)
      const lane=Object.values(bad.lanes).find(l=>l.pauseRun!==undefined)!
      lane.pauseLeft=lane.config.branch!.windows!.base!.pause
      assert.throws(()=>new TradingEngine({},bad),/Pause checkpoint/)
      engine=new TradingEngine({},state)
    }
    engine.processTick("BTC-USDT",close*(i === 35 ? .98 : 1.02),timestamp+1000)
  }
  assert.deepEqual([...resumed],[[1,1],[2,2],[3,3],[4,4],[5,5]])
})
