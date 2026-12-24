/**
 * Pause before the next status request. The answer covers every Set, so with several hundred thousand Sets it takes over a second in
 * which nothing else runs. Waiting ten times the last duration keeps the load under a tenth; small setups stay at five seconds.
 * @param {number} lastMs duration of the previous request
 */
export const pollPause = lastMs => Math.min(60_000, Math.max(5000, 10 * lastMs))
