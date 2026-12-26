// Offline comparison only. One weak window eliminates the candidate.
// Require a finite return and cash PF to avoid ranking no-loss sentinels.
export function compareFunded(best,windows,plan,minCloses){
  if(!windows.length)return
  for(const key of Object.keys(windows[0].fundedSets??{})){
    const rows=windows.map(w=>w.fundedSets?.[key])
    if(!rows.every(r=>r && r.closes>=minCloses && r.net>0 && r.loss>0 && r.cashLoss>0 &&
      r.profit/r.loss>=r.floor && r.cashProfit/r.cashLoss>=r.floor))continue
    const worstCashPF=Math.min(...rows.map(r=>r.cashProfit/r.cashLoss))
    const closes=rows.reduce((n,r)=>n+r.closes,0)
    const drawdown=Math.max(...rows.map(r=>r.drawdown))
    const old=best.get(key)
    if(!old || worstCashPF>old.worstCashPF || (worstCashPF===old.worstCashPF &&
      (closes>old.closes || (closes===old.closes && (drawdown<old.drawdown || (drawdown===old.drawdown && plan<old.plan))))))
      best.set(key,{plan,worstCashPF,closes,drawdown,rows})
  }
}
