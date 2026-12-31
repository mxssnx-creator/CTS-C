import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { DemoExecutor, type ExecutorVenue, type ExecutionUpdate } from "../core/executor"
import { StateStore } from "../core/store"
import { stableClientOrderId, type OrderInput, type OrderOutcome, type VenueFill, type VenueOrder } from "../core/bingx"
import type { ExecutionIntent } from "../core/types"

const intent = (overrides: Partial<ExecutionIntent> = {}): ExecutionIntent => ({ id: "entry-1", connectionId: "x02", laneId: "lane-1", configId: "micro-1", symbol: "BTC-USDT", direction: "long",
  kind: "entry", positionId: "position-1", requestedQuantity: 2, timestamp: Date.now(), price: 100, notional: 200, takeProfitPct: 2, stopLossPct: 1, exitMode: "fixed", source: "real-qualified", status: "pending", ...overrides })
const status = (results: ExecutionUpdate[], id: string) => results.find((row) => row.id === id)?.status
function makeOrder(input: OrderInput, overrides: Partial<VenueOrder> = {}): VenueOrder {
  const conditional = input.type !== "MARKET" && input.type !== "LIMIT"
  return { orderId: `100${BigInt(`0x${input.clientOrderId.slice(5, 21)}`)}`, clientOrderId: input.clientOrderId, symbol: input.symbol,
    side: input.side, positionSide: input.positionSide, type: input.type, status: conditional ? "NEW" : "FILLED", quantity: Number(input.quantity), filledQuantity: conditional ? 0 : Number(input.quantity), averagePrice: conditional ? 0 : 100,
    price: 0, stopPrice: Number(input.stopPrice || 0), updateTime: Date.now(), ...overrides }
}
class Venue implements ExecutorVenue {
  configured = true
  submitted: OrderInput[] = []
  canceled: string[] = []
  orders = new Map<string, VenueOrder>()
  ledger = new Map<string, VenueFill[]>()
  submit?: (input: OrderInput) => Promise<OrderOutcome>
  conditionalSubmit?: (input: OrderInput) => Promise<OrderOutcome>
  fillOverride?: (order: VenueOrder) => VenueFill[]
  reads = { openOrders: 0, orderById: 0 }
  markets() { return this.submitted.filter((row) => row.type === "MARKET") }
  conditionals() { return this.submitted.filter((row) => row.type === "STOP_MARKET" || row.type === "TAKE_PROFIT_MARKET") }
  async positionMode() { return "hedge" as const }
  async ensureMaximumLeverage(_symbol:string,_direction:"long"|"short",beforeWrite?:()=>void){beforeWrite?.();return 100}
  async contracts() { return [{ symbol: "BTC-USDT", quantityPrecision: 3, pricePrecision: 2, minQuantity: 0.001, minNotional: 1, maxLongLeverage: 100, maxShortLeverage: 100, status: "1" }] }
  async positions() {
    const quantities = new Map<string,number>()
    for(const order of this.orders.values()){
      const direction=order.positionSide as "LONG"|"SHORT"
      if(direction!=="LONG"&&direction!=="SHORT")continue
      const opening=(direction==="LONG"&&order.side==="BUY")||(direction==="SHORT"&&order.side==="SELL")
      const key=`${order.symbol}:${direction}`
      quantities.set(key,(quantities.get(key)??0)+(opening?1:-1)*order.filledQuantity)
    }
    return [...quantities].filter(([,quantity])=>quantity>1e-10).map(([key,quantity])=>{
      const [symbol,direction]=key.split(":")
      return {positionId:`venue-${direction}`,symbol,direction:direction as "LONG"|"SHORT",quantity,entryPrice:100,markPrice:100,unrealizedPnl:0,leverage:1}
    })
  }
  async openOrders(): Promise<VenueOrder[]> {
    this.reads.openOrders++
    return structuredClone([...this.orders.values()].filter((order) => !["FILLED", "CANCELED", "CANCELLED", "REJECTED", "EXPIRED"].includes(order.status)))
  }
  async submitOrder(input: OrderInput, beforeWrite?: () => void): Promise<OrderOutcome> {
    beforeWrite?.()
    this.submitted.push(input)
    const hook = input.type === "MARKET" ? this.submit : this.conditionalSubmit
    const outcome: OrderOutcome = hook ? await hook(input) : { status: "accepted", clientOrderId: input.clientOrderId, order: makeOrder(input), recovered: false }
    if (outcome.status === "accepted") this.orders.set(input.clientOrderId, outcome.order)
    return structuredClone(outcome)
  }
  async reconcileOrder(_symbol: string, id: string): Promise<OrderOutcome> {
    const order = this.orders.get(id)
    return order ? { status: "accepted", clientOrderId: id, order: structuredClone(order), recovered: true } : { status: "unknown", clientOrderId: id, reason: "not yet confirmed" }
  }
  async orderById(_symbol: string, id: string): Promise<VenueOrder> {
    this.reads.orderById++
    const order = [...this.orders.values()].find((row) => row.orderId === id)
    if (!order) throw new Error("unavailable")
    return structuredClone(order)
  }
  async cancelOwnedOrder(_symbol: string, clientId: string, venueId?: string, beforeWrite?: () => void): Promise<OrderOutcome> {
    const order = this.orders.get(clientId)
    assert.ok(order, "cancel must target a known local order")
    assert.equal(venueId, order.orderId)
    beforeWrite?.()
    this.canceled.push(order.orderId)
    if (!["FILLED", "CANCELED"].includes(order.status)) order.status = "CANCELED"
    return { status: "accepted", clientOrderId: clientId, order: structuredClone(order), recovered: false }
  }
  async fills(orderId: string): Promise<VenueFill[]> {
    const order = [...this.orders.values()].find((row) => row.orderId === orderId)
    assert.ok(order, "fill query must target an accepted owned order")
    if (this.fillOverride) return this.fillOverride(order)
    const existing = this.ledger.get(orderId) || []
    const quantity = order.filledQuantity - existing.reduce((sum, fill) => sum + fill.quantity, 0)
    if (quantity > 1e-10) {
      const notional = order.filledQuantity * order.averagePrice - existing.reduce((sum, fill) => sum + fill.price * fill.quantity, 0)
      const closing = order.positionSide === "LONG" ? order.side === "SELL" : order.side === "BUY"
      const realizedPnl = closing ? (notional - quantity * 100) * (order.positionSide === "LONG" ? 1 : -1) : 0
      existing.push({ tradeId: `${orderId}${existing.length + 1}`, orderId, symbol: order.symbol, side: order.side, price: notional / quantity, quantity, realizedPnl, fee: -notional * 0.001, timestamp: Date.now() })
      this.ledger.set(orderId, existing)
    }
    return structuredClone(existing)
  }
}

