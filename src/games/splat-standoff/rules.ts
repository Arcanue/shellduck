/**
 * Splat Standoff's rules as pure functions (docs/research/04-game-catalog.md §2.2, "Tactical").
 *
 * Two ducks, five spots a side, cover with hit points in front of every spot. Each round both ducks
 * secretly choose a plan: where to be (stay, step to a neighbouring spot, or Dive anywhere further
 * away) and what to do there (Shoot a far spot, Brace, Reload or Lob; a Dive leaves no action).
 * Both plans resolve at once:
 *
 * - **Shoot** (1 pellet): the rival standing on the target is HIT (-1 feather) unless it Braces
 *   behind cover that still has hit points; then the shot is BLOCKED, the cover loses 1 hit point and
 *   the shooter knows somebody was there. Nobody on the target: a MISS.
 * - **Brace**: protects against Shoot while the cover at that spot has hit points left. Cover at 0
 *   is open: a Brace there protects nothing.
 * - **Reload**: pellets back to three.
 * - **Lob** (spends the Charge, no pellet): arcs over cover, so it hits the target spot even through
 *   a Brace; its spatter shows a rival standing next to the target without hurting it.
 * - **Charge**: a round ended with Brace or Reload earns one (at most one is held).
 *
 * **Information** is the heart of it. Shooting and lobbing show where you are; a duck that is hit,
 * blocked a shot or was spattered is shown too. A duck that Braced, Reloaded or Dove stays hidden; a
 * Dive shows only its direction. Pellets, the Charge and every cover's hit points are always
 * visible. What the two ducks know about each other is therefore common knowledge, and this module
 * keeps it as a bit mask of the spots each duck may be on (`masks`).
 *
 * Numbers the design left open, chosen here and checked by the self-play tests (bot.test.ts):
 * the Lob costs the Charge only; a Dive is any spot two or more away and earns no Charge; a Reload
 * needs an empty slot; a set ends at dusk after ROUND_LIMIT rounds (more feathers wins, level goes
 * to Last Feather); Last Feather is played on the middle three spots with one feather each, three
 * pellets, no Charge and no Brace, until exactly one duck is drenched.
 */

/** Spots per bank. */
export const SPOTS = 5;
/** Dry feathers (hit points) at the start of a set. */
export const FEATHERS = 3;
/** Pellets a duck holds at most, and after a Reload. */
export const PELLETS = 3;
/** Hit points of each cover at the start of a set. */
export const COVER_HP = 2;
/** Charges a duck holds at most. */
export const CHARGE_MAX = 1;
/** Rounds in a set before dusk ends it (not counting Last Feather rounds). */
export const ROUND_LIMIT = 8;
/** Sets needed to win the match (best of three). */
export const SETS_TO_WIN = 2;

/** What a duck does in a round. 'place' is the secret start spot of a set; 'dive' is a move with no action. */
export const ACTIONS = Object.freeze(['place', 'shoot', 'brace', 'reload', 'lob', 'dive'] as const);
export type ActionKind = (typeof ACTIONS)[number];

/** One duck's secret choice for a round. `target` is the far spot of a Shoot or Lob, else -1. */
export interface Plan {
  readonly spot: number;
  readonly action: ActionKind;
  readonly target: number;
}

/** One duck. `pos` is -1 until it has chosen its start spot. */
export interface Duck {
  feathers: number;
  pellets: number;
  charge: number;
  pos: number;
  /** Hit points of the cover in front of each of its five spots. */
  cover: number[];
}

/** The spots in play: all five, or the middle three in Last Feather. */
export interface Arena {
  readonly lo: number;
  readonly hi: number;
  readonly lastFeather: boolean;
}

export const FULL_ARENA: Arena = Object.freeze({ lo: 0, hi: SPOTS - 1, lastFeather: false });
export const LAST_ARENA: Arena = Object.freeze({ lo: 1, hi: 3, lastFeather: true });

export function arenaOf(lastFeather: boolean): Arena {
  return lastFeather ? LAST_ARENA : FULL_ARENA;
}

export function inArena(arena: Arena, spot: number): boolean {
  return Number.isInteger(spot) && spot >= arena.lo && spot <= arena.hi;
}

