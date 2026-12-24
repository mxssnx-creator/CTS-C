# Low TP steps, hold times and Long 5 (22 December 2026)

One TP step is 0.1 % of price plus the round-trip cost of 0.11 %. All figures include that cost. "Later PF" counts only closes of
entries whose complete parent chain qualified before they opened; the two numbers are return PF / cash PF.

**Result in one line:** steps from 1 work and are evaluated by default, every range and step can have its own floor, Auto PF and hold
times, but no TP step from 1 to 6 earns its cost on this data.

## TP steps 1 to 6

Screen of 12,826 lanes (source, period, side) and 169 combinations of TP, SL and hold on 16 markets, in three consecutive periods and
on markets that were not used to choose anything.

- The average trade returns about -0.108 %, against a cost of 0.11 %. This holds at every step from 1 to 6: before cost the signals have
  almost no average gain at this distance, so a different TP, SL or hold moves the PF but not the average result.
- TP 1 with the native maximum hold of 15 minutes has a PF of about 0.42-0.54.
- Lanes that were best in the first period fell to a PF of 0.5-0.9 later. 144 of 1.49 million cells stayed above 1 in all four blocks
  (0.01 %), mostly shorts in a falling market. That is what chance leaves over, and no unused data remained to check them.

These figures belong to the six-source selection that was the default on 22 December. Micro TP 1 was added to it, as the owner asked (510
instead of 498 configurations per symbol). On ten
market/period pairs it changed later Base PF 0.650 -> 0.649, closes +1 %, and no result at Real or Exec. Low-Range also accepts TP 1. Settings saved
without a step list keep 2, 3, 4, 6.

## Hold times per range and TP step (`holdByTp`)

`{"Micro":{"max":60,"min":"auto"}}`, `{"Micro:1":{"min":10}}`. A step overrides its range; without an entry the native maximum applies and
there is no minimum, and configuration IDs do not change.

- The minimum delays only the take-profit. Stop loss, trailing stop and maximum hold act from the first bar.
- With `auto`, every Set chooses 0, 5, 10, 20 or 30 minutes (up to half the maximum) from its own closed trades. It decides after each
  16 closes, using what the same trades would have returned with every shorter minimum. Every fourth batch waits for the longest again.
- On an account, the engine closes such a take-profit itself with a market order. Only the stop rests on the exchange. If the
  engine is not running, the take-profit does not act.

On single lanes (166 sources, 8 markets, maximum 60 minutes, four blocks) TP 1 went from PF .499/.547/.501/.535 to .570/.617/.548/.611 with
`auto`. A fixed 30 minutes gave .615/.669/.580/.655. The average return per trade did not improve: trades become fewer and larger.

Through the whole pipeline, 13 market/period pairs (BTC DOGE SOL in A, B, C; LTC UNI in A, B; 4 days warm-up, 3 scored days):

| Later PF (closes) | Base | Main | Real | Exec |
|---|---|---|---|---|
| Native holds (default) | 0.652 / 0.605 (114,287) | 0.600 / 0.581 (65,110) | 0.481 / 0.471 (25,382) | 0.778 / 0.555 (142) |
| Maximum 60 / 120 / 240 for Micro / Minimal / Short | 0.750 / 0.683 (124,811) | 0.668 / 0.625 (85,353) | 0.485 / 0.457 (30,830) | 0.467 / 0.398 (375) |
| The same with `auto` minimum | 0.737 / 0.670 (120,176) | 0.659 / 0.611 (74,765) | 0.438 / 0.407 (22,355) | 0.533 / 0.379 (170) |
| Maximum 120 / 240 / 480 with `auto` | 0.751 / 0.685 (118,234) | 0.624 / 0.583 (71,955) | 0.397 / 0.370 (18,306) | 0.454 / 0.343 (115) |

Longer holds raise Base (11 of 13 pairs for the first variant), but Main rises in 6 and Real in 5 of 13 pairs, and the PF of the last stage
falls. These fixed longer maximums therefore stay opt-in.

### Automatic maximum (24 December, opt-in)

`"max":"auto"` lets every Set choose among one, two and four times its native maximum, from its own closes, with the same batches and retries as the
automatic minimum. Measured for Micro, Minimal, Short and Low-Range; longer ranges kept their native maximum. On eight windows with own
closes only (two groups of six symbols, April to December; tables of the windows in `config-wide-windows.md`):

| Later PF, return / cash (closes) | Base | Main | Real | Exec |
|---|---|---|---|---|
| Native maximum (default) | 0.97 / 0.74 (86,077) | 1.06 / 0.73 (69,323) | 1.03 / 0.72 (42,640) | 1.04 / 0.74 (4,651) |
| Automatic maximum | 1.03 / 0.82 (64,121) | 1.12 / 0.82 (43,296) | 1.11 / 0.81 (22,344) | 1.07 / 0.79 (1,875) |
| Shared stage evidence | 0.99 / 0.74 (90,760) | 1.06 / 0.73 (94,668) | 1.04 / 0.72 (102,539) | 1.05 / 0.73 (29,906) |
| Both (`shared-evidence-preset.json`) | 1.04 / 0.82 (72,738) | 1.11 / 0.81 (78,622) | 1.13 / 0.83 (80,581) | 1.18 / 0.88 (22,601) |