test('external full closes require two observations, tombstone only owned lots and permit later fresh positions',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close());const venue=new Venue();let now=Date.now();const executor=new DemoExecutor(store,venue,{now:()=>now})
 const first=intent({timestamp:now,qualificationId:'proof'});await executor.process([first]);assert.equal(executor.lots()[0].leverage,100)
 const native=[...venue.orders.values()].find(o=>o.type==='MARKET')!
 venue.orders.set('external-manual',{...native,orderId:'99001',clientOrderId:'external-manual',side:'SELL',quantity:2,filledQuantity:2,averagePrice:101})
 now+=20000;await executor.process([]);assert.equal(executor.lots()[0].quantity,2,'a single flat observation cannot settle a lot')
 now+=1001;await executor.process([]);const lot=executor.lots()[0];assert.equal(lot.quantity,0);assert.ok(lot.externalClosure?.confirmedAt);assert.equal(lot.realizedNetPnl,null);assert.equal(lot.protection,'closed');assert.equal(executor.summary().validatedExecutionPF.incomplete,1)
 const before=venue.markets().length;await executor.process([first]);await executor.process([intent({id:'different-id-same-position',timestamp:now})]);assert.equal(venue.markets().length,before)
 assert.equal(status(await executor.process([intent({id:'upcoming',positionId:'position-2',timestamp:now})]),'upcoming'),'acknowledged');assert.equal(venue.markets().length,before+1)
 assert.ok(!venue.canceled.includes('99001'))
})

test('execution namespaces isolate identical signals in separate journals and remain stable across restart',t=>{
 const a=new StateStore(':memory:'),b=new StateStore(':memory:');t.after(()=>{a.close();b.close()});const venue=new Venue()
 const first=new DemoExecutor(a,venue),other=new DemoExecutor(b,venue)
 assert.notEqual(first.clientOrderId('x02','same-signal'),other.clientOrderId('x02','same-signal'))
 assert.equal(first.clientOrderId('x02','same-signal'),new DemoExecutor(a,venue).clientOrderId('x02','same-signal'))
})
test('legacy reserved order identities are resumed exactly and cannot be replaced by a new namespace',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close());const venue=new Venue(),entry=intent(),legacy=stableClientOrderId('x02',entry.id)
 store.claimIntent(legacy,{intent:entry,order:{clientOrderId:legacy,symbol:'BTC-USDT',side:'BUY',positionSide:'LONG',type:'MARKET',quantity:'2'}})
 const executor=new DemoExecutor(store,venue);assert.equal(executor.clientOrderId('x02',entry.id),legacy)
 await executor.process([entry]);assert.equal(venue.markets().length,0);assert.equal(store.intents().length,1)
})
test('unavailable or partial external inventory cannot fabricate a settled lot or its PnL',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close());const venue=new Venue();let now=Date.now();const executor=new DemoExecutor(store,venue,{now:()=>now})
 await executor.process([intent({timestamp:now})]);const native=[...venue.orders.values()].find(o=>o.type==='MARKET')!
 venue.orders.set('partial-manual',{...native,orderId:'99002',clientOrderId:'partial-manual',side:'SELL',quantity:1,filledQuantity:1});now+=20000;await executor.process([]);assert.equal(executor.lots()[0].quantity,2)
 venue.positions=async()=>{throw Error('inventory unavailable')};now+=2000;await executor.process([]);assert.equal(executor.lots()[0].quantity,2);assert.equal(executor.summary().executionPF.closed,0)
})
test('paper/exchange comparisons persist exact position pairs across restart and keep losing executions',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close());const venue=new Venue(),executor=new DemoExecutor(store,venue)
 const first=intent({qualificationId:'proof'});await executor.process([first]);await executor.process([intent({id:'close-for-comparison',kind:'close',qualificationId:'proof'})])
 const simulated:any={id:first.positionId,laneId:first.laneId,configId:first.configId,symbol:first.symbol,direction:'long',stage:'live',coordination:'normal',openedAt:first.timestamp,closedAt:first.timestamp+60000,entryPrice:100,exitPrice:100,quantity:2,notional:200,grossPnl:0,cost:.22,netPnl:-.22,netReturnPct:-.11,source:'paper',fills:[]}
 executor.recordSimulatedClose('x02',simulated);executor.recordSimulatedClose('x02',simulated)
 const comparison=new DemoExecutor(store,venue).comparison();assert.equal(comparison.matched,1);assert.equal(comparison.coveragePct,100);assert.equal(comparison.exchangePF.profitFactor,0);assert.equal(comparison.simulatedPF.profitFactor,0);assert.ok(Math.abs(comparison.meanDeltaPp!+.09)<1e-10)
 assert.throws(()=>executor.recordSimulatedClose('x02',{...simulated,netReturnPct:5}),/changed/)
})

