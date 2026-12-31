# Config-wide last-N windows — finding from CTS-A-O (17 November 2026)

## In one sentence

Judge every configuration on **its own last N closes across all symbols and sides**, not on each symbol × side
separately. In CTS-A-O this lifted the executed PF from **0.56 to 1.33** on the same market window.

## What CTS-A-O measured

Recorded BingX feed, 6 symbols, 12 h pre-history, 12 h run, every other setting equal (a causal comparison):

| | per symbol × side | config-wide |
|---|---:|---:|
| funded orders | 322 | 466 |
| executed PF | 0.56 | **1.33** |
| balance ($10 start) | $7.95 | **$13.40** |
| General | 1 order | 40 @ PF 2.79 |
| Long | 6 @ 0.50 | 96 @ PF 1.82 |
| Minimal | 287 @ 0.60 | 292 @ PF 1.10 |
| Micro | 13 @ **1.43** | 14 @ 0.21 |

Why: long-hold configurations rarely collect closes on one symbol and side, so a per-context window stopped them
executing while the busiest (weaker) configurations filled their windows and took the book. Micro was the only range
better per symbol, so CTS-A-O judges Micro on both views. Real-money promotion stays per symbol × side.
Full record: CTS-A-O `docs/config-wide-windows.md`.

## CTS-C Settings and evidence

- **Exact symbol and side** is the default. **Same configuration across symbols and sides** pools only settled returns of the same config, strategy coordination, stage, fee and sizing policy. **Require both windows** applies the complete own test and the complete pooled test. Micro and Low-Range can inherit or set their own preference.
- Exact, pooled and combined admission all use closes strictly before the decision clock. The Normal reference used by Axis follows the same cutoff. Each Main, Real and Live Set keeps its own parent on the same symbol, side and coordination. Every new exchange entry still requires the local Real window and, in mirror mode, the corresponding fresh Real position. Block and DCA add events mirror only that position's observed fills.
- Existing checkpoints retain their untimed exact-lane samples for later decisions. Config-wide windows use timestamped observations from each current member. Enabling another scope starts a separate derived cohort. Current qualifying lane counts track instantiated symbol-side Sets. Validated PF aggregates each pooled window once, even when it supports several Sets.

## Recorded market replay before the uniform cutoff

Eight BingX symbols, 12 hours of prehistory and 12 hours of measured minute candles per decision. The same 200 configurations, Auto PF, 20/8/8 stage windows, independent processed Sets, four coordinations and 0.11% modeled round-trip cost were used in every arm. Mixed applies both windows to Micro and Low-Range and config-wide windows elsewhere. Forward settles count only positions opened in the measured window, with all gains and losses retained. Recorded `feed.json` SHA-256 `02ad14fd7d7ba3e89dee99026962a2ec66d8145d6beb36b17ab42a89a7d2004e`.

| Decision (UTC) | Scope | Base passing / instantiated | Passing Base PF | Modeled settles | Settled return PF | Settled cash PF | Realized drawdown (units) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2026-10-09 00:00 | Exact | 285 / 10,398 | 1.467 | 218 | 0.043 | 0.047 | 0.604 |
| 2026-10-09 00:00 | Config | 3,305 / 10,398 | 1.969 | 9,802 | 0.267 | 0.284 | 15.340 |
| 2026-10-09 00:00 | Mixed | 863 / 10,398 | 1.568 | 2,326 | 0.491 | 0.504 | 3.570 |
| 2026-10-13 00:00 | Exact | 234 / 9,864 | 1.387 | 2,543 | 0.579 | 0.594 | 2.849 |
| 2026-10-13 00:00 | Config | 3,380 / 9,864 | 2.907 | 27,144 | 0.695 | 0.722 | 16.035 |
| 2026-10-13 00:00 | Mixed | 1,191 / 9,864 | 2.005 | 5,789 | 1.030 | 1.001 | 4.394 |
| 2026-10-17 09:00 | Exact | 0 / 8,432 | — | 0 | — | — | — |
| 2026-10-17 09:00 | Config | 0 / 8,432 | — | 2,844 | 0.392 | 0.422 | 2.563 |
| 2026-10-17 09:00 | Mixed | 0 / 8,432 | — | 856 | 0.772 | 0.814 | 0.372 |