Alone, the longer hold more than halves the Exec closes, because fewer trades fit into the same time, and Exec PF fell in half of the windows. Together with shared evidence PF and count both rise,
but that needs too much memory for 100 markets (`config-wide-windows.md`). Both are therefore opt-in.

## Long 0 and 5 at Main and Real

Both stages accept Long 0 and 5 in exact windows and in the grid. New runtimes have a Long 5 Set (5/0/0) next to 0/0/0, as the owner asked.
The same 13 pairs, without and with it (Micro from TP 1, native holds):

| Later PF (closes) | Main | Real | Exec |
|---|---|---|---|
| Without Long 5 | 0.600 / 0.581 (65,110) | 0.481 / 0.471 (25,382) | 0.778 / 0.555 (142) |
| 5/0/0 (default) | 0.606 / 0.585 (91,307) | 0.426 / 0.414 (40,231) | 0.757 / 0.548 (253) |
| 5/0/-1 | 0.582 / 0.564 (75,805) | 0.457 / 0.446 (28,690) | unchanged |
| 5/12/-1 | 0.594 / 0.573 (72,197) | 0.480 / 0.468 (27,088) | unchanged |

Long 5 brings 40 % more Main closes at an equal PF, 58 % more Real closes at a **lower** PF (better in 4 of 13 pairs), and 78 % more closes at
the last stage at about the same PF. It is a gain in quantity, not in quality, and did not pass the rule for defaults on its own.
It is on because it was requested; remove the Long 5 rows of Main and Real in the Strategy Lab to go back. Computing time
rose 652 -> 824 s and peak heap 533 -> 749 MB. Saved connections keep their windows.

## Direct lanes through to the last stage (`strategyStageFeed`)

The same 13 pairs with the former windows and native holds:

| Later PF (closes) | Main | Real | Exec |
|---|---|---|---|
| `qualified` (default) | 0.600 / 0.581 (65,110) | 0.481 / 0.471 (25,382) | 0.778 / 0.555 (142) |
| `direct` | 0.596 / 0.578 (133,247) | 0.510 / 0.502 (120,732) | 0.370 / 0.354 (18,206) |
| `direct` with maximum 60 / 120 / 240 and `auto` minimum | 0.652 / 0.617 (132,455) | 0.532 / 0.507 (91,981) | 0.461 / 0.416 (8,233) |

`direct` does what it was built for: the 0/0/0 Sets collect enough closes at every stage, and more than a hundred times as many fully qualified
entries reach the end. Main and Real keep or improve their PF. The entries that also pass Exec lose more than those of Real, so a past PF
above the floor does not predict the next trade here. It stays **opt-in** and must not be funded on this evidence. Computing time
646 -> 1,175 s, peak heap 495 -> 616 MB.

## On the screened pair book (default since 23 December)

`main` then replaced the default selection by 1,451 screened source/range/TP/SL pairs, which include TP 1 (4,245 configurations per symbol).
The tables above were measured before that. The same 13 pairs again, each with the shipped defaults of its column:

| Later PF (closes) | Base | Main | Real | Exec |
|---|---|---|---|---|
| `main` of 23 December (former windows and floors) | 0.748 / 0.552 (7,255) | 0.777 / 0.537 (2,982) | 0.776 / 0.527 (865) | 0.562 / 0.297 (12) |
| New windows and floors, without Long 5 | 0.835 / 0.608 (13,640) | 0.929 / 0.628 (6,199) | 0.930 / 0.614 (2,244) | 0.897 / 0.602 (129) |
| New windows and floors with Long 5 (default) | 0.835 / 0.608 (13,640) | 0.898 / 0.608 (9,069) | 0.873 / 0.578 (4,627) | 0.820 / 0.576 (240) |

Against `main`, PF is higher in 11 of 13 pairs at Base, 10 of 13 at Main and 8 of 12 at Real, with more closes at every stage. Long 5
doubles the closes at Real and lowers PF at Main and Real in 10 of 13 pairs; the owner decided on 24 December to keep it on. Computing time 192 -> 206 s,
peak heap 171 -> 191 MB. Every pooled PF is still below 1. The book was chosen on a 60-day tape that may overlap these periods, so its PF
is not an independent test of the book itself; the comparison between the rows uses the same book.

## Checks

- Settings that do not use the new options give an identical engine state before and after these changes (SOL, 3.5 days, the
  348-path windows, all lanes hashed: 21.0 s and 22.9 s in one run each on a busy machine, 56 and 43 MB).
- `tests/min-hold.test.ts`, `tests/zero-range.test.ts`, `tests/step-geometry.test.ts`, `tests/executor.test.ts`.
- `scripts/fast-sim.ts`, BTC, 48 h + 24 h: no invariant failed with either feed; 30 of 31 enabled sources, steps and coordinations were
  processed at Base (`mc-exh-4-5` gave no signal).
