// node --import tsx scripts/window-inputs.mjs DIR > candles.tsv
import {readdirSync,readFileSync} from 'node:fs'
import {technicalSignal} from '../core/technical-signals.ts'
const directory=process.argv[2]
for(const file of readdirSync(directory).filter(f=>/^[A-Z0-9]+-USDT\.json$/.test(f)).sort()){
 const rows=JSON.parse(readFileSync(directory+'/'+file))
 if(rows.length!==43200||rows.some((r,i)=>r.timestamp!==rows[0].timestamp+i*60000))throw Error(file)
 console.log(file.split('-')[0],rows.length)
 const names=['Trend','Trend_Efficiency','Break','Break_Volume','Break_Reversal','Trend_Fade']
 const states=names.map(()=>({count:0}))
 console.log(rows.map(r=>[r.close,...names.map((n,j)=>{
   const d=technicalSignal(states[j],r,n,10)
   return d==='long'?1:d==='short'?-1:0
 })].join(' ')).join('\n'))
}
