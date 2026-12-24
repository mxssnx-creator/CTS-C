# Trend and break tactics: research, screen and result (24 December 2026)

Asked for: more trend and break indications, web research, tests over longer periods and more symbols, and only working ones switched on.

## Ideas and where they come from

| Family (`flow-…`) | Rule | Source of the idea |
|---|---|---|
| `noise` | close leaves the average move of the same minute of earlier funding sessions | [Intraday momentum with a noise area](https://econpapers.repec.org/RePEc:chf:rpseri:rp2498) |
| `momentum` | three horizons, each scaled by its own volatility, agree | [Trend following in crypto with costs](https://arxiv.org/pdf/2602.11708) |
| `slope`, `firm`, `channel`, `surge`, `dip` | regression trend with a minimum fit; entry with the line, at the far channel side, beyond the near side, or after a pullback | same, plus [intraday walk-forward on BTC](https://arxiv.org/pdf/2602.10785v1) |
| `coil`, `retest`, `accept`, `ignite` | contraction break, break and retest, two closes beyond the channel, wide bar on volume | common breakout practice; [why breaks fail](https://www.fortraders.com/blog/false-breakouts-why-they-happen-how-to-trade) |
| `trap` | failed break against the slower trend | [short-horizon mean reversion and cost benchmarks](https://arxiv.org/pdf/2608.21888) |
| `pair-btc-break`, `pair-btc-slope` | BTC leads; the market is correlated and has not moved yet, or its trend points the same way | [lead-lag in crypto](https://eprints.whiterose.ac.uk/166002/20/1-s2.0-S1057521920302155-main.pdf) |

`-wide` variants trade only markets whose hourly range is at least eight round trips of cost.

The same literature warns about the result: [many momentum profits in crypto become insignificant after costs](https://acfr.aut.ac.nz/__data/assets/pdf_file/0009/918729/Time_Series_and_Cross_Sectional_Momentum_in_the_Cryptocurrency_Market_with_IA.pdf),
and an attempt to [falsify intraday momentum](https://arxiv.org/pdf/2605.04004) succeeded in most cases.

## How it was tested

`scripts/indication-screen.mjs` trades every source on every legal TP and SL step of every range, at 1, 5 and 15 minutes, the way a Base
Set does: one position per symbol, side and pair, entry at the close of the signal minute, fixed exits, the hold time of the engine, 0.11 % cost.
A sample of 120 Sets was compared with the engine itself: identical trades, profit and loss.

| Period | Days | Markets | Use |
|---|---|---|---|
| late (25 October to 24 December) | 60 | 39 | choose |
| early (24 August to 23 October) | 60 | 39 | choose |
| third (23 June to 22 August) | 60 | 38 | confirm |
| fourth (23 April to 22 June) | 60 | 37 | final check, not looked at before |

Each period is split into two halves of markets, so a pair has to be above 1 in eight blocks. 90 sources that need the whole market at once
(`market-…`, `pair-eth…`) cannot be judged one symbol at a time and are listed as untested.

A fifth (21 February to 22 April) and a sixth period (22 December 2025 to 20 February 2026) were added when the fourth looked promising. Older
one-minute candles are not available from the exchange. After the trend and break sources, the complete remaining catalogue went through the same steps.

## Result

**No indication, TP and SL pair of the catalogue keeps its profit.** 4,874 sources, 658 TP and SL pairs, three timeframes and six Relate
start counts were tested.

| Step | Pairs left (start 0) | Pairs left (start after 1 to 5 losses) |
|---|---|---|
| above 1 in all six blocks of late, early and third | 791 | 3,220 |
| also in both halves of the fourth period | 250 | 257 |
| also in both halves of the fifth period | 19 | 85 |
| PF of these 104 over ten blocks | 1.09 to 1.23 | 1.06 to 1.33 |
| **PF of these 104 in the sixth period, first and last 30 days** | **0.78 and 0.87** | **0.89 and 0.79** |

Two of the 104 are above 1 in both windows of the sixth period. That is what chance leaves over.

How close it looked before the last check: 314 trend and break pairs, chosen on three periods, returned

| | late | early | third | fourth (not used to choose) | fifth (not used to choose) |
|---|---|---|---|---|---|
| these 314 pairs | 1.13 | 1.12 | 1.10 | **1.08** | **0.82** |
| the default book of 1,451 pairs (sixth period: 0.84) | 1.08 | 0.92 | 0.85 | 0.94 | 0.89 |

`flow-slope-80`, `flow-dip-80` and `tactic-dca-trend-40-percent-0.5-9-0.5` at 15 minutes with targets of 3 to 4 % carried this. They earned in one long
stretch from April to December 2026 and lost from February to April. They are the most interesting sources to try in a trending market, not a
standing advantage. Therefore all new sources are **selectable and off by default**, as the project rule asks.

Families over all pairs, PF per block (late A, late B, early A, early B): the best new ones are `firm` 0.93 / 0.87 / 0.87 / 0.89, `noise` 0.90 / 0.88 / 0.82 / 0.82 and
`slope` 0.89 / 0.88 / 0.84 / 0.85. The existing families are between 0.79 and 0.88. At 1 and 5 minutes nearly everything returns less than at 15.

### A book with the best pairs of every TP step

For each of the 50 TP steps of Micro to Wide the best pairs over late, early, third and fourth were taken (537 pairs of 32 sources) and compared with the default book
on the two periods that were not used. Base, fixed exits, PF:

| | fifth, first / last 30 days | sixth, first / last 30 days |
|---|---|---|
| best pairs per step | 0.80 / 0.85 | **1.12 / 1.08** |
| default book | **0.85 / 0.93** | 0.85 / 0.83 |

Two windows each, so it is not a default. The gain in the sixth period comes from Wide alone (1.28 and 1.26); the other ranges are at 0.70 to 1.02 in all four windows. It is
included as `research-data/step-book-20261224.json` and can be imported in Strategy Lab.

Best PF that any pair group reached per step over the four periods it was chosen on: TP 1 0.72, TP 2 0.78, TP 3 0.82, TP 4 0.87, TP 5 0.90 to 0.97, TP 6 to 10 0.92 to 1.03, TP 11 to 20 1.01 to 1.08,
TP 21 to 40 1.10 to 1.22. Steps 1 to 4 do not reach 1 even in hindsight: with 0.11 % cost against 0.1 to 0.4 % of target there is no selection that repairs them.

### Relate: start after N losses

After a losing run the next trade is not better on average. The PF by start count rises only for single pairs, and those did not hold either:
start 1 returned 0.87 and 0.76 in the sixth period, start 2 0.94 and 0.87, start 3 0.98 and 0.92, start 4 0.92 and 0.80, start 5 0.88 and 0.82. The setting works and stays
at `[0]`; Relate stays off by default.

## Repeat it

```sh
node --import tsx scripts/fetch-long-universe.mjs 60 <endDaysAgo> <dir>/candles
node --import tsx scripts/indication-screen.mjs out.json 3 a=<dir>/candles --btc a=<dir>/btc/BTC-USDT-86400.json --ids '^flow-'
```
