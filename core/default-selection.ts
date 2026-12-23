/**
 * Default selection of a new runtime.
 *
 * Paper screen: 40 volatile symbols, 60 days of one-minute candles, fixed exits.
 * Every selectable indication (4,884) was scored on every legal half-stop pair
 * across Micro, Minimal, Short, General (Normal), Long, Wide and Low-Range,
 * plus take-profit step 1 / stop step 2 (the only real step-1 geometry; a half
 * stop is impossible there once the round-trip cost is added).
 *
 * A pair stays when it has at least 200 trades, profit factor at least 1.05,
 * and no losing streak longer than 5. That is 23 pairs and 7 tactic sources.
 * Take-profit step 1 is in the book only as stop step 2, which is wider than
 * half the take-profit; every other kept pair is inside the half-stop cap.
 * Keltner, Supertrend, Donchian, EMA cross, Ichimoku, Chandelier, RSI-mid,
 * MACD, ADX and the squeeze all lose on this tape (best profit factor about
 * 0.93 on a very large sample). Relate, Inverse, Signals, Break, structure
 * and trend-breakout do not clear the streak gate. They stay selectable.
 * They are not in this book.
 *
 *   rsi-reclaim-21-15                      Micro/Low-Range tp1/sl2   PF 1.078  n 588  max loss 5
 *   tactic-dca-vwap-8-percent-1-4-1        Micro/Low-Range tp1/sl2   PF 1.122  n 374  max loss 4
 *   tactic-dca-sweep-40-percent-1-1-0.5    Wide tp32/sl15            PF 1.272  n 295  max loss 5
 *   tactic-dca-sweep-20-atr-1-11-0.5       Micro tp6/sl2             PF 1.162  n 208  max loss 5
 */
export const DEFAULT_RANGES = ["Micro", "Minimal", "Short", "Normal", "Long", "Wide", "Low-Range"] as const
export const DEFAULT_TYPES = ["Tactic"] as const
export const DEFAULT_TACTIC_PICK = [
  "rsi-reclaim-21-15",
  "tactic-dca-vwap-8-percent-1-4-1",
  "tactic-dca-sweep-8-percent-0.5-8-1",
  "tactic-dca-sweep-40-percent-0.5-10-0.5",
  "tactic-dca-sweep-20-atr-1-11-0.5",
  "tactic-dca-sweep-20-atr-1-11-0.25",
  "tactic-dca-sweep-40-percent-1-1-0.5",
] as const
export const DEFAULT_INVERSE_PICK = [] as const
/** Kept selectable. It does not clear the 60-day streak gate, so it is not a default type. */
export const DEFAULT_SIGNALS_PICK = ["sig-r-capit-s"] as const
/** source|range|tpStep|slStep. Empty means the cartesian grid; the default runtime uses this list. */
export const DEFAULT_WINNING_PAIRS = [
  "tactic-dca-sweep-8-percent-0.5-8-1|Long|22|10",
  "tactic-dca-sweep-8-percent-0.5-8-1|Long|24|10",
  "tactic-dca-sweep-8-percent-0.5-8-1|Long|30|14",
  "tactic-dca-sweep-40-percent-1-1-0.5|Long|30|14",
  "tactic-dca-vwap-8-percent-1-4-1|Low-Range|1|2",
  "tactic-dca-sweep-8-percent-0.5-8-1|Low-Range|1|2",
  "rsi-reclaim-21-15|Low-Range|1|2",
  "tactic-dca-sweep-40-percent-0.5-10-0.5|Low-Range|1|2",
  "tactic-dca-sweep-20-atr-1-11-0.5|Low-Range|6|2",
  "tactic-dca-sweep-20-atr-1-11-0.25|Low-Range|6|2",
  "tactic-dca-vwap-8-percent-1-4-1|Micro|1|2",
  "tactic-dca-sweep-8-percent-0.5-8-1|Micro|1|2",
  "rsi-reclaim-21-15|Micro|1|2",
  "tactic-dca-sweep-40-percent-0.5-10-0.5|Micro|1|2",
  "tactic-dca-sweep-20-atr-1-11-0.5|Micro|6|2",
  "tactic-dca-sweep-20-atr-1-11-0.25|Micro|6|2",
  "tactic-dca-sweep-20-atr-1-11-0.5|Minimal|8|3",
  "tactic-dca-sweep-20-atr-1-11-0.5|Minimal|9|3",
  "tactic-dca-sweep-20-atr-1-11-0.5|Minimal|10|3",
  "tactic-dca-sweep-20-atr-1-11-0.25|Minimal|10|4",
  "tactic-dca-sweep-20-atr-1-11-0.25|Normal|20|8",
  "tactic-dca-sweep-20-atr-1-11-0.25|Short|13|4",
  "tactic-dca-sweep-40-percent-1-1-0.5|Wide|32|15",
] as const