/** Bit mask of every spot in play. */
export function arenaMask(arena: Arena): number {
  let m = 0;
  for (let s = arena.lo; s <= arena.hi; s++) m |= 1 << s;
  return m;
}

/** The spots a mask holds, in order. */
export function spotsOf(mask: number): number[] {
  const out: number[] = [];
  for (let s = 0; s < SPOTS; s++) if ((mask & (1 << s)) !== 0) out.push(s);
  return out;
}

/** A duck at the start of a set (or of Last Feather): unplaced, full pellets, no Charge. */
export function freshDuck(arena: Arena): Duck {
  return {
    feathers: arena.lastFeather ? 1 : FEATHERS,
    pellets: PELLETS,
    charge: 0,
    pos: -1,
    cover: Array.from({ length: SPOTS }, () => (arena.lastFeather ? 0 : COVER_HP)),
  };
}

/** True when `plan` is something `duck` may do in `arena` (shape and ranges checked: plans can come from a peer). */
export function isLegalPlan(duck: Duck, arena: Arena, plan: Plan): boolean {
  if (plan === null || typeof plan !== 'object') return false;
  const { spot, action, target } = plan;
  if (!inArena(arena, spot)) return false;
  if (duck.pos < 0) return action === 'place' && target === -1;
  const reach = Math.abs(spot - duck.pos);
  switch (action) {
    case 'dive':
      return reach >= 2 && target === -1;
    case 'brace':
      return reach <= 1 && target === -1 && !arena.lastFeather;
    case 'reload':
      return reach <= 1 && target === -1 && duck.pellets < PELLETS;
    case 'shoot':
      return reach <= 1 && duck.pellets > 0 && inArena(arena, target);
    case 'lob':
      return reach <= 1 && duck.charge > 0 && inArena(arena, target);
    default:
      return false;
  }
}

/** Every legal plan, in a fixed order (by spot, then Brace, Reload, Shoot by target, Lob by target, Dive). */
export function legalPlans(duck: Duck, arena: Arena): Plan[] {
  const out: Plan[] = [];
  for (let spot = arena.lo; spot <= arena.hi; spot++) {
    if (duck.pos < 0) {
      out.push({ spot, action: 'place', target: -1 });
      continue;
    }
    if (Math.abs(spot - duck.pos) >= 2) {
      out.push({ spot, action: 'dive', target: -1 });
      continue;
    }
    if (!arena.lastFeather) out.push({ spot, action: 'brace', target: -1 });
    if (duck.pellets < PELLETS) out.push({ spot, action: 'reload', target: -1 });
    if (duck.pellets > 0) for (let t = arena.lo; t <= arena.hi; t++) out.push({ spot, action: 'shoot', target: t });
    if (duck.charge > 0) for (let t = arena.lo; t <= arena.hi; t++) out.push({ spot, action: 'lob', target: t });
  }
  return out;
}

/**
 * What a duck does when the planning timer runs out: stay and Brace. Where there is no Brace (Last
 * Feather) it Reloads, or fires at the middle spot when its pellets are full; an unplaced duck
 * starts on the middle spot.
 */
export function defaultPlan(duck: Duck, arena: Arena): Plan {
  const mid = (arena.lo + arena.hi) >> 1;
  if (duck.pos < 0) return { spot: mid, action: 'place', target: -1 };
  if (!arena.lastFeather) return { spot: duck.pos, action: 'brace', target: -1 };
  if (duck.pellets < PELLETS) return { spot: duck.pos, action: 'reload', target: -1 };
  return { spot: duck.pos, action: 'shoot', target: mid };
}

/** One byte for a plan (LAN reveals, replays): spot · 36 + action · 6 + (target + 1). */
export function planCode(plan: Plan): number {
  return plan.spot * 36 + ACTIONS.indexOf(plan.action) * 6 + (plan.target + 1);
}

/** The plan a byte stands for, or undefined when it is none. Legality is `isLegalPlan`'s business. */
export function planFromCode(code: number): Plan | undefined {
  if (!Number.isInteger(code) || code < 0 || code >= SPOTS * 36) return undefined;
  const action = ACTIONS[Math.floor(code / 6) % 6];
  const target = (code % 6) - 1;
  if (action === undefined || target >= SPOTS) return undefined;
  const aims = action === 'shoot' || action === 'lob';
  if (aims !== target >= 0) return undefined;
  return { spot: Math.floor(code / 36), action, target };
}

