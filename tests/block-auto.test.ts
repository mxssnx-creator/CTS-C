import assert from "node:assert/strict"
import { test } from "node:test"
import { blockPyramidStepRatio, blockStepVerdict, checkBlockPyramidAdd, settleBlockSteps } from "../core/block-auto"
import { blockRoundBudget, consumeBlockPause, settleBlockRound } from "../core/block-rounds"
import { TradingEngine, validateEngineSettings } from "../core/engine"
import { flatEngineSettings, validateConfiguration } from "../core/settings-schema"
import type { Candle, LaneState } from "../core/types"

const symbol = "BTC-USDT"
const auto = { enabled: true, lastN: 4, minSamples: 3, minPF: 1.1 }
const bars = Array.from({ length: 420 }, (_, i): Candle => {
  const close = 100 + 9 * Math.sin(i / 5) + 2 * Math.sin(i / 13)
  return { timestamp: 1_790_000_000_000 + 60_000 * i, open: close, high: close, low: close, close, volume: 100 }
})

function settings(behavior: "pyramid" | "rounds" = "pyramid", enabled = true) {
  return validateEngineSettings({
    symbols: [symbol], stageGateMode: "processed-sets",
    stageLastN: { base: 1, main: 1, real: 1 }, stageMinPF: { base: 0, main: 0, real: 0 },
    catalog: { strategyEnabledRanges: ["Short"], strategyTpSteps: [12], strategySlRatios: [1], strategyExitModes: ["fixed"], strategyIndicationTypes: ["Trend"] },
    coordinations: {
      axis: { enabled: false, previous: 1, last: 1, outcome: "any" },
      dca: { enabled: false, steps: 1, distancePct: 1, multiplier: 1 },
      block: { enabled: true, behavior, steps: 2, mode: "shared", ratio: .2, size: 1, auto: { ...auto, enabled } },
    },
  })
}

test("Block pyramid only adds from the exact Real step and keeps observed probes across restart", () => {
  const policy = settings()
  const engine = new TradingEngine(policy)
  let live: ReturnType<TradingEngine["snapshot"]>["positions"][number] | undefined
  for (const bar of bars) {
    engine.processCandles(symbol, [bar], { allowExecution: true })
    live = engine.snapshot({ laneLimit: 0, positionStage: "live" }).positions.find(row => row.coordination === "block")
    if (live) break
  }
  assert.ok(live?.executionEligible)
  const source = engine.exportState()
  const real = Object.values(source.lanes).find(lane => lane.open?.id === live.parentPositionId)!
  real.blockStepReturns = [[.5, .4, -.1], [-.5, -.4, .1]]
  source.lanes[live.laneId].blockStepReturns = [[-.5, -.4, .1], [.5, .4, -.1]]
  const sign = live.direction === "long" ? 1 : -1
  const move = sign * live.takeProfitPct / 100 * .36
  const first = live.entryPrice * (1 + move)
  const second = first * (1 + move)
  const restored = new TradingEngine(policy, source)
  restored.processTick(symbol, first, live.openedAt + 1000)
  const resumed = TradingEngine.fromSerialized(restored.serializeState())
  resumed.processTick(symbol, second, live.openedAt + 2000)
  const paired = resumed.exportState().lanes
  assert.deepEqual(paired[real.id].open!.blockProbePrices, [first, second])
  assert.equal(paired[real.id].open!.fills.length, 2)
  assert.ok(Math.abs(paired[real.id].open!.notional/paired[real.id].open!.sizing!.baseBudget-1.2/1.4)<1e-12,
    "a well-qualified step uses its full configured ratio inside the shared budget")
  assert.deepEqual(paired[live.laneId].open!.fills, paired[real.id].open!.fills)
  assert.deepEqual(resumed.pendingIntents().filter(intent => intent.positionId === live.id).map(intent => intent.kind), ["entry", "add"])

  const exit = live.entryPrice * (1 + 3 * sign * live.takeProfitPct / 100)
  resumed.processTick(symbol, exit, live.openedAt + 3000)
  const settled = resumed.exportState().lanes
  const evidence = settled[real.id].blockStepReturns!
  assert.equal(evidence[0][0], sign * (exit - first) / first * 100 - live.costPct)
  assert.equal(evidence[1][0], sign * (exit - second) / second * 100 - live.costPct)
  assert.deepEqual(settled[live.laneId].blockStepReturns, source.lanes[live.laneId].blockStepReturns)
})

