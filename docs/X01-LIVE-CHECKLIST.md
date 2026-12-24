# x01 live run checklist (step geometry)

x01 is the BingX **mainnet** account: real money. The launcher refuses to start without both `--execute` and `--real-money`.

```bash
node scripts/run-x01.mjs --execute --real-money --preset research-data/x01-live-working-preset.json --symbols 60 --volume-factor 0.01 --warm-fast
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
| Symbols | 60, ranked by 24-hour range (`symbolSelection: volatility`) | traded-value floor 1 M USDT, tokenized stocks and squeezes excluded. |
| Warm-up per symbol | 20 days (28,800 candles), `--warm-fast` | Up to 90 days by explicit request. Sequential warm-up keeps one cold page in flight. |
| Geometry | `steps`, one step = 0.1 % of price, costs added (0.11 %) | `docs/step-geometry.md`. |
| Ranges | Micro, Minimal, Short | TP and SL steps: Micro 2, 3, 4, 6 and 2, 4, 8; Minimal 5, 7, 10 and 3, 6, 10; Short 8, 11, 14 and 4, 8, 12. |
| Stop limit | 2.5 times the take-profit (`strategyMaxSlTpRatio`) | |
| Sources | Tactic `tactic-dca-sweep-20-percent-1-9-0.25`, `tactic-dca-trend-80-percent-0.5-12-0.25`, `tactic-dca-sweep-20-percent-1-5-1`, `tactic-dca-bounce-80-percent-1-12-0.25`; Inverse `inverse-turn-rsi-mom-14-20`; Signals `sig-r-capit-m` | 20-symbol, 20-day low-stop screen. Losing detailed configs were dropped; the three types stay on. |
| Exit | `fixed` only: **174 configurations** per symbol | trailing scored the same as fixed and triples the engine's work. |
| Exec windows | one path per stage: Base long 10, short 4, last 1; Main, Real and Exec short 4, last 1; every last close **negative** | the compact default grid of a new connection is wider (`docs/step-geometry.md`, "Window grid and memory"); the preset keeps one path so 60 symbols stay light. |
| Gate mode | `exec-branches`, min PF 1.1 per stage, Auto PF on | the Auto PF floor binds; a plain Exec min PF above 1.1 changes nothing while Auto PF is on. |
| Volume factor | 0.01 | Live base notional tracks the verified USDT wallet balance; an entry is balance x 0.01 / 5 (0.008 USDT at a 4 USDT balance). Venue minimums can raise entries far above that request; this factor is not a hard per-order size cap. |
| Order/exposure caps | none | The executor applies no per-order or aggregate notional ceiling. |
| Block add ratio | 0.3 | add sizing is 30% of the captured entry budget; at the low factor it is below venue minima and may be rejected. See the table below. |
| Live entry mode | `independent` | the simulation ran `real-mirror`; judge the first live entries with that difference in mind. |

## Forced minimums (public data of 7 December 2026, current 60-symbol universe)

`node --import tsx scripts/min-notional.ts --symbols 60 --volume-factor 0.01 --base-notional 4 --block-ratio 0.3` (no credentials). Entry quantities round up to the exchange minimum, so small balances can produce an entry much larger than the requested balance × factor / 5. Exact-ratio Block and DCA adds that cannot satisfy the venue minimum are rejected. The replay does not model this normalization.

| Check | Result |
| --- | --- |
| Requested entry at a 4 USDT wallet balance | 0.008 USDT; none of the 60 contracts meet it. One order for each selected contract would normalize to 160.06 USDT aggregate, with a 14.30 USDT maximum. |
| Minimum order over the 60 symbols | median 2.00 USDT, 90th percentile 4.57 USDT, largest 14.30 USDT. |
| Block add at ratio 0.3 (0.0024 USDT requested) | 0 of 60 meet the minimum; adds below each contract's minimum are rejected. |

At the requested low factor and current 4 USDT wallet reference, no Block add reaches the venue minimum. A larger Block ratio would materially increase each add's share of the position; it is not changed to force live orders. The walk-forward measured Block worst of the coordinations by return per position at every ratio tried (`docs/step-geometry.md`, "Axis and Block"), so the ratio is a sizing choice, not a source of edge.

## Ownership and tracking

- [x] Orders are tagged with a `ctsc_` client-order id (`core/bingx.ts`, `isOwnedClientOrderId`). The executor refuses to query, protect or
  amend an id that is not ours, so another instance's orders (the older `gx01` tag) and any manual position are never touched.
- [x] Ownership = a `ctsc_` id **and** a matching row in the runtime's `intents` table. Lots, protection and closures are tracked per owned id.
- [x] A symbol and direction whose exchange quantity differs from its owned lots is isolated until reconciled ("Exchange quantity differs from owned lots").
- [ ] First live entry: normalized to the selected contract's minimum (current median 2.00 USDT), `ctsc_` tagged, present in `intents`.
- [ ] Block add: below venue minimum at the current low factor; verify the executor records a clean rejection without removing protection.
- [ ] Protection (stop and take-profit) present for every owned position.
- [ ] No order or position outside the `ctsc_` set changed: compare the account's open orders and positions before and after the start.

## Previously measured load and cycle times at 50 symbols

- [ ] Dispatch cycle p95 under 1 ms.
- [ ] A kline cycle completes within 15 s for all symbols; entry signals expire after 30 s (`CTS_KLINE_INTERVAL_MS` overrides the pace).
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