test('orders are sized by volume factor with no per-order or aggregate notional ceilings',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close())
 const venue=new Venue(),executor=new DemoExecutor(store,venue)
 const first=intent({id:'entry-a',positionId:'position-a'})
 assert.equal(status(await executor.process([first]),first.id),'acknowledged')
 const second=intent({id:'entry-b',positionId:'position-b'})
 assert.equal(status(await executor.process([second]),second.id),'acknowledged','a second $200 ticket is not blocked by a $250 aggregate ceiling')
 const added=intent({id:'uncapped-add',kind:'add',positionId:'position-a',requestedQuantity:2})
 assert.equal(status(await executor.process([added]),added.id),'acknowledged','an add is not blocked by a per-order ceiling')
 const close=intent({id:'uncapped-close',kind:'close',positionId:'position-a'})
 assert.equal(status(await executor.process([close]),close.id),'acknowledged');assert.equal(executor.lots()[0].quantity,0)
})

test('Block round allocation multiplies the normalized base quantity without a notional cap',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close())
 const venue=new Venue(),executor=new DemoExecutor(store,venue)
 const entry=intent({requestedQuantity:.0014,entryAllocationRatio:1.4})
 assert.equal(status(await executor.process([entry]),entry.id),'acknowledged')
 assert.equal(Number(venue.markets()[0].quantity),.014,'minimum base .01 must be multiplied by 1.4')
 assert.equal(executor.lots()[0].quantity,.014)
})

test('sub-tick micro protection is rejected before any exchange entry or protection cancellation',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close())
 const venue=new Venue(),executor=new DemoExecutor(store,venue)
 const entry=intent({stopLossPct:.001})
 const updates=await executor.process([entry])
 assert.equal(status(updates,entry.id),'rejected');assert.match(updates[0].error!,/price tick/)
 assert.equal(venue.submitted.length,0);assert.equal(venue.canceled.length,0);assert.equal(executor.lots().length,0)
})

test('an account-scoped executor rejects intents from another connection before market access',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close())
 const venue=new Venue(),executor=new DemoExecutor(store,venue,{connectionId:'bingx-x01'})
 assert.equal(status(await executor.process([intent({connectionId:'bingx-x02'})]),'entry-1'),'rejected')
 assert.equal(venue.submitted.length,0);assert.equal(executor.lots().length,0)
})

test('execution PF uses actual net returns of closed lots and keeps losing qualified executions',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close())
 const venue=new Venue(),executor=new DemoExecutor(store,venue)
 let price=100;venue.submit=async input=>({status:'accepted',clientOrderId:input.clientOrderId,order:makeOrder(input,{averagePrice:price}),recovered:false})
 for(const [direction,quantity] of [['long',1],['short',10]] as const){
  price=100
  const entry=intent({id:direction+'-entry',positionId:direction,connectionId:'bingx-x02',direction,requestedQuantity:quantity,qualificationId:'qualified-'+direction})
  assert.equal(status(await executor.process([entry]),entry.id),'acknowledged')
  price=103
  const close={...entry,id:direction+'-close',kind:'close' as const}
  assert.equal(status(await executor.process([close]),close.id),'acknowledged')
 }
 const s=executor.summary()
 assert.equal(s.validatedExecutionPF.closed,2);assert.equal(s.executionPF.closed,2);assert.equal(s.executionPF.incomplete,0)
 assert.ok(Math.abs(s.validatedExecutionPF.profitFactor-2.797/3.203)<1e-9,'return PF must not be distorted by the losing lot having 10 times the notional')
 assert.ok(Math.abs(s.validatedExecutionPF.monetaryProfitFactor-2.797/32.03)<1e-9,'monetary PF must reflect the actual unequal position sizes')
 const lots=executor.lots();assert.ok(lots.some(l=>l.realizedNetPnl!<0));assert.deepEqual(s.validatedExecutionPF,s.executionPF)
 const missing={...lots[0],id:'incomplete',realizedNetPnl:null}
 const partial=executor.summary([...lots,missing]).validatedExecutionPF
 assert.equal(partial.incomplete,1);assert.equal(partial.closed,2)
 assert.ok(Math.abs(partial.monetaryProfitFactor-2.797/32.03)<1e-9,'incomplete results must not be fabricated as zero')
 const malformed={...lots[0],id:'malformed',openedNotional:-1}
 assert.equal(executor.summary([...lots,malformed]).validatedExecutionPF.incomplete,1)
 const unqualified={...lots[1],id:'unqualified',executionIntent:{...lots[1].executionIntent,qualificationId:undefined}}
 const filtered=executor.summary([lots[0],unqualified])
 assert.equal(filtered.validatedExecutionPF.closed,1);assert.equal(filtered.executionPF.closed,2)
 assert.equal(filtered.validatedExecutionPF.monetaryPfState,'no-losses')
})

test('exchange minimum normalization preserves Block entry/add proportions using one captured scale',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close())
 const venue=new Venue(),executor=new DemoExecutor(store,venue)
 const entry=intent({requestedQuantity:.001,minimumAddRatio:.2})
 assert.equal(status(await executor.process([entry]),entry.id),'acknowledged')
 assert.equal(executor.lots()[0].quantity,.05)
 const add={...entry,id:'proportional-add',kind:'add' as const,requestedQuantity:.0002}
 assert.equal(status(await executor.process([add]),add.id),'acknowledged')
 assert.ok(Math.abs(executor.lots()[0].quantity-.06)<1e-12)
 assert.ok(Math.abs(Number(venue.markets()[1].quantity)/Number(venue.markets()[0].quantity)-.2)<1e-12)
 assert.equal(executor.lots()[0].entryQuantityScale,50)
 const close={...entry,id:'proportional-close',kind:'close' as const}
 assert.equal(status(await executor.process([close]),close.id),'acknowledged');assert.equal(executor.lots()[0].quantity,0)
})

