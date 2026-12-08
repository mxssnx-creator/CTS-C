# CTS-C integration

The trend and breakout profiles are selectable in Strategy Lab as Tactic sources. Each source ID includes its primary timeframe, confirming timeframes, lookback and feature. Select 1 minute in the existing signal timeframe setting so the engine supplies the one-minute candle stream. Each source folds its own closed timeframes. One source selection creates its own catalog configurations and retains its own stage lineage.

Run the exact profile replay from the repository root with the archived BingX candles normalized to CTS-C candle close timestamps.

```bash
node --import tsx scripts/replay-post-base.ts ./candles shared/cts-trend-breakout/native-c-profile.json
```

The native study evaluated 40 configurations across 50 symbols in two 24-hour folds. See `native-c-candidates.json` for the four exact source, side, range and Base combinations with positive net returns in both folds at 0.11% modeled round-trip cost. The one-minute recent-activity breakout in Micro was the only combination positive in both 0.16% stress folds, with one and two settled closes. The presets are opt-in. The side field identifies the studied cohort and the replay output reports long and short outcomes separately.
