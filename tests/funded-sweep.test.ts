import {test} from "node:test"
import assert from "node:assert/strict"
import {compareFunded} from "../scripts/select-funded.mjs"

test("sizing comparison needs both PF floors on each matching funded Set in every window",()=>{
  const best=new Map()
  const good={closes:14,profit:4,loss:2,cashProfit:6,cashLoss:3,floor:1.5,net:3,drawdown:2}
  const a={fundedSets:{long:good,short:good}}
  for(const change of [{cashProfit:4},{profit:2},{net:-1},{floor:3},{closes:11},{loss:0},{cashLoss:0}]){
    compareFunded(best,[a,{fundedSets:{long:{...good,...change}}}],0,12)
    assert.equal(best.size,0)
  }
  compareFunded(best,[a,a],3,12)
  compareFunded(best,[a,a],1,12)
  assert.equal(best.get("long").plan,1)
  compareFunded(best,[a,{fundedSets:{short:{...good,closes:20}}}],4,12)
  assert.equal(best.get("short").plan,4)
  assert.equal(best.get("long").plan,1)
})
