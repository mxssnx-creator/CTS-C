# Static step geometry

Take-profit, stop-loss and trailing distances are whole numbers of **steps**. **One step is a share of the market price, 0.1 % by
default** (setting `stepUnitPct`, slider and number input in the strategy settings, 0.01–1 %). Nothing is a ratio of the take-profit
any more, and every distance is calculated **additionally to costs**: the modeled round-trip cost (maker/taker fees plus slippage,
0.11 % at the defaults) is added on top of each distance, so a take-profit of step 2 is `2 × 0.1 % + 0.11 % = 0.31 %`. Switch
`stepAddsCosts` off to use the bare step counts.

The earlier model (TP = n × cost, SL = ratio × TP) is kept as the `cost-ratio` geometry for saved settings that name it. New runtimes,
the settings form, the launcher and the Exec reference profiles use steps.

## Range grids

| Range | Take-profit steps | Stop-loss steps | TP distance (with costs) | SL distance (with costs) |
|---|---|---|---|---|
| Micro | 2–6, step 1 | 2–12, step 1 | 0.31–0.71 % | 0.31–1.31 % |
| Minimal | 5–10, step 1 | 3–16, step 1 | 0.61–1.11 % | 0.41–1.71 % |
| Short | 8–14, step 1 | 4–20, step 1 | 0.91–1.51 % | 0.51–2.11 % |
| Low-Range | as Micro | as Micro | | |
| Normal | 12–20, step 2 | 6–30, step 2 | | |
| Long | 20–30, step 2 | 10–40, step 2 | | |
| Wide | 30–40, step 2 | 15–60, step 5 | | |

Micro, Minimal and Short are the operator's high-frequency ranges; Normal, Long and Wide keep a coarser ladder. Each range owns its
grid (`strategyRangeTpSteps`, `strategyRangeSlSteps`), so ranges may repeat a step value. Every TP × SL pair is its own configuration.

## Overall limit on the stop

`strategyMaxSlTpRatio` (0.5–4 in tenths, **default 2.5**): the stop may not be wider than this multiple of its take-profit, both with
costs. A take-profit of 1 % carries a stop of at most 2.5 %. The limit applies to every geometry, range and exit mode; a pair above it is
never generated, and a configuration that survives keeps its id whatever the limit is. In Micro a 0.31 % take-profit (step 2) admits
stops up to step 6 (0.71 %); a 0.71 % take-profit (step 6) admits every stop in the grid. The strategy settings show how many TP and SL
pairs of each range pass.

## Trailing

Trailing is available in every range and keeps the take-profit and stop-loss in force (a bracket). Distances are in steps:

| Parameter | Domain | Default |
|---|---|---|
| Base distance (`strategyTrailBaseSteps`) | 2–12, step 2 (0.2–1.2 % + costs) | 4 |
| Start (`strategyTrailStartSteps`) | 2–8, step 2 (0.2–0.8 % + costs) | 2 |
| Dynamic ratio (`strategyTrailRatios`) | 0.2–0.6, step 0.1 | 0.5 |

Exit modes (`strategyExitModes`):

- `fixed` — the plain bracket, no trailing.
- `bracket-trail-fixed` (**Fixed**) — once the peak move from the entry reaches the start, the stop follows every new peak at the
  constant base distance until the position ends. It never moves back and never sits looser than the initial stop.
- `bracket-trail-dynamic` (**Dynamic**) — once armed the stop is placed at the peak less a range, and moves only in steps. The range is
  the larger of the base distance and `ratio ×` the move from the entry to the peak. The stop is updated only after the price advanced
  past the anchor (the peak at the last update) by `ratio ×` the range. With the default ratio of 0.5, half of the move away from the
  open is given back and the stop is updated when price has covered half of the range (the Signal dynamic trailing of CTS-K-N).

Variants that cannot behave differently from the plain bracket are not generated: a start at or above the take-profit, and a base
distance so far beyond the stop that the trailing stop could not rise above the initial stop before the target fills.

## Configuration identity

`v5_<type>_<range>_tp<step>_sl<step>_<mode>_<hash>` with the mode `fx` (fixed), `tf-s<start>b<base>` (trailing fixed) or
`td-s<start>b<base>r<ratio×10>` (trailing dynamic). The hash covers the distances, the cost, the hold time and the indication so a
changed unit or cost gives a new id. The earlier ids start with `v4_`; both can exist in one installation, never in one catalog.

## Size of the grid

Per indication type, full domain at the default limit of 2.5: Micro 2,031, Minimal 8,920, Short 16,643 configurations (27,594). The
default selection is a lean subset (83 configurations per source, see the next section); choose any subset of each grid in the settings.

## Default selection

New connections run the selection of `core/default-selection.ts`, chosen from the measurements in `docs/cross-project-review.md`:

