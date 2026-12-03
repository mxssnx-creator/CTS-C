# x01 live run checklist

Preset: `research-data/x01-live-working-preset.json`. Launch: `node scripts/run-x01.mjs --execute --real-money --preset research-data/x01-live-working-preset.json`.

## Settings in effect (saved in the runtime database)

| Setting | Value | Note |
| --- | --- | --- |
| Symbols | 80 | Control record. 120 not yet started. |
| Warm-up per symbol | 30240 candles (21 days) | Default raised again; maximum 42 days. Launch with `--warm-fast`. |
| Indication types | Signals, Inverse | |
| Ranges | Micro, Low-Range | |
| TP steps / SL ratios / exit | 2, 3, 5 / 0.6, 1 / fixed | 144 configurations after validation. |
| Stage Last-N | base 20, main 8, real 8 | Unchanged. |
| Exec windows | base long 10, short 4, last 1; main, real, exec short 4, last 1 | DCA/recovery profiles now use exec short 4 only (was 4, 8, 12). 5-day mainnet sweep: 1,768 Exec closes, PF 1.093, net 38.5% (before 2,280, PF 1.031, net 20.2%). |
| Min PF per stage | 1.1 | Unchanged. |
| Volume factor | 0.35 | Entry = 100 × 0.35 ÷ 5 = 7 USDT. |
| Order cap | none (0) | Size comes from the factor and maximum verified leverage. |
| Block add ratio | 0.3 | Adds about 2.1 USDT. See the forced-minimum table. |
| Gate mode | exec-branches | Same as the simulation. |
| Live entry mode | independent | The simulation ran real-mirror. Diff, see below. |

## Forced minimums (982 mainnet contracts, public data, current prices)

| Check | Result |
| --- | --- |
| Entry of 10 USDT meets the contract minimum | 958 of 982. 24 are blocked by the 10 USDT cap (FX-type contracts, ETH-USDT at 15.14 USDT). |
| Block add at ratio 0.2 (2 USDT) meets the minimum | 170 of 982. Adds are blocked for BTC, ETH, SOL, XRP and others. |
| Block add at ratio 0.3 (3 USDT) meets the minimum | 940 of 982. |
| Ratio 0.3 also keeps block entries placeable | 940 of 982. |

The executor enforces both minimums, so blocked orders are rejected and never sent. The simulation did not model exchange minimums, which is why its stacking results did not show this.

## Ownership and tracking

- [x] This build tags orders with a `ctsc_` client-order ID. Orders tagged `gx01` come from an older build or another instance, so they are not ours.
- [x] Ownership = a `ctsc_` client-order ID with a matching row in the runtime's `intents` table. The table had 0 rows, so the runtime had not yet sent any order.
- [ ] The runtime's observation reports zero owned lots even when it holds positions. Fix before scaling.

## Diffs against the validated simulation

- [x] Live entry mode: `independent` (live) vs `real-mirror` (simulation). Decide before the first live entries are judged.
- [x] Exchange minimums: simulated as 0 (not modelled) vs enforced live. This explains the stacking gap.
- [x] Real and Exec: starved of samples at start (Real 30 of 1,970 sets with enough samples). Warm-up now feeds the samples: base 836 of 8,076 sets eligible, Real 38 of 4,378, Exec 0 of 324 at 12:27.

## Run

- [x] Preset validated: 144 configurations, volume factor 0.5, cap 10, block add ratio 0.3.
- [x] Runtime restarted 12:27 UTC with the block ratio saved as 0.3. Warm-up restarted from zero (warmed list resets on restart).
- [ ] First entry on the exchange: about 10 USDT, `ctsc_` tagged, recorded in `intents`.
- [ ] First block add: about 3 USDT, placed, not rejected.
- [ ] Protection (stop and take-profit) present for every position.
- [ ] Dispatch cycle p95 under 1 ms (currently about 0.3 ms).
- [ ] Memory and CPU stable at 80 symbols, then 120.

## Merge

- [ ] Commit, push, open a PR, merge when CI passes.

## Min PF sweep findings

- Exec min PF 1.25, 1.6 and 2.0 give results identical to 1.1. The Auto PF floor (history-derived, fallback 1.1) is the binding floor, so the plain Exec min PF setting is inert while Auto PF is on.
- Exec Last-N: last = positive only gives more closes and a lower PF (1,896, PF 1.071) than signed last (1,768, PF 1.093).
