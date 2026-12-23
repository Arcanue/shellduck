/**
 * Continue-shelf saves for Snake (contracts/game.ts `serialize`/`deserialize`, `meta.saveVersion`).
 *
 * Only a run in play is worth saving; the ready screen and the game-over card restart for free, so
 * `serialize` returns null there. The save keeps the rules state, both RNG streams, the move
 * accumulator and the run's counters, and drops the juice (sparks, popups, banner), which lasts
 * about a second. A resumed run comes back unpaused: the host holds it (the engine session opens its
 * pause menu for a real-time game continued from a save), so the player gets one pause screen, the
 * host's, rather than the game's own card under it, and never a snake already moving.
 *
 * Saves come from disk, so `deserialize` checks every field and throws on anything malformed: it
 * never builds a state that `step` could choke on.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import type { Dir, Pt, SnakeState } from './logic.js';
import { ACHIEVEMENT, WORLD_H, WORLD_W, initSnake, type SnakeGame } from './module-state.js';

type Json = { readonly [key: string]: JsonValue };

const pt = (p: Pt): JsonValue => [p.x, p.y];

/** `GameModule.serialize`: a save of a run in play, or null when there is nothing worth resuming. */
export function serializeSnake(state: SnakeGame): JsonValue | null {
  if (state.phase !== 'play' || !state.rules.alive) return null;
  const r = state.rules;
  return {
    seed: state.seed,
    run: state.run,
    best: state.best,
    newBest: state.newBest,
    bestCalled: state.bestCalled,
    goldenEaten: state.goldenEaten,
    awarded: [...state.awarded],
    acc: state.acc,
    frames: state.frames,
    playFrames: state.playFrames,
    world: [...state.world],
    fx: [...state.fx],
    rules: {
      snake: r.snake.map(pt),
      dir: r.dir,
      queue: [...r.queue],
      apple: r.apple === null ? null : pt(r.apple),
      golden: r.golden === null ? null : { pos: pt(r.golden.pos), ttl: r.golden.ttl, max: r.golden.max },
      obstacles: r.obstacles.map(pt),
      score: r.score,
      applesEaten: r.applesEaten,
      level: r.level,
      grow: r.grow,
    },
  };
}

/** `GameModule.deserialize`: the saved run (unpaused; the host pauses it). Throws on a malformed save. */
export function deserializeSnake(data: JsonValue): SnakeGame {
  const o = obj(data, 'save');
  const seed = int(o, 'seed', 0, 0xffffffff);
  const st = initSnake(seed, { mode: 'solo' });
  const r = obj(o['rules'], 'rules');
  const snake = points(r['snake'], 'rules.snake', 1, WORLD_W * WORLD_H);
  const dir = direction(r['dir'], 'rules.dir');
  const queueData = r['queue'];
  if (!Array.isArray(queueData) || queueData.length > 2) throw new Error('save: bad rules.queue');
  const rules: SnakeState = {
    w: WORLD_W,
    h: WORLD_H,
    snake,
    dir,
    queue: queueData.map((d, i) => direction(d, `rules.queue[${i}]`)),
    apple: r['apple'] === null ? null : point(r['apple'], 'rules.apple'),
    golden: golden(r['golden']),
    obstacles: points(r['obstacles'], 'rules.obstacles', 0, WORLD_W * WORLD_H),
    score: int(r, 'score', 0),
    applesEaten: int(r, 'applesEaten', 0, WORLD_W * WORLD_H),
    level: int(r, 'level', 1, 1000),
    grow: int(r, 'grow', 0, 64),
    alive: true,
    won: false,
  };
  checkBody(snake);
  const awardedData = o['awarded'];
  const known = new Set<string>(Object.values(ACHIEVEMENT));
  if (!Array.isArray(awardedData) || !awardedData.every((a) => typeof a === 'string' && known.has(a))) throw new Error('save: bad awarded');
  st.run = int(o, 'run', 0);
  st.best = int(o, 'best', 0);
  st.newBest = bool(o, 'newBest');
  st.bestCalled = bool(o, 'bestCalled');
  st.goldenEaten = int(o, 'goldenEaten', 0, WORLD_W * WORLD_H);
  st.awarded = [...(awardedData as string[])];
  st.acc = int(o, 'acc', 0, 145 * 60 * 2);
  st.frames = int(o, 'frames', 0);
  st.playFrames = int(o, 'playFrames', 0);
  st.world.set(rngState(o['world'], 'world'));
  st.fx.set(rngState(o['fx'], 'fx'));
  st.rules = rules;
  st.phase = 'play';
  st.paused = false;
  st.musicOn = false;
  return st;
}

// ─── Validation helpers ──────────────────────────────────────────────────────────────────────────

function obj(v: JsonValue | undefined, what: string): Json {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error(`save: ${what} is not an object`);
  return v as Json;
}

function int(o: Json, key: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`save: bad ${key}`);
  return v;
}

function bool(o: Json, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw new Error(`save: bad ${key}`);
  return v;
}

const DIRS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);

function direction(v: JsonValue | undefined, what: string): Dir {
  if (typeof v !== 'string' || !DIRS.has(v)) throw new Error(`save: bad ${what}`);
  return v as Dir;
}

function point(v: JsonValue | undefined, what: string): Pt {
  if (!Array.isArray(v) || v.length !== 2) throw new Error(`save: bad ${what}`);
  const [x, y] = v as readonly JsonValue[];
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= WORLD_W || y >= WORLD_H) throw new Error(`save: bad ${what}`);
  return { x, y };
}

function points(v: JsonValue | undefined, what: string, min: number, max: number): Pt[] {
  if (!Array.isArray(v) || v.length < min || v.length > max) throw new Error(`save: bad ${what}`);
  return (v as readonly JsonValue[]).map((p, i) => point(p, `${what}[${i}]`));
}

function golden(v: JsonValue | undefined): SnakeState['golden'] {
  if (v === null) return null;
  const g = obj(v, 'rules.golden');
  const max = int(g, 'max', 1, 1000);
  return { pos: point(g['pos'], 'rules.golden.pos'), ttl: int(g, 'ttl', 1, max), max };
}

/** Each segment next to the one before it, and no cell twice. */
function checkBody(snake: readonly Pt[]): void {
  const seen = new Set<number>();
  snake.forEach((p, i) => {
    const key = p.y * WORLD_W + p.x;
    if (seen.has(key)) throw new Error('save: snake overlaps itself');
    seen.add(key);
    const q = snake[i - 1];
    if (q !== undefined && Math.abs(q.x - p.x) + Math.abs(q.y - p.y) !== 1) throw new Error('save: snake is not connected');
  });
}

function rngState(v: JsonValue | undefined, what: string): Uint32Array {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0xffffffff)) throw new Error(`save: bad ${what}`);
  return Uint32Array.from(v as number[]);
}
