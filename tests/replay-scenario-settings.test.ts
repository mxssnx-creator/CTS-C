import test from "node:test"
import assert from "node:assert/strict"
import { normalizeReplaySettings } from "../scripts/replay-scenario-settings"

test("legacy replay catalog settings are applied through the engine catalog", () => {
  const windows = { base: { selected: [{ long: 20, short: 0, last: 0 }] } }
  const coordination = { base: ["normal", "block"] }
  const settings = normalizeReplaySettings({
    stageGateMode: "exec-branches",
    strategyExecWindows: windows,
    strategyStageCoordinations: coordination,
    strategyTpSteps: [1, 2],
    stageMinSamples: 5,
  })

  assert.equal(settings.stageGateMode, "exec-branches")
  assert.equal(settings.stageMinSamples, 5)
  assert.deepEqual(settings.catalog, {
    strategyExecWindows: windows,
    strategyStageCoordinations: coordination,
    strategyTpSteps: [1, 2],
  })
  assert.equal(Object.hasOwn(settings, "strategyExecWindows"), false)
  assert.equal(Object.hasOwn(settings, "strategyStageCoordinations"), false)
})

test("nested and legacy replay catalog values must agree", () => {
  assert.throws(() => normalizeReplaySettings({
    strategyTpSteps: [1],
    catalog: { strategyTpSteps: [2] },
  }), /Conflicting replay catalog setting: strategyTpSteps/)
})

test("nested replay catalog settings remain intact", () => {
  const settings = normalizeReplaySettings({
    catalog: { strategyTpSteps: [1], strategyIndicationSources: ["g03-narrow"] },
    stageMinSamples: 5,
  })
  assert.deepEqual(settings.catalog, { strategyTpSteps: [1], strategyIndicationSources: ["g03-narrow"] })
})
