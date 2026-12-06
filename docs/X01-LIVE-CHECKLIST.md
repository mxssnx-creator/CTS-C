# x01 live run checklist (step geometry)

x01 is the BingX **mainnet** account: real money. The launcher refuses to start without both `--execute` and `--real-money`.

```bash
node scripts/run-x01.mjs --execute --real-money --preset research-data/x01-live-working-preset.json --symbols 50 --volume-factor 0.35 --warm-fast
```

This document is a prelaunch checklist, not a live runtime or profitability report. Check the authenticated terminal status for the current x01 connection state. The 50-symbol forward replay is documented in `docs/X01-50-FAST-SIM-20261206.md`; its Live sample was negative and did not establish profitable strategies. Start live execution only when the gates of the next section are satisfied.

## Gates before the real-money start

- [ ] `npm run check` is green on the branch (typecheck, tests, build, runtime smoke) and the CI jobs of the pull request pass.
- [ ] The x02 demo run with 50 symbols and the minimum volume factor completed: warm-up finished, `laneGuard.engaged` is false, every
  open position has its stop and take-profit, and `node scripts/x02-diffs.mjs` was read (simulation against exchange fills, by range).
- [ ] The preset below is the one launched; explicit run choices override its saved symbol count and sizing.
- [ ] The forced-minimum table below was re-run on the day of the start (`node --import tsx scripts/min-notional.ts`): the universe and the prices change daily.

## Preset in effect (`research-data/x01-live-working-preset.json`)

| Setting | Value | Note |
| --- | --- | --- |
| Symbols | 50, ranked by 24-hour range (`symbolSelection: volatility`) | traded-value floor 1 M USDT, tokenized stocks and squeezes excluded. |
| Warm-up per symbol | 21 days (30,240 candles), `--warm-fast` | maximum 42 days. |
| Geometry | `steps`, one step = 0.1 % of price, costs added (0.11 %) | `docs/step-geometry.md`. |
| Ranges | Micro, Minimal, Short | TP and SL steps: Micro 2, 3, 4, 6 and 2, 4, 8; Minimal 5, 7, 10 and 3, 6, 10; Short 8, 11, 14 and 4, 8, 12. |
| Stop limit | 2.5 times the take-profit (`strategyMaxSlTpRatio`) | |
| Sources | Tactic `mc-spike-2.5`, `mc-exh-4-5`, `mc-bbx-25`, `tactic-dca-sweep-20-percent-0.5-2-0.25`; Inverse `inverse-failed-break-20`; Signals `sig-rsi-reversal-s` | the fade families scored best (`docs/cross-project-review.md`). |
| Exit | `fixed` only: **174 configurations** per symbol | trailing scored the same as fixed and triples the engine's work. |
| Exec windows | one path per stage: Base long 10, short 4, last 1; Main, Real and Exec short 4, last 1; every last close **negative** | the compact default grid of a new connection is wider (`docs/step-geometry.md`, "Window grid and memory"); the preset keeps one path so 50 symbols stay light. |
| Gate mode | `exec-branches`, min PF 1.1 per stage, Auto PF on | the Auto PF floor binds; a plain Exec min PF above 1.1 changes nothing while Auto PF is on. |
| Volume factor | 0.35 | Live base notional tracks the verified USDT wallet balance; an entry is balance x 0.35 / 5 (7 USDT at a 100 USDT balance). Exchange minimums and quantity precision still apply. |
| Order/exposure caps | none | The executor applies no per-order or aggregate notional ceiling. |
| Block add ratio | 0.3 | add sizing is 30% of the captured entry budget (2.10 USDT at a 100 USDT wallet balance). See the table below. |
| Live entry mode | `independent` | the simulation ran `real-mirror`; judge the first live entries with that difference in mind. |

## Forced minimums (public data of 5 December 2026, the prior 80-symbol universe)

`node --import tsx scripts/min-notional.ts` (no credentials). Entry quantities round up to the exchange minimum, so small balances can produce an entry larger than the requested balance × factor / 5. Exact-ratio Block and DCA adds that cannot satisfy the venue minimum are rejected. The replay does not model this normalization.

| Check | Result |
| --- | --- |
| Entry of 7.00 USDT meets the contract minimum | 78 of the prior 80 symbols. AAVE-USDT (7.19 USDT) and ETH-USDT (12.71 USDT) are normalized up to their venue minimums; without an order cap those entries can exceed the requested factor-based amount. |
| Minimum order over the 80 symbols | median 2.00 USDT, 90th percentile 3.24 USDT, largest 12.71 USDT. |
| Block add at ratio 0.2 (1.40 USDT) | 0 of 80: every add would be rejected. |
| Block add at ratio 0.3 (2.10 USDT, the preset) | 64 of 80. |
| Block add at ratio 0.4 / 0.5 / 0.6 / 0.8 | 70 / 73 / 76 / 78 of 80 (2.80 / 3.50 / 4.20 / 5.60 USDT). |

At ratio 0.2 no add could be placed, so 0.3 is the smallest ratio that works on most symbols; at 0.3 the adds of 16 symbols are
skipped. A higher ratio places more adds and makes each one a larger share of the position. The walk-forward measured Block worst of
the coordinations by return per position at every ratio tried (`docs/step-geometry.md`, "Axis and Block"), so the ratio is a sizing
choice, not a source of edge.

## Ownership and tracking

- [x] Orders are tagged with a `ctsc_` client-order id (`core/bingx.ts`, `isOwnedClientOrderId`). The executor refuses to query, protect or
  amend an id that is not ours, so another instance's orders (the older `gx01` tag) and any manual position are never touched.
- [x] Ownership = a `ctsc_` id **and** a matching row in the runtime's `intents` table. Lots, protection and closures are tracked per owned id.
- [x] A symbol and direction whose exchange quantity differs from its owned lots is isolated until reconciled ("Exchange quantity differs from owned lots").
- [ ] First live entry: about 7 USDT, `ctsc_` tagged, present in `intents`.
- [ ] First Block add: 2.10 USDT, placed (not rejected) on a symbol whose minimum is at or below it.
- [ ] Protection (stop and take-profit) present for every owned position.
- [ ] No order or position outside the `ctsc_` set changed: compare the account's open orders and positions before and after the start.

## Load and cycle times at 50 symbols

- [ ] Dispatch cycle p95 under 1 ms.
- [ ] A kline cycle completes within the minute for all 50 symbols (`CTS_KLINE_INTERVAL_MS` paces it).
- [ ] `laneGuard.engaged` stays false (`/api/terminal`, `engine.laneGuard`); heap and CPU are flat after warm-up.
- [ ] Increase beyond 50 symbols only after the lines above hold for a full day at 50.

## Differences against the validated simulation

- Live entry mode `independent` against `real-mirror` in the simulation.
- Exchange minimums enforced live, not modeled in the simulation (the stacking gap).
- Fees and slippage of the first fills decide the cost model: read `node scripts/x02-diffs.mjs` after the first closes.

## What to expect

Every tight-range source scored below PF 1 after the 0.11 % round-trip cost in every screen and walk-forward of this project and of the
sibling projects (`docs/cross-project-review.md`). The engine only promotes a lane to real money after it has earned a forward PF
above its floor on closes it has not seen, so the Live stage can stay empty for hours or days: that is the gate working. The first
real closes are the measurement; do not widen a floor or the limits to make orders appear.
