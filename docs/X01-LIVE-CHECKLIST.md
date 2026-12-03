# x01 live run checklist

Preset: `research-data/x01-live-working-preset.json`. Launch: `node scripts/run-x01.mjs --execute --real-money --preset research-data/x01-live-working-preset.json`.

## Forced minimums and limits

| Check | Value | Status |
| --- | --- | --- |
| Exchange minimum notional, all mainnet contracts (public data) | 2 USDT | Verified against the contract list |
| Entry = baseNotional × volumeFactor ÷ 5 | 100 × 0.5 ÷ 5 = 10 USDT | Above the 2 USDT minimum, at the 10 USDT cap |
| Block add = entry × 0.2 | 2.0 USDT | At the minimum. Adds below 2 USDT are rejected |
| Order cap (`maxOrderNotional`) | 10 USDT (launcher maximum) | Enforced in the executor; 38/38 executor tests pass |
| Volume factor, previous | 0.15 (entry 3 USDT, block add 0.6 USDT) | Adds below minimum, so stacking was blocked |

## Ownership and tracking

- [x] Only orders tagged with the `gx01` client-order prefix belong to this system. Untagged orders and positions are not handled.
- [ ] The runtime's own ledger reports zero positions and owned lots while the exchange holds its orders. Fix before scaling.

## Run

- [x] Warm-up default doubled to 14 days (code, tests, settings default); maximum raised to 28 days. Full suite 372/372.
- [x] Live preset: volume factor 0.5, cap 10 USDT, 80 symbols, validated to 144 configurations.
- [ ] Restart the x01 runtime with the new preset (the session restart stopped it).
- [ ] Confirm the first entry is about 10 USDT, within the cap, and tagged `gx01`.
- [ ] Confirm a block add of about 2 USDT is placed, not rejected.
- [ ] Protection (stop and take-profit) exists for every position, with no gaps.
- [ ] Dispatch cycle p95 stays under 1 ms.

## Stage diagnosis (Real vs Exec)

- [x] Real and Exec are starved of samples: 30 of 1,970 Real sets have enough samples, and 1,848 are blocked by their parent. The validated PF figures rest on 5 to 430 samples, so the drop is largely selection bias.
- [x] Last-N values are unchanged. Raising them would starve Real further. The 14-day warm-up supplies the extra samples.
- [ ] Recheck Real and Exec sample coverage once warm-up completes.

## Merge

- [ ] Commit, push, open a PR, and merge once CI passes.
