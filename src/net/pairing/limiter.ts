/**
 * Rate limits for pairing, driven by the caller's clock (tests move it by hand).
 *
 * - `createAttemptLimiter`: at most `max` attempts in any `windowMs` (a sliding window over the
 *   times of the attempts, not fixed buckets, so two bursts cannot straddle a boundary). An attempt
 *   that ended well can be refunded.
 * - `createFloodGate`: a token bucket that bounds how much work strangers can make this computer do
 *   per second, whatever they send.
 *
 * A clock that jumps backwards never frees attempts early: times in the future are pulled back to
 * "now", so they still take a full window to expire.
 */

/** A sliding-window attempt limiter. */
export interface AttemptLimiter {
  /** True when an attempt would be allowed at `now`. Changes nothing. */
  canTake(now: number): boolean;
  /** Records an attempt at `now` and returns its token, or null when the limit is reached. */
  take(now: number): number | null;
  /** Takes an attempt back (it succeeded, so it was not a wrong guess). */
  refund(token: number): void;
  /** Attempts counted at `now`. */
  used(now: number): number;
  /** When the next attempt is allowed: `now` if one is allowed already. */
  freeAt(now: number): number;
}

/** A limiter of `max` attempts per `windowMs`. */
export function createAttemptLimiter(options: { readonly max: number; readonly windowMs: number }): AttemptLimiter {
  const { max, windowMs } = options;
  if (!Number.isInteger(max) || max < 1) throw new RangeError('an attempt limit must be a whole number of at least 1');
  if (!Number.isFinite(windowMs) || windowMs <= 0) throw new RangeError('an attempt window must be a positive time');
  /** Oldest first. */
  let taken: { readonly token: number; at: number }[] = [];
  let nextToken = 1;

  const settle = (now: number): void => {
    for (const entry of taken) if (entry.at > now) entry.at = now;
    taken = taken.filter((entry) => now - entry.at < windowMs);
  };

  return {
    canTake(now) {
      settle(now);
      return taken.length < max;
    },
    take(now) {
      settle(now);
      if (taken.length >= max) return null;
      const token = nextToken++;
      taken.push({ token, at: now });
      return token;
    },
    refund(token) {
      taken = taken.filter((entry) => entry.token !== token);
    },
    used(now) {
      settle(now);
      return taken.length;
    },
    freeAt(now) {
      settle(now);
      if (taken.length < max) return now;
      // The slot that opens first belongs to the oldest attempt still counted.
      return taken[taken.length - max]!.at + windowMs;
    },
  };
}

/** A token bucket: `perSecond` passes a second, bursts up to `perSecond`. */
export interface FloodGate {
  /** True when one more unit of work may be done at `now` (and counts it). */
  pass(now: number): boolean;
}

/** A gate that lets `perSecond` through each second. */
export function createFloodGate(perSecond: number): FloodGate {
  if (!Number.isFinite(perSecond) || perSecond < 1) throw new RangeError('a flood limit must be at least 1 a second');
  let tokens = perSecond;
  let last: number | undefined;
  return {
    pass(now) {
      if (last !== undefined && now > last) tokens = Math.min(perSecond, tokens + ((now - last) * perSecond) / 1000);
      last = last === undefined ? now : Math.max(last, now);
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}
