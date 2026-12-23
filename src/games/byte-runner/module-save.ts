/**
 * Continue-shelf saves for Byte Runner (contracts/game.ts `serialize`/`deserialize`,
 * `meta.saveVersion` 1).
 *
 * What is worth saving: a run in a level (its intro card, play, or the robot breaking apart). The
 * save holds the level number, everything in the level that moves or gets used up (the robot's
 * whole physics state, the level clock, lifts, bugs, taken pickups, raised flags, spring bounces),
 * the run's counters, the camera and the cosmetic RNG; restoring it gives back the identical
 * simulation. The juice (particles, labels, flash, shake) lasts about a second and is dropped. On the
 * results card the save is the start of the next level (the bonus is already in the score); the
 * ready screen, the portal animation, the last results card and game over return null.
 *
 * A resumed run comes back unpaused: the host holds it (its pause menu), so the player gets one
 * pause screen, never a robot already running. Saves come from disk, so `deserialize` checks every
 * field and throws on anything malformed: it never builds a state `step` could choke on.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { LEVELS } from './levels.js';
import { createGame, type Player } from './logic.js';
import { ACHIEVEMENT, initRunner, type DeathCause, type RunnerGame } from './module-state.js';

type Json = { readonly [key: string]: JsonValue };

const PLAYER_NUMS = ['x', 'y', 'vx', 'vy', 'coyote', 'jumpBuffer', 'runTimer', 'lastDirT', 'lastJumpT', 'dropT', 'airTime', 'squash', 'doubleT'] as const;

function playerJson(p: Player): JsonValue {
  return {
    ...Object.fromEntries(PLAYER_NUMS.map((k) => [k, p[k]])),
    onGround: p.onGround,
    platform: p.platform,
    jumpFresh: p.jumpFresh,
    canDouble: p.canDouble,
    runDir: p.runDir,
    facing: p.facing,
  };
}

/** `GameModule.serialize`: a save of a run in a level, or null when there is nothing to resume. */
export function serializeRunner(st: RunnerGame): JsonValue | null {
  if (st.phase === 'clear') return nextLevelSave(st);
  // Going through the portal: back where the robot touched it, so the next step takes it in again.
  const entering = st.phase === 'portal';
  if (st.phase !== 'intro' && st.phase !== 'play' && st.phase !== 'dying' && !entering) return null;
  const g = st.g;
  const w = g.world;
  return {
    ...counters(st),
    level: g.levelIndex,
    phase: entering ? 'play' : st.phase,
    phaseFrames: entering ? 0 : st.phaseFrames,
    look: st.look,
    focusY: st.focusY,
    runDist: st.runDist,
    levelBits0: st.levelBits0,
    levelDeaths: st.levelDeaths,
    cause: st.cause,
    rules: {
      t: g.t,
      score: g.score,
      bits: g.bits,
      lives: g.lives,
      dead: g.status === 'dead',
      respawn: [g.respawn.x, g.respawn.y],
      invuln: g.invuln,
      chain: g.chain,
      player: playerJson(entering ? { ...g.player, ...st.portalFrom } : g.player),
      platforms: w.platforms.map((p) => [p.x, p.y, p.px, p.py]),
      enemies: w.enemies.map((e) => [e.x, e.y, e.vx, e.alive ? 1 : 0, e.deadT]),
      taken: w.pickups.map((k) => (k.taken ? 1 : 0)),
      flags: w.checkpoints.map((c) => (c.active ? 1 : 0)),
      springs: [...w.springs.entries()].map(([k, t]) => [k, t]),
    },
  };
}

/** The run's counters, shared by both save shapes. */
function counters(st: RunnerGame): Json {
  return {
    seed: st.seed,
    run: st.run,
    frames: st.frames,
    playFrames: st.playFrames,
    best: st.best,
    newBest: st.newBest,
    bestCalled: st.bestCalled,
    bitAge: st.bitAge,
    bitStreak: st.bitStreak,
    stomps: st.stomps,
    deaths: st.deaths,
    chips: st.chips,
    levelsCleared: st.levelsCleared,
    maxChain: st.maxChain,
    awarded: [...st.awarded],
    fx: [...st.fx],
  };
}