export function samePlan(a: Plan, b: Plan): boolean {
  return a.spot === b.spot && a.action === b.action && a.target === b.target;
}

/**
 * How a duck's own Shoot or Lob ended: 'hit'; 'blocked' (a Shoot into a Brace behind standing cover);
 * 'near' (a Lob whose spatter showed the rival next to the target); 'miss'; 'none' for no shot.
 */
export type ShotResult = 'none' | 'hit' | 'blocked' | 'near' | 'miss';

/** What two plans do to each other, before any bookkeeping. Index = seat. */
export interface Exchange {
  readonly result: [ShotResult, ShotResult];
  /** The seat lost a feather. */
  readonly hurt: [boolean, boolean];
  /** The seat's cover took a blocked shot. */
  readonly chipped: [boolean, boolean];
  /** The seat's spot became known to the rival. */
  readonly seen: [boolean, boolean];
}

/** Resolves two plans against each other. `cover[seat]` is that seat's cover before the round. */
export function exchange(plans: readonly [Plan, Plan], cover: readonly [readonly number[], readonly number[]]): Exchange {
  const result: [ShotResult, ShotResult] = ['none', 'none'];
  const hurt: [boolean, boolean] = [false, false];
  const chipped: [boolean, boolean] = [false, false];
  const seen: [boolean, boolean] = [false, false];
  for (let i = 0; i < 2; i++) {
    const j = 1 - i;
    const mine = plans[i]!;
    const theirs = plans[j]!;
    if (mine.action === 'shoot') {
      seen[i] = true;
      if (theirs.spot !== mine.target) result[i] = 'miss';
      else if (theirs.action === 'brace' && (cover[j]![theirs.spot] ?? 0) > 0) {
        result[i] = 'blocked';
        chipped[j] = true;
        seen[j] = true;
      } else {
        result[i] = 'hit';
        hurt[j] = true;
        seen[j] = true;
      }
    } else if (mine.action === 'lob') {
      seen[i] = true;
      const off = Math.abs(theirs.spot - mine.target);
      if (off === 0) {
        result[i] = 'hit';
        hurt[j] = true;
        seen[j] = true;
      } else if (off === 1) {
        result[i] = 'near';
        seen[j] = true;
      } else result[i] = 'miss';
    }
  }
  return { result, hurt, chipped, seen };
}

/** Where a duck may be after a step (stay or one spot over) from any spot of `mask`. */
export function stepSpread(mask: number, arena: Arena): number {
  return (mask | (mask << 1) | (mask >> 1)) & arenaMask(arena);
}

/** Where a duck may have surfaced after a Dive towards `dir` (-1 left, 1 right) from any spot of `mask`. */
export function diveSpread(mask: number, dir: number, arena: Arena): number {
  let out = 0;
  for (let p = 0; p < SPOTS; p++) {
    if ((mask & (1 << p)) === 0) continue;
    for (let t = arena.lo; t <= arena.hi; t++) if ((t - p) * dir >= 2) out |= 1 << t;
  }
  return out;
}

/** The public facts about one duck in one round. Nothing here tells where a hidden duck stands. */
export interface SideRecord {
  readonly action: ActionKind;
  /** The far spot of its Shoot or Lob, else -1. */
  readonly target: number;
  /** How its own Shoot or Lob ended. */
  readonly result: ShotResult;
  /** The spot it was seen on this round, or -1 when it stayed hidden. */
  readonly at: number;
  /** Direction of its Dive (-1 left, 1 right), else 0. */
  readonly dive: number;
  /** It lost a feather. */
  readonly hurt: boolean;
  /** Its cover took a blocked shot. */
  readonly chipped: boolean;
  /** The planning timer ran out on it (the plan was the default). */
  readonly late: boolean;
}

/** One resolved round, as both ducks saw it. */
export interface RoundRecord {
  readonly set: number;
  /** Round number within the set, from 1. */
  readonly round: number;
  readonly lastFeather: boolean;
  readonly sides: readonly [SideRecord, SideRecord];
}

