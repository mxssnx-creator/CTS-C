import test from "node:test"
import assert from "node:assert/strict"
import { windowMetrics } from "../core/engine"
import { checkExecWindows, DEFAULT_EXEC_WINDOWS, execBlockPolicy, execLastOutcomesForCount } from "../core/last-n-grid"
import { childLongChoices, stageLongCounts } from "../core/last-n-grid"
import { ParentBranches } from "../core/stage-branches"
import { generateStrategyCatalog } from "../core/catalog"
import { blockPrefix, blockRequired, blockWindow, evaluateBlocks, evidenceRequired, isPullbackOnly, patternQualified, type Polarity } from "../shared/cts-lastn/blocks"

const MIN = 12, FLOOR = 1.05
const config = { id: "zero-range" } as never
const lane = (samples: number[]) => ({ config, samples, closedCount: samples.length, timedSampleCount: samples.length })
const sums = (values: number[]) => values.reduce((s, v) => v > 0 ? [s[0] + v, s[1]] : [s[0], s[1] - v], [0, 0])
/** Written from the rule, not from the engine: a range of 0 is absent, every present range is read, and the PF needs real closes. */
function oracle(values: number[], long: number, short: number, last: number, sp: Polarity, lp: Polarity) {
  const width = long + short + last
  const ranges = [{ from: 0, n: last, sign: lp }, { from: last, n: short, sign: sp }, { from: last + short, n: long, sign: "positive" }].filter(r => r.n)
  const losing = ranges.every(r => r.sign === "negative")
  const need = losing && width >= MIN ? width + MIN : Math.max(width, MIN)
  if (values.length < need) return false
  const good = ([g, l]: number[]) => g > l && (l === 0 || g / l >= FLOOR)
  for (const r of ranges) {
    const [g, l] = sums(values.slice(r.from, r.from + r.n))
    if (r.sign === "negative" ? g >= l : !good([g, l])) return false
  }
  if (!losing && !good(sums(values.slice(0, width)))) return false
  return good(sums(values.slice(0, need)))
}
function* policies() {
  for (const long of [0, 10, 30]) for (const short of [0, 4, 8, 12, 20]) for (const last of [0, 1, 3, 5])
    for (const sp of short ? ["positive", "negative"] as const : ["positive"] as const)
      for (const lp of last ? ["positive", "negative"] as const : ["positive"] as const)
        if (long + short + last) yield { long, short, last, sp, lp }
}
const evaluate = (values: number[], p: { long: number; short: number; last: number; sp: Polarity; lp: Polarity }) => {
  const policy = Object.freeze(execBlockPolicy(p.long, p.short, p.last, p.sp, p.lp))
  return windowMetrics(lane(values), blockRequired(policy), FLOOR, policy, undefined as never, MIN)
}

test("a range of 0 is excluded: it reads no close and never counts as passed", () => {
  for (const history of [[], [-1, -1, -1], [2, 2, 2]]) for (const polarity of ["positive", "negative"] as const) {
    const part = blockWindow(blockPrefix(history), 0, 0, 1, polarity)
    assert.deepEqual([part.state, part.count, part.gp, part.gl, part.pf], ["excluded", 0, 0, 0, null])
    assert.equal(patternQualified(part), false)
    assert.equal(patternQualified(part, part, part), false)
  }
  const read = blockWindow(blockPrefix([1, 1]), 0, 2, 1)
  assert.equal(patternQualified(read, { state: "excluded" }), true)
  assert.equal(patternQualified({ state: "failed" }, { state: "excluded" }), false)
})

test("no window with a range of 0 promotes a losing or empty Set", () => {
  let checked = 0
  for (const p of policies()) for (const n of [0, 1, 5, 11, 12, 60]) {
    assert.equal(evaluate(Array(n).fill(-1), p).qualified, false, JSON.stringify([p, n]))
    checked++
  }
  assert.ok(checked > 300)
  // Losing opens in front of an older winning run: Last 0 must read them through Short.
  const history = [...Array(4).fill(-1), ...Array(40).fill(1)]
  assert.equal(evaluate(history, { long: 30, short: 4, last: 0, sp: "positive", lp: "positive" }).qualified, false)
  assert.equal(evaluate(history, { long: 30, short: 4, last: 0, sp: "negative", lp: "positive" }).qualified, true)
})

test("the other ranges are evaluated exactly when one or two are 0", () => {
  let seed = 11
  const random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32)
  let passed = 0, total = 0
  for (let run = 0; run < 120; run++) {
    const drift = random() - .35, values = Array.from({ length: 5 + Math.floor(random() * 60) }, () => Math.round((random() - .5 + drift * .6) * 64) / 64)
    for (const p of policies()) {
      const got = evaluate(values, p).qualified
      assert.equal(got, oracle(values, p.long, p.short, p.last, p.sp, p.lp), JSON.stringify([p, values]))
      total++; passed += Number(got)
    }
  }
  assert.ok(passed > 200 && passed < total)
})

