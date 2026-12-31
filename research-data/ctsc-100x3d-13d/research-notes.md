# CTS-C 100-symbol replay

## Scope and reproducibility

Both replay cohorts use the same synchronized BingX perpetual-swap tape: 100 liquid USDT contracts, 18,720 one-minute candles each, 10 days of prehistory and a chronological 3-day scored window. Every market has identical endpoints and contiguous bars. The scored period is 2026-12-28 20:45 UTC through 2026-12-31 20:44 UTC. The tape manifest and the exact plans are next to this file.

Data came from the public BingX swap kline endpoint (`/openApi/swap/v3/quote/klines`). The 100 contract fee records were checked through `/openApi/swap/v2/quote/contracts`: all returned maker 0.02% and taker 0.05%. The engine used those fees and 0% slippage, matching the requested no-slippage calculation. Funding payments and market impact are not modeled.

The broad cohort runs TP1–30, SL ratios 0.2/0.5/2.0 under a 2.5 max SL/TP cap, five Tactic sources (`rsi-reclaim-21-15`, `tactic-dca-vwap-8-percent-1-4-1`, `g03-narrow`, `overlap-volume-break`, `h-band`), both signal periods 10 and 20, and Normal coordination. Base windows are Long 20/30; Main and Real use Long 12/16; Exec End checks 5/10/15/20/25. Live End is zero, so funded Live mirrors the validated Exec outcome.

The TP1–4 follow-up uses the same markets and scored window, `g03-narrow`, `overlap-volume-break`, and `rsi-reclaim-21-15`, SL ratio 0.5, and Normal/Axis/Block/DCA/Relate. Block Auto uses 4 rounds, ratio 0.15, 1.6x maximum multiplier, 18-close evidence, 5 minimum samples, and PF 1.01. Pause and Next branch identity, persistence, and eligibility have unit coverage; these two expensive profitability cohorts do not include Pause/Next as runtime variants.

## Results

The broad screen funded 2,347 closes, so the earlier zero-Live-order symptom does not reproduce after replay scenario settings are normalized and passed through to the engine. Its funded cash PF is 0.769 with net P&L -0.506 and fees 0.469. Aggregate stage cash PFs are Base 0.725, Main 0.773, Real 0.758, Exec 0.751, and Executed 0.769. The validated-only post-stage PFs are Base 0.773, Main 0.758, Real 0.751, and Exec 0.769. All are below 1; the broad cohort does not support promoting its pool or raising its funded size.

With at least 50 funded closes, the exploratory broad-screen setups were TP1 `h-band` Micro/Low-Range with SL ratio 0.2 (102 closes, PF 1.217, net P&L +0.012), TP8 `g03-narrow` Minimal with SL ratio 2 (136, PF 1.535, +0.048), and TP11 `g03-narrow` Short with SL ratio 2 (70, PF 1.315, +0.035). The TP1 candidate is near flat in cash and has a small sample. These candidates still need a separate later holdout; they are not defaults.

The coordination follow-up funded 31,182 closes with aggregate PF 0.620 and net P&L -12.112. Base/Main/Real/Exec PFs were 0.510/0.577/0.556/0.723; validated-only post-stage PFs were 0.578/0.561/0.725/0.620. Axis did not produce funded setup rows. One narrow candidate, `g03-narrow` TP4, SL 0.5, Block, short, recorded 498 funded outcomes at PF 1.321 and net P&L +0.153. But its Base/Main/Real continuation aggregates were below 1, and the complete coordination cohort lost money. Treat that TP4 Block result as a candidate for an independent confirmation replay, not as evidence to promote the family.

High order count did not fix the edge: the run has many more paper-stage closes than funded closes, and the signed candidate and source aggregates are negative. Lower TP steps had especially weak later results in the broad screen. Do not lower gates or select a winner from the same three-day window to force a target PF.

## Repairs made

- Replay plans that place catalog keys such as `strategyExecWindows` and `strategyStageCoordinations` at the older top level are now normalized into `settings.catalog`. Conflicting duplicate values fail clearly instead of being silently ignored. This fixes the earlier mismatch where a plan could look correct while the replay used default windows.
- Worker threads now run only the replay worker branch; importing the runner no longer also starts the parent `main()` path.
- Source metadata lookup strips the `.branch2` proof suffix before looking up the base config. Set/outcome reports keep the correct indication source, range, TP, and SL metadata.
- The crypto-universe filter now excludes all `NC..` tokenized FX, stock, and commodity contracts, not only a narrower stock/commodity suffix.
- Four-hour report buckets now start at the actual scored-window boundary. The reports have 18 scored four-hour windows rather than UTC-epoch buckets that could split the first/last interval.
- The HTML report previews large per-set tables and links the full proof/outcome CSV, reducing report size from tens of megabytes to under 1 MB while retaining the exhaustive rows separately.

## Cross-branch / research context

CTS-G Stable-03's 73-symbol, 10-day sample also had weak aggregate stage PF (Base 0.468, Main 0.545, Real 0.569, Exec 0.583; Executed 0.964 over 69 closes). `g03-narrow`, `overlap-volume-break`, and `h-band` were therefore tested as candidates, not assumed profitable defaults. Those figures are from the CTS-G Stable-03 source notes and candidate catalog snapshot reviewed for this study.

Backtest screening context: Bailey, Borwein, López de Prado, and Zhu, “The Probability of Backtest Overfitting” (2016), DOI [10.21314/JCF.2016.322](https://doi.org/10.21314/JCF.2016.322). One 3-day holdout is not enough to validate a large grid of signals, TP steps, stops, directions, and coordination choices.

## Artifacts

- `report.html` and `four-hour.csv`: broad TP1–30 cohort, stage/gate/per-symbol and four-hour results.
- `tp1-4-coordination-report.html` and `tp1-4-coordination-four-hour.csv`: TP1–4 coordination follow-up.
- `stage-summary.csv`, `executed-setup-summary.csv`, and `tp-stage-summary.csv`: concise machine-readable summaries.
- `tp-default-review.csv` and `tp1-4-coordination-review.csv`: exact per-symbol Base lane reviews.
- `report-set-details.csv` and `tp1-4-coordination-report-set-details.csv`: every Base proof, validated set, and downstream outcome row.
- `plan.json`, `tp1-4-coordination-plan.json`, `tapes/manifest.json`, and `fee-audit.json`: settings, data lineage, and fees.