test('a final partial entry uses its actual scale and refuses an impossible small add without unprotecting it',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close())
 const venue=new Venue(),executor=new DemoExecutor(store,venue)
 venue.submit=async input=>({status:'accepted',clientOrderId:input.clientOrderId,order:makeOrder(input,{status:'CANCELED',filledQuantity:.025}),recovered:false})
 const entry=intent({requestedQuantity:.001,minimumAddRatio:.2})
 assert.equal(status(await executor.process([entry]),entry.id),'acknowledged');assert.equal(executor.lots()[0].entryQuantityScale,25)
 const add={...entry,id:'partial-small-add',kind:'add' as const,requestedQuantity:.0002}
 assert.equal(status(await executor.process([add]),add.id),'rejected');assert.equal(venue.canceled.length,0);assert.equal(executor.lots()[0].protection,'active')
})

test('relative sizing stays exact when the exchange minimum falls between lot steps',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close())
 const venue=new Venue(),executor=new DemoExecutor(store,venue)
 const entry=intent({price:103,requestedQuantity:.001,minimumAddRatio:.2})
 assert.equal(status(await executor.process([entry]),entry.id),'acknowledged')
 assert.equal(Number(venue.markets()[0].quantity),.05)
 const add={...entry,id:'fractional-step-add',kind:'add' as const,requestedQuantity:.0002}
 assert.equal(status(await executor.process([add]),add.id),'acknowledged')
 assert.equal(Number(venue.markets()[1].quantity),.01)
 assert.ok(Math.abs(Number(venue.markets()[1].quantity)/Number(venue.markets()[0].quantity)-.2)<1e-12)
 const impossible={...entry,id:'fractional-impossible',kind:'add' as const,requestedQuantity:.00021}
 const canceled=venue.canceled.length
 assert.equal(status(await executor.process([impossible]),impossible.id),'rejected')
 assert.equal(venue.canceled.length,canceled);assert.equal(executor.lots()[0].protection,'active')
})

test('an addition sized by value is placed at the nearest lot step instead of being refused',async t=>{
 const store=new StateStore(':memory:');t.after(()=>store.close())
 const venue=new Venue(),executor=new DemoExecutor(store,venue)
 const entry=intent({requestedQuantity:2,minimumAddRatio:.5})
 assert.equal(status(await executor.process([entry]),entry.id),'acknowledged')
 // Half the entry value after a price fall of 0.25 percent, as the x02 run asked for on ZIL.
 for(const [id,requestedQuantity] of [['add-down',1.0022],['add-up',1.0078]] as const){
  const add={...entry,id,kind:'add' as const,requestedQuantity}
  assert.equal(status(await executor.process([add]),add.id),'acknowledged')
 }
 assert.deepEqual(venue.markets().slice(1).map(order=>Number(order.quantity)),[1.002,1.008])
 assert.ok(Math.abs(executor.lots()[0].quantity-4.01)<1e-12)
 assert.equal(executor.lots()[0].protection,'active')
})

test("actual fills create owned lots and native brackets exactly once", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  assert.equal(status(await executor.process([intent()]), "entry-1"), "acknowledged")
  await executor.process([intent()])
  assert.equal(venue.markets().length, 1)
  assert.equal(executor.lots()[0].quantity, 2)
  assert.equal(venue.markets()[0].stopLoss, undefined)
  assert.equal(venue.conditionals().find((row) => row.type === "STOP_MARKET")!.stopPrice, 99)
  assert.equal(venue.conditionals().find((row) => row.type === "TAKE_PROFIT_MARKET")!.stopPrice, 102)
  assert.equal(venue.conditionals().length, 2)
  assert.equal(executor.lots()[0].protection, "active")
  assert.equal(executor.summary().fees, 0.2)
  assert.deepEqual(executor.summary().positions,{open:1,long:1,short:0})
  assert.deepEqual(executor.summary().orders,{confirmed:3,filled:1,working:2,partial:0})
})

test("partial fills use cumulative actual size and reconcile fees without duplicates", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  venue.submit = async (input) => ({ status: "accepted", clientOrderId: input.clientOrderId, order: makeOrder(input, { status: "PARTIALLY_FILLED", filledQuantity: 0.5, averagePrice: 100 }), recovered: false })
  assert.equal(status(await executor.process([intent()]), "entry-1"), "unknown")
  assert.equal(executor.lots()[0].quantity, 0.5)
  assert.equal(executor.summary().fees, 0.05)
  const existing = venue.orders.get(executor.clientOrderId("x02", "entry-1"))!
  existing.status = "FILLED"; existing.filledQuantity = 2; existing.averagePrice = 101
  await executor.process([])
  assert.equal(executor.lots()[0].quantity, 2)
  assert.equal(executor.lots()[0].averageEntry, 101)
  assert.equal(executor.summary().fees, 0.202)
  await executor.process([])
  assert.equal(executor.lots()[0].quantity, 2)
  assert.equal(executor.summary().fees, 0.202)
  assert.equal((store.database.prepare("SELECT COUNT(*) AS n FROM execution_fill_ledger").get() as { n: number }).n, 2)
})

test("unknown outcomes survive restart and are queried without another market POST", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "ctsc-executor-")); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const filename = path.join(dir, "state.sqlite")
  const firstStore = new StateStore(filename), venue = new Venue()
  venue.submit = async (input) => ({ status: "unknown", clientOrderId: input.clientOrderId, reason: "response lost" })
  assert.equal(status(await new DemoExecutor(firstStore, venue).process([intent()]), "entry-1"), "unknown")
  firstStore.close()
  const restored = new StateStore(filename); t.after(() => restored.close())
  const executor = new DemoExecutor(restored, venue)
  await executor.process([intent()])
  assert.equal(venue.markets().length, 1)
  const id = executor.clientOrderId("x02", "entry-1")
  venue.orders.set(id, makeOrder(venue.markets()[0]))
  await executor.process([intent()])
  assert.equal(venue.markets().length, 1)
  assert.equal(executor.lots()[0].quantity, 2)
})

