import fs from "node:fs"
import path from "node:path"

const [planPath, outputPath, ...runPaths] = process.argv.slice(2)
if (!planPath || !outputPath || runPaths.length === 0) {
  throw new Error("Usage: merge-exec-stage-replays <full-plan.json> <results.json> <config-results.json>...")
}
const plan = JSON.parse(fs.readFileSync(planPath, "utf8"))
const runs = runPaths.map(file => JSON.parse(fs.readFileSync(file, "utf8")))
const periods = ["fit", "holdout"]
const metrics = ["closes", "wins", "profit", "loss", "fees", "pnl", "cashProfit", "cashLoss"]
const scored = row => ({
  ...row,
  profitFactor: row.loss ? row.profit / row.loss : row.profit ? 999 : 1,
  pfState: !row.closes ? "empty" : row.loss ? "finite" : row.profit ? "infinite" : "flat",
  cashProfitFactor: row.cashLoss ? row.cashProfit / row.cashLoss : row.cashProfit ? 999 : 1,
  cashPfState: !row.closes ? "empty" : row.cashLoss ? "finite" : row.cashProfit ? "infinite" : "flat",
})
const empty = () => Object.fromEntries(metrics.map(key => [key, 0]))
function addTotals(target, source) {
  for (const key of metrics) target[key] = (target[key] || 0) + (source?.[key] || 0)
}
function mergeCohorts(target, source) {
  for (const [key, cohort] of Object.entries(source || {})) {
    const destination = target[key] ||= { fit: empty(), holdout: empty() }
    for (const period of periods) addTotals(destination[period], cohort[period])
  }
}
function scoredCohorts(rows) {
  return Object.fromEntries(Object.entries(rows).map(([key, cohort]) => [key, {
    fit: scored(cohort.fit), holdout: scored(cohort.holdout),
  }]))
}
function mergeCounts(target, source) {
  for (const [key, value] of Object.entries(source || {})) target[key] = (target[key] || 0) + value
}
function mergeNestedCounts(target, source) {
  for (const [key, row] of Object.entries(source || {})) {
    const destination = target[key] ||= {}
    mergeCounts(destination, row)
  }
}
function mergeSimpleRows(target, source, fields) {
  for (const [key, row] of Object.entries(source || {})) {
    const destination = target[key] ||= Object.fromEntries(fields.map(field => [field, 0]))
    for (const field of fields) destination[field] += row[field] || 0
  }
}
function addUnique(target, source) {
  for (const [period, value] of Object.entries(source || {})) target[period] = (target[period] || 0) + value
}
function mergeSetRows(target, source) {
  for (const item of source || []) target.set(item.id, item)
}
function mergeSetOutcomes(target, source) {
  for (const [key, row] of Object.entries(source || {})) {
    const destination = target[key] ||= { ...row, gatePf: 0, minPF: 0, gatePfMin: row.gatePfMin ?? row.gatePf, gatePfMax: row.gatePfMax ?? row.gatePf,
      minPFMin: row.minPFMin ?? row.minPF, minPFMax: row.minPFMax ?? row.minPF, gateProofs: 0,
      closes: 0, wins: 0, profit: 0, loss: 0, cashProfit: 0, cashLoss: 0, pnl: 0, fees: 0 }
    const proofs = row.gateProofs || 1, totalProofs = destination.gateProofs + proofs
    destination.gatePf = (destination.gatePf * destination.gateProofs + row.gatePf * proofs) / totalProofs
    destination.minPF = (destination.minPF * destination.gateProofs + row.minPF * proofs) / totalProofs
    destination.gateProofs = totalProofs
    destination.gatePfMin = Math.min(destination.gatePfMin, row.gatePfMin ?? row.gatePf)
    destination.gatePfMax = Math.max(destination.gatePfMax, row.gatePfMax ?? row.gatePf)
    destination.minPFMin = Math.min(destination.minPFMin, row.minPFMin ?? row.minPF)
    destination.minPFMax = Math.max(destination.minPFMax, row.minPFMax ?? row.minPF)
    for (const metric of ["closes", "wins", "profit", "loss", "cashProfit", "cashLoss", "pnl", "fees"])
      destination[metric] += row[metric] || 0
  }
}
function mergeWorkerResults() {
  const bySymbol = new Map()
  const setMaps = { baseSets: new Map(), validatedSets: new Map(), baseReview: new Map() }
  for (const run of runs) {
    for (const result of run.results || []) {
      const current = bySymbol.get(result.symbol) || {
        ...result,
        baseSets: [], validatedSets: [], baseReview: [], laneRows: {}, blockRounds: {}, decisions: {}, decisions4h: {},
        lanes: {}, enoughSamples: {}, unique: { fit: 0, holdout: 0 }, distinctReturns: {}, stages: {}, postStages: {},
        continuation: {}, continuationFunded: {}, shortBooks: {}, shortAccepted: {}, shortCoverage: {}, variants: {},
        groups: {}, postSigns: {}, executedSigns: {}, detail: {}, hourly: {}, shortUnique: {}, setOutcomes: {}, open: 0, crossingCloses: 0,
        baseCandidates: 0, ms: 0, heapMiB: 0,
      }
      if (current.tape.sha256 !== result.tape.sha256) throw new Error(`Tape mismatch for ${result.symbol}`)
      current.ms += result.ms || 0
      current.heapMiB = Math.max(current.heapMiB, result.heapMiB || 0)
      current.open += result.open || 0
      current.crossingCloses += result.crossingCloses || 0
      current.baseCandidates += result.baseCandidates || 0
      addUnique(current.unique, result.unique)
      for (const [period, counts] of Object.entries(result.distinctReturns || {})) {
        const row = current.distinctReturns[period] ||= { closed: 0, profit: 0, loss: 0 }
        for (const key of ["closed", "profit", "loss"]) row[key] += counts[key] || 0
      }
      for (const key of ["stages", "postStages", "continuation", "continuationFunded", "shortBooks", "shortAccepted", "variants", "groups", "postSigns", "executedSigns", "blockRounds", "detail", "hourly"])
        mergeCohorts(current[key], result[key])
      mergeNestedCounts(current.decisions, result.decisions)
      mergeNestedCounts(current.decisions4h, result.decisions4h)
      mergeSetOutcomes(current.setOutcomes, result.setOutcomes)
      mergeSimpleRows(current.laneRows, result.laneRows, ["post", "g", "l", "cg", "cl"])
      mergeCounts(current.lanes, result.lanes)
      mergeCounts(current.enoughSamples, result.enoughSamples)
      for (const [count, coverage] of Object.entries(result.shortCoverage || {})) {
        const row = current.shortCoverage[count] ||= { sets: 0, ready: 0 }
        row.sets += coverage.sets || 0; row.ready += coverage.ready || 0
      }
      mergeNestedCounts(current.shortUnique, result.shortUnique)
      for (const key of ["baseSets", "validatedSets", "baseReview"]) mergeSetRows(setMaps[key], result[key])
      bySymbol.set(result.symbol, current)
    }
  }
  return [...bySymbol.values()].sort((a, b) => a.symbol.localeCompare(b.symbol)).map(result => {
    for (const key of ["stages", "postStages", "continuation", "continuationFunded", "shortBooks", "shortAccepted", "variants", "groups", "postSigns", "executedSigns", "blockRounds", "detail", "hourly"])
      result[key] = scoredCohorts(result[key])
    result.baseSets = [...setMaps.baseSets.values()].filter(item => item.id.includes(`,\"${result.symbol}\",`))
    result.validatedSets = [...setMaps.validatedSets.values()].filter(item => item.id.includes(`,\"${result.symbol}\",`))
    result.baseReview = [...setMaps.baseReview.values()].filter(item => item.symbol === result.symbol)
    return result
  })
}

