/**
 * Continue-shelf saves: a run in flight, suspended to JSON and resumed later (contracts/game.ts
 * `serialize`/`deserialize`, versioned by `meta.saveVersion`).
 *
 * Only a live run is worth saving: the Get Ready screen and the game-over card restart for free, so
 * `serialize` returns null there. The save keeps everything the simulation needs (physics, both RNG
 * streams, best, the run's counters) and drops the juice (particles, popups, callouts): they last
 * under a second and would only bloat the save. A resumed run comes back unpaused: the host holds it
 * (the engine session opens its pause menu for a real-time game continued from a save), so the
 * player gets one pause screen, the host's, and never a bird already falling.
 *
 * Saves come from disk, so `deserialize` checks every field and throws on anything malformed; it
 * never builds a state that `step` could choke on.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { H, type Phase, type Pillar, type State } from './logic.js';
import { freshJuice } from './module-fx.js';
import { PIP_X, WORLD_W, type HopperState } from './module-state.js';

/** Most spires alive at once is about 5 (60 units apart over 200); anything far above is corrupt. */
const MAX_PILLARS = 64;

type Json = { readonly [key: string]: JsonValue };

/** `GameModule.serialize`: a save of a live run, or null when there is nothing worth resuming. */
export function serializeHopper(state: HopperState): JsonValue | null {
  const s = state.sim;
  if (s.phase !== 'play' || state.over) return null;
  const sim: Record<string, JsonValue> = {
    phase: s.phase,
    t: s.t,
    playT: s.playT,
    y: s.y,
    vy: s.vy,
    angle: s.angle,
    pillars: s.pillars.map((p) => ({ id: p.id, x: p.x, gapY: p.gapY, gap: p.gap, passed: p.passed, hue: p.hue, born: p.born, rise: p.rise, passedAt: p.passedAt })),
    nextId: s.nextId,
    score: s.score,
    scroll: s.scroll,
    lastGapY: s.lastGapY,
    flapAge: s.flapAge,
    grounded: s.grounded,
    deadT: s.deadT,
  };
  return {
    seed: state.seed,
    run: state.run,
    best: state.best,
    newBest: state.newBest,
    bestCalled: state.bestCalled,
    flaps: state.flaps,
    skyK: state.skyK,
    world: [...state.world],
    fx: [...state.fx],
    sim,
  };
}

/** `GameModule.deserialize`: the saved run (unpaused; the host pauses it). Throws on a malformed save. */
export function deserializeHopper(data: JsonValue): HopperState {
  const o = obj(data, 'save');
  const simData = obj(o['sim'], 'sim');
  const phase = simData['phase'];
  if (phase !== 'play') throw new Error('save: only a run in play can be resumed');
  const pillarsData = simData['pillars'];
  if (!Array.isArray(pillarsData) || pillarsData.length > MAX_PILLARS) throw new Error('save: bad pillars');
  const pillars: Pillar[] = pillarsData.map((v, i) => pillar(v, i));
  const sim: State = {
    phase: phase as Phase,
    t: finite(simData, 't', 0),
    playT: finite(simData, 'playT', 0),
    y: finite(simData, 'y', -H, 2 * H),
    vy: finite(simData, 'vy', -1000, 1000),
    angle: finite(simData, 'angle', -10, 10),
    viewW: WORLD_W,
    pipX: PIP_X,
    pillars,
    nextId: int(simData, 'nextId', 1),
    score: int(simData, 'score', 0),
    scroll: finite(simData, 'scroll', 0),
    lastGapY: finite(simData, 'lastGapY', 0, H),
    flapAge: finite(simData, 'flapAge', 0),
    grounded: bool(simData, 'grounded'),
    deadT: finite(simData, 'deadT', 0),
  };
  const juice = freshJuice(words(o['fx'], 'fx'));
  juice.skyK = finite(o, 'skyK', 0, 1e6);
  return {
    ...juice,
    seed: int(o, 'seed', 0, 0xffffffff),
    run: int(o, 'run', 0),
    sim,
    world: words(o['world'], 'world'),
    best: int(o, 'best', 0),
    newBest: bool(o, 'newBest'),
    bestCalled: bool(o, 'bestCalled'),
    paused: false,
    over: false,
    overT: 0,
    resultSent: false,
    musicOn: false,
    flaps: int(o, 'flaps', 0),
    events: [],
  };
}

function obj(v: JsonValue | undefined, what: string): Json {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error(`save: ${what} is not an object`);
  return v as Json;
}

function finite(o: Json, key: string, min = -Infinity, max = Infinity): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`save: bad ${key}`);
  return v;
}

function int(o: Json, key: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const v = finite(o, key, min, max);
  if (!Number.isInteger(v)) throw new Error(`save: ${key} is not an integer`);
  return v;
}

function bool(o: Json, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw new Error(`save: bad ${key}`);
  return v;
}

/** An sfc32 state: four uint32 words, not all zero. */
function words(v: JsonValue | undefined, what: string): Uint32Array {
  if (!Array.isArray(v) || v.length !== 4) throw new Error(`save: bad ${what}`);
  const out = new Uint32Array(4);
  v.forEach((w, i) => {
    if (typeof w !== 'number' || !Number.isInteger(w) || w < 0 || w > 0xffffffff) throw new Error(`save: bad ${what}`);
    out[i] = w;
  });
  if (out.every((w) => w === 0)) throw new Error(`save: bad ${what}`);
  return out;
}

function pillar(v: JsonValue, i: number): Pillar {
  const o = obj(v, `pillar ${i}`);
  return {
    id: int(o, 'id', 0),
    x: finite(o, 'x', -1000, 1000),
    gapY: finite(o, 'gapY', 0, H),
    gap: finite(o, 'gap', 1, H),
    passed: bool(o, 'passed'),
    hue: int(o, 'hue', 0, 2),
    born: finite(o, 'born', 0),
    rise: bool(o, 'rise'),
    passedAt: finite(o, 'passedAt', -1),
  };
}