test("SQLite intent is committed and visible before POST", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "ctsc-prewrite-")); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const filename = path.join(dir, "state.sqlite"), store = new StateStore(filename); t.after(() => store.close())
  const venue = new Venue()
  venue.submit = async (input) => {
    const freshReader = new StateStore(filename)
    assert.equal(freshReader.intent(input.clientOrderId)?.status, "reserved")
    freshReader.close()
    return { status: "rejected", clientOrderId: input.clientOrderId, reason: "test rejection" }
  }
  const executor = new DemoExecutor(store, venue)
  assert.equal(status(await executor.process([intent()]), "entry-1"), "rejected")
  assert.equal(executor.lots().length, 0)
})

test("manual close cancels only its own brackets and uses the actual lot quantity", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  await executor.process([intent()])
  const wrong = intent({ id: "wrong-close", kind: "close", laneId: "another-lane", requestedQuantity: 999 })
  assert.equal(status(await executor.process([wrong]), wrong.id), "rejected")
  assert.equal(venue.markets().length, 1)
  venue.submit = async (input) => ({ status: "accepted", clientOrderId: input.clientOrderId, order: makeOrder(input, { averagePrice: 110 }), recovered: false })
  assert.equal(status(await executor.process([intent({ id: "close-1", kind: "close", requestedQuantity: 999 })]), "close-1"), "acknowledged")
  assert.equal(Number(venue.markets()[1].quantity), 2)
  assert.equal(venue.markets()[1].side, "SELL")
  assert.equal(venue.canceled.length, 2)
  assert.equal(executor.lots()[0].quantity, 0)
  assert.equal(executor.lots()[0].realizedGrossPnl, 20)
  assert.ok(Math.abs(executor.lots()[0].fees! - 0.42) < 1e-10)
  assert.ok(Math.abs(executor.lots()[0].realizedNetPnl! - 19.58) < 1e-10)
  assert.equal(executor.lots()[0].exchangeRealizedPnl, 20)
})

test("concurrent process calls issue one market write for one candidate", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  await Promise.all([executor.process([intent()]), executor.process([intent()])])
  assert.equal(venue.markets().length, 1)
})

test("unexplained venue reduction defers closes and new entries", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  await executor.process([intent()])
  venue.positions = async () => []
  assert.equal(status(await executor.process([intent({ id: "close-1", kind: "close" })]), "close-1"), "unknown")
  assert.equal(status(await executor.process([intent({ id: "entry-2", positionId: "position-2", laneId: "lane-2" })]), "entry-2"), "unknown")
  assert.equal(venue.markets().length, 1)
})

test("foreign same-side inventory is left untouched while the other hedge side can trade", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), ownPositions = venue.positions.bind(venue), executor = new DemoExecutor(store, venue)
  venue.positions = async () => [...await ownPositions(), {positionId:"foreign",symbol:"BTC-USDT",direction:"LONG",quantity:7,entryPrice:100,markPrice:100,unrealizedPnl:0,leverage:1}]
  const blocked = await executor.process([intent()])
  assert.equal(status(blocked,"entry-1"),"unknown")
  assert.match(blocked.find(row=>row.id==="entry-1")?.error??"",/differs from owned lots/)
  assert.equal(venue.submitted.length,0)
  const short=intent({id:"short",direction:"short",laneId:"short-lane",positionId:"short-position"})
  assert.equal(status(await executor.process([short]),"short"),"acknowledged")
  assert.equal(venue.markets().length,1)
  assert.equal(venue.markets()[0].positionSide,"SHORT")
})

test("unrelated same-side orders, including a copied CTS-C prefix, cannot be canceled or traded against", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  const unrelated=makeOrder({symbol:"BTC-USDT",side:"BUY",positionSide:"LONG",quantity:2,type:"LIMIT",clientOrderId:stableClientOrderId("external","order")},{status:"NEW",filledQuantity:0})
  venue.orders.set(unrelated.clientOrderId,unrelated)
  const result=await executor.process([intent()])
  assert.equal(status(result,"entry-1"),"unknown")
  assert.match(result.find(row=>row.id==="entry-1")?.error??"",/unrelated open order/)
  assert.equal(venue.submitted.length,0)
  assert.deepEqual(venue.canceled,[])
  assert.equal(venue.orders.get(unrelated.clientOrderId)?.status,"NEW")
})

test("a new foreign position does not cause cancellation of owned protection", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  assert.equal(status(await executor.process([intent()]),"entry-1"),"acknowledged")
  const ownPositions=venue.positions.bind(venue)
  venue.positions=async()=>[...await ownPositions(),{positionId:"foreign",symbol:"BTC-USDT",direction:"LONG",quantity:1,entryPrice:100,markPrice:100,unrealizedPnl:0,leverage:1}]
  const close=intent({id:"close-with-foreign",kind:"close"})
  assert.equal(status(await executor.process([close]),close.id),"unknown")
  assert.equal(venue.markets().length,1)
  assert.deepEqual(venue.canceled,[])
  assert.equal(executor.lots()[0].protection,"active")
})

test("all unresolved intents remain visible beyond the former 1000-row window", (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  for (let index = 0; index < 1001; index++) store.claimIntent(`intent-${index}`, {})
  assert.equal(store.unresolvedIntents().length, 1001)
  assert.equal(store.intent("intent-0")?.status, "reserved")
})

test("native protective fill closes only its owned lane and cancels its sibling", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  await executor.process([intent(), intent({ id: "entry-2", positionId: "position-2", laneId: "lane-2" })])
  const firstStop = venue.orders.get(venue.conditionals()[0].clientOrderId)!
  const firstTakeProfit = venue.orders.get(venue.conditionals()[1].clientOrderId)!
  firstStop.status = "FILLED"; firstStop.filledQuantity = 2; firstStop.averagePrice = 99
  await executor.process([])
  const first = executor.lots().find((lot) => lot.laneId === "lane-1")!, second = executor.lots().find((lot) => lot.laneId === "lane-2")!
  assert.equal(first.quantity, 0)
  assert.equal(first.realizedGrossPnl, -2)
  assert.equal(first.protection, "closed")
  assert.equal(second.quantity, 2)
  assert.equal(second.protection, "active")
  assert.deepEqual(venue.canceled, [firstTakeProfit.orderId])
  assert.equal(venue.markets().length, 2)
})

