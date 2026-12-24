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
| Micro | 1–6, step 1 | 1–12, step 1 | 0.21–0.71 % | 0.21–1.31 % |
| Minimal | 5–10, step 1 | 3–16, step 1 | 0.61–1.11 % | 0.41–1.71 % |
| Short | 8–14, step 1 | 4–20, step 1 | 0.91–1.51 % | 0.51–2.11 % |
| Low-Range | 1–6, step 1 | 2–12, step 1 | as Micro | from 0.31 % |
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
| Base distance (`strategyTrailBaseSteps`) | 2–12, step 2 (0.2–1.2 % + costs) | fitted, see below (4 when listed) |
| Start (`strategyTrailStartSteps`) | 2–8, step 2 (0.2–0.8 % + costs) | fitted, see below (2 when listed) |
| Dynamic ratio (`strategyTrailRatios`) | 0.2–0.6, step 0.1 | 0.5 |

Exit modes (`strategyExitModes`):

**Fitted trailing (`strategyTrailFit`, default for new runtimes since 24 December 2026).** One listed start and distance cannot suit take-profits
from 0.3 % to 4 %: a trail that starts at step 2 closes a Wide position at a tenth of its target. Fitted trailing starts at **half the
take-profit** (at least one step) and follows at the **distance of the stop**, separately for every pair. Trailing variants of the default book on
28 to 38 markets, 300,000 to 500,000 trades per cell, three periods of 60 days:

| Exit | 23 June to 22 August | 24 August to 23 October | 25 October to 24 December |
|---|---|---|---|
| start 2, distance 4 (former default) | 0.69 | 0.75 | 0.88 |
| fitted | 0.85 | 0.91 | 1.04 |
| fixed take-profit and stop | 0.85 | 0.91 | 1.05 |

So fitted trailing no longer costs profit factor, but it does not beat the fixed exit either. A saved list of start and base steps keeps its
meaning; turn fitting on in the Strategy Lab to replace it.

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
default selection is a lean subset (85 configurations per source, see the next section); choose any subset of each grid in the settings.

## Default selection

New connections run the screened pairs in `core/default-selection.ts`. **The book does not hold outside the period it was chosen on.** At Base with
fixed exits it returned PF 1.08 there and 0.92, 0.85, 0.94, 0.89 and 0.84 on the five 60-day periods before. No other selection did
better on two periods it had not seen (`trend-break-research.md`), so the list is unchanged.

| | Default | Why |
|---|---|---|
| Ranges | Micro, Minimal, Short, Normal (General), Long, Wide, Low-Range | every range has at least one pair that cleared the gate |
| Types | Tactic, plus the Signals and Low-Range sources named by a passing pair | Inverse, Relate, Break and the other Signals stay selectable; they did not clear the gate |
| Pairs | 1,451 source/range/tp/sl pairs | 40 symbols, 60 days, profit factor ≥ 1.05, ≥ 200 trades, losing streak ≤ 5 |
| Steps with no half stop | Micro and Low-Range 1–3, Minimal 5–7, Short 8–9, Normal 12, Long 20, Wide 30 | every legal stop under the 2.5 cap was scored; a half stop is not a real step there |
| Other stops | at or under half the take-profit | those pairs were screened at that cap |
| Exit modes | `fixed`, `bracket-trail-fixed`, `bracket-trail-dynamic` | step 1 is fixed only, because a trail cannot start before the target |

That is 4,297 configurations per symbol (1,451 fixed, plus a fixed trail and a dynamic trail on every pair whose target is past the trail start). Published Keltner, Supertrend, Donchian, EMA cross, Ichimoku, Chandelier, RSI-above-50, MACD, ADX and squeeze indications were on the same tape and lost. They stay selectable and off. The fixed exit is what a fixed-only preset runs.

The lean selection belongs to the step geometry. The cost-ratio geometry (`strategyGeometry: "cost-ratio"`, or any settings that name
`strategyTpSteps` or `strategySlRatios`) keeps the selection it was written with (all ranges but Low-Range, the four classic types), so
research fixtures and library callers do not change. A saved Exec window that names no last outcome keeps its original meaning (a
positive last close); only the windows of a new connection ask for a negative one.

## Window grid and memory

The Last-N windows multiply the work of the engine. A lane that qualifies at one stage spawns one lane per window variant and
coordination at the next, so the number of **paths** (Base windows x the windows of Main x Real x Exec) decides the lane count, much
more than the number of configurations does. A lane is about 3.7 KB of heap; a process needs roughly 100 MB plus that per lane.