/** On the results card: the next level's start, carrying score, lives and bits. */
function nextLevelSave(st: RunnerGame): JsonValue | null {
  const g = st.g;
  if (g.levelIndex + 1 >= LEVELS.length) return null;
  return { ...counters(st), level: g.levelIndex + 1, phase: 'intro', carry: { score: g.score, lives: g.lives, bits: g.bits } };
}

/** `GameModule.deserialize`: the saved run (unpaused; the host pauses it). Throws on a malformed save. */
export function deserializeRunner(data: JsonValue): RunnerGame {
  const o = obj(data, 'save');
  const st = initRunner(int(o, 'seed', 0, 0xffffffff), { mode: 'solo' });
  const level = int(o, 'level', 0, LEVELS.length - 1);
  st.run = int(o, 'run', 0);
  st.frames = int(o, 'frames', 0);
  st.playFrames = int(o, 'playFrames', 0);
  st.best = int(o, 'best', 0);
  st.newBest = bool(o, 'newBest');
  st.bestCalled = bool(o, 'bestCalled');
  st.bitAge = int(o, 'bitAge', 0, 9999);
  st.bitStreak = int(o, 'bitStreak', 0);
  st.stomps = int(o, 'stomps', 0);
  st.deaths = int(o, 'deaths', 0);
  st.chips = int(o, 'chips', 0);
  st.levelsCleared = int(o, 'levelsCleared', 0, LEVELS.length);
  st.maxChain = int(o, 'maxChain', 0);
  const known = new Set<string>(Object.values(ACHIEVEMENT));
  const awarded = o['awarded'];
  if (!Array.isArray(awarded) || !awarded.every((a) => typeof a === 'string' && known.has(a))) throw new Error('save: bad awarded');
  st.awarded = [...(awarded as string[])];
  st.fx.set(rngState(o['fx']));
  st.phase = 'intro';
  st.paused = false;
  if (o['carry'] !== undefined) {
    const c = obj(o['carry'], 'carry');
    st.g = createGame(level, { score: int(c, 'score', 0), lives: int(c, 'lives', 1, 99), bits: int(c, 'bits', 0) });
    st.levelBits0 = st.g.bits;
    st.focusY = st.g.player.y;
    return st;
  }
  const phase = o['phase'];
  if (phase !== 'intro' && phase !== 'play' && phase !== 'dying') throw new Error('save: bad phase');
  st.phase = phase;
  st.phaseFrames = int(o, 'phaseFrames', 0);
  st.look = num(o, 'look', -100, 100);
  st.focusY = num(o, 'focusY', -100, 200);
  st.runDist = num(o, 'runDist', 0, 1e9);
  st.levelBits0 = int(o, 'levelBits0', 0);
  st.levelDeaths = int(o, 'levelDeaths', 0);
  const cause = o['cause'];
  if (cause !== null && cause !== 'spike' && cause !== 'firewall' && cause !== 'bug' && cause !== 'pit') throw new Error('save: bad cause');
  st.cause = cause as DeathCause | null;
  const g = createGame(level);
  const w = g.world;
  const r = obj(o['rules'], 'rules');
  g.t = num(r, 't', 0, 1e7);
  g.score = int(r, 'score', 0);
  g.bits = int(r, 'bits', 0);
  g.lives = int(r, 'lives', 0, 99);
  g.status = bool(r, 'dead') ? 'dead' : 'play';
  if (phase === 'dying' ? g.status !== 'dead' : g.status !== 'play') throw new Error('save: status does not match the phase');
  const [rx, ry] = tuple(r['respawn'], 'rules.respawn', 2, -10, 1000);
  g.respawn = { x: rx!, y: ry! };
  g.invuln = num(r, 'invuln', -1e7, 10);
  g.chain = int(r, 'chain', 0, 1000);
  g.player = player(r['player'], w.w, w.h, w.platforms.length);
  const plats = list(r['platforms'], 'rules.platforms', w.platforms.length);
  plats.forEach((v, i) => {
    const [x, y, px, py] = tuple(v, `rules.platforms[${i}]`, 4, -100, 1000);
    Object.assign(w.platforms[i]!, { x, y, px, py });
  });
  const enemies = list(r['enemies'], 'rules.enemies', w.enemies.length);
  enemies.forEach((v, i) => {
    const [x, y, vx, alive, deadT] = tuple(v, `rules.enemies[${i}]`, 5, -1e7, 1e7);
    if (alive !== 0 && alive !== 1) throw new Error(`save: bad rules.enemies[${i}]`);
    Object.assign(w.enemies[i]!, { x, y, vx, alive: alive === 1, deadT });
  });
  list(r['taken'], 'rules.taken', w.pickups.length).forEach((v, i) => {
    if (v !== 0 && v !== 1) throw new Error('save: bad rules.taken');
    w.pickups[i]!.taken = v === 1;
  });
  list(r['flags'], 'rules.flags', w.checkpoints.length).forEach((v, i) => {
    if (v !== 0 && v !== 1) throw new Error('save: bad rules.flags');
    w.checkpoints[i]!.active = v === 1;
  });
  const springs = r['springs'];
  if (!Array.isArray(springs) || springs.length > w.w * w.h) throw new Error('save: bad rules.springs');
  for (const s of springs as JsonValue[]) {
    const [k, t] = tuple(s, 'rules.springs[]', 2, 0, 1e7);
    if (!Number.isInteger(k) || k! >= w.w * w.h || w.tiles[Math.floor(k! / w.w)]![k! % w.w] !== 's') throw new Error('save: bad spring');
    w.springs.set(k!, t!);
  }
  st.g = g;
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

function num(o: Json, key: string, min: number, max: number): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`save: bad ${key}`);
  return v;
}