test("terminal partial close remains pending until exact residual is filled", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  await executor.process([intent()])
  let closes = 0
  venue.submit = async (input) => ({ status: "accepted", clientOrderId: input.clientOrderId,
    order: makeOrder(input, ++closes === 1 ? { status: "CANCELED", filledQuantity: 0.5, averagePrice: 110 } : { status: "FILLED", averagePrice: 111 }), recovered: false })
  const close = intent({ id: "close-1", kind: "close" })
  assert.equal(status(await executor.process([close]), close.id), "unknown")
  assert.equal(executor.lots()[0].quantity, 1.5)
  assert.equal(status(await executor.process([close]), close.id), "acknowledged")
  assert.equal(executor.lots()[0].quantity, 0)
  assert.equal(Number(venue.markets()[2].quantity), 1.5)
  assert.equal(venue.markets()[2].side, "SELL")
  assert.notEqual(venue.markets()[2].clientOrderId, venue.markets()[1].clientOrderId)
  await executor.process([close])
  assert.equal(venue.markets().length, 3)
})

test("signed rebates and repeated fill responses do not double-charge fees", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  venue.fillOverride = (order) => [{ tradeId: `${order.orderId}1`, orderId: order.orderId, symbol: order.symbol, side: order.side, price: 100, quantity: 2, realizedPnl: 0, fee: 0.04, timestamp: Date.now() }]
  await executor.process([intent()]); await executor.process([]); await executor.process([])
  assert.equal(executor.summary().fees, -0.04)
  assert.equal(executor.summary().realizedNetPnl, 0.04)
  assert.equal((store.database.prepare("SELECT COUNT(*) AS n FROM execution_fill_ledger").get() as { n: number }).n, 1)
})

test("stale entry and add intents never send new orders", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), now = Date.now(), executor = new DemoExecutor(store, venue, { now: () => now, maxIntentAgeMs: 30_000 })
  assert.equal(status(await executor.process([intent({ timestamp: now - 30_001 })]), "entry-1"), "rejected")
  assert.equal(venue.submitted.length, 0)
  await executor.process([intent({ timestamp: now })])
  assert.equal(status(await executor.process([intent({ id: "add-1", kind: "add", timestamp: now - 30_001 })]), "add-1"), "rejected")
  assert.equal(venue.markets().length, 1)
})

test("lost writer lease blocks POST and discards late receipts until the next owner reconciles", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue()
  let owns = false
  const executor = new DemoExecutor(store, venue, { beforeSubmit: () => { if (!owns) throw new Error("writer lease lost") } })
  await assert.rejects(executor.process([intent()]), /writer lease lost/)
  assert.equal(venue.submitted.length, 0)
  owns = true
  venue.submit = async (input) => { owns = false; return { status: "accepted", clientOrderId: input.clientOrderId, order: makeOrder(input), recovered: false } }
  await assert.rejects(executor.process([intent()]), /writer lease lost/)
  assert.equal(venue.markets().length, 1)
  assert.equal(executor.lots().length, 0)
  assert.equal(store.intent(executor.clientOrderId("x02", "entry-1"))!.status, "reserved")
  owns = true
  const freshOwner = new DemoExecutor(store, venue, { beforeSubmit: () => { if (!owns) throw new Error("writer lease lost") } })
  await freshOwner.process([intent()])
  assert.equal(venue.markets().length, 1)
  assert.equal(freshOwner.lots()[0].quantity, 2)
})

test("unknown native protection is never resubmitted and blocks another entry", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  venue.conditionalSubmit = async (input) => ({ status: "unknown", clientOrderId: input.clientOrderId, reason: "native conditional reply lost" })
  await executor.process([intent()])
  await executor.process([intent()])
  assert.equal(venue.conditionals().length, 1)
  assert.equal(executor.lots()[0].protection, "unknown")
  const second = intent({ id: "entry-2", positionId: "position-2", laneId: "lane-2" })
  assert.equal(status(await executor.process([second]), second.id), "unknown")
  assert.equal(venue.markets().length, 1)
})

test("native cumulative order fee snapshots replace partial totals without inventing exchange realized PnL", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  venue.submit = async (input) => ({ status: "accepted", clientOrderId: input.clientOrderId, order: makeOrder(input, { status: "PARTIALLY_FILLED", filledQuantity: 0.5 }), recovered: false })
  venue.fillOverride = (order) => [{ tradeId: null, granularity: "order", orderId: order.orderId, symbol: order.symbol, side: order.side,
    price: order.averagePrice, quantity: order.filledQuantity, fee: -order.filledQuantity * order.averagePrice * 0.0006, realizedPnl: null, timestamp: Date.now() }]
  await executor.process([intent()])
  assert.equal(executor.summary().fees, 0.03)
  const entry = venue.orders.get(executor.clientOrderId("x02", "entry-1"))!
  entry.status = "FILLED"; entry.filledQuantity = 2
  await executor.process([]); await executor.process([])
  assert.equal(executor.summary().fees, 0.12)
  assert.equal(executor.summary().exchangeRealizedPnl, null)
  assert.equal((store.database.prepare("SELECT COUNT(*) AS n FROM execution_fill_ledger").get() as { n: number }).n, 1)
  venue.submit = async (input) => ({ status: "accepted", clientOrderId: input.clientOrderId, order: makeOrder(input, { averagePrice: 110 }), recovered: false })
  await executor.process([intent({ kind: "close", id: "close-1" })]); await executor.process([])
  assert.equal(executor.summary().realizedGrossPnl, 20)
  assert.ok(Math.abs(executor.summary().fees! - 0.252) < 1e-10)
  assert.ok(Math.abs(executor.summary().realizedNetPnl! - 19.748) < 1e-10)
  assert.equal(executor.summary().exchangeRealizedPnl, null)
})