test("Block rounds gate each budget increase and score held levels once at the parent's close", () => {
  const policy = settings("rounds")
  const engine = new TradingEngine(policy)
  let lane: LaneState | undefined
  for (const bar of bars) {
    engine.processCandles(symbol, [bar])
    lane = Object.values(engine.exportState().lanes).find(row => row.coordination === "block" && row.open)
    if (lane) break
  }
  assert.ok(lane)
  const block = policy.coordinations.block
  const position = lane.open!
  lane.blockRound = { closed: 0, sum: 0, net: -4, level: 2, pauseRemaining: 0, rounds: 2 }
  lane.blockStepReturns = [[.3, .2, -.1], [.3, null, .2]]
  assert.equal(blockRoundBudget(lane, block), 1)
  assert.equal(blockStepVerdict(lane, 2, auto).state, "unknown")
  lane.blockStepReturns[1] = [.2, -.05]
  position.blockRoundLevel = 2
  settleBlockSteps(lane, position, position.entryPrice, .3)
  assert.deepEqual(lane.blockStepReturns, [[.3, .2, -.1], [.3, .2, -.05]])
  assert.equal(blockRoundBudget(lane, block), 1.4)
  assert.equal(blockRoundBudget({ ...lane, blockStepReturns: undefined }, block), 1)
})

test("manual Block keeps its existing Set IDs and new Auto settings form a distinct policy", () => {
  const manual = settings("pyramid", false)
  delete manual.coordinations.block.auto
  const engine = new TradingEngine(manual)
  engine.processCandles(symbol, bars.slice(0, 180))
  const ids = () => engine.snapshot().lanes.filter(lane => lane.coordination === "block" && lane.current).map(lane => lane.id)
  const previous = ids()
  assert.ok(previous.length)
  engine.updateSettings(settings("pyramid", false))
  assert.deepEqual(ids(), previous)
  engine.updateSettings(settings())
  assert.deepEqual(ids(), [])
  engine.processCandles(symbol, bars.slice(180))
  assert.ok(ids().length)
  assert.ok(ids().every(id => !previous.includes(id)))
  const fields = flatEngineSettings(engine.settings, { symbolCount: 1, historyCandles: 100 })
  fields.baseProfitFactor=1;fields.mainProfitFactor=1;fields.realProfitFactor=1
  assert.equal(validateConfiguration(fields).blockAutoLastN, 4)
  assert.throws(() => validateConfiguration({ ...fields, blockAutoMinSamples: 5 }), /Block Auto minimum observations/)
})

test("four Block levels use their own evidence and cap the final raise until net recovery", () => {
  const block = { ...settings("rounds").coordinations.block, steps: 4, size: 2, pauseRounds: 1, maxMultiplier: 1.65 }
  const lane = { blockStepReturns: [[.15,.1,-.2], [.4,.4,-.1], [.1,-.2,-.3], [.2,.2,-.1]] } as LaneState
  const other = { blockStepReturns: [[.15,.1,-.2], [.4,.4,-.1], [.1,-.2,-.3], [.2,.2,-.1]] } as LaneState
  const pair = (a:number,b:number) => { settleBlockRound(lane,a,block); settleBlockRound(lane,b,block) }
  assert.equal(blockRoundBudget(lane, block), 1)
  pair(-1,-1)
  assert.ok(Math.abs(blockRoundBudget(lane, block) - (1 + .2 * 1.25 / 2.2)) < 1e-12)
  pair(-1,-1)
  assert.equal(blockRoundBudget(lane, block), 1.4)
  pair(-1,-1)
  assert.equal(blockRoundBudget(lane, block), 1)
  pair(-1,-1)
  assert.equal(blockRoundBudget(lane, block, true), 1.65)
  assert.equal(lane.blockRound!.recoveryMultiplier, 1.65)
  lane.blockStepReturns![3] = [-10,-10,-10]
  assert.equal(blockStepVerdict(lane, 4, auto).state, "held")
  assert.equal(blockRoundBudget(lane, block, true), 1.65)
  assert.equal(blockRoundBudget(other, block, true), 1)
  pair(4,4)
  assert.equal(lane.blockRound!.net, 0)
  assert.equal(blockRoundBudget(lane, block), 1.65, "breakeven does not reset")
  settleBlockRound(lane, 1, block)
  assert.equal(blockRoundBudget(lane, block), 1.65, "round is incomplete")
  settleBlockRound(lane, 0, block)
  assert.equal(lane.blockRound!.recoveryMultiplier, undefined)
  assert.equal(blockRoundBudget(lane, block), 0)
  assert.equal(consumeBlockPause(lane, block), true)
  assert.equal(consumeBlockPause(lane, block), true)
  assert.equal(blockRoundBudget(lane, block), 1)
})

