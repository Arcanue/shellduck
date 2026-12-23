/**
 * The probability side of Quack Bluff: how likely a bid is, given only what one player can see (their
 * own dice and how many dice everybody else holds). Exact binomial sums, no sampling, so the numbers
 * the bots act on and the numbers an agent seat is shown are the same and testable against hand
 * values.
 *
 * Unknown dice are independent fair dice. A die matches a bid on face f with probability 1/6, or 1/3
 * with wild ones (the face or a 1) when f is not 1. `chanceAtLeast` is P(X ≥ k) and `chanceExactly`
 * is P(X = k) for X ~ Binomial(n, p).
 *
 * The opponent model (bot.ts) skews the unknown dice per opponent: an opponent who bid a face this
 * round is more likely to hold it. That needs a sum of binomials with different p, so `matchDist`
 * builds the exact distribution by convolution (at most 30 unknown dice: cheap).
 */

import type { Bid, Rules } from './rules.js';
import { countMatching } from './rules.js';

/** n choose k as a float (exact for the sizes here: n ≤ 30). */
export function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  const kk = Math.min(k, n - k);
  for (let i = 1; i <= kk; i++) r = (r * (n - kk + i)) / i;
  return r;
}

/** P(X = k) for X ~ Binomial(n, p). */
export function binomialPmf(n: number, k: number, p: number): number {
  if (k < 0 || k > n) return 0;
  return choose(n, k) * p ** k * (1 - p) ** (n - k);
}

/** P(X ≥ k) for X ~ Binomial(n, p): 1 when k ≤ 0, 0 when k > n. */
export function binomialAtLeast(n: number, k: number, p: number): number {
  if (k <= 0) return 1;
  if (k > n) return 0;
  let s = 0;
  for (let x = k; x <= n; x++) s += binomialPmf(n, x, p);
  return Math.min(1, s);
}

/** Chance that one unknown die counts toward a bid on `face`. */
export function matchChance(face: number, rules: Pick<Rules, 'wild'>): number {
  return rules.wild && face !== 1 ? 1 / 3 : 1 / 6;
}

/**
 * P(bid stands) for a player who sees `own` dice and knows `unknown` dice are hidden elsewhere: the
 * own matches count for sure, the rest is a binomial over the unknown dice.
 */
export function chanceAtLeast(bid: Bid, own: readonly number[], unknown: number, rules: Pick<Rules, 'wild'>): number {
  const need = bid.qty - countMatching(own, bid.face, rules);
  return binomialAtLeast(unknown, need, matchChance(bid.face, rules));
}

/** P(the count is exactly the bid) from the same point of view (the exact call). */
export function chanceExactly(bid: Bid, own: readonly number[], unknown: number, rules: Pick<Rules, 'wild'>): number {
  const need = bid.qty - countMatching(own, bid.face, rules);
  return binomialPmf(unknown, need, matchChance(bid.face, rules));
}

/**
 * The exact distribution of matches among hidden dice held in groups with their own match chance
 * (`groups[i]` dice, each matching with `chances[i]`): index k holds P(matches = k).
 */
export function matchDist(groups: readonly number[], chances: readonly number[]): number[] {
  let dist = [1];
  groups.forEach((n, i) => {
    const p = Math.min(1, Math.max(0, chances[i]!));
    for (let d = 0; d < n; d++) {
      const next = new Array<number>(dist.length + 1).fill(0);
      for (let k = 0; k < dist.length; k++) {
        next[k]! += dist[k]! * (1 - p);
        next[k + 1]! += dist[k]! * p;
      }
      dist = next;
    }
  });
  return dist;
}

/** P(X ≥ k) from a distribution made by `matchDist`. */
export function distAtLeast(dist: readonly number[], k: number): number {
  if (k <= 0) return 1;
  let s = 0;
  for (let x = k; x < dist.length; x++) s += dist[x]!;
  return Math.min(1, s);
}

/** P(X = k) from a distribution made by `matchDist`. */
export function distExactly(dist: readonly number[], k: number): number {
  return k < 0 || k >= dist.length ? 0 : dist[k]!;
}

/** The expected number of matching dice on the table for a player who sees `own`. */
export function expectedCount(face: number, own: readonly number[], unknown: number, rules: Pick<Rules, 'wild'>): number {
  return countMatching(own, face, rules) + unknown * matchChance(face, rules);
}
