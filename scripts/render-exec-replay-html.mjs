import fs from "node:fs"
import path from "node:path"
import { validateEngineSettings } from "../core/engine.ts"
import { generateEngineCatalog } from "../core/catalog.ts"

const input = process.argv[2]
const htmlPath = process.argv[3]
const csvPath = process.argv[4]
if (!input || !htmlPath || !csvPath) throw new Error("Usage: render-exec-replay-html <results.json> <report.html> <four-hour.csv>")
const data = JSON.parse(fs.readFileSync(input, "utf8"))
const outDir = path.dirname(htmlPath)
const setDetailsCsvPath = process.argv[6] || path.join(outDir, path.basename(htmlPath).replace(/\.html$/i, "-set-details.csv"))
const planPath = process.argv[5] || path.join(outDir, path.basename(input).replace(/-results\.json$/, "-plan.json"))
const esc = value => String(value ?? "").replace(/[&<>\"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;" })[ch])
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0
const pfText = (value, closes) => !closes ? "—" : number(value) >= 999 ? "no-loss" : number(value).toFixed(3)
const fixed = (value, digits = 4) => number(value).toFixed(digits)
const money = value => fixed(value, 6)
const metricCells = row => [number(row?.closes), number(row?.wins), pfText(row?.cashProfitFactor, number(row?.closes)), fixed(row?.pnl), fixed(row?.fees)]
const sourceText = config => config.indicationSourceId || config.type
const normalized = validateEngineSettings({ ...data.settings, symbols: [data.results[0]?.symbol || "BTC-USDT"] })
const catalog = generateEngineCatalog(normalized)
const configById = new Map(catalog.map(config => [config.id, config]))
const dayLabel = minutes => {
  const days = Number(minutes || 0) / 1440
  return Number.isInteger(days) ? String(days) : days.toFixed(1)
}
const tpStepsForTitle = [...new Set((data.settings?.catalog?.strategyTpSteps || []).map(Number))].sort((a,b)=>a-b)
const tpTitle = tpStepsForTitle.length ? `TP steps ${tpStepsForTitle.join(", ")}` : "Configured TP steps"
const warmupLabel = `${dayLabel(data.warmupMinutes)}-day prehistory`
const holdoutLabel = `${dayLabel(data.holdoutMinutes)} scored days`
const replayTitle = `${tpTitle} · ${dayLabel(data.holdoutMinutes)}-day / ${data.symbols}-symbol replay`
const stageNames = ["base", "main", "real", "exec", "executed"]
const fourHours = 4 * 3_600_000
const start = data.results[0].tape.firstClose + data.warmupMinutes * 60_000
const end = start + data.holdoutMinutes * 60_000
const buckets = []
for (let time = start; time < end; time += fourHours) buckets.push(time)
const bucketIndexForHour = hour => Math.max(0, Math.min(buckets.length - 1,
  Math.floor((hour + 30 * 60_000 - start) / fourHours)))
