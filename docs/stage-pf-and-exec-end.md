# Stage PF floors and Exec End evaluation

## Minimum PF formula

The TP-step Factor accepts 1 to 10 in 0.2 increments and defaults to 3. Its TP lift is `TP steps × stepUnitPct × Factor / 10`; a static-geometry TP step is `stepUnitPct` percent of market price (default 0.1%).

For TP steps 1–4, the default Base floor is `0.80 + TP lift`, which lets those short-distance Sets qualify on their own Base evidence below PF 1. At the default Factor 3, TP1–4 Base floors are 0.83, 0.86, 0.89 and 0.92. Their Main floor is `1.00 + TP lift`, so Main still requires PF above 1: 1.03, 1.06, 1.09 and 1.12. For other TP steps, Base remains `max(configured Base PF, range PF, min(10, 1 + TP lift))`.

Each later stage raises the previous floor's excess over 1 by `growth factor × 10%`. The setting accepts 1–10 in 0.5 increments and defaults to 1 (10%). With Factor 3, TP3 at 0.1% per step produces Base 0.89, Main 1.09, Real 1.099 and Exec 1.1089 before higher configured floors apply. Explicit range minimums can raise the low-step Base floor. Per-TP Base overrides can set a different Base threshold; Main and Real retain the TP-relative floor and progressive growth. Auto PF can raise each Set's minimum using its own older closes. A legacy cost-ratio configuration uses its actual TP percent rather than interpreting its cost multiple as a market-price step.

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