test("a wide pullback with Last 0 takes its PF from older closes instead of never passing", () => {
  const policy = execBlockPolicy(0, 12, 0, "negative")
  assert.equal(isPullbackOnly(policy), true)
  assert.equal(evidenceRequired(policy, MIN), 24)
  assert.equal(evidenceRequired(execBlockPolicy(0, 0, 1, "positive", "negative"), MIN), 12)
  assert.equal(evidenceRequired(execBlockPolicy(30, 8, 0, "negative"), MIN), 38)
  const p = { long: 0, short: 12, last: 0, sp: "negative" as const, lp: "positive" as const }
  const pass = evaluate([...Array(12).fill(-1), ...Array(12).fill(3)], p)
  assert.deepEqual([pass.qualified, pass.pfSampleCount, pass.profitFactor], [true, 24, 3])
  assert.equal(evaluate([...Array(12).fill(-1), ...Array(11).fill(3)], p).qualified, false, "one close short")
  assert.equal(evaluate([...Array(12).fill(-1), ...Array(12).fill(1)], p).qualified, false, "PF 1 is below the floor")
})

test("Last 0 makes one Set, whatever outcomes are ticked", () => {
  const grid = { long: ["none"], short: [4, 8], last: [0, 1], lastOutcomes: ["positive", "negative"] }
  const windows = checkExecWindows({ base: { selected: [{ long: 0, short: 0, last: 0 }] }, main: grid, real: grid, exec: grid } as never)
  assert.deepEqual(execLastOutcomesForCount(windows.main, 0), ["positive"])
  assert.deepEqual(execLastOutcomesForCount(windows.main, 1), ["positive", "negative"])
  const geometry = generateStrategyCatalog("zero", { strategyGeometry: "steps", strategyIndicationTypes: ["MA_Cross"], strategyEnabledRanges: ["Micro"] } as never)[0]
  const plan = new ParentBranches({ strategyExecWindows: windows }, true)
  const main = plan.variants(plan.variants(geometry, undefined, "base")[0], "normal", "main")
  const keys = main.map(c => { const w = c.branch!.windows!.main!; return [w.long, w.short, w.minimal, w.minimal ? w.minimalPolarity : "-"].join("/") })
  assert.equal(new Set(keys).size, keys.length)
  assert.equal(keys.length, 6)
})

test("shipped windows: every signed or partial window reads at least twelve closes before it promotes", () => {
  for (const stage of ["base", "main", "real", "exec"] as const) for (const item of DEFAULT_EXEC_WINDOWS[stage].selected ?? []) {
    if (item.long + item.short + item.last === 0) continue
    const policy = execBlockPolicy(item.long, item.short, item.last, item.shortPolarity, item.minimalPolarity)
    assert.ok(evidenceRequired(policy, MIN) >= MIN)
    const { qualified } = evaluateBlocks(blockPrefix(Array(80).fill(-1)), policy, 1).state === "qualified" ? { qualified: true } : { qualified: false }
    assert.equal(qualified, false)
  }
})

test("Main and Real accept Long 0 and 5 as exact windows and in the grid; Exec does not get 5", () => {
  for (const stage of ["main", "real"] as const) {
    assert.ok([0, 5].every(long => stageLongCounts(stage).includes(long)))
    assert.deepEqual(childLongChoices(stage), ["none", 5, "inherit"])
  }
  assert.equal(stageLongCounts("base").includes(5), false)
  assert.equal(stageLongCounts("exec").includes(5), false)
  const base = { selected: [{ long: 0, short: 0, last: 0 }, { long: 30, short: 4, last: 1 }] }, grid = { long: [0, 5, "inherit"], short: [0, 4], last: [0, 1], lastOutcomes: ["negative"] }
  const exact = { selected: [{ long: 5, short: 0, last: 0 }, { long: 0, short: 4, last: 0 }] }
  const windows = checkExecWindows({ base, main: grid, real: exact, exec: { selected: [{ long: 0, short: 0, last: 0 }] } } as never)
  assert.deepEqual(windows.main.long, ["none", 5, "inherit"])
  assert.deepEqual(checkExecWindows(JSON.parse(JSON.stringify(windows))), windows)
  assert.throws(() => checkExecWindows({ base, main: grid, real: exact, exec: exact } as never))
  assert.throws(() => checkExecWindows({ base, main: grid, real: exact, exec: grid } as never))
  const geometry = generateStrategyCatalog("long", { strategyGeometry: "steps", strategyIndicationTypes: ["MA_Cross"], strategyEnabledRanges: ["Micro"] } as never)[0]
  const plan = new ParentBranches({ strategyExecWindows: windows }, true), again = new ParentBranches({ strategyExecWindows: windows }, true)
  const roots = plan.variants(geometry, undefined, "base")
  const lengths = (root: number) => plan.variants(roots.find(c => c.branch!.windows!.base!.long === root)!, "dca", "main").map(c => c.branch!.windows!.main!.long)
  assert.deepEqual([...new Set(lengths(30))], [0, 5, 30])
  assert.deepEqual([...new Set(lengths(0))], [0, 5])
  const main = plan.variants(roots[1], "dca", "main").find(c => c.branch!.windows!.main!.long === 5)!
  const real = plan.variants(main, "dca", "real")
  assert.deepEqual(real.map(c => [c.branch!.windows!.real!.long, c.branch!.windows!.real!.short]), [[5, 0], [0, 4]])
  for (const config of [main, ...real]) assert.equal(again.restore(config, geometry, () => true)?.id, config.id)
  // Long 5 decides on its five closes and still needs twelve closes of the Set.
  const p = { long: 5, short: 0, last: 0, sp: "positive" as const, lp: "positive" as const }
  assert.equal(evaluate(Array(11).fill(1), p).qualified, false)
  assert.equal(evaluate([...Array(5).fill(1), ...Array(7).fill(-.1)], p).qualified, true)
  assert.equal(evaluate([...Array(5).fill(-1), ...Array(40).fill(1)], p).qualified, false)
})
