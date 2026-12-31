/**
 * Continue-shelf saves: a run in flight as JSON, and back. The first card and the last restart for
 * free, so nothing is saved there. The juice is left out: it lasts under a second.
 *
 * Saves come from disk, so every field is checked on the way in and a bad one throws; `step` never
 * meets a state it could choke on.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { initBeam } from './module-state.js';
import { BLAST_BASE, BLAST_PER_CHARGE, CHARGE_MAX, HULL_MAX, KINDS, MAX, SAFE_STEPS, SWEEP_BURN, SWEEP_WARN, WORLD_W } from './tuning.js';
import { Mode, Phase, type BeamState, type Bolt, type Foe, type Shot, type Sweep } from './types.js';
import { UPGRADES } from './upgrades.js';

type Json = { readonly [key: string]: JsonValue };
type Bounds = readonly [lo: number, hi: number];
const BIG = 1e9;

/** Whole numbers of the state, and the range each may have. */
const INTS: Readonly<Record<string, Bounds>> = Object.freeze({
  run: [0, BIG],
  phase: [Phase.Play, Phase.Cards],
  phaseT: [0, BIG],
  time: [0, BIG],
  wave: [0, 100_000],
  waveT: [0, BIG],
  waveSize: [0, MAX.foes],
  fireT: [-BIG, 10_000],
  hull: [1, HULL_MAX],
  safe: [0, SAFE_STEPS],
  shield: [0, 1000],
  shieldAge: [0, BIG],
  shieldWait: [0, 1000],
  blast: [0, BLAST_BASE + BLAST_PER_CHARGE * CHARGE_MAX],
  blastLen: [0, BLAST_BASE + BLAST_PER_CHARGE * CHARGE_MAX],
  blastKills: [0, 1000],
  gunT: [0, 1000],
  gunN: [0, BIG],
  slow: [0, 1000],
  score: [0, Number.MAX_SAFE_INTEGER],
  combo: [0, BIG],
  kills: [0, BIG],
  catches: [0, BIG],
  perfects: [0, BIG],
  bosses: [0, BIG],
  best: [0, Number.MAX_SAFE_INTEGER],
  pick: [0, 2],
  nextId: [1, BIG],
});
const REALS: Readonly<Record<string, Bounds>> = Object.freeze({ sink: [0, 1000], x: [0, WORLD_W], charge: [0, CHARGE_MAX], blastPower: [0, CHARGE_MAX] });
const FLAGS = Object.freeze(['waveHit', 'newBest', 'latch'] as const);

const FOE: Readonly<Record<keyof Foe, Bounds>> = Object.freeze({ id: [1, BIG], k: [0, KINDS.length - 1], x: [-400, 600], y: [-100, 200], hp: [0, BIG], max: [1, BIG], hx: [-200, 200], hy: [-200, 200], mode: [0, Mode.Loose], t: [-1000, BIG], fx: [-400, 600], fy: [-100, 200], cd: [-1000, 10_000], hit: [0, 100] });
const FOE_INTS: ReadonlySet<string> = new Set(['id', 'k', 'max', 'mode', 't', 'cd', 'hit']);
const SWEEP: Readonly<Record<Exclude<keyof Sweep, 'held'>, Bounds>> = Object.freeze({ id: [1, BIG], ox: [-400, 600], oy: [-100, 200], bx: [-400, 600], v: [-20, 20], t: [0, SWEEP_WARN + SWEEP_BURN] });
const SHOT: Readonly<Record<keyof Shot, Bounds>> = Object.freeze({ x: [-20, 200], y: [-20, 120], vx: [-5, 5] });
const BOLT: Readonly<Record<Exclude<keyof Bolt, 'thorn'>, Bounds>> = Object.freeze({ x: [-20, 200], y: [-40, 120], vx: [-10, 10], vy: [-10, 10] });

