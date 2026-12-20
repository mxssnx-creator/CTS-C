# Tight ranges: requirement checklist

Requirements of the operator for the Micro, Minimal, Short and Low-Range work, each with its implementation, the test or measurement
behind it and an honest status. "Done" means implemented and covered by a test; it does not mean profitable. The central finding is
in the last section.

Status: **done** (implemented and tested), **measured** (a number exists, the answer is not a profit), **pending** (not finished).

## Geometry and exits

| Requirement | Implementation | Test or evidence | Status |
|---|---|---|---|
| Static TP and SL ranges in steps of 0.1 % of the market price, from step 2; no TP ratios, system-wide | `core/step-geometry.ts`, `core/catalog.ts`, `strategyGeometry: "steps"` (the earlier model stays as `cost-ratio`) | `tests/step-geometry.test.ts` (grids, counts against an independent enumeration, distances) | done |
| Micro TP 2-6 and SL 2-12 (step 1); Minimal TP 5-10 and SL 3-16; Short TP 8-14 and SL 4-20 | `strategyRangeTpSteps`, `strategyRangeSlSteps` per range | same, plus `docs/step-geometry.md` "Range grids" | done |
| Low-Range as a fourth tight range | Micro's grid with a 15-minute hold; selectable, not a default (it scored below the default sources) | `docs/cross-project-review.md` | done |
| Step 1 = 0.1 % of price as a setting with a slider | `stepUnitPct` (0.01-1 %), slider and number input in `components/terminal/step-geometry-controls.tsx` | `tests/step-geometry.test.ts`, `tests/run-x01.test.ts` (`--step-unit`) | done |
| TP, SL and trailing distances calculated additionally to costs | `stepAddsCosts`: 0.11 % round trip added to every distance | `tests/step-geometry.test.ts` | done |
| Overall SL limit of 2.5 times the TP (setting 0.5-4 in tenths, default 2.5) | `strategyMaxSlTpRatio`, applied to every geometry, range and exit mode | `tests/sl-tp-limit.test.ts` (form, flat settings, counts, lanes, open positions, Exec twins) | done |
| Trailing for every range: types Fixed and Dynamic | `bracket-trail-fixed`, `bracket-trail-dynamic` in `strategyExitModes`, `core/exits.ts` | `tests/step-geometry.test.ts` (trailing semantics); invariant "bracket trailing never loses more than the stop plus its closing candle gap" in `scripts/fast-sim.ts` | done |
| Trailing base distance 2-12 step 2, start 2-8 step 2, dynamic ratio 0.2-0.6 step 0.1, default ratio 0.5 (half of the move from the open is given back) | `strategyTrailBaseSteps`, `strategyTrailStartSteps`, `strategyTrailRatios` | same | done |
| Trailing improves the result | Fixed, trailing fixed and trailing dynamic stay within 0.03 PF of each other for every source (`docs/cross-project-review.md`) | source screen, walk-forward | **measured: no gain**; the x01 preset runs `fixed` only |

## Sources, coordinations, windows

