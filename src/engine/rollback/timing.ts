/**
 * Latency arithmetic for the rollback session: a smoothed round-trip estimate per peer, the input
 * delay that estimate recommends, and the frame advantage that keeps two peers from drifting apart.
 * Pure functions and one tiny estimator; none of it touches the simulation.
 */

/** Round trips above this are measurement errors, not a LAN (GGRS's "absurd RTT" check). */
export const MAX_RTT_MS = 2000;
/** An echo held longer than this says nothing precise about the path. */
export const MAX_ECHO_HOLD_MS = 1000;

/** A smoothed round-trip time, the way TCP keeps one (RFC 6298: gain 1/8, deviation gain 1/4). */
export interface RttEstimator {
  /** Feeds one sample in ms. Negative, non-finite and absurd samples are ignored; returns whether it counted. */
  sample(ms: number): boolean;
  /** Smoothed round trip in ms, undefined before the first sample. */
  readonly rttMs: number | undefined;
  /** Smoothed deviation in ms (jitter). */
  readonly deviationMs: number;
  /** Samples accepted. */
  readonly samples: number;
}

export function createRttEstimator(): RttEstimator {
  let rtt: number | undefined;
  let deviation = 0;
  let samples = 0;
  return {
    sample(ms) {
      if (!(Number.isFinite(ms) && ms >= 0 && ms <= MAX_RTT_MS)) return false;
      if (rtt === undefined) {
        rtt = ms;
        deviation = ms / 2;
      } else {
        deviation += (Math.abs(ms - rtt) - deviation) / 4;
        rtt += (ms - rtt) / 8;
      }
      samples++;
      return true;
    },
    get rttMs() {
      return rtt;
    },
    get deviationMs() {
      return deviation;
    },
    get samples() {
      return samples;
    },
  };
}

/**
 * The round trip a packet's echo fields measure: we sent at `echoTime` (our clock), the peer held it
 * for `echoHold` ms, and its answer was read at `now`. Undefined when there is no echo, the hold is
 * too long to be precise, or the result is impossible (a clock that jumped, a forged echo).
 */
export function rttFromEcho(now: number, echoTime: number, echoHold: number, noEcho: number): number | undefined {
  if (echoTime === noEcho || echoHold > MAX_ECHO_HOLD_MS) return undefined;
  // Both are uint32 millisecond counters: the difference survives a wrap.
  const elapsed = ((now >>> 0) - echoTime) >>> 0;
  const rtt = elapsed - echoHold;
  return rtt >= 0 && rtt <= MAX_RTT_MS ? rtt : undefined;
}

/**
 * The input delay for a measured round trip. A local input sampled at frame f is applied at
 * `f + delay`; when the delay covers the one-way trip the peer has it before it simulates that frame
 * and nothing is rolled back. Half the round trip, rounded up to whole frames (a tenth of a frame of
 * slack keeps a round trip of exactly two frames at delay 1), clamped to `min..max`. Spikes are left
 * to prediction: the estimate is smoothed, and the delay follows it with hysteresis.
 */
export function recommendInputDelay(rttMs: number | undefined, simHz: number, min: number, max: number): number {
  if (rttMs === undefined) return min;
  const frames = (rttMs / 2) * (simHz / 1000);
  return Math.max(min, Math.min(max, Math.ceil(frames - 0.1)));
}

/**
 * How many frames we run ahead of a peer (negative: behind). `remoteFrame` is the frame count in the
 * peer's last packet, read `sinceMs` ago after travelling half a round trip; the peer has kept
 * ticking since, so its frame now is estimated that much further on.
 */
export function localAdvantage(localFrame: number, remoteFrame: number, sinceMs: number, rttMs: number | undefined, simHz: number): number {
  const elapsedMs = Math.max(0, sinceMs) + (rttMs ?? 0) / 2;
  return localFrame - (remoteFrame + (elapsedMs * simHz) / 1000);
}

/**
 * The skew to correct: half the difference between how far ahead we think we are and how far ahead
 * the peer thinks it is. An error both sides share (the round-trip estimate) cancels out; only the
 * peer that is really ahead gets a positive number and waits (GGPO's time sync).
 */
export function frameSkew(localAdvantageFrames: number, remoteAdvantageFrames: number): number {
  return (localAdvantageFrames - remoteAdvantageFrames) / 2;
}