A new connection uses the compact grid `DEFAULT_EXEC_WINDOWS` (`core/last-n-grid.ts`): Base Long 10 / 30 x Short 4 / 8 x Last 1 / 2 / 3
= 12 windows, and Short 4 / 8 x Last 1 / 2 / 3 = 6 windows at each of Main, Real and Exec, every last close **negative**:
12 x 6 x 6 x 6 = **2,592 paths** per geometry and coordination. The grid with every count (`EXHAUSTIVE_EXEC_WINDOWS`, 120 Base windows
and 40 per later stage, 7.68 million paths) stays selectable in the strategy lab. The strategy lab shows the path count of the chosen grid.

`research-data/x01-lastn-request-preset.json` records the wider x01 request for offline review. It checks Base Long 10–60, Base Short 4 / 8 /
12 / 16 (Short 4 is negative-only; Short 8 has both polarities), and a negative Last 1–5. Main, Real and Exec use the same five non-empty
negative Last 1–5 choices with Short and Long disabled; Last 0 means disabled, so the all-zero policy is omitted. That grid is 18,750 paths.
The requested Main/Real/Exec Short 10–25 and Exec Short 10–40 experiments should be run one stage at a time; combining every optional Short
window across every stage multiplies paths into the millions and is not the live default.

The full requested 18,750-path grid was replayed separately on the same 12 symbols and four-day tape. Across the complete 72-hour
prehistory plus 24-hour scored window, Base closed 1,485,631 samples at PF 1.059 (net −136.01) and its post-Base sample closed 71,039 at
PF 1.030. Main closed 721,885 at PF 0.969 (net −38.45) and qualified zero downstream lanes; Real and Exec therefore had no closes.
It ran at 227 candles/s, reached 1,408 MB peak heap, did not trigger the lane guard and passed all 33,516 arithmetic / admission
invariants. These are correlated sibling lanes over one short market tape, not independent trades or evidence of a profitable edge; see
`research-data/ctsc-lastn-core-12-20261207.json` for all policy rows.

The 12-symbol, four-day archive was then replayed with 72 hours of prehistory and 24 scored hours. Each short-window sweep held Base to
one policy and widened only its target stage (Short 10 / 15 / 20 / 25, plus disabled Short, crossed with Last 0–5 negative); the Exec-wide
run used Short 10 / 20 / 30 / 40. Reports retain every configured Last-N row and per-stage / post-stage PF in
`research-data/ctsc-lastn-main-short-12-20261207.json`, `research-data/ctsc-lastn-real-short-12-20261207.json`,
`research-data/ctsc-lastn-exec-short-12-20261207.json` and `research-data/ctsc-lastn-exec-wide-12-20261207.json`. The Main sweep had
29 sampled policies, gate PF 0.864–0.877, and zero qualified lanes; all 29 Real and Exec policies had
no sample because no parent reached those stages. Across these runs the engine processed 788–905 candles/s with 408–612 MB peak heap and
zero failed invariants. No expanded policy is promoted from this negative, correlated four-day sample.

When a saved catalog supplies a non-default `strategyExecWindows`, that explicit grid applies to profile-backed strategies too. A catalog
left on the product compact default retains each Exec profile's researched windows. This prevents a custom Real/Exec configuration from
appearing saved while profile-backed strategies silently keep a different grid.

Measured with `scripts/fast-sim.ts`: BTC and ETH, 12 hours of prehistory and 12 hours of trading, the default catalog (507
configurations per symbol), one window grid per row (`--set strategyExecWindows=...`). Real and Exec had not started yet in 12 hours,
so the later stages, where the variants multiply, are still empty in this table.
The measurements below predate the Long 60 addition: the current exhaustive count is 120 Base windows / 40 per later stage (7.68 million
paths), and that larger grid has not been rebenchmarked.

| Grid (Base windows / windows per later stage) | Paths | Events | Candles per second | Peak heap |
|---|---:|---:|---:|---:|
| one path (the x01 preset): 1 / 1 | 1 | 9,600 | 474 | 104 MB |
| wide Base only: 100 / 1 | 100 | 26,408 | 501 | 138 MB |
| **default: 12 / 6** | 2,592 | 82,501 | 355 | 182 MB |
| default plus inherited Long at the later stages: 12 / 12 | 20,736 | 154,351 | 302 | 287 MB |
| one Base window, wide later stages: 1 / 40 | 64,000 | 164,586 | 303 | 273 MB |
| every count: 100 / 40 | 6,400,000 | 583,562 | 137 | 617 MB |