| Requirement | Implementation | Test or evidence | Status |
|---|---|---|---|
| Check the other CTS projects and adopt their best indications and coordinations | `docs/cross-project-review.md`: 15 self-contained `mc-*` micro-contrarian sources (3 in the default selection), volatility-ranked universe, dynamic trailing | `tests/micro-contrarian-sources.test.ts`, `tests/universe.test.ts`; screens by `scripts/source-screen.ts`, `scripts/geometry-sweep.ts` | done; **no adopted source reaches PF 1** |
| Highest-frequency, volatile symbols | `symbolSelection: volatility` (24-hour range, traded-value floor, tokenized stocks and squeezes excluded) | `tests/universe.test.ts`, `docs/volatility-universe.md` (rank correlation 0.65-0.73 between a symbol's move and its PF) | done |
| Last-N windows with "last" negative | `DEFAULT_EXEC_WINDOWS`: negative last close at every stage, compact grid (2,592 paths) | `tests/exec-stage.test.ts`; `docs/step-geometry.md` "Measurements" | done; **unproven as an edge**: Real stage favors it, Base shows the opposite |
| Config-wide last-N windows (standing rule of `CLAUDE.md`) measured causally before use | `scripts/pooled-window-check.ts`, `docs/config-wide-windows.md` | `tests/pooled-window-check.test.ts`: pooled windows lift PF by at most 0.06 and never the mean return; `stageWindowScope` is inert in `exec-branches` | measured: not adopted |
| Axis and Block work well, best ratios, low drawdown | Axis admits on a positive last close (`axisOutcome: positive`, previous 8, last 3); Block add ratio 0.3 (the smallest that places adds on most symbols) | `docs/step-geometry.md` "Axis and Block", `tests/block-auto.test.ts`, `tests/coordination-sizing.test.ts` | done; **measured: Axis positive best of four, small samples; Block weakest, no edge** |
| Optimal minimum-PF defaults, many orders and success | `rangeMinPF` per range (from 1.01), Auto PF fallback follows a lower range floor | `tests/range-min-pf.test.ts`, `tests/auto-pf.test.ts` | done; **measured: the floors are not what limits orders or PF.** Micro 1.05, Minimal 1.1 and Short 1.15 changed the Real closes of the walk-forward by 16 of 78,496 and the Exec PF from 0.273 to 0.248 (both polarities); the defaults keep the stage minimum 1.1 |

## Performance, tests, simulation

| Requirement | Implementation | Test or evidence | Status |
|---|---|---|---|
| Fix performance issues | compact default windows (2,592 paths instead of 6.4 million), engine memory guard at 75 % of the heap limit, probe-shared Base | `tests/memory-guard.test.ts` (incl. Live lanes never refused), `tests/exec-stage.test.ts`; table in `docs/step-geometry.md` "Window grid and memory" | done |
| Simulations with 8 symbols, 1 day of prehistory, 1 day of trading (default selection) | `node --import tsx scripts/fast-sim.ts --symbols 8 --prehist-hours 24 --sim-hours 24` | 23 engine invariants hold in all three polarity runs; 297 candles per second at 692 MB (`docs/step-geometry.md`, "Default selection, one day") | done; **measured: Base break-even, Real and Exec below 1** |
| x01-settings replay with 50 symbols, 1 day of prehistory, 1 day forward | `docs/X01-50-FAST-SIM-20261206.md`; `node --import tsx scripts/fast-sim.ts --symbols 50 --prehist-hours 24 --sim-hours 24 --preset research-data/x01-live-working-preset.json` | 23 invariants passed; p95 66.7 ms per 30-candle batch, peak heap 917 MB, guard disengaged. Live return PF 0.904 / cash PF 0.682 over 19 closes: **not a profitable result**. | measured; short sample only |
| Simulation with 30 symbols, 3 days of prehistory, 3 days of trading (default selection, 507 configurations per symbol) | `scripts/fast-sim.ts --symbols 30 --prehist-hours 72 --sim-hours 72`; report `docs/reports/fast-sim-30sym-3d.html` (stages, coordinations, types, TP/SL steps, winning and losing symbols) | 23 invariants passed; 75 candles per second, peak heap 7.2 GB; the memory guard engaged and refused 634,874 lanes (results degraded). Base PF 0.601, Main 0.624, Real 0.753, Exec 0.821 on 24,588 closes (short 0.965, long 0.187; dca 1.132, normal 0.803, block 0.590), Live 0.757 on 35 | measured; **Exec PF below 1; the default grid is too heavy for 30 symbols** |
| End gate: before an Exec lane is executed, its last 20 closes must reach the minimum PF (`execEndWindow` 0-250, default 20, 0 = off; `execEndMinPF`) | `endGate` in `core/engine.ts` at the Exec to Live handoff; settings schema, flat settings, form fields | `tests/end-gate.test.ts`; 8 symbols, 72 h + 72 h: gate off Exec PF 0.704 (9,900 closes) and 2 Live closes (PF 0.805); gate 20 Live closes 0; 23 invariants hold in both | done; **measured: the gate works and removes Live entries, it cannot create PF** (Real 0.83, Exec 0.70, long 0.05, short 0.72, dca 0.86, normal 0.80, block 0.49) |
| Auto PF per Set: calculated once the minimum closes exist, then paused for N closes (setting `autoPfRecalcEvery`, 1-250, default 16) | `core/auto-pf.ts` (`autoPfEvidence` with owner: calibration of the last multiple of N, depends on the close count only so restarts reproduce it), retention +N-1, audit script follows | `tests/auto-pf.test.ts` (pause test), full suite incl. restart equivalence | 16 closes halves scheduled recalibrations versus 8. Synthetic window comparison changed 1,130 of 92,500 decisions. Market performance at 16 is unverified. |
| Hot path: closed-bar validation allocated six arrays per bar and was the largest self-time function (19 % of the profile) | `portedBars` validates and fills typed arrays in one pass | `tests/ported-bars.test.ts`; CPU profile, 4 symbols, 48 h + 24 h: 211 -> 313 candles per second (+48 %) | done; remaining shares: `mark` 24 %, `processBranches` 21 %, indication states 12 %, GC 10 % |
| Regression tests of the stage pipeline | Live positions descend from one geometry through all four validated stages, each proof qualified at its floor, ancestors in stage order, entry orders unique, End gate saw its closes | `tests/pipeline-regression.test.ts`, `tests/end-gate.test.ts` | done for CTS-C; the sibling CTS-* repositories are not attached to this session, so none was changed |
| Stage-policy table (Base long 10-60, short 6/9/12, last 0-5; Main/Real last 0-5; Exec short 10 with at least two wins, last 0-5; negative last) | `SPEC_EXEC_WINDOWS` in `core/last-n-grid.ts` (preset, not the default: 16,200 paths against 2,592), `shortMinWins` rule in `shared/cts-lastn/blocks.ts`, Base short 6 and 9 and Base last 0 accepted | `tests/spec-windows.test.ts` (108 Base profiles per configuration, six children per parent, two-win rule, id, restore) | done; select it through `strategyExecWindows`. The PF floors of that replay (Older 1.25, later windows 1.15) are not built in: stage minimum PFs stay as configured |
| Memory guard fair share per symbol while engaged, hard stop at 90 % | `spawnBlocked(symbol)` in `core/engine.ts`; balanced grant regression in `tests/memory-guard.test.ts` | The initial 30-symbol run reduced refused lanes 634,874 -> 540,742 and every symbol reached Exec. The final parity fix was validated with a two-symbol equal-grant regression; its 30-symbol refusal count was not remeasured. | done; the optional wide grid can still hit the heap guard |
| Lean default window grid (96 paths: Base 12 windows, short 4 and last 1-2 at Main, Real and Exec) | `DEFAULT_EXEC_WINDOWS` in `core/last-n-grid.ts`; the 2,592-path grid stays as `WIDE_COMPACT_EXEC_WINDOWS` | 30 symbols, 72 h + 72 h: guard never engaged, peak heap 7.7 -> 3.9 GB, 67 -> 110 candles per second. Base 0.63, Main 0.65, Real 0.74, Exec 0.65 (5,278 closes); the wider grid recorded 0.60 / 0.62 / 0.74 / 0.78. **Exec PF declined from 0.78 to 0.65** as the policy mix changed; neither run reached positive Exec PF. `tests/exec-stage.test.ts`, browser smoke | done; **measured: faster and lower memory, with a different stage PF mix** |
| Correct order amounts, stacking, partials, executions, updates | executor and engine tests | `tests/executor.test.ts`, `tests/coordination-sizing.test.ts`, `tests/runtime-loop.test.ts`, `tests/progression-integrity.test.ts`, `tests/live-mirror.test.ts` | done |
| Exchange minimums respected | entries round up to venue minimums; exact-ratio adds below minimum are rejected; `scripts/min-notional.ts` lists thresholds | `tests/min-notional.test.ts`; `docs/X01-LIVE-CHECKLIST.md` (entry 7 USDT: 78 of prior 80; Block add 2.10 USDT: 64 of 80) | done |
| Test with 50 symbols on x02 at the minimum volume factor, unrestricted | `scripts/run-x02.mjs --symbols 50 --volume-factor 0.01` | `scripts/x02-diffs.mjs` (simulation against exchange by range), `tests/x02-diffs.test.ts` | pending |
| Adjust the minimal defaults from the simulation-exchange diffs | cost model (maker, taker, slippage) and range floors | the diff report of the x02 run | pending |
| x01 live run with 50 symbols | `research-data/x01-live-working-preset.json`, `docs/X01-LIVE-CHECKLIST.md` | the checklist gates | **not running**; no order has been sent |

## The finding behind the statuses

A tight range cannot be made profitable by selection or by windows. A random-walk entry scores
`PF = (SL + o) / (TP + o) x (TP + o - c) / (SL + o + c)` and loses the round-trip cost `c` (0.11 %) on every trade; the tight
ranges aim at 0.31-1.51 % moves. In this project's screens (144 sources, 154 and 507 configurations per symbol, 21 days of mainnet
candles) and in the four sibling projects, no source, gate, window grid, hold time, exit mode or coordination produced a positive mean
return per trade before the engine's own forward promotion: the average close stays at about -0.10 % to -0.14 %. The engine's
promotion rule (a lane reaches real money only after a forward PF above its floor on closes it has not seen) is the protection, so the
Live stage may stay empty. Whether the exchange's real fees and fills are kinder than the modeled 0.11 % is what the x02 comparison
measures; until it says so, no default was changed to produce orders.
