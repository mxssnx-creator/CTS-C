# Volatility-ranked symbol universe

`symbolSelection` (default `volatility`, alternative `exchange`) decides which contracts the runtime trades when the symbol
list is not given explicitly. With `volatility` the runtime reads one 24-hour ticker snapshot (`/openApi/swap/v2/quote/ticker`),
ranks the tradable contracts by their 24-hour range `(high - low) / last price` and keeps the first `symbolCount` of them.
`exchange` keeps the exchange's contract order (the earlier behavior).

| Rule | Value | Why |
|---|---|---|
| Liquidity floor `symbolMinQuoteVolume` | 1,000,000 USDT per 24 h | A contract must trade enough to be entered and left at the modeled cost. Illiquid contracts only fill a shortfall, ordered by traded value, never ahead of a liquid one. |
| Squeeze limit | range above 60 % is never ranked | A 500 % day is a squeeze or a broken market, not volatility. |
| Tokenized stocks and commodities (`NCSK...2USD-USDT`) | never traded | Oracle-priced, thin outside their home market hours. |
| Flat markets (range 0) | never ranked | No move to trade. |
| Contracts without a ticker | follow the ranked ones in exchange order | The ranking must never shrink the universe. |

The ranking is evaluated once, in `start()`. It is a pure function of the snapshot (`core/universe.ts`, `tests/universe.test.ts`).
The launchers take `--symbol-selection volatility|exchange` and `--min-quote-volume N`.

## Why volatility

Every entry pays the same round-trip cost (0.11 % modeled: two taker fees plus slippage), but the exit is observed on a one-minute
candle close, and on a volatile symbol that close lands further beyond the barrier. For a symbol without any predictive edge the
profit factor of a bracket is `PF = (SL + o) / (TP + o) x (TP + o - c) / (SL + o + c)` with `o` the average overshoot and `c` the cost;
it rises towards 1 as `o` grows and never exceeds 1 without an edge. So the ranking cannot create a profit, but it
moves every tight configuration closer to break-even, which is what the measurement below shows.

## Measurement (21 days of mainnet one-minute candles, 12 symbols)

Pooled over every working-set source, six fixed pairs (Micro TP 3 / SL 5 and TP 4 / SL 8, Minimal TP 7 / SL 7 and TP 5 / SL 12, Short
TP 11 / SL 9 and TP 8 / SL 12), one independent trade per entry onset, exits on observed closes, cost 0.11 % included. Profit factor
and trade count in thousands.

| Symbol | Average abs. 1-minute move | Micro | Minimal | Short |
|---|---:|---:|---:|---:|
| NEAR | 0.120 % | 0.646 / 14.1 | 0.716 / 14.1 | 0.756 / 14.1 |
| UNI | 0.102 % | 0.614 / 14.1 | 0.680 / 14.1 | 0.733 / 14.1 |
| ADA | 0.087 % | 0.466 / 13.9 | 0.570 / 13.9 | 0.679 / 13.9 |
| DOT | 0.083 % | 0.519 / 14.0 | 0.622 / 14.0 | 0.713 / 14.0 |
| AVAX | 0.081 % | 0.509 / 14.0 | 0.592 / 14.0 | 0.689 / 14.0 |
| SOL | 0.077 % | 0.493 / 14.1 | 0.586 / 14.1 | 0.680 / 14.0 |
| LINK | 0.076 % | 0.504 / 14.1 | 0.575 / 14.1 | 0.665 / 14.1 |
| DOGE | 0.074 % | 0.512 / 14.1 | 0.585 / 14.1 | 0.669 / 14.1 |
| LTC | 0.073 % | 0.495 / 14.1 | 0.600 / 14.1 | 0.718 / 14.1 |
| XRP | 0.072 % | 0.477 / 14.1 | 0.579 / 14.1 | 0.668 / 14.1 |
| ETH | 0.070 % | 0.491 / 14.0 | 0.570 / 14.0 | 0.677 / 14.0 |
| BTC | 0.062 % | 0.427 / 14.0 | 0.528 / 14.0 | 0.656 / 14.0 |

The rank correlation between a symbol's average move and its profit factor is 0.67 for Micro, 0.65 for Minimal and 0.73 for Short
(12 symbols, so a clear tendency, not an exact order: ADA moves a lot and still scores low). The best symbol is 0.22 (Micro),
0.19 (Minimal) and 0.10 (Short) profit factor above the worst, and every cell is still below 1: the universe is a multiplier, not a
source of edge. See `docs/cross-project-review.md` for the same finding in the sibling projects.

Reproduce: `scripts/geometry-sweep.ts --data <dir> --symbols ... --range-tp "Micro:3,4;Minimal:5,7;Short:8,11" --range-sl "Micro:5,8;Minimal:7,12;Short:9,12" --modes fixed`
and aggregate the shards per symbol.
