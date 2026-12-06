/**
 * Default selection of a new runtime: the tight ranges and the sources that scored best on them.
 *
 * Every tight configuration pays the same round-trip cost, so the default is the part of the catalog with the best measured
 * profit factor before any stage gating (21 days of mainnet one-minute candles, pooled over the Micro, Minimal and Short geometries
 * inside the SL/TP cap). The `mc-*` rows come from the four-symbol `scripts/source-screen.ts`, the others from the twelve-symbol
 * `scripts/geometry-sweep.ts`; the tables are in `docs/cross-project-review.md`:
 *
 *   mc-spike-2.5          CTS-A-O spike fade        Micro 0.51  Minimal 0.78  Short 0.96   (rare: about 1.4 entries per symbol and day)
 *   mc-exh-4-5            CTS-A-O exhaustion fade   Micro 0.60  Minimal 0.67  Short 0.77   (rare)
 *   mc-bbx-25             CTS-A-O Bollinger turn    Micro 0.54  Minimal 0.68  Short 0.77   (frequent: about 27 per symbol and day)
 *   tactic-dca-sweep-...  liquidity sweep reclaim   Micro 0.76  Minimal 0.83  Short 0.76   (rare)
 *   inverse-failed-break-20                         Micro 0.59  Minimal 0.65  Short 0.72   (frequent)
 *   sig-rsi-reversal-s    RSI reversal signal       Micro 0.63  Minimal 0.66  Short 0.65
 *
 * The classic crossover types (MA_Cross, RSI_Band, MACD_Signal, Bollinger_Bounce) scored 0.44-0.50 at Micro and are no longer the
 * default; they stay selectable. The wide ranges (Normal, Long, Wide) and Low-Range stay selectable, too.
 */
export const DEFAULT_RANGES = ["Micro", "Minimal", "Short"] as const
export const DEFAULT_TYPES = ["Tactic", "Inverse", "Signals"] as const
export const DEFAULT_TACTIC_PICK = ["mc-spike-2.5", "mc-exh-4-5", "mc-bbx-25", "tactic-dca-sweep-20-percent-0.5-2-0.25"] as const
export const DEFAULT_INVERSE_PICK = ["inverse-failed-break-20"] as const
export const DEFAULT_SIGNALS_PICK = ["sig-rsi-reversal-s"] as const
