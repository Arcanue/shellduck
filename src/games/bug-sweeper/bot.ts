/**
 * The Bug Sweeper autopilot (the attract preview, golden replays and soak runs): it deduces what it
 * can, walks the cursor there one tile at a time like a player would, and only guesses when the
 * board leaves no sure move.
 *
 * - Easy reads one number at a time (a number whose missing bugs equal its covered neighbours flags
 *   them all; a number with all its flags chords) and guesses blind.
 * - Normal adds the subset rule between two numbers (the covered neighbours of one inside the
 *   other's: the difference holds exactly the difference of their missing bugs).
 * - Hard also guesses where a bug is least likely by the numbers around each tile.
 *
 * Pure in the state (the host's `rng` is not needed: guesses are ranked deterministically), so the
 * target stays put while the cursor walks to it. Plans are cached per board object (boards are
 * replaced, never changed, by every action), which is a memo, not state.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { COVERED, FLAGGED, REVEALED, neighbors, type Board } from './logic.js';
import { RETRY_DELAY, type CellOp, type SweepGame, type SweepInput } from './module-state.js';

/** One sure (or guessed) move. */
export interface Plan {
  readonly cell: number;
  readonly op: CellOp;
  /** True when no deduction backs it. */
  readonly guess: boolean;
}

/** Steps between two cursor moves, and before an operation, per level. */
export const BOT_PACE: Readonly<Record<BotLevel, { readonly move: number; readonly act: number }>> = Object.freeze({
  easy: Object.freeze({ move: 3, act: 14 }),
  normal: Object.freeze({ move: 2, act: 8 }),
  hard: Object.freeze({ move: 1, act: 4 }),
});

/** Steps an attract match lingers on an ended board before the next. */
export const ATTRACT_LINGER = RETRY_DELAY + 50;

const cache: Record<BotLevel, WeakMap<Board, readonly Plan[]>> = { easy: new WeakMap(), normal: new WeakMap(), hard: new WeakMap() };

/** `GameModule.bot`: the next input for the local seat of an autopiloted match, or null. */
export function sweepBot(state: SweepGame, player: number, level: BotLevel, _rng?: Rng): SweepInput | null {
  if (player !== 0 || state.paused) return null;
  const pace = BOT_PACE[level] ?? BOT_PACE.normal;
  if (state.phase === 'menu') return state.sinceAction >= pace.act * 2 ? { kind: 'reveal' } : null;
  if (state.phase === 'over') return state.attract && state.overFrames >= ATTRACT_LINGER ? { kind: 'new' } : null;
  const b = state.board;
  const plan = planFor(b, level, state.cursor);
  if (plan === undefined) return null;
  const cx = state.cursor % b.w;
  const cy = Math.floor(state.cursor / b.w);
  const tx = plan.cell % b.w;
  const ty = Math.floor(plan.cell / b.w);
  if (cx !== tx || cy !== ty) {
    if (state.sinceAction < pace.move) return null;
    if (cx !== tx) return { kind: 'move', dir: tx < cx ? 'left' : 'right' };
    return { kind: 'move', dir: ty < cy ? 'up' : 'down' };
  }
  if (state.sinceAction < pace.act) return null;
  return plan.op === 'reveal' ? { kind: 'reveal' } : plan.op === 'flag' ? { kind: 'flag' } : { kind: 'chord' };
}

