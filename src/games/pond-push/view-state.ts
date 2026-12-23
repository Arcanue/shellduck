/**
 * What the picture may show of a state from one seat's point of view, shared by both looks (pixels and
 * characters). Hidden plans stay hidden: while planning only the local seat's arrows are drawn, and
 * rival ducks look at the middle of the floe; everybody's arrows appear at the reveal.
 */

import type { RenderCtx, SeatInfo } from '../../engine/contracts/index.js';
import { fromFixed } from '../../engine/contracts/index.js';
import { duckIndex, type Move, type PondState } from './module-state.js';
import { FALL_FRAMES, type Duck } from './physics.js';
import { duckShape } from './sprites.js';
import { footOf, toPixel, type PondLayout } from './surface-layout.js';

function dirOf(dx: number, dy: number): number {
  return (Math.round((Math.atan2(dy, dx) / (2 * Math.PI)) * 16) + 16) % 16;
}

/** Where duck `i` is drawn facing (a direction 0..15), without giving away a hidden plan. */
export function facing(state: PondState, i: number, local: number): number {
  const d = state.ducks[i]!;
  if (d.vx !== 0 || d.vy !== 0) return dirOf(fromFixed(d.vx), fromFixed(d.vy));
  const p = d.owner;
  const k = i - p * state.ducksPer;
  if (state.phase === 'plan') {
    if (p === local) return state.plans[p]![k]!.dir;
  } else if (state.revealed.length > 0) return state.revealed[p]![k]!.dir;
  return dirOf(fromFixed(state.floe.cx - d.x), fromFixed(state.floe.cy - d.y));
}

/** The arrows to draw: the local seat's drafts while planning, everyone's once revealed. */
export function arrowsOf(state: PondState, local: number): { duck: number; move: Move }[] {
  const out: { duck: number; move: Move }[] = [];
  if (state.phase === 'plan') {
    if (local < 0 || local >= state.players || state.setup !== null) return out;
    state.plans[local]!.forEach((move, k) => {
      if (state.ducks[duckIndex(state, local, k)]!.alive) out.push({ duck: duckIndex(state, local, k), move });
    });
  } else if (state.phase === 'reveal') {
    state.revealed.forEach((plan, p) =>
      plan.forEach((move, k) => {
        if (state.ducks[duckIndex(state, p, k)]!.alive && move.power > 0) out.push({ duck: duckIndex(state, p, k), move });
      }),
    );
  }
  return out;
}

/** The duck the local player is aiming (an index in `ducks`), or -1 when there is nothing to aim. */
export function selectedDuck(state: PondState, local: number): number {
  if (state.phase !== 'plan' || state.setup !== null || local < 0 || local >= state.players || state.locked[local] !== false) return -1;
  const i = duckIndex(state, local, state.cursor[local]!);
  return state.ducks[i]!.alive ? i : -1;
}

/**
 * How far a duck that went in has sunk (FALL_FRAMES: out of sight). The crack is over a moment before
 * the ducks it took are under, and the state keeps them there until the next slide: on the screen
 * they go down while the next round is planned, and do not come up again after it.
 */
export function sunk(state: PondState, d: Duck): number {
  if (state.phase === 'plan' || state.phase === 'over') return Math.min(FALL_FRAMES, d.fall + state.phaseFrames);
  if (state.phase === 'reveal' || (state.phase === 'slide' && d.fall > state.phaseFrames + 1)) return FALL_FRAMES;
  return d.fall;
}

/** The number of one of your ducks, beside it on the ice (cells; `width` 3 for the chosen one, which has its padding). */
export interface DuckTag {
  readonly k: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly chosen: boolean;
}

/**
 * The numbers of the local ducks while they are aimed: the same as in the controls, so a row of
 * ducks one behind the other can still be told apart. Each stands at the tail of its duck, or on the
 * other side when a duck is there.
 */
export function duckTags(state: PondState, lay: PondLayout, local: number): DuckTag[] {
  const chosen = selectedDuck(state, local);
  if (chosen < 0) return [];
  const shape = duckShape(lay.scale);
  const foot = footOf(lay);
  const places = state.ducks.map((d) => ({ alive: d.alive, ...toPixel(lay, fromFixed(d.x), fromFixed(d.y)) }));
  const out: DuckTag[] = [];
  for (let k = 0; k < state.ducksPer; k++) {
    const i = duckIndex(state, local, k);
    const at = places[i]!;
    if (!at.alive) continue;
    const width = i === chosen ? 3 : 1;
    const y = Math.floor((at.py + foot + 1 - (shape.height - shape.neck) / 2) / 2);
    const reach = Math.ceil(shape.body / 2) + (shape.height >= 8 ? 2 : 1);
    const left = Math.round(at.px - reach) - width;
    const right = Math.round(at.px + reach);
    const free = (x: number): boolean =>
      x >= 0 && x + width <= lay.width && !out.some((t) => t.y === y && x < t.x + t.width && t.x < x + width) &&
      !places.some((p, j) => j !== i && p.alive && Math.abs(p.px - (x + width / 2)) < (shape.body + width) / 2 && y * 2 + 1 >= p.py + foot - shape.height && y * 2 <= p.py + foot);
    const dir = state.plans[local]![k]!.dir;
    const sides = dir > 4 && dir < 12 ? [right, left] : [left, right];
    out.push({ k, x: sides.find(free) ?? sides[0]!, y, width, chosen: i === chosen });
  }
  return out;
}

/** Display names per seat: "You" for the local seat, else the seat's own name (or Bot, Rival, a letter). */
export function seatNames(state: Pick<PondState, 'players'>, mode: RenderCtx['mode'], local: number, seats?: readonly SeatInfo[]): string[] {
  const out: string[] = [];
  for (let p = 0; p < state.players; p++) {
    if (mode === 'attract') out.push(String.fromCharCode(65 + p));
    else if (p === local) out.push('You');
    else {
      const given = seats?.[p]?.name.trim();
      out.push(given !== undefined && given !== '' ? given.slice(0, 10) : mode === 'lan' ? 'Rival' : 'Bot');
    }
  }
  // Two rivals of one name get numbers.
  return out.map((n, p) => (out.filter((m) => m === n).length > 1 ? `${n} ${out.slice(0, p + 1).filter((m) => m === n).length}` : n));
}
