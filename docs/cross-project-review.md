# Cross-project review for the tight ranges (Micro, Minimal, Short, Low-Range)

Sibling projects checked for what they know about short take-profit and stop ranges: **CTS-A-O** (source of the vendored
indication registry in `shared/cts-indications`, 5,041 identities), **CTS-X**, **CTS-H** and **CTS-K-N**. This page lists what each of
them measured, what CTS-C adopted and what it deliberately did not, with the reason. Numbers of the siblings are quoted from their own
`docs/` pages; numbers of CTS-C are its own measurements, with the command that reproduces them.

## What the sibling projects found about the tight ranges

| Project | Finding | Where |
|---|---|---|
| CTS-A-O | Micro replay on 126,342 funded closes: **PF 0.10** (corrected cohort); "research implementation, not accepted as a profitable production release". | `docs/micro-2026-10-20/README.md` |
| CTS-A-O | Ranking by volatility, 12 symbols: all ranges together **PF 1.085** (160,300 closes, 7 positive and 5 negative hours), **Micro ≈ PF 0.680**. 24-symbol control: 373,222 closes, PF 1.573, Micro **0.794**. | `docs/micro-rank-comparison-2026-10-21/README.md` |
| CTS-A-O | Micro hold caps of 15, 20, 30 and 50 minutes: forward PF **0.41 – 0.54** in every arm that traded; the time exits alone scored PF 0.01 – 0.05. | `docs/micro-step-holds-20261028/README.md` |
| CTS-A-O | Minimal-plus (15-minute bars, 16 symbols, 8 days): no cell cleared the 1.35 gate, best full sample about 0.73, the range stays off. | `docs/minimal-plus.md` |
| CTS-X | After Base and after validation every range is above PF 1.38, the **executed book is below 1 in every range but Short** (1.32 on 199 executed closes); best Micro Normal 0.78 pooled over five windows. | `docs/PF-SEARCH.md` section 21 |

The profit of CTS-A-O's ranked book comes from the wider ranges; its Micro slice stays below 1 in both universes.

The reason is arithmetic. With a round-trip cost `c` of 0.11 %, a random walk entered without edge scores
`PF = (SL + o) / (TP + o) x (TP + o - c) / (SL + o + c)`, `o` being the average overshoot of the observed-close exit, and
`expectancy = -c` per trade. Volatility raises `o` and moves the result towards 1, it never takes it above 1. A tight range needs a
genuine gross edge of more than the cost on every trade.

## What CTS-C measured

All runs use recorded BingX mainnet one-minute candles (21 days, `/home/user/sim/mainnet-21d`: 12 symbols; the screens use 4 to 12 of
them), the engine's own exit code on observed closes, and the full modeled cost.

1. **Source screen** (`scripts/source-screen.ts`): every entry onset of a source opens one independent trade per geometry
   (Micro TP 2-6 / SL 2-6, Minimal TP 5-10 / SL 3-10, Short TP 8-14 / SL 4-12, fixed and trailing, stop limit 2.5), so a source is
   judged before any gating. Four symbols, at most 400 evenly sampled entries per source and symbol. 144 CTS-A-O `mc-*` and `inverse-mc-*`
   sources, plus the working set of this project.
2. **Source screen over the working set** (`scripts/geometry-sweep.ts`, 12 symbols): the same, pooled over every geometry of the
   selection with the most robust configuration per source (best worse half PF).
3. **Walk-forward** (`scripts/fast-sim.ts --windows 6 --prehist-hours 72 --sim-hours 72`, 8 symbols): the full engine with every stage,
   coordination and gate, 154 configurations per symbol.

| Finding | Numbers |
|---|---|
| No source reaches PF 1 before gating. | Best pooled per range over the 15-source working set: Micro 0.77, Minimal 0.84 (both the liquidity sweep reclaim), Short 0.76. The `mc-*` screen: Micro 0.60 (`mc-exh-4-5`), Minimal 0.78 (`mc-spike-2.5`), Short **0.96** (`mc-spike-2.5`: 119 entries on 4 symbols in 21 days, a thin sample). |
| The families that fade an exhausted move score best. | Spike, exhaustion, Bollinger-excursion and liquidity-sweep reclaim lead every range; trend and crossover sources (EMA cross, MACD, Donchian, VWAP) score 0.44 - 0.49 at Micro. |
| Micro is the weakest range of every source. | All 15 sources of the working set score lower at Micro than at Minimal; Short is the highest for most (the sweep reclaim peaks at Minimal). |
| Fixed and trailing exits score the same. | Fixed, trailing fixed and trailing dynamic stay within 0.03 PF of each other for every source, without a consistent order (RSI reversal Micro 0.630 / 0.632 / 0.632). Trailing triples the configuration count for no measured gain. |
| DCA is the best coordination, Block the weakest by unit PF. | Walk-forward, Base stage, unit PF (return per position): DCA 0.66 - 0.68, Normal 0.56 - 0.57, Axis 0.555, Block 0.37. In cash PF the spread is small: DCA 0.575, Normal 0.563, Block 0.551. Main and Real agree on the order (DCA 0.68 - 0.80, Block 0.28 - 0.45 unit PF). |
| A negative last close scored best at the Real stage of one walk-forward; Base shows the opposite. | Of the gates compared (both polarities, range floors, last close positive or negative): Real stage PF 0.688 (13,747 closes) after a negative last close against 0.505 (17,480) after a positive one. Exec stage 0.689 against 0.304, but on 220 and 580 closes: too few to count as evidence. On the 224,040 Base closes of a 7.2-day run the lane's own last close negative scored PF 0.572 and a positive one 0.623. Every cell stays below 1 and the average close is still -0.10 % (the cost). The setting is the operator's request and the default of a new connection, not an established edge (`docs/step-geometry.md`, "Measurements"). |
| The 24-hour volatility ranking helps moderately. | Rank correlation between a symbol's average move and its PF is 0.65 – 0.73 over 12 symbols (`docs/volatility-universe.md`). |