/**
 * Applies both plans: moves the ducks, spends and earns pellets and the Charge, takes feathers and
 * cover hit points, and updates what each duck knows about the other (`masks[seat]` = the spots seat
 * may be on, as its rival sees it). Returns each side's public record. Plans must be legal.
 */
export function resolveRound(ducks: readonly [Duck, Duck], masks: [number, number], plans: readonly [Plan, Plan], arena: Arena, late: readonly [boolean, boolean] = [false, false]): [SideRecord, SideRecord] {
  if (plans[0].action === 'place' || plans[1].action === 'place') {
    for (let i = 0; i < 2; i++) {
      ducks[i]!.pos = plans[i]!.spot;
      masks[i] = arenaMask(arena);
    }
    const placed = (i: number): SideRecord => ({ action: 'place', target: -1, result: 'none', at: -1, dive: 0, hurt: false, chipped: false, late: late[i]! });
    return [placed(0), placed(1)];
  }
  const ex = exchange(plans, [ducks[0].cover, ducks[1].cover]);
  const out: SideRecord[] = [];
  for (let i = 0; i < 2; i++) {
    const duck = ducks[i]!;
    const plan = plans[i]!;
    const rival = plans[1 - i]!;
    const dive = plan.action === 'dive' ? Math.sign(plan.spot - duck.pos) : 0;
    let mask = dive !== 0 ? diveSpread(masks[i]!, dive, arena) : stepSpread(masks[i]!, arena);
    duck.pos = plan.spot;
    if (plan.action === 'shoot') duck.pellets--;
    else if (plan.action === 'lob') duck.charge--;
    else if (plan.action === 'reload') duck.pellets = PELLETS;
    if (plan.action === 'brace' || plan.action === 'reload') duck.charge = Math.min(CHARGE_MAX, duck.charge + 1);
    if (ex.hurt[i]) duck.feathers--;
    if (ex.chipped[i]) duck.cover[duck.pos] = Math.max(0, duck.cover[duck.pos]! - 1);
    if (ex.seen[i]) mask = 1 << duck.pos;
    // A shot or a lob that found nobody rules its target out; a lob with no spatter, the spots beside it too.
    else if (rival.action === 'shoot') mask &= ~(1 << rival.target);
    else if (rival.action === 'lob') mask &= ~((1 << rival.target) | (1 << (rival.target + 1)) | ((1 << rival.target) >> 1));
    masks[i] = mask;
    out.push({ action: plan.action, target: plan.target, result: ex.result[i]!, at: ex.seen[i] ? duck.pos : -1, dive, hurt: ex.hurt[i]!, chipped: ex.chipped[i]!, late: late[i]! });
  }
  return [out[0]!, out[1]!];
}

/** How a set stands after a round. */
export type SetVerdict =
  | { readonly kind: 'continue' }
  | { readonly kind: 'won'; readonly winner: number; readonly reason: 'drenched' | 'dusk' }
  | { readonly kind: 'last-feather'; readonly reason: 'both-drenched' | 'dusk-level' };

/**
 * Judges the set after `round` rounds in `arena`: a duck with no feathers is drenched and the other
 * wins; both drenched at once go to Last Feather (again, when it happens there); at dusk the duck
 * with more feathers wins and level feathers go to Last Feather. Last Feather has no dusk.
 */
export function judgeSet(ducks: readonly [Duck, Duck], round: number, arena: Arena): SetVerdict {
  const a = ducks[0].feathers;
  const b = ducks[1].feathers;
  if (a <= 0 && b <= 0) return { kind: 'last-feather', reason: 'both-drenched' };
  if (a <= 0) return { kind: 'won', winner: 1, reason: 'drenched' };
  if (b <= 0) return { kind: 'won', winner: 0, reason: 'drenched' };
  if (!arena.lastFeather && round >= ROUND_LIMIT) {
    if (a === b) return { kind: 'last-feather', reason: 'dusk-level' };
    return { kind: 'won', winner: a > b ? 0 : 1, reason: 'dusk' };
  }
  return { kind: 'continue' };
}