| | Default | Why |
|---|---|---|
| Ranges | Micro, Minimal, Short | the high-frequency ranges; Low-Range, Normal, Long and Wide stay selectable |
| Types | Tactic, Inverse, Signals | the classic crossover types scored lowest at the tight ranges (Micro 0.44 - 0.49) |
| Tactic sources | `mc-spike-2.5`, `mc-exh-4-5`, `mc-bbx-25`, `tactic-dca-sweep-20-percent-0.5-2-0.25` | the fades of an exhausted move scored best |
| Inverse source | `inverse-failed-break-20` | frequent, Micro 0.59 / Minimal 0.65 / Short 0.72 |
| Signals source | `sig-rsi-reversal-s` | frequent, 0.63 / 0.66 / 0.65 |
| Steps | Micro TP 2, 3, 4, 6 / SL 2, 4, 8; Minimal 5, 7, 10 / 3, 6, 10; Short 8, 11, 14 / 4, 8, 12 | inside the stop limit 2.5 |
| Exit modes | `fixed`, `bracket-trail-fixed`, `bracket-trail-dynamic` | trailing base 4, start 2, ratio 0.5 |
| Exec windows | a **negative last close** at every stage | Real stage PF 0.69 against 0.51 after a positive one |

That is 498 configurations per symbol: 83 per source (29 fixed, 27 trailing fixed, 27 trailing dynamic; Micro 174, Minimal 162,
Short 162 in total). The fixed exit alone is 174, which is what the x01 live preset runs, because trailing scored the same as the fixed
exit in every measurement and triples the work of the engine.

The lean selection belongs to the step geometry. The cost-ratio geometry (`strategyGeometry: "cost-ratio"`, or any settings that name
`strategyTpSteps` or `strategySlRatios`) keeps the selection it was written with (all ranges but Low-Range, the four classic types), so
research fixtures and library callers do not change. A saved Exec window that names no last outcome keeps its original meaning (a
positive last close); only the windows of a new connection ask for a negative one.

## Settings

| Setting | Meaning |
|---|---|
| `strategyGeometry` | `steps` (default) or `cost-ratio` |
| `stepUnitPct`, `stepAddsCosts` | the step and whether costs are added |
| `strategyRangeTpSteps`, `strategyRangeSlSteps` | per-range selections |
| `strategyMaxSlTpRatio` | the overall stop limit |
| `strategyTrailBaseSteps`, `strategyTrailStartSteps`, `strategyTrailRatios` | trailing grid (all ranges) |
| `strategyExitModes` | `fixed`, `bracket-trail-fixed`, `bracket-trail-dynamic` |
| `rangeMinPF` | optional minimum PF per range (see below) |

Launcher (`scripts/run-x01.mjs`): `--range-tp "Micro:2,3,4;Minimal:5,6"`, `--range-sl "Micro:4,6"`, `--exit-modes fixed,bracket-trail-fixed`,
`--trail-base 2,4`, `--trail-start 2,4`, `--trail-ratios 0.5`, `--step-unit 0.1`, `--range-min-pf Micro=1.05,Minimal=1.1`,
`--geometry steps|cost-ratio`. The earlier `--tp-steps` and `--sl-ratios` select the cost-ratio geometry.

## Minimum PF by range

`rangeMinPF` gives a range its own gate: its lanes qualify at that PF instead of the stage minimum (from 1.01; a floor of 1 gates
nothing). A range left empty keeps the stage minimum. Micro makes many small closes, so a lower floor keeps it active while Short
can stay stricter.

Auto PF's fallback (1.10 by default) is a floor of its own, so a range floor below it would never be reached. For a range with its
own floor the fallback of that range's configurations drops to the range floor when the floor is lower, and weak recent history of a
lane still raises its burden on top of it (`fallback + adjustment × (fallback − historic PF)`, capped). A floor at or above the
fallback is applied by the stage gate and leaves the Auto PF policy unchanged. Other ranges keep the global fallback.

## Exec reference profiles

The Exec reference profiles (Trend + DCA, Parabolic SAR + DCA and the others) carry their research distances as static steps
(`stepCatalogs`), converted at the reference cost: TP step = the cost multiple, SL step = `(ratio × TP − 0.11) / 0.1`, rounded to the
range's grid. They stay within about 0.07 percentage points of the research values. A saved cost-ratio runtime keeps the original
`catalogs`.

## How it is verified

- `tests/step-geometry.test.ts` — grids, counts against an independent enumeration, distances with costs, the trailing semantics, the
  SL / TP limit.
- `tests/sl-tp-limit.test.ts` — the limit across the settings form, flat settings, counts, the engine's lanes and open positions, and the
  Exec profile twins.
- `tests/range-min-pf.test.ts`, `tests/run-x01.test.ts` — the per-range floor and the launcher flags.
- `scripts/fast-sim.ts` — 8 symbols, 1 day of prehistory, 1 day of simulation (`--windows N` for walk-forward over 21 days of recorded
  data); prints the stage, coordination, range and exit tables and checks the engine invariants.
- `scripts/geometry-sweep.ts` — the whole grid against recorded 1-minute candles for choosing defaults.