All nine comparisons emitted zero order intents. Mixed produced one positive realized window under those clocks. Axis and Block had no profitable measured window under this mixed profile. DCA had return PF 1.280 and cash PF 1.022 on the October 13 window and lost in the other two. Exact symbol-and-side scope remains the default. These repeated historical windows and closed-bar fills provide model comparisons. Cash drawdown is the peak-to-trough sum of settled modeled P&L, without open exposure or exchange margin.

The same nine arms were replayed with the uniform cutoff. The strongest mixed window (October 13) settled 5,776 positions at return PF 1.016 and cash PF 0.987. It was the only corrected arm with return PF above 1. Each corrected arm emitted zero order intents.

```sh
node --import tsx scripts/replay-config-stage-windows.ts /path/to/feed.json /path/to/results.json
```

The replay follows a rolling decision clock and only uses completed evidence. Parameter selection over previously examined history can overstate future performance. [Probability of Backtest Overfitting](https://escholarship.org/uc/item/4w1110bb) · [Time-series cross-validation](https://otext.robjhyndman.com/hyndsight/tscvexample/)

## Measurement in the step-geometry engine (December 2026)

**The scope setting applies in every gate mode**, `exec-branches` included. It changed nothing in the first measurement of that mode,
because `config` and `both` always need the exact market lane to pass as well, and a lane was not evaluated at all before twelve closes of
its own. The fourth scope, `shared`, removes that wait for the simulated stages; see the section at the end of this page.
A walk-forward over 21 days (8 symbols, 6 windows of 72 h prehistory and 72 h trading, 154
configurations per symbol) with `stageWindowScope=config` and with `=both` produced the same tables as the baseline to the last close:
13,747 Real closes at PF 0.688 and 220 Exec closes at PF 0.689 in all three runs.

**Offline causal check.** The question the sibling project raised is whether a pooled window is the better judge, so it was answered
without the engine: `scripts/fast-sim.ts --dump-ndjson` wrote the 224,040 closes of the Base stage (Normal coordination, 154 geometries,
8 symbols, 7.2 days of recorded mainnet candles after 72 hours of prehistory), and every trade was judged only with closes that settled
strictly before it opened. Three views of the same last-N closes: the **lane** (symbol, geometry, side: what the engine does), the
**side** (geometry and side, all symbols) and the **config** (geometry, all symbols and both sides: the CTS-A-O idea).

| Judged by | Admitted trades | PF | Mean return per trade |
|---|---:|---:|---:|
| all trades (no gate) | 224,040 | 0.587 | -0.114 % |
| lane PF(last 4) at or above 1.0 | 64,308 (29 %) | 0.624 | -0.114 % |
| side PF(last 20) at or above 1.0 | 53,776 (24 %) | 0.647 | -0.112 % |
| config PF(last 20) at or above 1.0 | 35,132 (16 %) | 0.617 | -0.132 % |
| config PF(last 40) at or above 1.0 | 23,191 (10 %) | 0.643 | -0.126 % |
| config PF(last 20) at or above 1.5 | 15,658 (7 %) | 0.607 | -0.135 % |

By range, the pooled gate (config PF of the last 20 at or above 1.0) left Micro at PF 0.550 (-0.120 %) against 0.487 (-0.103 %) ungated, Minimal at 0.605
(-0.128 %) against 0.573 (-0.116 %), Short at 0.651 (-0.140 %) against 0.662 (-0.122 %). Sorted into deciles by the pooled mean of the
last 20 closes, the next trade scores PF 0.714 after the worst decile and 0.627 after the best, 0.515 to 0.535 in the middle: a shallow
U, not a ranking, and the mean return stays between -0.096 % and -0.137 % in every decile. The pooled windows lift the PF by at most
0.06 and never the mean return: they pick the trades that lose slightly less often, not trades that earn.

Result: no gate of this kind produces an edge on the tight ranges; the exact lane stays the only judge, and a pooled window would be
one more parameter to over-fit. The earlier replay of this page (legacy mode, uniform cutoff, only one corrected arm above 1, at PF 1.016) points the same way.
Real-money promotion stays per symbol and side. Reproduce:

```sh
node --import tsx scripts/fast-sim.ts --data <candles> --symbols 8 --windows 1 --prehist-hours 72 --sim-hours 168 \
  --preset <lean preset> --dump-ndjson base.tsv --dump-stage base --dump-coord normal
node --import tsx scripts/pooled-window-check.ts base.tsv
```

## `shared`: closes of all symbols until the Set has its own (24 December 2026)

The fourth value of both scope settings. It answers one problem of `exec-branches`: a Set needs twelve closes on its own symbol and side,
and a pair book with hundreds of narrow Sets almost never gets there. On 28 markets and 60 days only 4 to 9 % of the entries of the default
book had such a history, so nearly the whole book stopped at Base.

How it works:

- While a Set has fewer than twelve closes of its own, its stage window reads the newest closes of the **same configuration, stage,
  coordination and direction on all symbols**, and only closes that settled before the entry. The window pattern, PF floor, Auto PF and drawdown limit
  are the same as for own closes.
- From the twelfth own close on, only its own closes count. A losing Set can therefore not hide behind the others.
- Every Set keeps its own trades, windows, exits and children. The pool answers only "may this entry move up".
- Base windows read the observation stream of the geometry, so window variants of one trade never count twice.
- A proof passed this way carries `shared: true`. **Such an entry is simulated only.** The Live continuation reads its own closes, a funded entry
  needs own closes at every stage, and the check before an exchange order repeats that. The stage decision counter reports it as `own-evidence`.

**Opt-in, for up to about 12 markets.** `research-data/shared-evidence-preset.json` switches it on together with the automatic maximum hold and leaves everything
else as it is. It was the default for some hours and was taken back, because it does not fit the shipped 100 markets (see "Memory" below).

Later PF, return / cash (closes). Groups A and B are six symbols each (A: NEAR ENA JUP WLD ZEC TAO; B: OP RENDER ONDO HYPE INJ UNI), 4 days of warm-up and
4 scored days per row. "Before" is the default (own closes, native holds), "now" the preset; everything else is equal.

| Period | Real before | Exec before | Real now | Exec now |
|---|---|---|---|---|
| Oct–Dec A | 1.03 / 0.70 (5,808) | 0.90 / 0.64 (573) | 1.46 / 1.03 (9,807) | **1.54** / 1.08 (2,615) |
| Oct–Dec B | 0.75 / 0.52 (2,699) | 0.51 / 0.32 (74) | 0.84 / 0.63 (4,612) | **0.86** / 0.65 (937) |
| Aug–Oct A | 1.18 / 0.82 (9,087) | 1.00 / 0.69 (1,202) | 1.33 / 0.97 (15,275) | **1.31** / 0.97 (4,751) |
| Aug–Oct B | 0.79 / 0.56 (3,503) | **0.86** / 0.61 (183) | 0.75 / 0.56 (6,992) | 0.68 / 0.50 (823) |
| Jun–Aug A | 0.84 / 0.54 (3,397) | 0.80 / 0.48 (209) | 0.88 / 0.63 (8,095) | **0.88** / 0.65 (2,157) |
| Jun–Aug B | 0.71 / 0.48 (2,385) | 0.53 / 0.42 (78) | 0.95 / 0.67 (6,199) | **0.95** / 0.68 (1,138) |
| Apr–Jun A | 1.24 / 0.89 (7,417) | **1.39** / 1.05 (1,367) | 1.33 / 1.01 (15,477) | 1.36 / 1.04 (6,750) |
| Apr–Jun B | 0.99 / 0.69 (8,344) | 0.78 / 0.53 (965) | 1.06 / 0.80 (14,124) | **0.95** / 0.70 (3,430) |
| Feb–Apr A | 0.96 / 0.65 (6,550) | 0.93 / 0.61 (721) | 1.07 / 0.78 (9,003) | **0.98** / 0.70 (2,705) |
| Feb–Apr B | 0.89 / 0.59 (2,505) | **0.78** / 0.50 (163) | 0.70 / 0.52 (2,713) | 0.46 / 0.35 (249) |
| Dec–Feb A | 1.16 / 0.78 (8,314) | 1.02 / 0.69 (1,228) | 1.85 / 1.35 (17,344) | **1.34** / 0.97 (8,740) |
| Dec–Feb B | 1.83 / 1.33 (5,620) | **2.47** / 1.83 (1,776) | 1.30 / 0.98 (7,806) | 1.53 / 1.14 (2,242) |

| All twelve | Base | Main | Real | Exec | funded |
|---|---|---|---|---|---|
| Before | 0.99 / 0.75 (127,338) | 1.10 / 0.76 (103,789) | 1.10 / 0.77 (65,629) | 1.26 / 0.90 (8,539) | 1.18 / 0.92 (458) |
| Now | 1.10 / 0.86 (106,090) | 1.15 / 0.85 (113,651) | 1.20 / 0.88 (117,447) | 1.21 / 0.89 (36,537) | 1.06 / 0.80 (609) |

- What it brings: 4.3 times as many Exec closes at about the same PF, and a PF that rises from stage to stage. Exec is better in 8 of 12 rows.
- What it does not bring: a higher PF at Exec over all rows, or profit in cash. The two rows of the last two periods were run after the choice; A improved
  in both, B fell in both. Funded positions, which still need own closes, returned less.

**Memory.** Every Set that passes opens Sets of its own on the next stage, on every market, so their number multiplies:

| 24 markets, 10 days of warm-up, 4 days scored | default | preset |
|---|---|---|
| Sets at Main / Real / Exec | 35,283 / 18,837 / 14,356 | 591,111 / 663,687 / 289,967 |
| Later PF at Base, Main, Real, Exec | 1.07, 0.95, 0.95, 0.88 | 1.35, 1.23, 0.96, 0.85 |
| Exec closes, return / cash | 4,477 at 0.88 / 0.68 | 15,667 at 0.85 / 0.67 |
| Time and peak heap | 1,908 s, 1.4 GB | 4,729 s, 4.5 GB |
| The same with a heap of 1.1 GB and the memory guard (Dec–Feb and Apr–Jun) | finishes in both | **out of memory in both** |

1.1 GB for 24 markets is what a 4.5 GB heap gives per market at 100 markets. The guard stops new Sets, but the open ones keep growing. A profile shows no slow spot: reading the shared
closes is 1 to 3 % of the time, the rest is the work of the additional Sets, at about 1.7 KB each. With 12 markets and 6 days the preset needs 326 s and 0.9 GB against 241 s and 0.7 GB.

**What it shows about the TP steps.** With 24 markets and the preset, all steps of the default book that traded (Micro and Low-Range 1, 2 and 3; Minimal 5 to 8; Short 8, 9, 12; Normal 12, 18;
Long 20 to 30; Wide 30, 32) had Sets that passed Base. Micro 1, Minimal 5 to 7 and Short 8 also reached Main, Normal 12 and Wide 30 reached Real, Long 20 reached Exec. With own closes only, Micro and
Minimal 5 to 7 rarely collect twelve closes. The low steps are therefore not blocked by an error; after passing they returned 0.14 to 1.17 at Base and 0.33 to 1.00 at Main.

`tests/shared-evidence.test.ts` recomputes every shared proof from the recorded closes, and checks the funding rule and a restart.