function bool(o: Json, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw new Error(`save: bad ${key}`);
  return v;
}

function list(v: JsonValue | undefined, what: string, length: number): readonly JsonValue[] {
  if (!Array.isArray(v) || v.length !== length) throw new Error(`save: bad ${what}`);
  return v as readonly JsonValue[];
}

function tuple(v: JsonValue | undefined, what: string, length: number, min: number, max: number): number[] {
  const items = list(v, what, length);
  if (!items.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max)) throw new Error(`save: bad ${what}`);
  return items as number[];
}

function player(v: JsonValue | undefined, w: number, h: number, platforms: number): Player {
  const o = obj(v, 'rules.player');
  const p: Record<string, number | boolean> = {};
  for (const k of PLAYER_NUMS) p[k] = num(o, k, -1e7, 1e7);
  if ((p['x'] as number) < -2 || (p['x'] as number) > w + 2 || (p['y'] as number) < -50 || (p['y'] as number) > h + 50) throw new Error('save: robot outside the level');
  const runDir = o['runDir'];
  const facing = o['facing'];
  if (runDir !== -1 && runDir !== 0 && runDir !== 1) throw new Error('save: bad runDir');
  if (facing !== -1 && facing !== 1) throw new Error('save: bad facing');
  return {
    ...(p as unknown as Pick<Player, (typeof PLAYER_NUMS)[number]>),
    onGround: bool(o, 'onGround'),
    platform: int(o, 'platform', -1, platforms - 1),
    jumpFresh: bool(o, 'jumpFresh'),
    canDouble: bool(o, 'canDouble'),
    runDir,
    facing,
  };
}

function rngState(v: JsonValue | undefined): Uint32Array {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0xffffffff)) throw new Error('save: bad fx');
  return Uint32Array.from(v as number[]);
}