/** The move the bot goes for next: the sure move nearest the cursor, else its best guess. */
export function planFor(b: Board, level: BotLevel, cursor: number): Plan | undefined {
  if (b.status === 'won' || b.status === 'lost') return undefined;
  if (b.status === 'ready') return { cell: cursor, op: 'reveal', guess: false };
  let plans = cache[level].get(b);
  if (plans === undefined) {
    plans = sureMoves(b, level !== 'easy');
    if (plans.length === 0) {
      const g = guess(b, level);
      plans = g === undefined ? [] : [g];
    }
    cache[level].set(b, plans);
  }
  let best: Plan | undefined;
  let bestD = Infinity;
  const cx = cursor % b.w;
  const cy = Math.floor(cursor / b.w);
  for (const p of plans) {
    const d = Math.abs((p.cell % b.w) - cx) + Math.abs(Math.floor(p.cell / b.w) - cy);
    if (d < bestD || (d === bestD && best !== undefined && p.cell < best.cell)) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

interface Clue {
  readonly cell: number;
  /** Covered (unflagged) neighbours, ascending. */
  readonly open: readonly number[];
  /** Bugs among them. */
  readonly missing: number;
}

function cluesOf(b: Board): Clue[] {
  const out: Clue[] = [];
  for (let i = 0; i < b.state.length; i++) {
    if (b.state[i] !== REVEALED || b.adj[i] === 0) continue;
    let flags = 0;
    const open: number[] = [];
    for (const n of neighbors(b, i)) {
      if (b.state[n] === FLAGGED) flags++;
      else if (b.state[n] === COVERED) open.push(n);
    }
    if (open.length > 0) out.push({ cell: i, open, missing: b.adj[i]! - flags });
  }
  return out;
}

/** Every move the numbers prove safe (reveal, chord) or a bug (flag). */
export function sureMoves(b: Board, subsets: boolean): Plan[] {
  const clues = cluesOf(b);
  const flag = new Set<number>();
  const open = new Set<number>();
  const plans: Plan[] = [];
  for (const c of clues) {
    if (c.missing === c.open.length) for (const n of c.open) flag.add(n);
    else if (c.missing === 0) plans.push({ cell: c.cell, op: 'chord', guess: false });
  }
  if (subsets && plans.length === 0 && flag.size === 0) {
    const byCell = new Map<number, Clue>();
    for (const c of clues) byCell.set(c.cell, c);
    for (const a of clues) {
      const ax = a.cell % b.w;
      const ay = Math.floor(a.cell / b.w);
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (dx === 0 && dy === 0) continue;
          const x = ax + dx;
          const y = ay + dy;
          if (x < 0 || y < 0 || x >= b.w || y >= b.h) continue;
          const o = byCell.get(y * b.w + x);
          if (o === undefined || o.open.length <= a.open.length) continue;
          if (!a.open.every((n) => o.open.includes(n))) continue;
          const rest = o.open.filter((n) => !a.open.includes(n));
          const bugs = o.missing - a.missing;
          if (bugs === 0) for (const n of rest) open.add(n);
          else if (bugs === rest.length) for (const n of rest) flag.add(n);
        }
      }
    }
  }
  for (const n of flag) plans.push({ cell: n, op: 'flag', guess: false });
  for (const n of open) if (!flag.has(n)) plans.push({ cell: n, op: 'reveal', guess: false });
  return plans;
}

/** A guess when nothing is sure: by local odds (hard), else the first quiet tile in a seeded order. */
function guess(b: Board, level: BotLevel): Plan | undefined {
  const covered: number[] = [];
  for (let i = 0; i < b.state.length; i++) if (b.state[i] === COVERED) covered.push(i);
  if (covered.length === 0) return undefined;
  const flags = b.state.reduce((n, s) => n + (s === FLAGGED ? 1 : 0), 0);
  const density = Math.max(0, b.bugCount - flags) / covered.length;
  const odds = new Map<number, number>();
  for (const c of cluesOf(b)) {
    const p = c.missing / c.open.length;
    for (const n of c.open) odds.set(n, Math.max(odds.get(n) ?? 0, p));
  }
  let best = covered[0]!;
  let bestScore = Infinity;
  for (const i of covered) {
    // Easy and normal guess away from the numbers, in a scrambled but fixed order; hard weighs odds.
    const p = level === 'hard' ? (odds.get(i) ?? density) : odds.has(i) ? 1 : 0;
    const tie = ((i * 2654435761) >>> 0) / 0x100000000;
    const score = p + tie * 1e-6;
    if (score < bestScore) {
      best = i;
      bestScore = score;
    }
  }
  return { cell: best, op: 'reveal', guess: true };
}