The Base counts are cheap because the Base stage evaluates one shared probe lane per geometry, side and coordination and builds the
window variants from it lazily. The later stages are not: each variant needs its own lane and position. The exhaustive grid (every count,
negative last close) exhausted a 3 GB heap on 8 symbols with 24 hours of prehistory and 24 hours of trading (exit 134 after 216 seconds).
An 8-symbol walk-forward of the default plus inherited Long (20,736 paths, lean source selection, 6 windows of 72 h and 72 h) ended the
same way at a 3 GB heap.

**Memory guard.** A run that outgrows its heap degrades instead of aborting. At 75 % of the V8 heap limit the engine stops creating
**new** lanes outside the Live stage and releases at 60 %; observation lanes and Live lanes are never refused, so a real order is never
dropped by it. The state is `laneGuard` in the engine snapshot (`/api/terminal`, `engine.laneGuard`), in the readiness text of the
runtime ("Memory guard engaged (X of Y MB heap): no new lanes are created, N refused") and in every window of the `fast-sim` report.
`tests/memory-guard.test.ts` covers an absent guard, a far limit, engaging (refused spawns, kept observation lanes, the reported state), the Live exemption, releasing, and the runtime arming itself and showing the state in its readiness text.

## Measurements

Recorded BingX mainnet one-minute candles, 21 days (`/home/user/sim/mainnet-21d`), the engine's own exit and cost code. The
walk-forwards use 8 symbols (BTC, ETH, SOL, XRP, DOGE, LINK, ADA, LTC), 6 consecutive windows of 72 hours of prehistory and 72 hours
of trading, a lean source selection (Signals and Inverse, fixed exit, 154 configurations per symbol) and the 0.11 % round-trip cost.
The source screens of `docs/cross-project-review.md` use the same data.

### Last close of the window (`lastOutcomes`)

| Windows | Real closes | Real PF | Exec closes | Exec PF |
|---|---:|---:|---:|---:|
| negative last close at every stage | 13,747 | 0.688 | 220 | 0.689 |
| positive last close | 17,480 | 0.505 | 580 | 0.304 |
| both polarities | 78,496 | 0.516 | 3,526 | 0.273 |
| negative, hold times x3 | 14,217 | 0.737 | 196 | 0.598 |
| negative, `stageWindowScope` config or both | 13,747 | 0.688 | 220 | 0.689 |

Read with care. The Exec samples (220 and 580) are too thin to rank anything, and every cell is below 1. A second measurement
disagrees at the Base stage: of 224,040 Base closes (7.2 days, Normal coordination), the lane's own last close negative scored PF 0.572
(-0.115 % per trade), a positive one 0.623 (-0.106 %). **A negative last close is the setting the operator asked for and the one the
Real-stage walk-forward favored, not an established edge**; it stays the default of a new connection and the window grid keeps
`lastOutcomes` selectable per stage. Tripling the hold times did not change the verdict (about 65 % of closes are time exits), so the
hold factor keeps its default. The last row repeats the baseline to the last close: `stageWindowScope` does not act in `exec-branches`
(`docs/config-wide-windows.md`).

### Axis and Block (8 symbols, 6 windows of 24 h and 72 h, Base stage)

| Setting | Normal PF | DCA PF | Block PF (cash PF) | Axis PF (closes) |
|---|---:|---:|---:|---:|
| Axis previous 8, last 3, outcome `any`, Block ratio 0.3, 3 steps (the earlier defaults) | 0.563 | 0.687 | 0.390 (0.551) | 0.506 (6,398) |
| Axis negative, Block ratio 0.5, 1 step | 0.563 | 0.687 | 0.428 (0.557) | 0.377 (823) |
| **Axis positive**, Block ratio 0.5, 2 steps | 0.563 | 0.687 | 0.366 (0.549) | **0.718** (650) |
| Axis previous 16, last 5 (outcome `any`), Block ratio 0.3, Block auto on (window 8, 4 samples, PF 1.1) | 0.563 | 0.687 | 0.520 (0.548) | 0.488 (2,262) |
| four other symbols (AVAX, DOT, NEAR, UNI), the Axis positive settings above | 0.635 | 0.785 | 0.417 (0.600) | 0.698 (736) |