## What was adopted

| From | Adopted | Where |
|---|---|---|
| CTS-A-O `volatility1h` / `change1h5m` production selectors | The universe is ranked by 24-hour range before the symbol count is applied, with a traded-value floor (default 1 M USDT) and exclusions for tokenized stocks and squeezes. | `core/universe.ts`, `symbolSelection`, `symbolMinQuoteVolume` |
| CTS-A-O `mc-*` micro-contrarian family (128 vendored identities) | 15 self-contained members (no peer symbol) are exposed as Tactic sources on the 1, 5 and 15 minute lanes: spike 2 / 2.5, exhaustion 4-3 / 4-5 / 12-5, climax 3 / 4, Bollinger turn 2 / 2.5, failed break 48 / 96, RSI 4/7/9 and streak 4. Three of them (`mc-spike-2.5`, `mc-exh-4-5`, `mc-bbx-25`) are in the default selection. | `shared/cts-indications/research-sources.ts`, `core/default-selection.ts` |
| CTS-A-O config-wide last-N windows | Already present as `stageWindowScope` / `microStageWindowScope` (`context`, `config`, `both`); real-money promotion stays per symbol x side lane. The walk-forward measurement is in `docs/config-wide-windows.md`. | `core/engine.ts` |
| CTS-K-N dynamic trailing (ratio of the positive move from the open) | Dynamic trailing with one ratio (0.2 – 0.6, default 0.5) that drives the stop range and the update step. | `core/step-geometry.ts`, `core/exits.ts` |
| CTS-X live lessons ("a guard that saturates selects nothing", clamps that silently override a setting) | Per-range minimum PF is a documented, validated setting (no silent clamp); the Auto PF fallback follows the range floor. | `core/catalog.ts`, `docs/step-geometry.md` |
| Own measurement | A negative last close for every stage of a new connection. | `core/last-n-grid.ts` |

## What was not adopted, and why

- **The other 113 `mc-*` identities and the 704 `low-range` sources.** The screen above ranks them below the fade families; the
  catalog size is the dominant cost of the engine, so only the leaders are exposed. Everything stays reachable in the registry.
- **Low-Range as a default range.** It replays Micro's grid with a 15-minute hold. Its own sources score Micro 0.40 – 0.45,
  Minimal 0.51 – 0.59 and Short 0.58 – 0.67 in the screen, below the default sources. The range stays selectable and tested.
- **CTS-H Axis as sizing** (a qualifying lane adds a share of the entry). CTS-C's Axis gates the entry on the previous and last closes
  of a reference Normal lane; the sizing multiplier `axisVolumeRatio` stays at 1.
- **CTS-X Block "levels"** (recent-success sizing of the same lane). CTS-C's Block is a pyramid on a favourable move; its measured
  Axis and Block behavior is in `docs/step-geometry.md`.
- **Hold caps as an edge.** CTS-A-O measured time exits at PF 0.01 – 0.05. CTS-C inherits per-range maximum holds (Micro 15 minutes,
  Minimal 30, Short 60, times `holdTimeFactor`); their effect is measured in `docs/step-geometry.md`, they are not a source of edge.
- **Minimal-plus.** Off in its own project for the same reason; its targets overlap with the Minimal and Short grids.
- **Wide `allSets` Base evaluation.** CTS-X aborted three times at 7.4 GB on 12 symbols; CTS-C keeps the lean source and geometry
  selection.

## What this means for the operator

The tight ranges cost 0.11 % per trade against distances of 0.3 – 1.4 %, and none of the four projects found a source whose entries
beat that cost before selection. The configuration least likely to lose is therefore not the widest one, it is the one that
(1) trades the most volatile liquid symbols, (2) uses the fade families, (3) keeps TP and SL as wide as the range allows inside the
SL/TP cap, (4) asks for a negative last close (the operator's setting, unproven) and (5) promotes to real money only lanes whose forward PF beats the floor. Micro is the
range where all of that is hardest; it is enabled by request and gated, and it is the first range to switch off if the x02
comparison (`executionComparison`) shows a negative net result.
