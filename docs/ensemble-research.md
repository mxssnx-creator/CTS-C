# Combined, Reverse and BTC-related research sources

18 independent Tactic sources are available in Strategy Lab, each with a separate
source identity and 1-, 5-, or 15-minute completed-bar inputs. They are **not**
added to automatic live defaults merely because their in-sample performance is good.

## Rationale and limitations

- Deprez & Frömmel (2024), [Are simple technical trading rules profitable in bitcoin markets?](https://doi.org/10.1016/j.iref.2024.05.003): use cost-adjusted testing and multiple candidate/holdout comparisons.
- De Nicola (2021), [On the Intraday Behavior of Bitcoin](https://doi.org/10.5195/ledger.2021.213): motivate reversal after price displacement; this is a hypothesis, not a claim that the published horizon generalizes to 1-minute bars.
- Kurihara & Matsumoto (2026), [Price Transmission from Bitcoin to Altcoins](https://doi.org/10.1007/s10690-026-09589-z): motivate a BTC lag hypothesis. Jia et al. (2023), [A seesaw effect in the cryptocurrency market](https://www.sciencedirect.com/science/article/pii/S0927539823000956), motivate independently testing reversal instead of assuming universal positive lead/lag.
- The BTC relative-stretch source uses a past-only covariance/beta and an exact preceding BTC bar; missing or gapped references yield no signal. It is not risk-free arbitrage or two-leg hedged execution. BTC must be supplied in the market data universe. Do not equate paper PF with live execution or guaranteed returns.

## Independent variants

Trend + RSI reclaim, volume/ATR channel breakout, reverse ATR/RSI exhaustion,
reverse failed-channel rejection (8, 14, 21 bars); BTC lag and relative stretch
(3, 5, 8 bars). Exact source ID is part of independent geometry, Set and path identity.

## Testing

`ensemble-screen.mjs`: screen fixed-distance, non-overlapping per-source/side/TP
trade tapes; own direct Base validation uses last 20 closed positions with at
least 12 and static progressive TP floor. Distances include costs, costs deducted
once on settlement. No pooling; no actual later stages or Auto PF in this first
screen. Multiple alternatives are not independent realized orders. Compare A,
B and earlier tapes; retain all failing candidates. Then confirm only selected
profiles using the real engine and its configured stage/Auto-PF policies.

```sh
node --import tsx scripts/ensemble-screen.mjs markets preset.json result 0 1 5 15
CTS_BTC_REFERENCE=1 CTS_PROOF_AUDIT=1 node --import tsx scripts/stage-audit.mjs markets preset.json audit 0 1 5 15
```

BTC-only audit requires an aligned `BTC-USDT.json` and refuses other cross-market
sources. The engine's causal prepared-reference path is used; BTC itself cannot
signal on its own relative source. `CTS_PROOF_AUDIT=1` verifies each actual child
opening against its still-open direct parent, dynamic proof chain, prior timed
samples, signs and PF, plus all closed child counts and once-only forward ledger.
The flag is optional, because per-entry independent recomputation adds CPU cost.

## Regime confirmation and exact geometry selection

The `-regime` alternatives preserve the original source and add a separately
identified, longer-horizon local EMA gap and slope confirmation. BTC variants
also require a strictly lagged, contiguous BTC trend aligned with the actual
entry side. No settled returns are inverted and no future candle is consumed.

The optional `strategyEnsembleSelections` list contains objects
`{source,range,tp,sl,frame}`. Non-empty lists restrict Ensemble/Reverse/BTC
sources to *exact fixed-step geometries*; other indication families are
unchanged. The source must also be selected by the operator's ordinary source,
range, timeframe and SL/TP controls. Empty lists retain the original catalog.
Import/export supports the list and Strategy Lab can clear the filter.
This avoids enabling untested Cartesian-product siblings at a shared TP number.

For a 100-market study, screen the 18 regime sources on all 39 independently
selectable Micro through Long range/TP pairs, over 1/5/15 minutes. A-only
source ranking can then be replayed via exact profiles, recording independent
closed tapes with `CTS_STAGE_TAPES=1 CTS_PROOF_AUDIT=1`. Project signed
Long/Short/Last/Pause/Next on each *own* tape with `stage-tape-screen.py
--by-step --all`. `select-causal-windows.py` ranks using the first fold only,
with stage-specific minimum support and shrinkage toward PF 1. Direct child
receivers remain available. No projection is an execution guarantee: confirm
selected paths in the actual Engine, with Auto PF and the complete End/Live
receipts, and report both folds. Candidate selection and all failures must be
retained; never rewrite a qualified loss or trade a passing sibling's proof.