- **Axis**: a positive outcome of the reference lane scored best of the four settings on the first eight symbols (PF 0.72 against
  0.38 - 0.51) and again on the second set of four (0.70 against Normal's 0.64). That is why `axisOutcome` defaults to `positive`, with
  `axisPrevious` 8 and `axisLast` 3 (the earlier default was `any`). Its samples are small (650 and 736 Base closes; 12 Real closes in the
  second set) and no Axis lane reached Exec in either run: this is a direction, not a measurement of a profit.
- **Block** is the weakest coordination by return per position at every ratio and step count tried (PF 0.37 - 0.52), and its cash PF
  (weighted by size) is about the same as Normal's (0.55 against 0.56). With Block auto on (each increase level is judged on its own
  recent closes and used only above a PF floor of 1.1) the Block lanes reach Normal's PF at Main and Real (0.600 against 0.608; 0.442
  against 0.443) and no more. Block does not add edge; it changes the size of a position, so the ratio is a sizing choice
  (`docs/X01-LIVE-CHECKLIST.md`, forced minimums).
- **DCA** is the best coordination at Base, Main and Real by return per position (0.69, 0.81 and 0.62 against Normal's 0.56, 0.60
  and 0.43 in the first run), while its cash PF is within 0.02 of Normal's at Base and Main (0.575 against 0.563; 0.597 against 0.599).
- One window of the second symbol set closed 207 Exec trades at PF 3.1 (Normal) and 3.6 (DCA). They all fall in one window of 72 hours
  and no other window or symbol set repeats them: treat it as an outlier, not as a result.

### Default selection, one day (8 symbols, 24 h of prehistory, 24 h of trading)

`scripts/fast-sim.ts --symbols 8 --prehist-hours 24 --sim-hours 24`: the whole default selection (507 configurations per symbol, geometry
`steps`, the compact window grid) on the last day of the 21-day data, once per polarity of the last close. The 23 invariants of the
report (cost, gross move, fills, exits, samples inside their windows, admission proofs) hold in all three runs, and nothing reached Live,
so no order would have been sent.

| Last close at every stage | Base closes / PF | Main | Real | Exec | Candles per second | Peak heap |
|---|---|---|---|---|---:|---:|
| **negative (the default)** | 40,250 / 0.997 | 160,792 / 0.932 | 3,996 / 0.317 | 20 / 0.311 | 297 | 692 MB |
| positive | 41,430 / 0.915 | 236,416 / 0.856 | 203,634 / 0.802 | 121,520 / 0.241 | 221 | 1,013 MB |
| both | 70,971 / 0.991 | 783,334 / 0.890 | 487,980 / 0.862 | 251,768 / 0.265 | 118 | 2,569 MB |

- Before any gate the selection is at break-even on this day (Base PF 0.997, -0.001 % per trade after the 0.11 % cost). Shorts carried
  it (Base 1.069 on 30,738 closes against 0.763 for longs on 9,512; Main 1.099 against 0.540), and so did Micro (Base trailing 1.32,
  fixed 1.20; Main trailing 1.12), the Inverse sources at Base (1.084) and the Tactic sources at Main (3.217 on 12,374 closes, 77 %
  wins). That is one day of one regime, where shorts won and longs lost; it is not an edge until a longer window repeats it.
- No window gate lifted it. The PF fell from Main to Real in every polarity (0.932 to 0.317, 0.856 to 0.802, 0.890 to 0.862) and again
  at Exec (0.24 - 0.31).
- A negative last close admitted few lanes to Real (3,996 closes, 3,990 of them short, 17.9 % wins): on this day the lanes whose last
  close had lost kept losing, which fits losses clustering inside one regime.
