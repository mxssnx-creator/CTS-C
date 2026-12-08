# Post-Base indication replay

The study ran 77 catalog configurations per market on 50 archived BingX symbols across Micro, Minimal, Short and Low-Range. The replay used two days of causal history and two consecutive 24-hour holdouts on one-minute candles. Each scored close came from an independent Main position with a recorded Base parent. The output preserves the exact market, direction, Base branch, configuration and both fold results.

The [complete candidate manifest](../research-data/ctsc-post-base-performing-configs-20261208.json) contains 39 setups with positive net returns and modeled cash in both holdouts. The strongest ZEC-USDT Short-direction Trend Efficiency Low-Range setup used TP step 4, SL step 4 and fixed exits. It had 6 and 9 settled outcomes with return PF 3.183 and 1.747. No setup had ten settled outcomes in both folds. These are replay candidates.

Replaying the included four-day archive with both the recorded source revision and the current branch reproduced all 39 candidate rows exactly across all 50 symbols. The exact comparison key includes the symbol, full stage path and direction; a stage-path key alone is shared across symbols. The positive folds still contain at most 9 closes, so they do not establish an Exec edge.

To reproduce the study, extract the 50-symbol minute archive and pass its directory of `SYMBOL-USDT.json` files to the runner.

```bash
node --import tsx scripts/replay-post-base.ts ./candles research-data/ctsc-post-base-performing-configs-20261208.json
```

The runner reads the manifest's catalog, evaluates every generated configuration and outputs directional cohorts with at least one settled forward outcome. It keeps Base branches distinct, discards trades crossing the fold boundary, and reports modeled cash separately from returns.
