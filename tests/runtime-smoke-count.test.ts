import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { TerminalRuntime } from "../core/runtime"
import { StateStore } from "../core/store"

/**
 * `scripts/runtime-smoke.mjs` runs against the built server, outside this suite, and asserts the size of the default catalog.
 * The number it asserts is what a fresh connection builds here: when a default changes this test names the new value.
 */
test("the runtime smoke asserts the default catalog size a fresh connection really builds", () => {
  const script = readFileSync(new URL("../scripts/runtime-smoke.mjs", import.meta.url), "utf8")
  const asserted = /state\.engine\.catalogCount,(\d+)/.exec(script)
  assert.ok(asserted, "scripts/runtime-smoke.mjs must assert state.engine.catalogCount")
  const runtime = new TerminalRuntime("bingx-x02", new StateStore(":memory:"))
  try {
    const built = runtime.engine.snapshot({ laneLimit: 0 }).catalogCount
    assert.equal(Number(asserted[1]), built, `scripts/runtime-smoke.mjs asserts ${asserted[1]} default configurations, a fresh connection builds ${built}: update the smoke script`)
  } finally { runtime.shutdown() }
})