test("regressing or over-covered native fee snapshots cannot complete accounting", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  let quantity = 0.5
  venue.submit = async (input) => ({ status: "accepted", clientOrderId: input.clientOrderId, order: makeOrder(input, { status: "PARTIALLY_FILLED", filledQuantity: 0.5 }), recovered: false })
  venue.fillOverride = (order) => [{ tradeId: null, granularity: "order", orderId: order.orderId, symbol: order.symbol, side: order.side,
    price: order.averagePrice, quantity, fee: -quantity * 0.06, realizedPnl: null, timestamp: Date.now() }]
  await executor.process([intent()])
  const entry = venue.orders.get(executor.clientOrderId("x02", "entry-1"))!
  entry.status = "FILLED"; entry.filledQuantity = 2
  quantity = 0.25
  await executor.process([])
  assert.equal(executor.summary().fees, null)
  assert.equal(executor.summary().realizedNetPnl, null)
  assert.equal((store.database.prepare("SELECT quantity FROM execution_fill_ledger").get() as { quantity: number }).quantity, 0.5)
  quantity = 3
  await executor.process([])
  assert.equal(executor.summary().fees, null)
  assert.equal((store.database.prepare("SELECT quantity FROM execution_fill_ledger").get() as { quantity: number }).quantity, 0.5)
  quantity = 2
  await executor.process([])
  assert.equal(executor.summary().fees, 0.12)
})

test("300 owned lots reconcile open native orders in one batch without per-order reads or writes", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  const intents = Array.from({ length: 300 }, (_, index) => intent({ id: `entry-${index}`, positionId: `position-${index}`, laneId: `lane-${index}` }))
  await executor.process(intents)
  assert.equal(executor.lots().filter((lot) => lot.quantity > 0).length, 300)
  assert.equal(venue.conditionals().length, 600)
  const writes = venue.submitted.length
  venue.reads.openOrders = 0; venue.reads.orderById = 0
  await executor.process([])
  assert.equal(venue.reads.openOrders, 1)
  assert.equal(venue.reads.orderById, 0)
  assert.equal(venue.submitted.length, writes)
  assert.equal(executor.summary().protectionGaps, 0)
})


test("definite protection failure blocks more exposure but permits owned close", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  const original = venue.submitOrder.bind(venue)
  venue.submitOrder = async (input, beforeWrite) => input.type === "STOP_MARKET"
    ? {status:"rejected",clientOrderId:input.clientOrderId,reason:"invalid protection"}
    : original(input,beforeWrite)
  await executor.process([intent()])
  assert.equal(executor.lots()[0].protection,"error")
  const count = venue.submitted.length
  const results = await executor.process([intent({id:"blocked-entry",positionId:"second-position",laneId:"second-lane"}),intent({id:"blocked-add",kind:"add"})])
  assert.equal(results.find(row=>row.id==="blocked-entry")?.status,"unknown")
  assert.equal(results.find(row=>row.id==="blocked-add")?.status,"unknown")
  assert.equal(venue.submitted.length,count)
  const close = await executor.process([intent({id:"close-despite-gap",kind:"close"})])
  assert.equal(close.find(row=>row.id==="close-despite-gap")?.status,"acknowledged")
  assert.equal(executor.lots()[0].quantity,0)
})


test("unavailable position reads defer an unsubmitted add instead of rejecting it permanently", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue(), executor = new DemoExecutor(store, venue)
  await executor.process([intent()])
  const original = venue.positionMode.bind(venue), before = venue.submitted.length
  venue.positionMode = async () => { throw new Error("BingX rejected request (code 109400): timestamp expired") }
  const add = intent({id:"read-recover-add",kind:"add"})
  const result = await executor.process([add])
  assert.equal(result.find(row=>row.id===add.id)?.status,"unknown")
  assert.match(result.find(row=>row.id===add.id)?.error??"",/Position mode read unavailable/)
  assert.equal(venue.submitted.length,before)
  assert.equal(store.intent(executor.clientOrderId("x02",add.id)),undefined)
  venue.positionMode = original
  assert.equal((await executor.process([add])).find(row=>row.id===add.id)?.status,"acknowledged")
  assert.equal(executor.lots()[0].quantity,4)
})

test("paper closure during async preflight rejects the durable intent before POST", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  const venue = new Venue()
  let stillOpen = true
  const positions = venue.positions.bind(venue)
  venue.positions = async () => { const result = await positions(); stillOpen = false; return result }
  const executor = new DemoExecutor(store,venue,{validateIntent:()=>{if(!stillOpen)throw new Error("Paper position already closed")}})
  const result = await executor.process([intent()])
  assert.equal(result.find(row=>row.id==='entry-1')?.status,'rejected')
  assert.match(result.find(row=>row.id==='entry-1')?.error??'',/Canceled before exchange write: Paper position already closed/)
  assert.equal(venue.submitted.length,0)
  assert.equal(store.intent(executor.clientOrderId('x02','entry-1'))?.status,'rejected')
  await executor.process([intent()])
  assert.equal(venue.submitted.length,0)
})

