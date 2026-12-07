# Pattern, shape, forecast and trend replays

Strategy Lab offers twelve new, independent Tactic sources at 1, 5 and 15 minutes. They cover engulfing and inside bars, double turns and contracting channels, two Fibonacci reclaim levels and a midpoint control, regression and drift forecasts, and three trend setups. Recent trend confirmation checks whether at least four of the latest five changes agree with the 9/21/40 EMA stack. The combined trend and engulfing source has its own identity and position history.

Lo, Mamaysky and Wang provide the motivation for mechanically defined patterns. The Fibonacci study found no advantage over arbitrary levels in its equity sample, so the screen includes a non-Fibonacci control. The forecast comparison uses a fixed lookback and keeps the simple drift benchmark beside the log trend fit. Both forecasts read the previous 32 closes and compare a projection with the newly closed candle. A signal never reads a future candle. [Pattern research](https://www.nber.org/papers/w7613) · [Fibonacci study](https://doi.org/10.1016/j.eswa.2021.115893) · [Forecast benchmarks and chronological evaluation](https://otexts.com/fpp3/toolbox.html)

## Settled Exec results

Twelve symbols, 20 days of one-minute warm-up per tape, and two independent price-distance configurations per source and timeframe. The first 11 sources were screened together as 66 independent geometries. Recent trend confirmation was then replayed independently with six geometries. Each position pays a modeled round-trip cost of 0.110%, including fee-relative slippage. [Binance public data](https://github.com/binance/binance-public-data#futures)

| Source or comparison | Oct 21–31 closes / cash PF | Nov 24–30 closes / cash PF |
| --- | ---: | ---: |
| 11-source screen | 56 / 0.718 | 113 / 0.492 |
| Recent trend confirmation | 14 / 3.982 | 16 / 0.916 |
| Double turn | 0 / — | 7 / 1.535 |
| Inside bar breakout | 1 / 0.000 | 6 / 6.365 |
| Log trend forecast | 9 / 0.266 | 32 / 0.749 |
| Drift forecast | 14 / 1.579 | 23 / 0.595 |
| Fibonacci 38.2% | 3 / 3.486 | 3 / 0.036 |
| Fibonacci 61.8% | 3 / 1.434 | 3 / 0.335 |

Recent trend confirmation reached return PF 4.971 in October and 1.389 in late November. Its cash PF fell below 1 in late November. None of the twelve sources established sufficiently consistent positive cash PF to change the live selection. Exact timeframe, geometry, fit, forward, post-stage and tape hash results are in the [replay evidence](../research-data/ctsc-structure-indications-20261207.json).

## Volume ratios

Strategy Lab can apply an exact geometry ID alongside indication type, indication, coordination, range and symbol weights. All new weights default to 1.0×. The exact ID is the original geometry ID, shared by its later Last-N children, and the factor applies once when the entry size is calculated.

The offline count calibrator uses only settled fit positions. In each scope it applies the square root of the median supported count divided by that group's count. It needs at least 20 fit closes, rounds to 0.1×, and bounds the result between 0.5× and 2.0×. Each scope is scored separately on the forward slice using the recorded cash amounts. Sizing does not establish an increase in order count. This comparison excludes live quantity rounding and exchange minimums.

| Ratio scope | Cash PF, 27 forward closes |
| --- | ---: |
| Neutral | 0.658 |
| Indication type | 0.658 |
| Individual indication | 0.624 |
| Exact geometry | 0.666 |
| Range | 0.597 |

The seven-day fit and three-day evaluation used the November tape. The modest geometry result stayed below 1, so the configured defaults remain neutral. Reproduce the comparison with `node --import tsx scripts/calibrate-volume-counts.ts <replay report>` after replaying the recorded settings.
