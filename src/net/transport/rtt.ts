/**
 * Round-trip time and the retransmit timeout, after RFC 6298: a smoothed mean (gain 1/8), a smoothed
 * deviation (gain 1/4), and a timeout of mean + 4 × deviation between a floor and a ceiling.
 *
 * A sample is the time from sending a packet to the first ack that names it as the newest packet the
 * peer has seen, less the time the peer says it held that packet before answering (`ackDelay`).
 * Samples that make no sense are dropped, as GGRS learnt to (report 05 §4.6): negative ones, ones a
 * lying ack delay would turn negative, and ones longer than `MAX_RTT_SAMPLE_MS`.
 *
 * The token bucket below is unrelated; the two share a file because both are small pieces of timing
 * arithmetic that take their time from the caller.
 */

/** A round trip longer than this is not a measurement of the link. */
export const MAX_RTT_SAMPLE_MS = 10_000;

/** Smoothed round-trip time of one connection, and the retransmit timeout that follows from it. */
export class RttEstimator {
  /** Smoothed round-trip time, ms; undefined before the first sample. */
  srtt: number | undefined = undefined;
  /** Smoothed deviation of the round-trip time, ms. */
  rttvar = 0;
  /** The most recent sample, ms. */
  latest: number | undefined = undefined;
  /** The smallest sample seen, ms. */
  min: number | undefined = undefined;
  /** Samples taken. */
  samples = 0;
  /** Samples refused as nonsense. */
  rejected = 0;

  /**
   * Feeds one measurement: `elapsedMs` from send to ack, `ackDelayMs` as the peer reported it.
   * Returns false when the sample was refused.
   */
  sample(elapsedMs: number, ackDelayMs: number): boolean {
    if (!Number.isFinite(elapsedMs) || !Number.isFinite(ackDelayMs) || elapsedMs < 0 || ackDelayMs < 0 || ackDelayMs > elapsedMs || elapsedMs - ackDelayMs > MAX_RTT_SAMPLE_MS) {
      this.rejected++;
      return false;
    }
    const rtt = elapsedMs - ackDelayMs;
    this.latest = rtt;
    this.min = this.min === undefined ? rtt : Math.min(this.min, rtt);
    if (this.srtt === undefined) {
      this.srtt = rtt;
      this.rttvar = rtt / 2;
    } else {
      this.rttvar = 0.75 * this.rttvar + 0.25 * Math.abs(this.srtt - rtt);
      this.srtt = 0.875 * this.srtt + 0.125 * rtt;
    }
    this.samples++;
    return true;
  }

  /**
   * The retransmit timeout: how long to wait for an ack before sending a piece again. `ackDelayMs` is
   * how long the peer may hold an ack; it is added because the ack cannot arrive sooner than that.
   */
  rto(initialMs: number, minMs: number, maxMs: number, ackDelayMs: number): number {
    const base = this.srtt === undefined ? initialMs : this.srtt + 4 * this.rttvar + ackDelayMs;
    return Math.min(maxMs, Math.max(minMs, base));
  }
}

/**
 * A token bucket: `burst` tokens at most, refilled at `ratePerSec`. Used to pace what we send and to
 * cap what we accept from a peer. Time comes from the caller, so it is exact under a virtual clock.
 */
export class TokenBucket {
  private tokens: number;
  private last: number;
  private readonly perMs: number;
  private readonly burst: number;

  constructor(ratePerSec: number, burst: number, now: number) {
    this.perMs = ratePerSec / 1000;
    this.burst = burst;
    this.tokens = burst;
    this.last = now;
  }

  private refill(now: number): void {
    if (now > this.last) {
      this.tokens = Math.min(this.burst, this.tokens + (now - this.last) * this.perMs);
      this.last = now;
    }
  }

  /** Takes one token if there is one. */
  take(now: number): boolean {
    this.refill(now);
    if (this.tokens < FULL_TOKEN) return false;
    this.tokens = Math.max(0, this.tokens - 1);
    return true;
  }

  /** True when a token is there to take. */
  ready(now: number): boolean {
    this.refill(now);
    return this.tokens >= FULL_TOKEN;
  }

  /**
   * Milliseconds until the next token (0 when one is there). Never a wait so short that adding it to
   * a large clock reading would change nothing: a caller that sleeps this long always makes progress.
   */
  wait(now: number): number {
    this.refill(now);
    return this.tokens >= FULL_TOKEN ? 0 : Math.max(MIN_BUCKET_WAIT_MS, (1 - this.tokens) / this.perMs);
  }
}

/** A token counts as whole from here: refilling in many small steps must not leave it a rounding error short. */
const FULL_TOKEN = 1 - 1e-9;
/** The shortest wait a bucket reports, ms. */
const MIN_BUCKET_WAIT_MS = 0.01;
