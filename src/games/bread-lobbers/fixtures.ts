/**
 * Hand-built matches for the tests: a pond bank of a chosen shape with ducks exactly where a test
 * wants them, so a rule can be checked against numbers worked out by hand; and what a person would
 * press or drag to make a given throw. Imported by tests only (nothing reachable from engine.ts
 * uses it).
 */

import type { GameEvent, SeatInfo } from '../../engine/contracts/index.js';
import { PULL_FULL, applyLobInput, drainLob, initLob, stepLob } from './module-state.js';
import { predictShot, scoreRecord } from './predict.js';
import { AIR, CLAY, FUEL, MAP_H, MAP_W, SAND, START_HP, WATER_Y, WEAPONS } from './rules.js';
import { cellOfMap, mapAt, type LobLayout } from './surface-layout.js';
import { IN_PLAY, cloneLob, type Duck, type LobGame, type LobInput, type ShotRecord } from './types.js';

/** Seats for a test match: a local player and bots. */
export function testSeats(count: number): SeatInfo[] {
  return Array.from({ length: count }, (_, i): SeatInfo => (i === 0 ? { kind: 'local', name: 'You' } : { kind: 'bot', name: 'Bot', level: 'normal' }));
}

/** How an arena is built. */
export interface ArenaSpec {
  /** Surface row per column (default: flat at row 60). Rows at or below it are ground. */
  readonly ground?: (x: number) => number;
  /** Rows of sand on top of the clay (default 0: all clay, nothing collapses). */
  readonly sand?: number;
  /** Duck columns, one per seat (2–4). Each duck stands on the ground of its column. */
  readonly ducks: readonly number[];
  readonly wind?: number;
  /** Seconds per turn (default: the game's 20; 0 for no limit). */
  readonly turnSeconds?: number;
  readonly mode?: 'vs-ai' | 'lan' | 'attract';
  /** Who sits where (default `testSeats`: you in seat 0, bots after you). */
  readonly seats?: readonly SeatInfo[];
}

/**
 * A match on a hand-made bank, in the aim phase with seat 0 to throw: no how-to-play card, no
 * banner, wind as given (default calm).
 */
export function arena(spec: ArenaSpec): LobGame {
  const st = initLob(1, {
    mode: spec.mode ?? 'vs-ai',
    seats: spec.seats ?? testSeats(spec.ducks.length),
    ...(spec.turnSeconds !== undefined ? { options: { turnSeconds: spec.turnSeconds } } : {}),
  });
  if (st.phase === 'ready') applyLobInput(st, st.turn, { kind: 'next' });
  const ground = spec.ground ?? ((): number => 60);
  const sand = spec.sand ?? 0;
  const cells = new Uint8Array(MAP_W * MAP_H);
  for (let x = 0; x < MAP_W; x++) {
    const top = Math.max(0, Math.min(MAP_H, Math.floor(ground(x))));
    for (let y = top; y < MAP_H; y++) cells[y * MAP_W + x] = y < top + sand ? SAND : CLAY;
  }
  st.cells = cells;
  st.waterY = WATER_Y;
  st.ducks = spec.ducks.map((x, i) => {
    let y = 0;
    while (y < MAP_H && cells[y * MAP_W + x] === AIR) y++;
    return { ...st.ducks[i]!, x, y, hp: START_HP, out: IN_PLAY, angle: 45, power: 50, weapon: 0, ammo: WEAPONS.map((w) => w.ammo), fuel: FUEL, soggy: false, shove: 0, fall: 0, tumble: 0, hurt: 0, dealt: 0, taken: 0 };
  });
  st.wind = spec.wind ?? 0;
  st.turn = 0;
  st.banner = null;
  st.events = [];
  return st;
}

/** Steps the match `n` times with no input and returns the events it produced. */
export function run(st: LobGame, n: number): GameEvent[] {
  const events: GameEvent[] = [];
  for (let i = 0; i < n; i++) {
    stepLob(st, []);
    events.push(...drainLob(st));
  }
  return events;
}

/** Applies one input for `seat` in a step of its own and returns that step's events. */
export function act(st: LobGame, seat: number, input: LobInput): GameEvent[] {
  stepLob(st, [{ player: seat, input }]);
  return [...drainLob(st)];
}

/** Steps until the throw in the air has been resolved (the turn has passed on or the round is over). */
export function settle(st: LobGame, limit = 4000): GameEvent[] {
  const events: GameEvent[] = [];
  for (let i = 0; i < limit && (st.phase === 'flight' || st.phase === 'settle'); i++) {
    stepLob(st, []);
    events.push(...drainLob(st));
  }
  if (st.phase === 'flight' || st.phase === 'settle') throw new Error('the throw never settled');
  return events;
}