test("actual VST parent-to-filled-child fixture closes only its owned lot and books child fees", async (t) => {
  const store=new StateStore(':memory:');t.after(()=>store.close())
  const venue=new Venue(),executor=new DemoExecutor(store,venue)
  const first=intent(),other=intent({id:'other-entry',positionId:'other-position',laneId:'other-lane'})
  await executor.process([first,other])
  const firstStop=venue.conditionals().find(row=>row.type==='STOP_MARKET')!
  const parent=venue.orders.get(firstStop.clientOrderId)!,parentId=parent.orderId
  const childId='2120171672427302912'
  const child={...parent,orderId:childId,triggerOrderId:parentId,status:'FILLED',filledQuantity:2,averagePrice:99}
  venue.orders.set(firstStop.clientOrderId,child)
  const read=venue.orderById.bind(venue)
  venue.orderById=async(symbol,id)=>id===parentId?structuredClone(child):read(symbol,id)
  venue.fillOverride=(order)=>[{orderId:order.orderId,tradeId:order.orderId===childId?'270010148':`${order.orderId}1`,symbol:order.symbol,side:order.side,quantity:order.filledQuantity,price:order.averagePrice,fee:order.orderId===childId?-0.001065:-0.001066,realizedPnl:order.orderId===childId?-2:0,timestamp:Date.now()}]
  await executor.process([])
  const closed=executor.lots().find(row=>row.laneId===first.laneId)!,untouched=executor.lots().find(row=>row.laneId===other.laneId)!
  assert.equal(closed.quantity,0)
  assert.equal(closed.protection,'closed')
  assert.equal(untouched.quantity,2)
  assert.equal(untouched.protection,'active')
  const journal=store.intents(100).find(row=>(row.result as any)?.outcome?.order?.orderId===childId)!
  assert.equal((journal.result as any).feeQuantity,2)
  assert.equal((journal.result as any).outcome.order.triggerOrderId,parentId)
  const native=store.database.prepare('SELECT fee FROM execution_fill_ledger WHERE order_id=?').get(childId)as{fee:number}
  assert.equal(native.fee,-0.001065)
})

test("mismatched native fill side cannot be assigned to an owned intent", async (t) => {
  const store=new StateStore(':memory:');t.after(()=>store.close())
  const venue=new Venue(),executor=new DemoExecutor(store,venue)
  venue.submit=async input=>({status:'accepted',clientOrderId:input.clientOrderId,order:makeOrder(input,{side:'SELL'}),recovered:false})
  const result=await executor.process([intent()])
  assert.equal(result.find(row=>row.id==='entry-1')?.status,'unknown')
  assert.equal(executor.lots().length,0)
  assert.equal(store.intent(executor.clientOrderId('x02','entry-1'))?.status,'reserved')
})

test("a refused close is retried with a pause until the owned lot is flat", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  let now = Date.now()
  const venue = new Venue(), executor = new DemoExecutor(store, venue, { now: () => now })
  await executor.process([intent()])
  const close = intent({ id: "close-refused", kind: "close" })
  venue.submit = async (input) => ({ status: "rejected", clientOrderId: input.clientOrderId, reason: "code 100410: rate limited" })
  const first = (await executor.process([close])).find(row => row.id === close.id)!
  assert.equal(first.status, "unknown", "the engine must keep a close whose lot is still open")
  assert.match(first.error ?? "", /refused.*100410/)
  assert.equal(executor.lots()[0].protection, "active", "the lot is protected again between two attempts")
  const writes = () => venue.markets().length
  assert.equal(writes(), 2)
  await executor.process([close]); assert.equal(writes(), 2, "no write before the pause has passed")
  now += 1_500
  await executor.process([close]); assert.equal(writes(), 3)
  await executor.process([close]); now += 1_500
  await executor.process([close]); assert.equal(writes(), 3, "the pause doubles")
  now += 1_000
  // A new process continues from the durable lot and journal.
  const restarted = new DemoExecutor(store, venue, { now: () => now })
  venue.submit = undefined
  assert.equal(status(await restarted.process([close]), close.id), "acknowledged")
  assert.equal(writes(), 4)
  assert.equal(new Set(venue.markets().map(row => row.clientOrderId)).size, 4)
  assert.equal(restarted.lots()[0].quantity, 0)
  assert.ok(venue.markets().slice(1).every(row => row.side === "SELL" && Number(row.quantity) === 2))
  assert.equal(status(await restarted.process([close]), close.id), "acknowledged")
  assert.equal(writes(), 4, "a flat lot is never closed again")
})

test("a refused residual close continues and an unknown attempt is never repeated", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  let now = Date.now()
  const venue = new Venue(), executor = new DemoExecutor(store, venue, { now: () => now })
  await executor.process([intent()])
  const close = intent({ id: "close-partial", kind: "close" }), run = () => executor.process([close]), writes = () => venue.markets().length
  venue.submit = async (input) => writes() === 2
    ? { status: "accepted", clientOrderId: input.clientOrderId, order: makeOrder(input, { status: "CANCELED", filledQuantity: .5 }), recovered: false }
    : { status: "rejected", clientOrderId: input.clientOrderId, reason: "busy" }
  await run(); await run(); assert.equal(writes(), 3); assert.equal(executor.lots()[0].quantity, 1.5)
  await run(); now += 1_500
  venue.submit = async (input) => ({ status: "unknown", clientOrderId: input.clientOrderId, reason: "lost response" })
  assert.equal(status(await run(), close.id), "unknown"); assert.equal(writes(), 4)
  for (let i = 0; i < 5; i++) { now += 600_000; await run() }
  assert.equal(writes(), 4, "an unknown outcome is reconciled, not resubmitted")
})

test("a refused stop-loss is placed again after a pause", async (t) => {
  const store = new StateStore(":memory:"); t.after(() => store.close())
  let now = Date.now()
  const venue = new Venue(), executor = new DemoExecutor(store, venue, { now: () => now })
  venue.conditionalSubmit = async (input) => ({ status: "rejected", clientOrderId: input.clientOrderId, reason: "rate limited" })
  await executor.process([intent()])
  assert.equal(executor.lots()[0].protection, "error")
  await executor.process([]); assert.equal(venue.conditionals().length, 1)
  now += 1_500
  await executor.process([]); assert.equal(venue.conditionals().length, 2)
  venue.conditionalSubmit = undefined
  await executor.process([]); assert.equal(venue.conditionals().length, 2)
  now += 2_500
  await executor.process([])
  assert.equal(executor.lots()[0].protection, "active")
  assert.equal(executor.lots()[0].protectionRetry, undefined)
  assert.equal(venue.conditionals().length, 4)
  assert.equal(executor.lots()[0].quantity, 2)
})
