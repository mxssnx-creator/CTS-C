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

**The scope setting does not apply to the default engine.** `stageWindowScope` and `microStageWindowScope` work in the legacy gate modes
(`parent-branches`, `processed-sets`); in `exec-branches`, the mode of every new connection, `core/engine.ts` (`stageScope`) always
judges a lane on its own closes. A walk-forward over 21 days (8 symbols, 6 windows of 72 h prehistory and 72 h trading, 154
configurations per symbol) with `stageWindowScope=config` and with `=both` produced the same tables as the baseline to the last close:
13,747 Real closes at PF 0.688 and 220 Exec closes at PF 0.689 in all three runs. The strategy lab hides the two fields in this mode.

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
