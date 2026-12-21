import assert from "node:assert/strict"
import { test } from "node:test"
import { DEFAULT_INTENT_BATCH_LIMIT, planExecutionIntents } from "../core/runtime-policy"
import type { ExecutionIntent } from "../core/types"
const now = 1_000_000
function intent(id: string, kind: ExecutionIntent["kind"], positionId = "position-a", timestamp = now - 1000): ExecutionIntent {
  return { id, kind, positionId, timestamp, connectionId: "bingx-x02", laneId: "lane-a", configId: "config-a", symbol: "BTC-USDT", direction: "long", requestedQuantity: 1, price: 100, notional: 100, stopLossPct: 1, takeProfitPct: 2, exitMode: "fixed", source: "real-qualified", status: "pending" }
}
const context = { now, activePositionIds: new Set(["position-a", "position-b"]), submittedIntentIds: new Set<string>() }

test("closed before submission cancels the entry instead of opening an orphan after its close", () => {
  const entry = intent("entry", "entry"), close = intent("close", "close", "position-a", now)
  const plan = planExecutionIntents([close, entry], { ...context, activePositionIds: new Set() })
  assert.deepEqual(plan.rejected.map(item => item.id), ["entry"])
  assert.deepEqual(plan.ready.map(item => item.id), ["close"])
})
test("a submitted unknown entry remains ahead of its own close for reconciliation", () => {
  const entry = intent("entry", "entry", "position-a", 1), close = intent("close", "close")
  const plan = planExecutionIntents([close, entry], { ...context, activePositionIds: new Set(), submittedIntentIds: new Set(["entry"]) })
  assert.equal(plan.rejected.length, 0)
  assert.deepEqual(plan.ready.map(item => item.id), ["entry", "close"])
})
test("stale or future entries and additions are rejected but closes are never age-discarded", () => {
  const plan = planExecutionIntents([intent("old", "entry", "position-a", now - 30_001), intent("future", "add", "position-a", now + 5_001), intent("close", "close", "position-b", 1)], context)
  assert.deepEqual(plan.rejected.map(item => item.id), ["old", "future"])
  assert.deepEqual(plan.ready.map(item => item.id), ["close"])
})
test("close priority between positions preserves FIFO within each position and batch limit", () => {
  const plan = planExecutionIntents([intent("b-entry", "entry", "position-b"), intent("a-close", "close", "position-a", now), intent("a-entry", "entry", "position-a", now - 2000), intent("a-add", "add", "position-a", now - 1000)], { ...context, limit: 3 })
  assert.deepEqual(plan.ready.map(item => item.id), ["a-entry", "a-add", "a-close"])
})
test("a deferred lot keeps its own closing order in sequence while another lot closes", () => {
  const add=intent("a-add","add"),close=intent("a-close","close","position-a",now)
  const other=intent("b-close","close","position-b",now)
  const retryAt=new Map([[add.id,now+1000]])
  const delayed=planExecutionIntents([add,close,other],{...context,retryAt,limit:2})
  assert.deepEqual(delayed.ready.map(row=>row.id),[other.id])
  const resumed=planExecutionIntents([add,close,other],{...context,now:now+1000,retryAt,limit:2})
  assert.deepEqual(resumed.ready.map(row=>row.id),[add.id,close.id])
})
test("duplicate and previously settled engine intents are not requeued", () => {
  const row = intent("entry", "entry")
  const plan = planExecutionIntents([row, row, { ...intent("settled", "entry"), status: "acknowledged" }], context)
  assert.deepEqual(plan.ready.map(item => item.id), ["entry"])
})
test("the default execution batch drains independent positions while preserving each position order", () => {
  const intents = Array.from({ length: DEFAULT_INTENT_BATCH_LIMIT + 3 }, (_, index) => {
    const id = "position-" + String(index).padStart(2, "0")
    return intent(id, "entry", id)
  })
  const plan = planExecutionIntents(intents, {
    now, activePositionIds: new Set(intents.map(row => row.positionId)), submittedIntentIds: new Set(),
  })
  assert.equal(plan.ready.length, DEFAULT_INTENT_BATCH_LIMIT)
  assert.deepEqual(plan.ready.map(row => row.positionId), intents.slice(0, DEFAULT_INTENT_BATCH_LIMIT).map(row => row.positionId))
})
test("one-per-position batching leaves unknown entries ahead of their follow-on intents", () => {
  const rows = [intent("a-entry", "entry", "position-a"), intent("a-close", "close", "position-a", now),
    intent("b-entry", "entry", "position-b"), intent("b-close", "close", "position-b", now)]
  const plan = planExecutionIntents(rows, { ...context, limit: 8, perPositionLimit: 1 })
  assert.deepEqual(plan.ready.map(row => row.id), ["a-entry", "b-entry"])
})
test("an add in retry cooldown holds back just that position's later close",()=>{
  const entry=intent("entry","entry","position-a",now-1000)
  const add=intent("add","add","position-a",now-500)
  const plan=planExecutionIntents([entry,add,intent("close","close","position-a",now),intent("other","entry","position-b",now)],
    {...context,retryAt:new Map([["add",now+1]])})
  assert.deepEqual(plan.ready.map(i=>i.id),["entry","other"])
})
