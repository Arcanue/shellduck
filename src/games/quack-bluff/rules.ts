/**
 * Quack Bluff's rules, as pure functions over plain numbers (no state, no RNG): what a raise is, how
 * a call is counted and who loses, who starts the next round. The step (module-state.ts), the bots,
 * the agent seat and the bid wheel all ask these, so a rule lives in exactly one place.
 *
 * The game (liar's dice, a traditional game; report 04 §5.5):
 * - 2 to 6 players, each with `startDice` dice (default 5) hidden under a cup.
 * - Every round all players roll. The starter opens with a bid, "four 5s": at least four dice on
 *   the whole table show a 5. Players in turn (clockwise = rising seat numbers, skipping players with
 *   no dice) either **raise** the bid or call **Bluff!** on the player before them.
 * - On a call every cup lifts and the matching dice are counted. When there are at least as many
 *   as bid, the bid stands and the caller loses a die; otherwise the bidder loses a die.
 * - A player with no dice is out. The last player with dice wins the match.
 * - The loser of a die starts the next round (the next player still in, when the loser just went out).
 *
 * Variants (match options, both on by default):
 * - `wild` (wild ones): a 1 counts as every face. Bids on 1s count only 1s and use the halving rule:
 *   from a bid on another face to 1s, at least half the quantity (rounded up); from 1s back to
 *   another face, more than double (2q + 1). A round may not open on 1s. With `wild` off, 1s are an
 *   ordinary face, the lowest.
 * - `exact` (the exact call, "Spot on!"): instead of raising or calling, the player to move may claim
 *   the bid is exactly right. When the count equals the quantity, the claimer gets a die back (never
 *   above `startDice`); otherwise the claimer loses a die. Either way the claimer starts the next
 *   round (the next player still in, when they just went out).
 *
 * A raise (both variants): a higher quantity of any face, or the same quantity of a higher face. A
 * bid can never name more dice than are on the table.
 */

/** A bid: at least `qty` dice on the table show `face` (1–6). */
export interface Bid {
  readonly qty: number;
  readonly face: number;
}

/** The variants a match is played with (see the file comment). */
export interface Rules {
  readonly wild: boolean;
  readonly exact: boolean;
  /** Dice each player starts with, 1–5. */
  readonly startDice: number;
}

export const DEFAULT_RULES: Rules = Object.freeze({ wild: true, exact: true, startDice: 5 });

/** Fewest and most players at a table. */
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;
/** Most dice a player can hold. */
export const MAX_DICE = 5;

/** True when `b` is a well-formed bid for a table of `total` dice (any face, 1 ≤ qty ≤ total). */
export function isBidShape(b: Bid, total: number): boolean {
  return Number.isInteger(b.qty) && Number.isInteger(b.face) && b.face >= 1 && b.face <= 6 && b.qty >= 1 && b.qty <= total;
}

/**
 * The smallest quantity of `face` that raises `prev` (or opens a round, when `prev` is null), or
 * undefined when no bid on that face can (an opening on 1s with wild ones). May exceed the table:
 * callers compare it with the dice in play.
 */
export function minQty(prev: Bid | null, face: number, rules: Pick<Rules, 'wild'>): number | undefined {
  if (face < 1 || face > 6) return undefined;
  if (prev === null) return rules.wild && face === 1 ? undefined : 1;
  if (rules.wild) {
    if (prev.face !== 1 && face === 1) return Math.ceil(prev.qty / 2);
    if (prev.face === 1 && face !== 1) return prev.qty * 2 + 1;
    if (prev.face === 1 && face === 1) return prev.qty + 1;
  }
  return face > prev.face ? prev.qty : prev.qty + 1;
}

/** True when `next` is a legal bid after `prev` (null: the opening bid) on a table of `total` dice. */
export function isRaise(prev: Bid | null, next: Bid, total: number, rules: Pick<Rules, 'wild'>): boolean {
  if (!isBidShape(next, total)) return false;
  const min = minQty(prev, next.face, rules);
  return min !== undefined && next.qty >= min;
}

/** Every legal bid after `prev`, face by face (1 to 6) and quantity upwards. */
export function legalBids(prev: Bid | null, total: number, rules: Pick<Rules, 'wild'>): Bid[] {
  const out: Bid[] = [];
  for (let face = 1; face <= 6; face++) {
    const min = minQty(prev, face, rules);
    if (min === undefined) continue;
    for (let qty = Math.max(1, min); qty <= total; qty++) out.push({ qty, face });
  }
  return out;
}