- Where Exec has closes to judge (the positive and both runs), they average -0.44 to -0.47 % per trade (42 - 44 % wins, 6 minutes held)
  against -0.04 to -0.06 % at Real (58 - 60 % wins, 9 - 10 minutes). Cost and exit code are the same at every stage (`close()` in
  `core/engine.ts`), so the difference is which entries pass the Exec window: recent outcomes did not pick the better entries here.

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
- `tests/memory-guard.test.ts`, `tests/exec-stage.test.ts` — the lane guard (engaging, releasing, Live lanes never refused) and the window grids
  (the default's 2,592 paths, the exhaustive 6.4 million).
- `tests/pooled-window-check.test.ts`, `tests/min-notional.test.ts`, `tests/x02-diffs.test.ts`, `tests/launcher-flags.test.ts` — the
  causal window check, the exchange-minimum helper, the simulation-against-exchange report and the shared launcher flags.
- `scripts/fast-sim.ts` — 8 symbols, 1 day of prehistory, 1 day of simulation (`--windows N` for walk-forward over 21 days of recorded
  data); prints the stage, coordination, range and exit tables and checks 23 engine invariants (cost, gross and net arithmetic, fills,
  stop and take-profit reach, max-hold waits, lane samples within the window, admission proofs). `--dump-ndjson` writes every close for
  `scripts/pooled-window-check.ts`.
- `scripts/geometry-sweep.ts`, `scripts/source-screen.ts` — the whole grid and every source against recorded 1-minute candles for
  choosing defaults.
- `scripts/min-notional.ts` — what the sizes reach against the exchange's minimum order (public data); `scripts/x02-diffs.mjs` — the
  simulation against the exchange fills of a running x02 runtime, by range.

### Independent coordination tuning

The optional setting `strategyCoordinationTuning` contains one row per exact (strategy range, TP step). A row may override Axis, Block, DCA, Relate and the coordination choices for Base/Main/Real/Exec; omit fields to retain global terms. For example:

```json
[
  {
    "range": "Micro",
    "tpStep": 3,
    "stages": {"base":["normal"],"main":["normal"],"real":["normal","block"],"exec":["normal","axis","block","dca","relate"]},
    "axis": {"reference":"parent","previous":5,"last":2,"outcome":"any"},
    "block": {"steps":1,"ratio":0.4,"mode":"shared","triggerTpRatio":0.35,"addBasis":"quantity",
              "auto":{"enabled":true,"lastN":25,"minSamples":5,"minPF":1.05}},
    "dca": {"steps":1,"multiplier":0.5,"distanceSlRatio":0.3,"budgetMode":"shared","addBasis":"quantity"},
    "relate": {"steps":2,"ratio":0.4,"stepMode":"loss","evidenceMode":"level","maxMultiplier":1.8}
  }
]
```

This is an illustrative research policy, **not an approved profitable default**. JSON may be imported or edited in Strategy Lab, then saved. Global enable switches still govern every row; the original dedicated DCA Exec profiles retain their frozen economics. An explicit row changes only the corresponding economic identities; dependent descendants are retired and existing positions can settle. No extra copies of the same (range, TP, coordination) policy are created within a row. Multiple listed coordination types and existing Last-N variants each produce their own sets.

- **Axis parent reference**: Exec branches only. Base uses the normal observation; later stages use the exact admissible previous stage Set, including its actual coordination and side. The two signed windows remain disjoint, and the Axis Set itself must subsequently validate. No unrelated Normal shadow is required for this reference.
- **Block**: optional TP-relative interval, additive budget ceiling and quantity-based additions, or legacy round-based policies. Auto evidence is per add/round level. Shared mode reserves the initial allocation and every permissible tranche from one budget.
- **DCA**: optional stop-relative add distance includes the configured cost-added stop geometry. Shared mode makes the initial ticket and all planned additions share one budget; additive mode retains legacy sizing. Quantity-based adds preserve exact first-fill quantity ratios at changed prices and reserve price-rise headroom for short DCA and long Block. A gap beyond the reserved ceiling can skip the add, never overrun it. Exchange minima, tick/lot and actual fill prices still constrain actual execution.
- **Relate level evidence**: only dated results following the identical own Set ladder level; truncated older streaks remain unknown until reset. No ancestor or sibling fallback, even when general Auto inheritance is enabled. The distinct evaluation must pass the configured effective floor, sample minimum and optional confidence threshold.
- Use `cashPfGates:true` in variable-size research comparisons. Gate PF, later return PF, later cash PF and executed PF are independent measurements; never infer future profitability from a passing gate. The dashboard compares current coordination cohorts and displays unknown historical cash coverage as unknown.

`CTS_COORD_DETAIL=1 CTS_PROOF_AUDIT=1 node --import tsx scripts/stage-audit.mjs INPUT PRESET OUTPUT SHARD SHARDS WARMUP DAYS OFFSET` reports per-stage, range, TP and coordination cash/return results, exact modeled fill counts, budget maxima and funded close events. Set `CTS_FULL_FANOUT=1` for full five-coordination parent fan-out verification with explicit selected windows. This replay never submits exchange orders.
