# Stage feed, PF floors and Last-N windows (22 December 2026)

Data: BingX one-minute candles. Markets BTC SOL ETH XRP DOGE ("five") and LTC DOT UNI NEAR BCH ("new"). Each run has 4 days of
warm-up and 3 scored days. A and C are in November and were not used to choose anything. B is in December and overlaps the tape on which
the windows were chosen. "Later PF" counts only closes of entries whose complete parent chain qualified before they opened.
All figures include the modeled round-trip cost.

## New defaults: windows, floors, Auto PF

Slope 2 -> 0.5 per TP step, Auto PF adjustment 0.75 -> 0.5, and a new window shortlist (348 paths, formerly 232; the old one stays
available as "Former default windows"). 23 market/period pairs, old -> new, return PF / cash PF (closes):

| Stage | Old | New | Pairs with higher PF |
|---|---|---|---|
| Base | 0.633 / 0.592 (128,576) | 0.647 / 0.592 (180,193) | 16 of 23 |
| Main | 0.601 / 0.575 (53,347) | 0.592 / 0.558 (87,866) | 17 of 23 |
| Real | 0.463 / 0.441 (13,535) | 0.516 / 0.482 (29,011) | 18 of 23 |
| Exec | 0.366 / 0.261 (49) | 0.768 / 0.642 (438) | few closes |

Not uniform: on the new markets in B, Main fell 0.872 -> 0.640 and Real 0.809 -> 0.599. **Every stage stays below PF 1**, and neither setting
executed an order in these runs. The change gives more evaluations at an equal or slightly better PF; it is not a profitable setting.
Total computing time rose 12 % (800 -> 894 s), peak heap 426 -> 475 MB. A further shared window (0/8/-1) gave the same PF at twice the
memory and is not a default.

Settings saved without a slope or adjustment keep 2 and 0.75.

The table above was measured with 348 paths. Main and Real then received a Long 5 Set (594 paths), see `LOW-TP-MIN-HOLD-20261222.md`.

## Stage feed

`strategyStageFeed` is described in `stage-pf-and-exec-end.md`. With `qualified`, few Sets collect the 12 closes that a gate needs.
`direct` and `continuous` fill Sets through to Live. Executed PF (BTC, return PF): direct 34 orders at 0.545 (A), 103 at 0.964 (B); with the
new windows 71 at 0.533 (A), 49 at 1.030 / cash 0.726 (C). This does not pass on two windows, so both stay **opt-in**. BTC, 2.5 days: qualified
14.4 s, direct 18.9 s, continuous 31.8 s.

## Auto PF per range and TP step

`autoPfByTp` accepts own values for a range (`Short`) or a step (`Short:8`). Values chosen per step on A scored 0.462 on B against 0.483 for the
global values, so the option ships empty.

## Speed

Open Sets are iterated directly rather than looked up by ID. Old and new engine give identical state hashes on real candles
(BTC `d2cd0734f9`: 14.7 -> 13.3 s, 51 -> 47 MB; ETH with continuous Sets `166132eb36`: 37.3 -> 33.0 s, 55 -> 56 MB).