/** `GameModule.serialize`. */
export function serializeBeam(state: BeamState): JsonValue | null {
  if (state.phase === Phase.Ready || state.phase === Phase.Over) return null;
  const out: Record<string, JsonValue> = { seed: state.seed, rng: [...state.rng], fxRng: [...state.fxRng], ups: [...state.ups], offer: [...state.offer] };
  const from = state as unknown as Record<string, JsonValue>;
  for (const key of [...Object.keys(INTS), ...Object.keys(REALS), ...FLAGS]) out[key] = from[key]!;
  out['foes'] = state.foes.map((f) => ({ ...f }));
  out['bolts'] = state.bolts.map((b) => ({ ...b }));
  out['sweeps'] = state.sweeps.map((s) => ({ ...s }));
  out['shots'] = state.shots.map((s) => ({ ...s }));
  return out;
}

/** `GameModule.deserialize`: the saved run, not paused (the host opens its own pause menu over it). */
export function deserializeBeam(data: JsonValue): BeamState {
  const o = obj(data, 'save');
  const state = initBeam(num(o, 'seed', [0, 0xffffffff], true), {});
  const to = state as unknown as Record<string, unknown>;
  for (const [key, bounds] of Object.entries(INTS)) to[key] = num(o, key, bounds, true);
  for (const [key, bounds] of Object.entries(REALS)) to[key] = num(o, key, bounds, false);
  for (const key of FLAGS) to[key] = flag(o, key);
  state.rng.set(words(o['rng'], 'rng'));
  state.fxRng.set(words(o['fxRng'], 'fxRng'));
  const ups = list(o['ups'], 'ups', UPGRADES.length);
  if (ups.length !== UPGRADES.length) throw new Error('save: bad ups');
  state.ups = ups.map((v, i) => whole(v, 'ups', 0, Math.min(99, UPGRADES[i]!.most)));
  state.offer = list(o['offer'], 'offer', 3).map((v) => whole(v, 'offer', 0, UPGRADES.length - 1));
  if (state.phase === Phase.Cards && state.pick >= state.offer.length) throw new Error('save: bad pick');
  state.foes = list(o['foes'], 'foes', MAX.foes).map((v) => record(v, 'foe', FOE, FOE_INTS) as unknown as Foe);
  state.sweeps = list(o['sweeps'], 'sweeps', MAX.sweeps).map((v) => ({ ...record(v, 'sweep', SWEEP, new Set(['id', 't'])), held: flag(obj(v, 'sweep'), 'held') }) as unknown as Sweep);
  state.shots = list(o['shots'], 'shots', MAX.shots).map((v) => record(v, 'shot', SHOT) as unknown as Shot);
  state.bolts = list(o['bolts'], 'bolts', MAX.bolts).map((v) => ({ ...record(v, 'bolt', BOLT), thorn: flag(obj(v, 'bolt'), 'thorn') }) as unknown as Bolt);
  return state;
}

function obj(v: JsonValue | undefined, what: string): Json {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error(`save: ${what} is not an object`);
  return v as Json;
}

function whole(v: JsonValue | undefined, what: string, lo: number, hi: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) throw new Error(`save: bad ${what}`);
  return v;
}

function num(o: Json, key: string, [lo, hi]: Bounds, int: boolean): number {
  const v = o[key];
  if (int) return whole(v, key, lo, hi);
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new Error(`save: bad ${key}`);
  return v;
}

function flag(o: Json, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw new Error(`save: bad ${key}`);
  return v;
}

function list(v: JsonValue | undefined, what: string, most: number): readonly JsonValue[] {
  if (!Array.isArray(v) || v.length > most) throw new Error(`save: bad ${what}`);
  return v as readonly JsonValue[];
}

function record(v: JsonValue, what: string, fields: Readonly<Record<string, Bounds>>, ints: ReadonlySet<string> = new Set()): Record<string, number> {
  const o = obj(v, what);
  const out: Record<string, number> = {};
  for (const [key, bounds] of Object.entries(fields)) out[key] = num(o, key, bounds, ints.has(key));
  return out;
}

/** An sfc32 state: four uint32 words, not all zero. */
function words(v: JsonValue | undefined, what: string): number[] {
  const out = list(v, what, 4).map((w) => whole(w, what, 0, 0xffffffff));
  if (out.length !== 4 || out.every((w) => w === 0)) throw new Error(`save: bad ${what}`);
  return out;
}