test("Block Auto records only the next reachable step and keeps level evidence independent",()=>{
  const policy={...settings("pyramid").coordinations.block,steps:3,triggerTpRatio:.1}
  const lane={blockStepReturns:[[.2,.2,.2],[.2,.2,.2],[.2,.2,.2]]} as LaneState
  const position={direction:"long",fills:[{price:100,quantity:1,timestamp:1,kind:"entry"}],lastAddPrice:100,
    takeProfitPct:1,addedSteps:0,blockProbePrices:undefined} as unknown as import("../core/types").PaperPosition
  lane.blockStepReturns![0]=[.2,.2,.2]
  // Step one is qualified here, so one add is observed and the second level
  // becomes eligible only after the engine increments addedSteps.
  assert.equal(checkBlockPyramidAdd(lane,position,100.2,policy),true)
  assert.deepEqual(position.blockProbePrices,[100.2])
  position.addedSteps=1;position.lastAddPrice=100.2
  lane.blockStepReturns![1]=[.2,.2,.2]
  assert.equal(checkBlockPyramidAdd(lane,position,100.4,policy),true)
  assert.deepEqual(position.blockProbePrices,[100.2,100.4])
  position.addedSteps=0;position.lastAddPrice=100;position.blockProbePrices=[];lane.blockStepReturns![0]=[]
  assert.equal(checkBlockPyramidAdd(lane,position,100.2,policy),false,'unknown evidence must hold the first step')
  assert.equal(checkBlockPyramidAdd(lane,position,100.5,policy),false,'a held step cannot create phantom second or third probes')
  assert.deepEqual(position.blockProbePrices,[100.2])
})

test("Block pyramid Auto scales each eligible step from half to its configured ratio ceiling",()=>{
  const policy={...settings("pyramid").coordinations.block,ratio:.2,auto:{...auto,minSamples:2,minPF:1.1}}
  const lane={blockStepReturns:[[1.1,-1],[2.2,-1],[.9,-1]]} as LaneState
  assert.ok(Math.abs(blockPyramidStepRatio(lane,1,policy)-.1)<1e-12,"at the PF floor, Auto uses half the configured ratio")
  assert.ok(Math.abs(blockPyramidStepRatio(lane,2,policy)-.2)<1e-12,"at twice the PF floor, Auto uses the full configured ratio")
  assert.equal(blockPyramidStepRatio(lane,3,policy),0,"a step below its own PF floor cannot add volume")
  assert.equal(blockPyramidStepRatio({blockStepReturns:[[1,1]]} as LaneState,1,policy),.2,"a no-loss qualified window reaches the cap")
  assert.equal(blockPyramidStepRatio(lane,1,{...policy,auto:{...policy.auto,enabled:false}}),.2,"manual sizing keeps the configured ratio")
})

test("restoring a Block round preserves the locked multiplier and rejects invalid sizing", () => {
  const policy = settings("rounds")
  const engine = new TradingEngine(policy)
  engine.processCandles(symbol, bars.slice(0, 100))
  const state = engine.exportState()
  const lane = Object.values(state.lanes).find(lane=>lane.coordination==="block" && lane.stage==="base")!
  lane.blockRound = {closed:0,sum:0,net:-4,level:2,pauseRemaining:0,rounds:2,recoveryMultiplier:1.4}
  lane.blockStepReturns = [[.2,.3,-.1],[-1,-1,-1]]
  const restored = TradingEngine.fromSerialized(new TradingEngine(policy,state).serializeState()).exportState().lanes[lane.id]
  assert.equal(blockRoundBudget(restored,policy.coordinations.block),1.4)
  lane.blockRound.recoveryMultiplier = 11
  assert.throws(()=>new TradingEngine(policy,state),/Invalid Block recovery multiplier/)
})