/**
 * A total order on bids for display and the wheel ("how big is this bid"): with wild ones `q` 1s
 * sort just above `2q` 6s (which they may raise) and below `2q + 1` 2s (the least that raises them).
 */
export function bidRank(b: Bid, rules: Pick<Rules, 'wild'>): number {
  if (rules.wild) return b.face === 1 ? b.qty * 14 + 6.5 : b.qty * 7 + b.face;
  return b.qty * 7 + b.face;
}

/** True when a die showing `die` counts toward a bid on `face`. */
export function dieMatches(die: number, face: number, rules: Pick<Rules, 'wild'>): boolean {
  return die === face || (rules.wild && die === 1 && face !== 1);
}

/** How many of `dice` count toward a bid on `face`. */
export function countMatching(dice: readonly number[], face: number, rules: Pick<Rules, 'wild'>): number {
  let n = 0;
  for (const d of dice) if (dieMatches(d, face, rules)) n++;
  return n;
}

/** How many dice on the whole table (every player's `dice`) count toward a bid on `face`. */
export function countTable(hands: readonly (readonly number[])[], face: number, rules: Pick<Rules, 'wild'>): number {
  let n = 0;
  for (const h of hands) n += countMatching(h, face, rules);
  return n;
}

/** What a call settles. */
export interface CallOutcome {
  /** Matching dice on the table. */
  readonly count: number;
  /** True when the bid stood (count ≥ qty for Bluff!, count = qty for an exact call). */
  readonly bidStood: boolean;
  /** The seat that loses a die, or -1 (a right exact call loses nobody a die). */
  readonly loser: number;
  /** The seat that gains a die back (a right exact call), or -1. */
  readonly gainer: number;
}

/** Settles a Bluff! call by `caller` on `bidder`'s `bid`. */
export function settleBluff(hands: readonly (readonly number[])[], bid: Bid, bidder: number, caller: number, rules: Pick<Rules, 'wild'>): CallOutcome {
  const count = countTable(hands, bid.face, rules);
  const bidStood = count >= bid.qty;
  return { count, bidStood, loser: bidStood ? caller : bidder, gainer: -1 };
}

/**
 * Settles an exact call by `caller` on `bid`. A right call gains the caller a die (`gainer`, -1 when
 * they already hold `startDice`); a wrong one loses them one.
 */
export function settleExact(hands: readonly (readonly number[])[], bid: Bid, caller: number, rules: Rules): CallOutcome {
  const count = countTable(hands, bid.face, rules);
  const right = count === bid.qty;
  if (!right) return { count, bidStood: false, loser: caller, gainer: -1 };
  return { count, bidStood: true, loser: -1, gainer: (hands[caller]?.length ?? 0) < rules.startDice ? caller : -1 };
}

/** The next seat after `from` (clockwise, wrapping) whose die count is above 0, or -1 when none. */
export function nextAlive(counts: readonly number[], from: number): number {
  const n = counts.length;
  for (let k = 1; k <= n; k++) {
    const s = (((from + k) % n) + n) % n;
    if (counts[s]! > 0) return s;
  }
  return -1;
}

/** The seat that starts the next round: `seat` itself if it still has dice, else the next one in. */
export function starterAfter(counts: readonly number[], seat: number): number {
  return counts[seat]! > 0 ? seat : nextAlive(counts, seat);
}

/** Seats still in (holding dice). */
export function aliveSeats(counts: readonly number[]): number[] {
  const out: number[] = [];
  counts.forEach((c, i) => {
    if (c > 0) out.push(i);
  });
  return out;
}

/** The winner when only one player has dice left, else -1. */
export function matchWinner(counts: readonly number[]): number {
  const alive = aliveSeats(counts);
  return alive.length === 1 ? alive[0]! : -1;
}

const NUMBER_WORDS: readonly string[] = Object.freeze(['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']);

/** A bid in words: "four 5s", "one 3", "fourteen 6s" (digits above twelve: "14 6s"). */
export function bidWords(b: Bid): string {
  const n = NUMBER_WORDS[b.qty] ?? String(b.qty);
  return `${n} ${b.face}${b.qty === 1 ? '' : 's'}`;
}
