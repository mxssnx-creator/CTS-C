# Cross-project Exec comparison · 7 December 2026

The strongest transferable candidate was the opposite PSAR state with DCA. On 1–5 December it closed 44 modeled Exec positions with return PF 1.856 and cash PF 1.475 after costs. It also finished positive on nine late-November closes. Its October sample was one loss, and four-day BingX tapes offered much less warm-up and produced no qualified closes for the candidate. The [research preset](../research-data/cts-cross-project-sar-dca-preset.json) keeps these settings available for replay. The x01 preset uses its existing strategy selection and now defaults to 20 days of prehistory.

## What transferred

| Source | Evidence and mapping into CTS-C |
| --- | --- |
| CTS-G | The inverse portfolio recorded PF 4.00 on 69 closes and 1.11 on 425 closes over two 48-hour windows. Isolated inverse MACD later fell to 0.21. The CTS-C screen included inverse MACD state, inverse EMA state, and inverse PSAR state and turn. [Inverse comparison](https://github.com/mxssnx-creator/CTS-G/blob/f7e6010/docs/verification/exec-last-n-20261122.md) |
| CTS-G Signals | MACD cross, Bollinger bounce, EMA cross and EMA trend each finished above 1 in one part of a five-day screen. The screen kept these four as an explicitly mixed cohort on 5- and 15-minute bars. [Signals comparison](https://github.com/mxssnx-creator/CTS-G/blob/f7e6010/docs/verification/signals-sources-20261125.md) |
| CTS-A-O | Added the exact one-minute ADX pullback to Strategy Lab as a Tactic source, including mirrored direction and prefix parity tests. Its original study found no source that cleared the two-half default-selection rule. The current signed DCA screen evaluated it alongside RSI, SAR and EMA pullback. [Micro study](https://github.com/mxssnx-creator/CTS-A-O/blob/ace72af/docs/micro-10d-study-20261127.md) |
| CTS-X | Short had return PF 1.32 on 199 executed closes in its own report. The CTS-C replay included Short, with a separate Micro comparison. CTS-X Block levels and CTS-C Block pyramid add funds under different rules. [PF search §21](https://github.com/mxssnx-creator/CTS-X/blob/main/docs/PF-SEARCH.md) |
| CTS-H | Its 1- and 5-minute candidates did not beat PF 1 on both routes. The 15-minute MACD candidate informed the Signals arm. CTS-C already implements Axis, Block, DCA and Relate with its own stage and position semantics. [CTS-H configuration](https://github.com/mxssnx-creator/CTS-H/blob/d4ba04d/README.md) |
| CTS-K-N and CTS-S | CTS-K-N's Block screen produced pooled PF 0.49 and 0.47 in its two windows. CTS-S combines coordination and physical allocation with different state and position rules. The replay here isolates CTS-C's own Axis, Block, DCA and Relate arms. [CTS-K-N Block study](https://github.com/mxssnx-creator/CTS-K-N/blob/0019ddb/docs/reports/20261021-x01-readonly-replay/RESULTS.md) · [CTS-S replay](https://github.com/mxssnx-creator/CTS-S/blob/51d6844/README.md) |

Repository scans looked for transferable, settled forward evidence. The [evidence data](../research-data/ctsc-cross-project-exec-20261207.json) lists inspected revisions and includes the precise settings, tape hashes and cohorts. A sibling's gated PF, same-window ranking, or marked P&L was insufficient to promote a strategy.

## Modeled Exec results

Each cell is settled Exec closes / return PF / cash PF. Empty PFs are shown as dashes. The Binance tests use 12 symbols, closed one-minute candles and 20 days of prehistory. The BingX archive uses 48 hours of prehistory, followed by two 24-hour slices. All ten arms had zero Exec closes on the BingX archive when matched to the Binance symbol list. The 0.110% modeled round-trip trading cost includes the 10% slippage surcharge on fees. [Binance public archive](https://github.com/binance/binance-public-data#futures) · [BingX archive](../research-data/ctsc-50-20261111.zip)

| Arm | Binance Nov 21–23 | Binance Nov 24–30 | Binance Dec 1–5 | Binance Oct 21–31 |
| --- | ---: | ---: | ---: | ---: |
| Current x01 preset | 0 / — / — | 0 / — / — | — | — |
| Normal | 0 / — / — | 0 / — / — | — | — |
| Axis | 0 / — / — | 0 / — / — | — | — |
| Block | 0 / — / — | 0 / — / — | — | — |
| Relate | 0 / — / — | 0 / — / — | — | — |
| DCA, negative Last after Base | 0 / — / — | 2 / 0.450 / 0.225 | — | — |
| DCA, both Last signs, eight sources | 27 / 1.001 / 0.694 | 41 / 0.828 / 0.519 | 209 / 1.245 / 0.881 | — |
| Signals, four sources | 0 / — / — | 0 / — / — | — | — |
| Inverse SAR and EMA pullback + DCA | 11 / 0.804 / 0.521 | 15 / 2.789 / 2.145 | 59 / 1.505 / 1.119 | 2 / 0.387 / 0.194 |
| Inverse SAR + DCA | 10 / 0.981 / 0.638 | 9 / 3.400 / 2.389 | 44 / 1.856 / 1.475 | 1 / 0.000 / 0.000 |

The November slices informed selection of the narrower portfolios. December was the next scored window, and October was an additional comparison. Each candidate retains independent Base, Main, Real and Exec proofs and the narrower presets use identical Real and Exec windows. Every scored modeled Exec close is checked against its paper Live mirror for fills, fees and net cash. Stable positive cash PF across markets and actual exchange execution remain unverified.

The portfolio replay loaded the new Inverse SAR preset through the standard settings parser and reproduced 44 closes with 0.0402 USDT net and a 0.0301 USDT peak-to-trough drawdown on realized P&L. Those cash amounts use the replay's 100 USDT sizing base and 0.01 factor. They exclude exchange minimum sizing and funding.

## Runtime and replay performance

The history scheduler keeps four reads and eight buffered jobs at most, down from 16 and 32. Sequential warm-up admits one cold page alongside recent-candle reads. x01 observations include the configured candle count and current heap guard status.

The fast replay audit reads intents directly from its snapshot. In one paired 12-symbol archived replay, measured peak resident memory fell from 700 MiB to 618 MiB and process CPU from 65.21 s to 60.55 s. Stage tables, Last-N rows and invariant results matched exactly. These figures describe the replay process. The 60-symbol live runtime was outside this measurement.

## Reproduce a scenario

Use the exact per-symbol tape inputs described by the report. Binance close timestamps are next-minute boundaries derived from the archive's candle opening times. Each input must have a complete minute sequence, and the report gives its SHA-256. A scenario contains the complete engine settings, prehistory and chronological split. For example:

```bash
node -e 'console.log(JSON.stringify(require("./research-data/ctsc-cross-project-exec-20261207.json").runs["sar-only-dec"].scenario))' > /tmp/cts-sar-dec.json
node --import tsx scripts/replay-exec-stages.ts /path/to/dec-tapes /tmp/cts-sar-result.json short ordinary 12 3 /tmp/cts-sar-dec.json
```
