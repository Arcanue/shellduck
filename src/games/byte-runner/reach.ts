/**
 * Level reachability checker (used by tests): a breadth-first search over "standing" states,
 * where every edge is a short input macro (walk, run-up, jump, double jump, wait) simulated with
 * the real physics in logic.ts. Bugs are ignored (they can be stomped or avoided); spikes, pits
 * and firewalls kill. Time matters near moving platforms and firewalls, so it is part of the key there.
 */
import type { LevelDef } from './levels.js';
import { createGame, platformPos, PLATFORM_PERIOD, pressDir, pressJump, step, type Game, type Player } from './logic.js';

interface Macro {
  dir: -1 | 0 | 1;
  runup: number;
  hold: number;
  jump: boolean;
  dj: number | null;
}

interface Snap {
  player: Player;
  t: number;
}

const DT = 1 / 30;

function macros(): Macro[] {
  const out: Macro[] = [{ dir: 0, runup: 0, hold: 0, jump: false, dj: null }]; // wait
  out.push({ dir: 0, runup: 0, hold: 0, jump: true, dj: null }, { dir: 0, runup: 0, hold: 0, jump: true, dj: 9 });
  for (const dir of [-1, 1] as const) {
    out.push({ dir, runup: 0, hold: 3, jump: false, dj: null }, { dir, runup: 0, hold: 10, jump: false, dj: null });
    for (const runup of [0, 6])
      for (const hold of [99, 5, 10])
        for (const dj of [null, 7, 11, 15]) out.push({ dir, runup, hold, jump: true, dj });
  }
  return out;
}

function restore(g: Game, s: Snap): void {
  g.player = { ...s.player };
  g.t = s.t;
  g.status = 'play';
  g.events.length = 0;
  for (const pl of g.world.platforms) {
    const p = platformPos(pl, s.t);
    pl.x = p.x;
    pl.y = p.y;
  }
}

/** Runs a macro; returns the resting state, 'win' if the portal was reached, or null on death / no landing. */
function run(g: Game, m: Macro): Snap | 'win' | null {
  const maxF = 80;
  for (let f = 0; f < maxF; f++) {
    if (m.dir !== 0 && f < m.runup + m.hold) pressDir(g, m.dir);
    if (m.jump && f === m.runup) pressJump(g);
    if (m.dj !== null && f === m.runup + m.dj) pressJump(g);
    step(g, DT);
    g.events.length = 0;
    if (g.status === 'dead') return null;
    if (g.status === 'portal') return 'win';
    const p = g.player;
    if (!m.jump && m.dir === 0 && m.hold === 0 && f >= 7) return p.onGround ? { player: { ...p }, t: g.t } : null;
    const inputDone = f > m.runup + Math.max(m.dj ?? 0, m.dir !== 0 && m.hold < 99 ? m.hold : 0) + 1;
    if (f > 2 && inputDone && p.onGround && Math.abs(p.vx) < 0.5) return { player: { ...p }, t: g.t };
    if (m.hold === 99 && f > m.runup + 3 && p.onGround) {
      // Holding the run while landing: stop here and let the next macro carry on.
      return { player: { ...p, vx: 0, runTimer: 0 }, t: g.t };
    }
  }
  return g.player.onGround ? { player: { ...g.player }, t: g.t } : null;
}

export interface ReachResult {
  ok: boolean;
  states: number;
  farthest: number;
}

export function solveLevel(level: number | LevelDef, maxStates = 20000): ReachResult {
  const g = createGame(level);
  const w = g.world;
  w.enemies = [];
  w.pickups = [];
  w.checkpoints = [];
  const timeCols: number[] = [];
  for (const pl of w.platforms) timeCols.push(pl.x0, pl.x0 + 14);
  for (let y = 0; y < w.h; y++) for (let x = 0; x < w.w; x++) if (w.tiles[y]![x] === '|') timeCols.push(x);
  const timeSensitive = (x: number) => timeCols.some((c) => Math.abs(c - x) < 16);
  const key = (s: Snap) => {
    const base = `${Math.round(s.player.x)},${Math.round(s.player.y)}`;
    return timeSensitive(s.player.x) ? `${base},${Math.floor(((s.t % PLATFORM_PERIOD) / PLATFORM_PERIOD) * 16)}` : base;
  };

  // Settle onto the ground first.
  const start = run(g, { dir: 0, runup: 0, hold: 0, jump: false, dj: null });
  if (!start || start === 'win') return { ok: start === 'win', states: 0, farthest: 0 };
  const seen = new Set<string>([key(start)]);
  const queue: Snap[] = [start];
  const ms = macros();
  let farthest = 0;
  while (queue.length && seen.size < maxStates) {
    const s = queue.shift()!;
    farthest = Math.max(farthest, s.player.x);
    for (const m of ms) {
      restore(g, s);
      const r = run(g, m);
      if (r === 'win') return { ok: true, states: seen.size, farthest: w.portal.x };
      if (!r) continue;
      const k = key(r);
      if (seen.has(k)) continue;
      seen.add(k);
      queue.push(r);
    }
  }
  return { ok: false, states: seen.size, farthest };
}