const zero = () => ({ closes:0, wins:0, profit:0, loss:0, fees:0, pnl:0, cashProfit:0, cashLoss:0 })
const add = (target, row) => {
  if (!row) return
  for (const key of ["closes", "wins", "profit", "loss", "fees", "pnl", "cashProfit", "cashLoss"]) target[key] += number(row[key])
}
const makePf = row => row.closes ? (row.cashLoss ? row.cashProfit / row.cashLoss : row.cashProfit ? 999 : 1) : null
const hourly = new Map()
for (const [key, value] of Object.entries(data.hourly || {})) {
  const parts = key.split("/")
  if (parts.length !== 2) continue
  const stage = parts[0]
  const hour = Number(parts[1])
  if (!buckets.length) continue
  const bucket = buckets[bucketIndexForHour(hour)]
  const id = bucket + "/" + stage
  const target = hourly.get(id) || zero()
  add(target, value.holdout)
  hourly.set(id, target)
}
const allFourHourRows = []
for (const bucket of buckets) for (const stage of stageNames) {
  const row = hourly.get(bucket + "/" + stage) || zero()
  allFourHourRows.push({ bucket, stage, row, pf: makePf(row) })
}
const decisionRows = []
for (const [key, reasons] of Object.entries(data.decisions4h || {})) {
  const parts = key.split("/")
  if (parts.length !== 3 || parts[1] !== "holdout") continue
  decisionRows.push({ bucket:Number(parts[0]), stage:parts[2], reasons })
}
decisionRows.sort((a,b) => a.bucket-b.bucket || a.stage.localeCompare(b.stage))
const prehistoryRows = []
for (const [key, reasons] of Object.entries(data.decisions4h || {})) {
  const parts = key.split("/")
  if (parts.length !== 3 || parts[1] !== "warmup") continue
  prehistoryRows.push({ bucket:Number(parts[0]), stage:parts[2], reasons })
}
prehistoryRows.sort((a,b) => a.bucket-b.bucket || a.stage.localeCompare(b.stage))
const symbolFourHourRows = []
for (const result of data.results) {
  const rows = buckets.map(() => zero())
  for (const [key, cohort] of Object.entries(result.hourly || {})) {
    if (!key.startsWith("executed/")) continue
    const hour = Number(key.slice("executed/".length))
    if (!Number.isFinite(hour) || !buckets.length) continue
    add(rows[bucketIndexForHour(hour)], cohort.holdout)
  }
  for (let index = 0; index < buckets.length; index++) {
    const bucket = buckets[index], row = rows[index]
    symbolFourHourRows.push({ symbol:result.symbol, bucket, row, pf:makePf(row) })
  }
}
const variantRows = data.results.flatMap(result => Object.entries(result.variants || {}).map(([key, cohort]) => {
  const parts = key.split("/")
  const geometryId = (parts[1] || "").split(".branch2", 1)[0]
  const config = configById.get(geometryId)
  const row = cohort.holdout || zero()
  return { symbol:parts[0], coordination:parts[2], direction:parts[3], config, key, row, pf:makePf(row) }
})).filter(row => row.row.closes > 0).sort((a,b) => (a.pf ?? 0) - (b.pf ?? 0) || b.row.closes-a.row.closes)
const allDetailEntries = Object.entries(data.details || {})
const detailRows = allDetailEntries.slice(0, 1000).map(([key,result]) => {
  const boundary = key.indexOf("]/")
  if (boundary < 0) return null
  const meta = JSON.parse(key.slice(0, boundary + 1))
  const rest = key.slice(boundary + 2).split("/")
  if (rest[1] !== "live") return null
  const row = result.holdout || zero()
  return { type:meta[0], source:meta[1], range:meta[2], tp:meta[3], tpPct:meta[4], slPct:meta[5], exit:meta[6], timeframe:meta[7], period:meta[8], coordination:rest[0], row, pf:makePf(row) }
}).filter(Boolean).filter(row => row.row.closes > 0).sort((a,b) => (a.pf ?? 0) - (b.pf ?? 0) || b.row.closes-a.row.closes)
const fundedRows = Object.entries(data.groups || {}).filter(([key]) => key.startsWith("setup/")).map(([key,result]) => {
  const parts = key.split("/")
  const row = result.holdout || zero()
  return { source:parts[1], range:parts[2], tp:parts[3], slRatio:parts[4], exit:parts[5], coordination:parts[6], row, pf:makePf(row) }
}).sort((a,b) => (a.pf ?? 0) - (b.pf ?? 0) || b.row.closes-a.row.closes)
const summaryRows = Object.entries(data.stages || {}).map(([stage,cohort]) => ({ stage, row:cohort.holdout, pf:cohort.holdout?.cashProfitFactor }))
const catalogSettings = data.settings?.catalog || {}
const stageFloors = data.settings?.stageMinPF || {}
const endSettings = data.settings?.tpEndWindows || {}
const feeSettings = { maker:catalogSettings.makerFeePct, taker:catalogSettings.takerFeePct, slippage:catalogSettings.slippagePctOfFees }
const tpSteps = Object.entries(catalogSettings.strategyRangeTpSteps || {}).flatMap(([range,steps]) => (steps || []).map(step => `${range} TP${step}`))
const slSteps = Object.entries(catalogSettings.strategyRangeSlSteps || {}).flatMap(([range,steps]) => (steps || []).map(step => `${range} SL${step}`))
const endText = Object.entries(endSettings).map(([tp,setting]) => `TP${tp}: Exec End ${Array.isArray(setting.exec) ? setting.exec.join("/") : setting.exec}; Live End ${setting.live}; PF ${setting.endMinPF ?? data.settings?.execEndMinPF ?? "—"}`)
const planLink = fs.existsSync(planPath) ? ` · <a href="${esc(path.basename(planPath))}">Exact replay plan</a>` : ""
const setOutcomes = Object.values(data.setOutcomes || {})
const baseSetCount = (data.baseSets || []).length
const validatedSetCount = (data.validatedSets || []).length
const setOutcomeCount = setOutcomes.length
const baseSetRows = (data.baseSets || []).slice(0,200).map(set => `<tr><td>${esc(set.id)}</td><td>${esc(set.config)}</td><td>${esc(set.side)}</td><td>${esc(set.coordination)}</td><td>${esc(set.slRatio ?? set.slStep ?? "")}</td><td>${set.count}</td><td>${esc(pfText(set.pf,set.count))}</td><td>${esc(fixed(set.floor,3))}</td></tr>`)
const validatedRows = (data.validatedSets || []).slice(0,200).map(set => `<tr><td>${esc(set.stage)}</td><td>${esc(set.id)}</td><td>${esc(set.config)}</td><td>${esc(set.side)}</td><td>${esc(set.coordination)}</td><td>${esc(set.slRatio ?? set.slStep ?? "")}</td><td>${set.count}</td><td>${esc(pfText(set.pf,set.count))}</td><td>${esc(fixed(set.floor,3))}</td><td>${set.maxDrawdown == null ? "—" : esc(fixed(set.maxDrawdown,3)+"%")}</td></tr>`)
const setOutcomeGroups = new Map()
for (const row of setOutcomes) {
  const key = `${row.gateStage}/${row.resultStage}`
  let group = setOutcomeGroups.get(key)
  if (!group) {
    group = { gateStage:row.gateStage, resultStage:row.resultStage, ids:new Set(), weightedPf:0, floor:0, weight:0, proofs:0, closes:0, profit:0, loss:0, cashProfit:0, cashLoss:0, pnl:0 }
    setOutcomeGroups.set(key,group)
  }
  group.ids.add(row.setId)
  const proofWeight = (row.gateProofs || 1) * row.count
  group.weightedPf += row.gatePf * proofWeight
  group.floor += row.minPF * proofWeight
  group.weight += proofWeight
  group.proofs += row.gateProofs || 1
  group.closes += row.closes; group.profit += row.profit; group.loss += row.loss
  group.cashProfit += row.cashProfit; group.cashLoss += row.cashLoss; group.pnl += row.pnl
}
const setOutcomeSummaryRows = [...setOutcomeGroups.values()].map(group => {
  const lanePf = group.loss ? group.profit/group.loss : group.profit ? 999 : 1
  const cashPf = group.cashLoss ? group.cashProfit/group.cashLoss : group.cashProfit ? 999 : 1
  return `<tr><td>${esc(group.gateStage)}</td><td>${esc(group.resultStage)}</td><td>${group.ids.size}</td><td>${group.proofs}</td><td>${esc(pfText(group.weight ? group.weightedPf/group.weight : null,group.weight))}</td><td>${esc(fixed(group.weight ? group.floor/group.weight : null,3))}</td><td>${group.closes}</td><td>${esc(pfText(lanePf,group.closes))}</td><td>${esc(pfText(cashPf,group.closes))}</td><td>${esc(money(group.pnl))}</td></tr>`
})
const setOutcomeDetailRows = setOutcomes.slice(0,200).map(row => {
  const lanePf = row.loss ? row.profit/row.loss : row.profit ? 999 : 1
  const cashPf = row.cashLoss ? row.cashProfit/row.cashLoss : row.cashProfit ? 999 : 1
  return `<tr><td>${esc(row.gateStage)}</td><td>${esc(row.resultStage)}</td><td>${esc(row.source || row.type || "")}</td><td>${esc(row.range || "")}</td><td>${esc(row.tpStep ?? "")}</td><td>${esc(row.slRatio ?? row.slStep ?? "")}</td><td>${esc(row.side)}</td><td>${esc(row.coordination)}</td><td>${row.count}</td><td>${row.gateProofs || 1}</td><td>${esc(pfText(row.gatePf,row.count))}</td><td>${esc(pfText(row.gatePfMin ?? row.gatePf,row.count))}–${esc(pfText(row.gatePfMax ?? row.gatePf,row.count))}</td><td>${esc(fixed(row.minPF,3))}</td><td>${row.closes}</td><td>${esc(pfText(lanePf,row.closes))}</td><td>${esc(pfText(cashPf,row.closes))}</td><td>${esc(money(row.pnl))}</td></tr>`
})
const symbolRows = data.results.map(result => {
  const row = result.stages.executed.holdout
  return { symbol:result.symbol, closes:row.closes, wins:row.wins, pf:row.cashLoss ? row.cashProfit/row.cashLoss : row.cashProfit ? 999 : 1, pnl:row.pnl, fees:row.fees, unique:result.unique.holdout, open:result.open }
}).sort((a,b) => (a.pf ?? 0)-(b.pf ?? 0))
const scoreRow = row => {
  const values = metricCells(row)
  return "<td>" + values.map(esc).join("</td><td>") + "</td>"
}
const table = (heads, rows) => "<table><thead><tr>" + heads.map(h => "<th>" + esc(h) + "</th>").join("") + "</tr></thead><tbody>" + rows.join("") + "</tbody></table>"
const dt = time => new Date(time).toISOString().replace("T", " ").slice(0,16) + " UTC"
const stageHtml = summaryRows.map(item => "<tr><td>" + esc(item.stage) + "</td>" + scoreRow(item.row) + "</tr>")
const fourHourHtml = allFourHourRows.map(item => "<tr><td>" + esc(dt(item.bucket)) + "–" + esc(dt(item.bucket + fourHours)) + "</td><td>" + esc(item.stage) + "</td><td>" + item.row.closes + "</td><td>" + (item.row.closes ? (item.row.wins/item.row.closes*100).toFixed(1) + "%" : "—") + "</td><td>" + esc(pfText(item.pf,item.row.closes)) + "</td><td>" + esc(money(item.row.pnl)) + "</td><td>" + esc(money(item.row.fees)) + "</td></tr>")
const gateHtml = decisionRows.map(item => {
  const r = item.reasons
  return "<tr><td>" + esc(dt(item.bucket)) + "</td><td>" + esc(item.stage) + "</td><td>" + number(r.opened) + "</td><td>" + number(r.qualified) + "</td><td>" + number(r["pf-or-polarity"]) + "</td><td>" + number(r.samples) + "</td><td>" + number(r["end-pf"]) + "</td><td>" + number(r["end-samples"]) + "</td><td>" + number(r["continuation-pf"]) + "</td><td>" + number(r["continuation-samples"]) + "</td><td>" + number(r.funded) + "</td></tr>"
})
const preGateHtml = prehistoryRows.map(item => {
  const r = item.reasons
  return "<tr><td>" + esc(dt(item.bucket)) + "</td><td>" + esc(item.stage) + "</td><td>" + number(r.opened) + "</td><td>" + number(r.qualified) + "</td><td>" + number(r["pf-or-polarity"]) + "</td><td>" + number(r.samples) + "</td><td>" + number(r["end-pf"]) + "</td><td>" + number(r["end-samples"]) + "</td><td>" + number(r["continuation-pf"]) + "</td><td>" + number(r["continuation-samples"]) + "</td><td>" + number(r.funded) + "</td></tr>"
})
const symbolHtml = symbolRows.map(item => "<tr><td>" + esc(item.symbol) + "</td><td>" + item.closes + "</td><td>" + (item.closes ? (item.wins/item.closes*100).toFixed(1)+"%" : "—") + "</td><td>" + esc(pfText(item.pf,item.closes)) + "</td><td>" + esc(money(item.pnl)) + "</td><td>" + esc(money(item.fees)) + "</td><td>" + item.unique + "</td><td>" + item.open + "</td></tr>")
const perSymbol4hHtml = symbolFourHourRows.map(item => "<tr><td>" + esc(item.symbol) + "</td><td>" + esc(dt(item.bucket)) + "–" + esc(dt(item.bucket+fourHours)) + "</td><td>" + item.row.closes + "</td><td>" + (item.row.closes ? (item.row.wins/item.row.closes*100).toFixed(1)+"%" : "—") + "</td><td>" + esc(pfText(item.pf,item.row.closes)) + "</td><td>" + esc(money(item.row.pnl)) + "</td><td>" + esc(money(item.row.fees)) + "</td></tr>")
const setupHtml = fundedRows.map(item => "<tr><td>" + esc(item.source) + "</td><td>" + esc(item.range) + "</td><td>" + esc(item.tp) + "</td><td>" + esc(item.slRatio) + "</td><td>" + esc(item.coordination) + "</td><td>" + item.row.closes + "</td><td>" + (item.row.closes ? (item.row.wins/item.row.closes*100).toFixed(1)+"%" : "—") + "</td><td>" + esc(pfText(item.pf,item.row.closes)) + "</td><td>" + esc(money(item.row.pnl)) + "</td></tr>")
const detailHtml = detailRows.map(item => "<tr><td>" + esc(item.type) + "</td><td>" + esc(item.source) + "</td><td>" + esc(item.range) + "</td><td>" + esc(item.tp) + "</td><td>" + esc(fixed(item.tpPct,3)) + "</td><td>" + esc(fixed(item.slPct,3)) + "</td><td>" + esc(item.timeframe) + "</td><td>" + esc(item.period) + "</td><td>" + esc(item.coordination) + "</td><td>" + item.row.closes + "</td><td>" + esc(pfText(item.pf,item.row.closes)) + "</td><td>" + esc(money(item.row.pnl)) + "</td></tr>")
const variantHtml = variantRows.slice(0,1000).map(item => "<tr><td>" + esc(item.symbol) + "</td><td>" + esc(item.config?.type || "unknown") + "</td><td>" + esc(sourceText(item.config || {})) + "</td><td><code>" + esc(item.key.split("/")[1]) + "</code></td><td>" + esc(item.config?.tpStep ?? "") + "</td><td>" + esc(item.config?.slStep ?? item.config?.slRatio ?? "") + "</td><td>" + esc(item.config?.signalTimeframeMinutes ?? "") + "</td><td>" + esc(item.config?.position_cost_step ?? "") + "</td><td>" + esc(item.coordination) + "</td><td>" + esc(item.direction) + "</td><td>" + item.row.closes + "</td><td>" + esc(pfText(item.pf,item.row.closes)) + "</td><td>" + esc(money(item.row.pnl)) + "</td></tr>")
const hoursCsv = ["scope,bucket_utc,period,stage,symbol,closes,wins,cash_pf,net_pnl,fees,opened,qualified,pf_or_polarity,samples,end_pf,end_samples,continuation_pf,continuation_samples,funded"]
const csv = values => values.map(value => "\"" + String(value ?? "").replaceAll("\"","\"\"") + "\"").join(",")
const detailHeaders = ["record_type","stage","gate_stage","result_stage","set_id","config","type","source","range","tp_step","sl_step","sl_ratio","side","coordination","count","gate_pf","gate_pf_min","gate_pf_max","min_pf","gate_proofs","policy","drawdown","max_drawdown","closes","wins","profit","loss","cash_profit","cash_loss","pnl","fees"]
const setDetailCsvRows = [csv(detailHeaders)]
for (const set of data.baseSets || []) setDetailCsvRows.push(csv(["base","base","","",set.id,set.config,set.type,set.source,set.range,set.tpStep,set.slStep,set.slRatio,set.side,set.coordination,set.count,set.pf,"","",set.floor,"",set.policy,"","","","","","","","","","" ]))
for (const set of data.validatedSets || []) setDetailCsvRows.push(csv(["validated",set.stage,"","",set.id,set.config,set.type,set.source,set.range,set.tpStep,set.slStep,set.slRatio,set.side,set.coordination,set.count,set.pf,"","",set.floor,"",set.policy,set.drawdown,set.maxDrawdown,"","","","","","","","" ]))
for (const row of setOutcomes) setDetailCsvRows.push(csv(["outcome","",row.gateStage,row.resultStage,row.setId,row.config,row.type,row.source,row.range,row.tpStep,row.slStep,row.slRatio,row.side,row.coordination,row.count,row.gatePf,row.gatePfMin,row.gatePfMax,row.minPF,row.gateProofs,row.policy,row.drawdown,row.maxDrawdown,row.closes,row.wins,row.profit,row.loss,row.cashProfit,row.cashLoss,row.pnl,row.fees]))
fs.writeFileSync(setDetailsCsvPath, setDetailCsvRows.join("\n") + "\n")
for (const item of allFourHourRows) hoursCsv.push(csv(["market",dt(item.bucket),"holdout",item.stage,"",item.row.closes,item.row.wins,item.pf,money(item.row.pnl),money(item.row.fees)]))
for (const item of decisionRows) {
  const r = item.reasons
  hoursCsv.push(csv(["gate",dt(item.bucket),"holdout",item.stage,"",0,0,"","","",r.opened,r.qualified,r["pf-or-polarity"],r.samples,r["end-pf"],r["end-samples"],r["continuation-pf"],r["continuation-samples"],r.funded]))
}
for (const item of symbolFourHourRows) hoursCsv.push(csv(["symbol",dt(item.bucket),"holdout","executed",item.symbol,item.row.closes,item.row.wins,item.pf,money(item.row.pnl),money(item.row.fees)]))
fs.writeFileSync(csvPath, hoursCsv.join("\n") + "\n")
const executed = data.stages.executed.holdout
const html = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>" + esc(replayTitle) + "</title><style>" +
"body{font:14px/1.45 system-ui,sans-serif;margin:0;background:#f5f7fb;color:#172033}header{background:#102238;color:#fff;padding:26px 34px}main{max-width:1600px;margin:auto;padding:20px}h1{margin:0 0 8px}h2{margin:32px 0 10px}.muted{color:#607086}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:18px 0}.card{background:white;border:1px solid #dfe5ee;border-radius:8px;padding:14px}.card strong{display:block;font-size:21px;margin-top:3px}.panel{background:#fff;border:1px solid #dfe5ee;border-radius:8px;padding:14px;margin:12px 0}table{border-collapse:collapse;width:100%;font-size:12px;background:white}th,td{border-bottom:1px solid #e6ebf2;padding:6px 8px;text-align:right;white-space:nowrap}th:first-child,td:first-child{text-align:left}th{position:sticky;top:0;background:#eaf0f7;z-index:1}.scroll{overflow:auto;max-height:620px;border:1px solid #dfe5ee;border-radius:6px}input{padding:9px;width:min(440px,80%);border:1px solid #aeb9c8;border-radius:6px}.bad{color:#a22525;font-weight:650}.good{color:#147345;font-weight:650}code{font-size:12px;overflow-wrap:anywhere}a{color:#1469ad}.note{font-size:12px;color:#526174;max-width:1100px}" +
"</style></head><body><header><h1>" + esc(replayTitle) + "</h1><div>" + esc(warmupLabel) + ", " + esc(holdoutLabel) + " · 1-minute candles · coordination and stage detail</div></header><main>" +
"<div class=\"cards\"><div class=\"card\">Scored funded lane closes<strong>" + executed.closes + "</strong></div><div class=\"card\">Funded cash PF<strong class=\"" + (executed.cashProfitFactor >= 1 ? "good" : "bad") + "\">" + esc(pfText(executed.cashProfitFactor,executed.closes)) + "</strong></div><div class=\"card\">Net cash P&amp;L<strong class=\"" + (executed.pnl >= 0 ? "good" : "bad") + "\">" + esc(money(executed.pnl)) + "</strong></div><div class=\"card\">Scored symbols<strong>" + data.symbols + "</strong></div><div class=\"card\">Replay runtime<strong>" + (data.durationMs/1000).toFixed(1) + " sec</strong></div><div class=\"card\">Per-worker heap cap<strong>" + esc(data.workerMemoryMb ?? "default") + " MiB</strong></div></div>" +
"<div class=\"panel note\"><b>Cost and admission settings:</b> maker " + esc(feeSettings.maker ?? "default") + "% / taker " + esc(feeSettings.taker ?? "default") + "%; slippage " + esc(feeSettings.slippage ?? "default") + "% of fees. " + esc(tpSteps.join(", ") || "TP settings from replay") + "; " + esc(slSteps.join(", ") || "SL settings from replay") + ". TP-relative PF Factor " + esc(catalogSettings.tpStepMinPfMultiplier ?? 3) + "; TP1–4 Base uses 0.80 plus the TP lift and Main uses 1.00 plus that lift. Base/Main/Real minimum PF " + esc(JSON.stringify(stageFloors)) + " with " + number(data.settings?.stageMinSamples) + " samples. " + esc(endText.join("; ") || "Exec End settings from replay") + ". Live End is disabled where set to zero; funded Live mirrors its validated Exec order and fill. Each row sums independent paper lanes and is not one account portfolio.</div>" +
"<p><a href=\"" + esc(path.basename(input)) + "\">Raw replay JSON</a>" + planLink + " · <a href=\"" + esc(path.basename(csvPath)) + "\">Four-hour CSV</a> · <a href=\"" + esc(path.basename(setDetailsCsvPath)) + "\">All exact set proofs and outcomes CSV</a></p>" +
"<h2>Stage summary</h2><div class=\"scroll\">" + table(["Stage","Closes","Wins","Cash PF","Net P&L","Fees"],stageHtml) + "</div>" +
"<h2>Every four hours · market closes</h2><div class=\"scroll\">" + table(["UTC window","Stage","Closes","Win rate","Cash PF","Net P&L","Fees"],fourHourHtml) + "</div>" +
"<h2>Every four hours · gate decisions</h2><p class=\"muted\">Stage gate decisions in the scored 10 days. Counts include opened, qualified, PF or polarity rejected, sample waits, Exec End rejects, and Live continuation checks.</p><div class=\"scroll\">" + table(["UTC bucket","Stage","Opened","Qualified","PF/polarity reject","Samples wait","End PF reject","End samples wait","Continuation PF reject","Continuation samples wait","Funded"],gateHtml) + "</div>" +
"<h2>" + esc(warmupLabel) + " · four-hour gate decisions</h2><div class=\"scroll\">" + table(["UTC bucket","Stage","Opened","Qualified","PF/polarity reject","Samples wait","End PF reject","End samples wait","Continuation PF reject","Continuation samples wait","Funded"],preGateHtml) + "</div>" +
"<h2>Per-symbol funded summary</h2><div class=\"scroll\">" + table(["Symbol","Funded closes","Win rate","Cash PF","Net P&L","Fees","Unique paths","Open at end"],symbolHtml) + "</div>" +
"<h2>Per-symbol funded closes every four hours</h2><div class=\"scroll\">" + table(["Symbol","UTC window","Closes","Win rate","Cash PF","Net P&L","Fees"],perSymbol4hHtml) + "</div>" +
"<h2>Validated Base sets</h2><p class=\"muted\">Showing the first " + baseSetRows.length + " of " + baseSetCount + " exact symbol, config, direction, coordination, and Last-N policy rows. The linked CSV contains every row.</p><div class=\"scroll\">" + table(["Set ID","Configuration","Direction","Coordination","SL step / ratio","Window count","Gate PF","Minimum PF"],baseSetRows) + "</div>" +
"<h2>Validated stage sets</h2><p class=\"muted\">Showing the first " + validatedRows.length + " of " + validatedSetCount + " exact proof rows, including drawdown and minimum PF. The linked CSV contains every row.</p><div class=\"scroll\">" + table(["Stage","Set ID","Configuration","Direction","Coordination","SL step / ratio","Window count","Gate PF","Minimum PF","Max drawdown"],validatedRows) + "</div>" +
"<h2>Validated set averages and downstream results</h2><p class=\"muted\">Gate PF and minimum PF are weighted by each qualified proof’s Last-N count. Gate PF ranges show variation across repeated validations of the same lane. Lane-sum outcome PF is descriptive only; no pooled value admits a set.</p><div class=\"scroll\">" + table(["Validated stage","Outcome stage","Exact sets","Gate proofs","Weighted gate PF","Weighted min PF","Outcome closes","Lane-sum PF","Cash PF","Net P&L"],setOutcomeSummaryRows) + "</div>" +
"<details><summary>Exact validated set outcome rows</summary><p class=\"muted\">Showing the first " + setOutcomeDetailRows.length + " of " + setOutcomeCount + " exact outcomes. The linked CSV contains every outcome row.</p><div class=\"scroll\">" + table(["Validated stage","Outcome stage","Source","Range","TP","SL step / ratio","Direction","Coordination","Window count","Gate proofs","Average gate PF","Gate PF range","Average min PF","Closes","Lane PF","Cash PF","Net P&L"],setOutcomeDetailRows) + "</div></details>" +
"<h2>Funded setups by source, TP, SL and coordination</h2><div class=\"scroll\">" + table(["Source","Range","TP","SL ratio","Coordination","Funded closes","Win rate","Cash PF","Net P&L"],setupHtml) + "</div>" +
"<h2>Exact Live lane configurations</h2><div class=\"scroll\">" + table(["Type","Source","Range","TP","TP distance %","SL distance %","Signal TF min","Lookback","Coordination","Live closes","Cash PF","Net P&L"],detailHtml) + "</div>" +
"<h2>Funded long/short configurations by symbol</h2><p class=\"muted\">Showing the first " + variantHtml.length + " of " + variantRows.length + " funded lane rows.</p><div class=\"scroll\">" + table(["Symbol","Type","Source","Stage lineage","TP","SL step/ratio","Signal TF","Lookback","Coordination","Direction","Closes","Cash PF","Net P&L"],variantHtml) + "</div>" +
"<h2>Settings and run details</h2><details><summary>Expand tested settings</summary><pre>" + esc(JSON.stringify(data.settings,null,2)) + "</pre></details>" +
"<p class=\"note\">Cash PF includes the configured round-trip fee costs. A positive PF in a short End window can still turn negative across the full scored period; the tables show both admission decisions and realized lane closes. Unfunded paper-stage stats are shown separately from funded Live closes.</p></main><script>document.querySelectorAll('table').forEach(function(table){table.setAttribute('data-filterable','true')})</script></body></html>"
fs.writeFileSync(htmlPath, html)
console.log("Wrote " + htmlPath + ", " + csvPath + " and " + setDetailsCsvPath)