/** The turn's duck throws `weapon` at `angle` and `power`; returns the finished record of the throw. */
export function lob(st: LobGame, angle: number, power: number, weapon = 0): ShotRecord {
  const seat = st.turn;
  stepLob(st, [{ player: seat, input: { kind: 'shot', angle, power, weapon } }]);
  drainLob(st);
  const rec = st.last;
  if (rec === null || rec.seat !== seat || st.phase === 'aim') throw new Error(`the throw (${angle}, ${power}, ${weapon}) was refused`);
  settle(st);
  return rec;
}

/** Ground cells in the map (for "how much did that crater remove"). */
export function solidCount(st: LobGame): number {
  let n = 0;
  for (let i = 0; i < st.cells.length; i++) if (st.cells[i] !== AIR) n++;
  return n;
}

// ─── A person at the controls ────────────────────────────────────────────────────────────────────
// What somebody would press or drag to make a given throw. The engine tests feed these through
// `input()` and the match core; the pty tests type and drag them into the real program.

/** One key press: a key name of the engine's input contract, with or without Shift. */
export interface Stroke {
  readonly key: string;
  readonly shift: boolean;
}

/**
 * The keys that turn a duck's aim into `want`: the bread's digit, then Left/Right for the angle and
 * Up/Down for the power, in fives with Shift and then in ones.
 */
export function keysFor(have: Pick<Duck, 'angle' | 'power' | 'weapon'>, want: { readonly angle: number; readonly power: number; readonly weapon: number }): Stroke[] {
  const out: Stroke[] = [];
  if (want.weapon !== have.weapon) out.push({ key: String(want.weapon + 1), shift: false });
  const turn = (delta: number, up: string, down: string): void => {
    const key = delta > 0 ? up : down;
    let left = Math.abs(delta);
    for (; left >= 5; left -= 5) out.push({ key, shift: true });
    for (; left > 0; left--) out.push({ key, shift: false });
  };
  turn(want.angle - have.angle, 'left', 'right');
  turn(want.power - have.power, 'up', 'down');
  return out;
}

/** A slingshot drag in view cells, and the throw it makes. */
export interface Drag {
  readonly from: { readonly x: number; readonly y: number };
  readonly to: { readonly x: number; readonly y: number };
  readonly angle: number;
  readonly power: number;
  /** What the throw is worth to the thrower (predict.ts `scoreRecord`). */
  readonly score: number;
}

/**
 * The slingshot drag a person would settle on for a throw like `want`, in a view laid out as `lay`:
 * press on the duck (or beside it, when the drag would leave the view), pull back, and let go at the
 * cell whose dotted arc looks best. A cell is two to five map pixels, so the drag cannot hit every
 * angle and power; like a person reading the arc, this tries the cells around the ideal one and
 * takes the one whose throw (played out on a copy) does best.
 */
export function dragFor(st: LobGame, seat: number, lay: LobLayout, want: { readonly angle: number; readonly power: number; readonly weapon: number }): Drag {
  const d = st.ducks[seat]!;
  const rad = (want.angle * Math.PI) / 180;
  const len = (want.power * PULL_FULL) / 100;
  // The pull points away from the throw; screen rows grow downwards.
  const cols = Math.round(-Math.cos(rad) * len * lay.scale);
  const rows = Math.round((Math.sin(rad) * len * lay.scale) / 2);
  const w = lay.world;
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
  const head = cellOfMap(lay, d.x, d.y - 3);
  const from = {
    x: clamp(head.x, w.x + 5 + Math.max(0, -cols), w.x + w.width - 6 - Math.max(0, cols)),
    y: clamp(head.y, w.y + 3 + Math.max(0, -rows), w.y + w.height - 4 - Math.max(0, rows)),
  };
  const a = mapAt(lay, from.x, from.y);
  let best: Drag | undefined;
  let bestOff = 0;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const to = { x: from.x + cols + dx, y: from.y + rows + dy };
      if (to.x < w.x || to.x >= w.x + w.width || to.y < w.y || to.y >= w.y + w.height) continue;
      const b = mapAt(lay, to.x, to.y);
      const c = cloneLob(st);
      c.events = [];
      c.ducks[seat]!.weapon = want.weapon;
      applyLobInput(c, seat, { kind: 'pull', phase: 'start', x: a.x, y: a.y });
      applyLobInput(c, seat, { kind: 'pull', phase: 'move', x: b.x, y: b.y });
      if (c.pull === null || c.aimedAt < 0) continue;
      const aim = c.ducks[seat]!;
      const rec = predictShot(st, seat, aim.angle, aim.power, want.weapon);
      const score = rec === null ? -100000 : scoreRecord(seat, rec);
      const off = Math.abs(dx) + 2 * Math.abs(dy);
      if (best === undefined || score > best.score || (score === best.score && off < bestOff)) {
        best = { from, to, angle: aim.angle, power: aim.power, score };
        bestOff = off;
      }
    }
  }
  if (best === undefined) throw new Error('no drag fits this view');
  return best;
}
