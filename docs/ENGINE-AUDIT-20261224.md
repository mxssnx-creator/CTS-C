# Engine audit and speed pass, 24 December 2026

Baseline: main at 7add847. Scope: engine, checkpoints, stage evidence, runtime, executor, auth, settings and the CI checks.

## Defects fixed

| Defect | Effect | Fix |
| --- | --- | --- |
| `strategy-lab.tsx` was committed as a truncated tool printout (2717982, 22 December) | main did not type-check or build, and the 180 lost tokens held the switch and the stop choice for price distances | The lost lines are restored from the parent commit |
| The settings schema imported the catalog, which needs `node:crypto` | The browser build failed even with the page repaired | The schema counts exact pairs itself; a test compares the count with the catalog |
| A close that the exchange definitively refused (rate limit, cooldown, clock sync) was final | The model position was closed, the owned lot stayed open and nothing closed it again | The intent stays open until its own lot is flat. Every new attempt has its own journaled client ID, waits 1 s, 2 s, 4 s ... up to five minutes, and is never sent while an earlier outcome is unknown |
| A refused stop-loss was never placed again | The lot stayed unprotected until the engine closed it | Same pause, under a new protection generation |
| A saved `stageMinPfGrowthPct` outside 10-100 or off a 0.5 step stopped the engine from loading | A saved connection could not start | One shared conversion, held to the slider's range and steps |

The two build repairs match the ones in the open pull request 116. Main had already fixed two further findings of this audit (lost Base Sets
after a restart, unfunded Live positions left in the active index); `tests/engine-audit.test.ts` keeps them covered.

## Speed, with identical results

`scripts/engine-equality.ts` replays recorded mainnet candles in time order and hashes every event, every lane and all stage totals.
Main and this change give the same hash on every row.

| Workload (one after the other) | Time before | Time after | Retained heap | Peak memory |
| --- | ---: | ---: | ---: | ---: |
| 4 symbols, 12 h, defaults (two runs) | 3.8-4.6 s | 3.3-3.6 s | 53 -> 52 MiB | 265-269 -> 259-264 MiB |
| 2 symbols, 24 h, `--deep --offset 48` (Exec and Live) | 12.1 s | 9.3 s | 101 -> 98 MiB | 386 -> 374 MiB |
| `test:exec-performance` profile | 5.0 s | 4.8 s | 17.9 -> 17.8 MiB | not measured |
| History warm-up with the live settings, 1 symbol, 2,400 candles | 18.1 s | 1.6 s | | 230 -> 198 MiB |
| Wallet-balance update, 8,996 lanes | 63 ms | 3 ms | | |

| Equality run | Closes Base / Main / Real / Exec / Live | Hash, both versions |
| --- | --- | --- |
| deep, scope config | 38,641 / 20,636 / 13,578 / 7,194 / 72 | a244a7e3285420db14b9368d |
| deep, scope both | 38,641 / 20,636 / 13,578 / 7,194 / 72 | 639956dd295900cbb76359e7 |
| deep, scope context | 38,641 / 31,410 / 34,318 / 31,200 / 534 | a990dec3401187594d644e15 |
| deep, 3 symbols, 16 h, Auto PF and Trend DCA on | 48,761 / 13,812 / 7,772 / 5,956 / 76 | 32df69a3500d18f97fd500a2 |
| defaults, 4 symbols, 12 h | 47,706 / 828 / 0 / 0 / 0 | 16d5ac247fc2c467df0b102c |

What changed: stage policies kept per configuration; pooled closes merged without an object per close; prefix buffers reused; histories
copied with a plain loop; open positions iterated directly; a balance change no longer rebuilds the catalog and every lane context.
No window, lane or close is skipped. `--deep` lowers the sample minimum so that a day of candles reaches Live; it is not a trading preset.

The warm-up row is the live runtime's own batching rule. Every batch recomputes the indicator history once, about 25 ms whatever its
size, but the rule aimed at 10 ms per batch and therefore shrank to one or two candles. `--warm-fast` aimed at 40 ms and fell into the
same trap (7,200 candles: 80.6 s, now 5.9 s). Batches now double up to 64 candles as long as they stay within the 100 ms slice. Engine
state and lanes are identical for every batch size tried (hashes 07cb69463cb55cbd and cf4c8bbc847ca72c for 2,400 and 7,200 candles).

Status queries: on the x02 demo with about 420,000 Sets the launcher's query every five seconds took 32% of the server's time and blocked
trading for over a second each time (an open dashboard adds the same again). Both now wait ten times as long as the last answer took,
five seconds at least and one minute at most. The content of the answer is unchanged.

Orders on the x02 demo, 24 Dec 2026 (50 symbols, two closed trades, both ZIL):

- **Every scaled addition of an owned lot was refused** (three of three; a fourth, on PUMP, had no filled entry). An addition is sized by
  value, so its quantity follows the price and rarely falls on a lot step, while the check allowed one part in a billion. The exchange
  held 58% of the simulated quantity and missed the averaged entry price. Additions now go to the nearest lot step, at most 2.5% off.
- **Entries came too late.** Candles were read once per second, so 50 symbols took 52 s, while an entry signal expires after 30 s: only 5
  to 26 of 50 symbols were current at a time, one of three entries expired, and the other two were sent 18 and 26 s after the candle
  closed. BingX reports a limit of 500 reads in ten seconds on both servers (`x-ratelimit-requests-remain`). A pass over all symbols now
  takes 15 s, with 100 ms between reads at the fastest.
- **Checkpoints took 25% of the server's time** once warm, more than a second every five seconds. They are now spaced by ten times their
  own duration, 15 s at most. A checkpoint is still written at once when an order intent changes.

The run then lost its execution ownership at 17:07 UTC: the server had not come back to its 30 s lease in time, and trading stopped until
a restart. The lease rule stays as it is; the long blocks around it are removed:

- **The status report blocked for 8.6 s** on the saved x02 state (1.2 million Sets, 0.95 GB). It is now built in 20 ms slices, with the
  same content (`7a5173e97ded56f5193b8aba` both ways) and a longest block of 0.4 s. It takes 11.0 s instead of 8.6 s to finish.
  Peak memory was not compared separately.
- **Every start rebuilt all Sets twice**, 9 s and 12 s, once for the symbols and once for their fees. Both now change in one step.
- A recording of ten minutes with the old build showed no block above 25 s, so the one that cost the lease was not caught in the act.

- **Faster candle reads alone would have blocked entries.** An entry needs a price from after the candle's close, and the ticker's prices
  are up to 11 s old (24 Dec 2026, VST). With 15 s instead of 52 s per pass, many symbols were read before that price existed. A symbol is
  now read when its price has arrived, or after 20 s without one.

- **Checkpoints compressed every Set on its own**, although half of the rows are shorter than 400 characters. Rows up to 512 characters are
  now stored plain; the loader already read plain rows. On the saved x02 state (1,205,759 Sets, state `56177c414acbc07aa55ee14f` both
  ways): 20,000 changed Sets 4.9 -> 3.1 s, all Sets 79.7 -> 42.3 s, reading them back 45.3 -> 25.5 s, peak memory 4.6 GB both ways,
  file 945 -> 1,062 MB.

```sh
node --expose-gc --import tsx scripts/engine-equality.ts --source <checkout> --data <candles> --symbols 2 --hours 24 --offset 48 --deep
```

## Limits

- The retry of refused closes and stops is tested against a simulated exchange, not against BingX.
- This change does not alter what is traded and says nothing about profitability.
