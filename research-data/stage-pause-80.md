# CTS-C stage and Pause replay

These two offline profiles cover six Signals sources, Minimal TP 6, 8 and 10, fixed SL 6, and the Normal coordination. Both use a direct receiver at every stage, 12 own closes for PF, Auto PF, and a single End Long 5 with no Short. The `execEndWindow` field enables the check. The actual list comes from `execEndCounts`. The cost model uses the configured round trip once per filled notional. Nothing in these profiles changes a connection automatically.

## Reproduce

Use Node 24, Python 3 and a C++17 compiler. Give the script one JSON array per market named SYMBOL-USDT.json, with consecutive one-minute OHLCV bars and UTC millisecond close timestamps. Use an empty output directory per run. The two shard arguments are zero-based worker index and worker count. Run all indices when sharding. Peer-dependent sources require a synchronized replay and are rejected.

```sh
node --import tsx scripts/stage-audit.mjs "$INPUT" research-data/stage-pause-80.json /tmp/cts-pause 0 1 8 3
python3 scripts/tp-defaults.py /tmp/cts-pause/*.json > /tmp/cts-pause-base.csv
CTS_STAGE_TAPES=1 node --import tsx scripts/stage-audit.mjs "$INPUT" research-data/stage-direct-80.json /tmp/cts-direct 0 1 8 3
g++ -O3 -std=c++17 scripts/window-screen.cpp -o /tmp/cts-screen
python3 scripts/stage-tape-screen.py /tmp/cts-screen /tmp/cts-direct 20160 --by-step > /tmp/cts-windows.csv
python3 scripts/pause-candidates.py /tmp/cts-windows.csv research-data/stage-direct-80.json > /tmp/cts-candidates.json
node --import tsx scripts/stage-audit.mjs "$INPUT" /tmp/cts-candidates.json /tmp/cts-confirm 0 1 8 3
```

Append `--extended` to the projection to include Long 60 on Base, 30 and 40 on children, Short −12 and Last −4 and −5. The projection preserves observed fills and sizes, uses the static distance threshold, and cannot reproduce changing entries or recalibrated Auto PF. The candidate builder ranks the first fold separately for every stage and TP with at least 30 later closes and measurable losses. It does not qualify a Set. Inspect the actual engine replay and the exact Base review before enabling any combination. To repeat the fixed control set `CTS_STAGE_CONTROL=fixed-1.10` on stage-audit only. The control retains Auto PF and the minimum sample count.

## Interpretation

The study used 80 aligned symbols ending 2026-12-20 00:00 UTC, eight days of history, then December 14–16 and December 17–19. Entries crossing the split are excluded from both outcome tables. Each funded Exec trade is mirrored in Live and counted once. Metrics from different variants overlap. A capital allocation across markets is not simulated.

The final research profile keeps selected signed and paused windows from comparison with an otherwise identical run with Pause disabled. It uses both periods to refine the shortlist. The second period is therefore exploratory. On that period the direct profile produced 132 Exec continuations at PF 1.466 and 43 funded paper closes at cash PF 1.111. The shortlist produced 189 at 1.524 and 56 at 1.217. All 56 were on MMT with 36 distinct direction and entry/exit time combinations. An earlier two-period check on December 6–11 with five days of history produced zero funded closes. These results do not support enabling this shortlist globally.

## Signed Last with Next

Choose an exact window in the strategy lab for Base, Main, Real or Exec. Add a Next sibling with its own Long, signed Short, signed Last (1 to 5 in either direction), count (1 to 5) and optional TP step. A positive Last block must meet its effective PF floor. A negative Last requires a negative net result. The first qualifying entry uses slot one. Only the Last trigger carries over for the remaining slots. Long and Short retain their offsets, and the current overall PF, minimum sample count, Auto PF, risk, parent and Exec End gates continue to apply. A blocked opportunity consumes no slot. Each eligible stage entry spends one slot regardless of the number of child lanes. The Live mirror retains its own funding test.

After the final slot, a still-matching Last signal cannot start another run until it clears. A lane keeps collecting its own closed results during the wait. Reading statistics cannot advance a run. Pause and Next are separate sibling policies. Existing presets and connections stay unchanged.

For the longer screen, use 19 days of aligned one-minute data per market. Five days warm the engine. The first seven-day interval selects candidates, the second checks them. The projection uses frozen fills and static floors. Verify candidates against a fresh replay with Auto PF and compare the same source, stage and TP against the direct profile and an otherwise identical window without Next.

```sh
CTS_STAGE_TAPES=1 node --import tsx scripts/stage-audit.mjs "$INPUT" research-data/stage-direct-80.json /tmp/next-direct 0 1 5 7
g++ -O3 -std=c++17 scripts/window-screen.cpp -o /tmp/cts-screen
python3 scripts/stage-tape-screen.py /tmp/cts-screen /tmp/next-direct 27360 --by-step --next > /tmp/next-windows.csv
python3 scripts/pause-candidates.py /tmp/next-windows.csv research-data/stage-direct-80.json > /tmp/next-candidates.json
node --import tsx scripts/stage-audit.mjs "$INPUT" /tmp/next-candidates.json /tmp/next-check 0 1 5 7
python3 scripts/tp-defaults.py /tmp/next-check/*.json > /tmp/next-base.csv
```