const first = runs[0]
const symbols = (first.results || []).map(result => result.symbol).sort()
if (symbols.length !== first.symbols) throw new Error("First replay does not contain its declared symbol count")
for (const run of runs) {
  if (run.warmupMinutes !== first.warmupMinutes || run.fitMinutes !== first.fitMinutes || run.holdoutMinutes !== first.holdoutMinutes ||
      JSON.stringify((run.results || []).map(result => result.symbol).sort()) !== JSON.stringify(symbols))
    throw new Error("Replay cohorts do not have matching symbol and time coverage")
}

const global = {
  profile: first.profile, family: first.family, symbols: first.symbols,
  workers: Math.max(...runs.map(run => run.workers || 0)), workerMemoryMb:Math.max(...runs.map(run => run.workerMemoryMb || 1024)),
  durationMs: runs.reduce((sum, run) => sum + (run.durationMs || 0), 0),
  warmupMinutes: first.warmupMinutes, fitMinutes: first.fitMinutes, holdoutMinutes: first.holdoutMinutes,
  settings: plan.settings, decisions4h: {}, baseSets: [], validatedSets: [], baseReview: [], setOutcomes: {}, laneRows: {},
  blockRounds: {}, stages: {}, postStages: {}, groups: {}, signedWindows: { postStage: {}, executedByAncestor: {} },
  detailCatalog: [], details: {}, hourly: {}, execShort: { coverage: {}, book: {}, accepted: {}, unique: {} },
  unique: { fit: 0, holdout: 0 }, distinctReturns: {}, rank: [], results: [],
}
const globalSets = { baseSets: new Map(), validatedSets: new Map(), baseReview: new Map() }
for (const run of runs) {
  for (const key of ["stages", "postStages", "groups", "blockRounds"])
    mergeCohorts(global[key], run[key])
  mergeCohorts(global.signedWindows.postStage, run.signedWindows?.postStage)
  mergeCohorts(global.signedWindows.executedByAncestor, run.signedWindows?.executedByAncestor)
  mergeCohorts(global.details, run.details)
  mergeCohorts(global.hourly, run.hourly)
  mergeNestedCounts(global.decisions4h, run.decisions4h)
  mergeSetOutcomes(global.setOutcomes, run.setOutcomes)
  mergeSimpleRows(global.laneRows, run.laneRows, ["post", "g", "l", "cg", "cl"])
  for (const key of ["baseSets", "validatedSets", "baseReview"]) mergeSetRows(globalSets[key], run[key])
  for (const [count, coverage] of Object.entries(run.execShort?.coverage || {})) {
    const row = global.execShort.coverage[count] ||= { sets: 0, ready: 0 }
    row.sets += coverage.sets || 0; row.ready += coverage.ready || 0
  }
  for (const key of ["book", "accepted"]) mergeCohorts(global.execShort[key], run.execShort?.[key])
  mergeNestedCounts(global.execShort.unique, run.execShort?.unique)
  addUnique(global.unique, run.unique)
  for (const [period, counts] of Object.entries(run.distinctReturns || {})) {
    const row = global.distinctReturns[period] ||= { closed: 0, profit: 0, loss: 0 }
    for (const key of ["closed", "profit", "loss"]) row[key] += counts[key] || 0
  }
  for (const key of run.detailCatalog || []) global.detailCatalog.push(key)
}
for (const key of ["stages", "postStages", "groups", "blockRounds", "details", "hourly"])
  global[key] = scoredCohorts(global[key])
global.signedWindows.postStage = scoredCohorts(global.signedWindows.postStage)
global.signedWindows.executedByAncestor = scoredCohorts(global.signedWindows.executedByAncestor)
global.execShort.book = scoredCohorts(global.execShort.book)
global.execShort.accepted = scoredCohorts(global.execShort.accepted)
global.baseSets = [...globalSets.baseSets.values()].sort((a,b) => a.id.localeCompare(b.id))
global.validatedSets = [...globalSets.validatedSets.values()].sort((a,b) => a.id.localeCompare(b.id))
global.baseReview = [...globalSets.baseReview.values()].sort((a,b) => a.id.localeCompare(b.id))
global.detailCatalog = [...new Set(global.detailCatalog)].sort()
global.results = mergeWorkerResults()
fs.mkdirSync(path.dirname(outputPath), { recursive: true })
fs.writeFileSync(outputPath, JSON.stringify(global, null, 2) + "\n")
console.log(`Merged ${runs.length} configuration replays across ${global.results.length} symbols into ${outputPath}`)
