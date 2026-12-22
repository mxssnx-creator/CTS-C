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
