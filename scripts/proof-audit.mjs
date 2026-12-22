import assert from 'node:assert/strict'
// Independent receipt verifier: actual still-open parent, strict prior closes,
// exact lane's PF, signed disjoint blocks, own stage history and once-only
// forwarding ledger. Only active receipts + one count per Set are retained.
export function proofAudit(engine){
 const active=new Map(),settled=new Map(),totals={opens:0,childOpens:0,proofs:0,closes:0,forwarded:0,liveCloses:0}
 const stages=['base','main','real','exec','live']
 const near=(a,b)=>assert(Math.abs(a-b)<=1e-8*Math.max(1,Math.abs(b)),`${a} != ${b}`)
 const sums=xs=>xs.reduce(([g,l],x)=>[g+Math.max(x,0),l+Math.max(-x,0)],[0,0])
 function proof(p,l,time){
  const xs=l.samples.filter((_,i)=>l.sampleTimes[i]<time)
  assert(xs.length>=p.pfSampleCount&&p.pfSampleCount>0,`${p.laneId} missing own timed evidence`)
  const [g,b]=sums(xs.slice(0,p.pfSampleCount));assert(g>0&&g+1e-10>=p.minPF*b)
  if(b)near(p.profitFactor,g/b);else assert.equal(p.pfState,'no-losses')
  const w=l.config.branch.windows[l.stage]
  if(w&&w.long+w.short+w.minimal){
   const check=(offset,n,sign)=>{if(!n)return;const [g,b]=sums(xs.slice(offset,offset+n));if(sign==='negative')assert(g<b);else assert(g>0&&g+1e-10>=p.minPF*b)}
   check(w.minimal+w.short,w.long,'positive');check(w.minimal,w.short,w.shortPolarity)
   if(!w.next)check(0,w.minimal,w.minimalPolarity)
  }
  totals.proofs++
 }
 return {
  event(ev){if(ev.type!=='opened')return;const l=engine.state.lanes[ev.laneId],p=l.open;assert(p&&p.openedAt===ev.timestamp&&!active.has(p.id))
   if(l.stage!=='base'){
    const par=p.admission.at(-1),parent=engine.state.lanes[par.laneId],receipt=active.get(p.parentPositionId)
    assert(receipt&&receipt.lane===parent.id&&parent.open?.id===p.parentPositionId&&parent.open.openedAt===p.openedAt)
    assert.equal(stages.indexOf(l.stage)-1,stages.indexOf(parent.stage));assert.equal(parent.symbol,l.symbol);assert.equal(parent.direction,l.direction)
    assert.equal(parent.config.branch.geometryId,l.config.branch.geometryId)
    assert.equal(par.checkedAt,p.openedAt);assert(par.qualified);proof(par,parent,p.openedAt)
    // The full dynamic chain, rather than a historical first-qualification receipt.
    assert.deepEqual(p.admission.slice(0,-1),parent.open.admission??[])
    assert.equal(receipt.children.has(l.id),false);receipt.children.add(l.id);totals.childOpens++
   }
   active.set(p.id,{lane:l.id,children:new Set()});totals.opens++
  },
  close(t){const l=engine.state.lanes[t.laneId],r=active.get(t.id);assert(r&&r.lane===l.id);active.delete(t.id)
   assert.equal(Boolean(t.progressionProof),r.children.size>0,`Once-only forward cohort: ${l.id}`)
   if(t.progressionProof)totals.forwarded++
   const count=(settled.get(l.id)??0)+1;settled.set(l.id,count)
   if(l.stage!=='base'){assert.equal(l.closedCount,count,'child acquired pre-existing closes');assert.equal(l.admittedClosed,count,'child admitted closes')}
   if(l.stage==='live')totals.liveCloses++
   totals.closes++
  },
  finish(snapshot){assert.equal(totals.opens-totals.closes,active.size);assert.equal(snapshot.stages.reduce((n,s)=>n+(s.postStage?.closed??0),0),totals.forwarded)
   const live=snapshot.stages.find(s=>s.stage==='live');assert.equal(live.continuation.closed,totals.liveCloses);assert.equal(live.continuation.cashPF.samples,totals.liveCloses)
   assert.equal(live.continuation.closed,snapshot.stages.find(s=>s.stage==='exec').postStage.closed)
   return totals
  }
 }
}
