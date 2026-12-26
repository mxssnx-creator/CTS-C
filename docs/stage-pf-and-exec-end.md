# Stage PF floors and Exec End evaluation

## Minimum PF formula

The TP-step slider is 1 to 10 in 0.5 increments. Its default, 2, means 20% of each TP percentage move is added to neutral PF 1. A static-geometry TP step is `stepUnitPct` percent of market price (default 0.1%).

`Base floor = max(configured Base PF, range PF, min(10, 1 + TP steps × stepUnitPct × slider / 10))`

With TP step 3, unit 0.1%, and slider 2, the default TP-derived Base floor is 1.06. A legacy cost-ratio configuration uses its actual TP percent rather than interpreting its cost multiple as a market-price step.

Each later stage raises the previous floor's excess over 1 by `growth factor × 10%`. The setting accepts 1–10 in 0.5 increments and defaults to 1 (10%). A Base floor of 1.20 therefore produces Main 1.22, Real 1.242, and Exec 1.2662 unless a higher configured floor applies. A range minimum, stage minimum, explicit per-config floor, and Auto PF floor can each raise the requirement.

Automatic TP and growth calculations stop at 10. Explicit higher stage and range minimums remain binding, including downstream.

## Independent stage windows

In Exec branches, Base, Main, Real and Exec each collect their own closes. Every eligible parent opens the configured child variants for that parent. Each child may collect paper evidence while warming up or failing. It can forward a new entry only when its own complete window passes. A decision uses closes strictly before the entry timestamp. Keep the parent path, configuration, coordination, symbol and direction together. Context scope uses that lane alone. Config and Both additionally check a matching configuration across symbols. Aggregate stage PF is descriptive.

The default Exec End Long counts are 5, 10, 15, 20 and 25. Every selected count must pass independently. Optional signed Short consumes the newest closes before Long. When the evidence minimum is wider than the pattern, the wider PF must also pass. Live uses a separate Long-only continuation history. Unfunded Live observations allow recovery. Open positions keep their exits.

Saved count lists still apply. A TP override chooses its own Exec and Live lengths. Live zero disables that TP's continuation requirement, including for mirrored additions. Exec End still applies. A global End switch of zero disables both checks.

## Timing

In Strategy Lab, select a range and TP step under Hold and pauses. The equivalent flat setting is `"timingByTp":{"Short:10":{"max":45,"winPause":0,"lossPause":"auto"}}`. Fixed fields are whole minutes. Missing fields inherit the global policy. Auto uses the individual lane's settled 32-trade batches. Maximum hold uses twice the mean winning duration within half to all of the native cap when eight wins are available. Each outcome pause needs six rapid repeats and a negative combined return. The Live mirror keeps its parent's deadline. A changed rule creates a separate configuration identity.

## Reproducible paper comparison

Run from the repository root with Node 24 after installing dependencies.

```sh
unzip -q research-data/ctsc-50-20261111.zip -d /tmp/cts-c-candles
node --import tsx scripts/end-sweep.mjs /tmp/cts-c-results --data /tmp/cts-c-candles \
  --preset research-data/qualified-trend.json --symbols 50 --prehist-hours 48 --sim-hours 24 --windows 2 \
  --set 'tpEndWindows={}' --set axisPrevEnabled=true --set variantBlockEnabled=true \
  --set variantDcaEnabled=true --set relateEnabled=true --set dcaAutoEnabled=true \
  --set blockAutoEnabled=true --set relateAutoEnabled=true
```

This comparison explicitly clears the preset's single-count TP overrides for the replay. The runner compares each count separately and all five together. It runs two independent processes by default. Set `SIM_JOBS=1` for lower peak memory. Each process owns its complete engine. Books sharing a decision clock stay together.

For a sizing study set `SIM_GRID` to a JSON file containing an array such as `[{"blockSteps":2,"blockVolumeRatio":0.1},{"blockSteps":3,"blockVolumeRatio":0.2}]`. Use `blockSize` for positions per round when rounds are enabled. Axis, DCA, Relate and Normal volume settings are also accepted. Check the effective settings in each report for TP-specific overrides.

The zero-based plan index in `qualified-sets.json` refers to `comparison.json`. Every scored period must have at least the stage evidence minimum of funded closes, positive net and finite return and cash PF meeting the strongest recorded threshold for the exact Set. Rank by worst-period cash PF, then more closes and smaller drawdown. A no-loss state cannot establish a finite PF. A recovery counts a move from negative cumulative net to strictly positive net on a settled trade. Results are retrospective and require separate out-of-sample validation before use. The sweep never changes live settings.
