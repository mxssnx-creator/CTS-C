export const MIN_WARMUP_CANDLES = 100
export const MAX_WARMUP_CANDLES = 90 * 1440
// Use the full available warm-up by default so stage evaluation has more
// historical closes before a lane can advance toward execution.
export const DEFAULT_WARMUP_CANDLES = MAX_WARMUP_CANDLES

export function validWarmupCount(count) {
  return Number.isInteger(count) && count >= MIN_WARMUP_CANDLES && count <= MAX_WARMUP_CANDLES
}
