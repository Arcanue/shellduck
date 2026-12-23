/**
 * Block Drop's bot: a placement planner for the picker preview, golden replays and tests.
 *
 * For the falling piece it tries every turn and every column reachable from where the piece is
 * (turn first, then slide, then drop), scores the pond each placement leaves (rows cleared, holes,
 * height, bumpiness, deep wells), and steers towards the best one, one input per step:
 * - **hard** moves every step and drops at once;
 * - **normal** moves every third step and drops at once;
 * - **easy** moves every sixth step, lets the piece sink on its own, and now and then settles for its
 *   second-best placement.
 * The plan is a pure function of the pond and the piece, so the bot never needs memory of its own;
 * the easy bot's slips come from a hash of the run and the piece number, not from the host's rng,
 * so a plan is the same however often it is asked for.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { INPUT, type BlockDropInput } from './module-keymap.js';
import type { BlockDropGame } from './module-state.js';
import { POND_H, POND_W, collides, landingY, shape, type Piece, type PondRules } from './rules.js';

/** A placement: the turn and column to reach, and how good the pond looks after it. */
export interface Plan {
  readonly rot: number;
  readonly x: number;
  readonly score: number;
}

/** Steps between two moves, by level. */
export const BOT_PACE: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 6, normal: 3, hard: 1 });

/** How good a pond is (higher is better). Weights tuned by hand on the golden seeds. */
export function evaluate(board: readonly number[], cleared: number): number {
  const heights: number[] = [];
  let holes = 0;
  let covered = 0;
  for (let x = 0; x < POND_W; x++) {
    let h = 0;
    let seenTop = false;
    let above = 0;
    for (let y = 0; y < POND_H; y++) {
      const filled = board[y * POND_W + x] !== 0;
      if (filled) {
        if (!seenTop) {
          seenTop = true;
          h = POND_H - y;
        }
        above++;
      } else if (seenTop) {
        holes++;
        covered += above;
      }
    }
    heights.push(h);
  }
  let total = 0;
  let bump = 0;
  let wells = 0;
  let max = 0;
  for (let x = 0; x < POND_W; x++) {
    const h = heights[x]!;
    total += h;
    max = Math.max(max, h);
    if (x > 0) bump += Math.abs(h - heights[x - 1]!);
    const left = x > 0 ? heights[x - 1]! : POND_H;
    const right = x < POND_W - 1 ? heights[x + 1]! : POND_H;
    const depth = Math.min(left, right) - h;
    if (depth > 2) wells += depth - 2;
  }
  const clearBonus = [0, 1, 3, 6, 12][cleared]!;
  return clearBonus * 8 - holes * 7.5 - covered * 0.6 - total * 0.5 - bump * 0.35 - wells * 1.2 - Math.max(0, max - 12) * 4;
}

/** The pond after settling `p` (a copy), with the full rows removed, and how many there were. */
function settleCopy(board: readonly number[], p: Piece): { board: number[]; cleared: number } | null {
  const next = board.slice();
  for (const c of shape(p.kind, p.rot)) {
    const y = p.y + c.y;
    if (y < 0) return null;
    next[y * POND_W + p.x + c.x] = p.kind + 1;
  }
  const kept: number[] = [];
  let cleared = 0;
  for (let y = 0; y < POND_H; y++) {
    let full = true;
    for (let x = 0; x < POND_W; x++) if (next[y * POND_W + x] === 0) full = false;
    if (full) cleared++;
    else for (let x = 0; x < POND_W; x++) kept.push(next[y * POND_W + x]!);
  }
  return { board: cleared > 0 ? [...Array.from({ length: cleared * POND_W }, () => 0), ...kept] : next, cleared };
}

/** Every placement reachable from the piece as it is (turn in place, slide, drop), best first. */
export function placements(r: Pick<PondRules, 'board' | 'piece'>): Plan[] {
  const p = r.piece;
  if (p === null) return [];
  const out: Plan[] = [];
  const turns = p.kind === 1 ? 1 : 4;
  for (let k = 0; k < turns; k++) {
    const rot = (p.rot + k) % 4;
    const turned: Piece = { ...p, rot };
    if (collides(r.board, turned)) continue;
    for (const dir of [-1, 1]) {
      for (let x = dir < 0 ? p.x : p.x + 1; ; x += dir) {
        const at: Piece = { ...turned, x };
        if (collides(r.board, at)) break;
        const y = landingY(r.board, at);
        const after = settleCopy(r.board, { ...at, y });
        if (after !== null) out.push({ rot, x, score: evaluate(after.board, after.cleared) });
      }
    }
  }
  return out.sort((a, b) => b.score - a.score || a.x - b.x || a.rot - b.rot);
}

/** The placement the bot goes for at `level` (easy sometimes takes the second best). */
export function choosePlan(state: Pick<BlockDropGame, 'seed' | 'run' | 'rules'>, level: BotLevel): Plan | undefined {
  const all = placements(state.rules);
  if (all.length === 0) return undefined;
  if (level === 'easy' && all.length > 1 && hash32(`block-drop/bot/${state.seed}/${state.run}/${state.rules.dealt}`) % 4 === 0) return all[1];
  return all[0];
}

const cache = new WeakMap<readonly number[], { readonly key: string; readonly plan: Plan | undefined }>();

/** `choosePlan`, remembered per pond and piece (a pure function, so the memo cannot change a result). */
function planFor(state: BlockDropGame, level: BotLevel): Plan | undefined {
  const p = state.rules.piece;
  const key = `${state.seed}/${state.run}/${state.rules.dealt}/${p?.kind}/${level}`;
  const hit = cache.get(state.rules.board);
  if (hit !== undefined && hit.key === key) return hit.plan;
  const plan = choosePlan(state, level);
  cache.set(state.rules.board, { key, plan });
  return plan;
}

/** `GameModule.bot`: the next input towards the plan, or null to wait this step. */
export function blockDropBot(state: BlockDropGame, _player: number, level: BotLevel, _rng: Rng): BlockDropInput | null {
  if (state.paused) return null;
  if (state.phase === 'ready') return INPUT.go;
  if (state.phase === 'over') return state.attract ? null : INPUT.go;
  const r = state.rules;
  const p = r.piece;
  if (p === null || r.clearing.length > 0 || r.over) return null;
  if (state.frames % BOT_PACE[level] !== 0) return null;
  const plan = planFor(state, level);
  if (plan === undefined) return INPUT.drop;
  if (p.rot !== plan.rot) return INPUT.turn;
  if (p.x < plan.x) return INPUT.right;
  if (p.x > plan.x) return INPUT.left;
  return level === 'easy' ? INPUT.sink : INPUT.drop;
}
