/**
 * Continue-shelf saves for Pond Push: the whole match, phase and all, so a restored game is the very
 * same state (its hash included) and plays on exactly as the original would have. A LAN match and
 * an attract preview are never saved.
 *
 * `deserialize` checks every field (saves come from disk): integer ranges, array lengths that match
 * the seat and duck counts, and a phase name it knows. Anything off throws.
 */

import type { BotLevel, JsonValue } from '../../engine/contracts/index.js';
import { RNG_STATE_WORDS } from '../../engine/contracts/index.js';
import { PLAN_SECONDS_MAX, PLAN_SECONDS_MIN, SIM_HZ, ducksPerPlayer, type Move, type Phase, type PondState } from './module-state.js';
import { FALL_FRAMES, MAX_POWER, type Duck, type Floe } from './physics.js';

type Json = { readonly [key: string]: JsonValue };

const PHASES: readonly Phase[] = Object.freeze(['plan', 'reveal', 'slide', 'shrink', 'over']);
const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;

/** `GameModule.serialize`: the match, or null for LAN matches and previews. */
export function serializePond(state: PondState): JsonValue | null {
  // Nothing has happened while the setup card is up (and the card is not worth a Continue entry).
  if (state.lan || state.attract || state.setup !== null) return null;
  const floe = (f: Floe): Json => ({ cx: f.cx, cy: f.cy, r: f.r });
  const moves = (plans: readonly (readonly Move[])[]): JsonValue => plans.map((p) => p.map((m) => [m.dir, m.power]));
  return {
    seed: state.seed,
    players: state.players,
    planLimit: state.planLimit,
    rng: Array.from(state.rng),
    match: state.match,
    round: state.round,
    phase: state.phase,
    phaseFrames: state.phaseFrames,
    floe: floe(state.floe),
    nextFloe: floe(state.nextFloe),
    oldFloe: floe(state.oldFloe),
    ducks: state.ducks.map((d) => [d.owner, d.x, d.y, d.vx, d.vy, d.alive ? 1 : 0, d.fall, d.lastHit]),
    plans: moves(state.plans),
    locked: state.locked.map((l) => (l ? 1 : 0)),
    revealed: moves(state.revealed),
    cursor: [...state.cursor],
    drag: [...state.drag],
    press: [...state.press],
    aimed: state.aimed.map((a) => (a ? 1 : 0)),
    paused: state.paused,
    winner: state.winner,
    wins: [...state.wins],
    knockoffs: [...state.knockoffs],
    house: state.house.map((h) => (h ? 1 : 0)),
    houseLevel: state.houseLevel,
    houseRng: state.houseRng.map((r) => Array.from(r)),
    botLevel: state.botLevel,
    person: state.person,
    musicOn: state.musicOn,
  };
}

/** `GameModule.deserialize`. Throws on a malformed save. */
export function deserializePond(data: JsonValue): PondState {
  const o = obj(data, 'save');
  const players = int(o['players'], 'players', 2, 4);
  const ducksPer = ducksPerPlayer(players);
  const total = players * ducksPer;
  const rng = ints(o['rng'], 'rng', RNG_STATE_WORDS, 0, 0xffffffff);
  const phase = o['phase'];
  if (typeof phase !== 'string' || !(PHASES as readonly string[]).includes(phase)) throw new Error('save: bad phase');
  const ducks: Duck[] = arr(o['ducks'], 'ducks', total).map((v, i) => {
    const f = ints(v, 'duck', 8, INT32_MIN, INT32_MAX);
    if (f[0] !== Math.floor(i / ducksPer)) throw new Error('save: duck owner out of order');
    if (f[5] !== 0 && f[5] !== 1) throw new Error('save: bad duck alive flag');
    if (f[6]! < -1 || f[6]! > FALL_FRAMES || f[7]! < -1 || f[7]! >= players) throw new Error('save: bad duck');
    return { owner: f[0]!, x: f[1]!, y: f[2]!, vx: f[3]!, vy: f[4]!, alive: f[5] === 1, fall: f[6]!, lastHit: f[7]! };
  });
  const plansOf = (v: JsonValue | undefined, what: string, count: number): Move[][] =>
    arr(v, what, count).map((p) =>
      arr(p, what, ducksPer).map((m) => {
        const [dir, power] = ints(m, what, 2, 0, 15);
        if (power! > MAX_POWER) throw new Error(`save: bad ${what}`);
        return { dir: dir!, power: power! };
      }),
    );
  const revealedRaw = o['revealed'];
  const revealedCount = Array.isArray(revealedRaw) && revealedRaw.length === 0 ? 0 : players;
  const planLimit = int(o['planLimit'], 'planLimit', PLAN_SECONDS_MIN * SIM_HZ, PLAN_SECONDS_MAX * SIM_HZ);
  const paused = o['paused'];
  const musicOn = o['musicOn'];
  if (typeof paused !== 'boolean' || typeof musicOn !== 'boolean') throw new Error('save: bad flags');
  const drag = ints(o['drag'], 'drag', players, -1, ducksPer - 1);
  // Saves made before the click fix carry no press point: a drag held then aims from its duck's place.
  const hasPress = o['press'] !== undefined || o['aimed'] !== undefined;
  const press = hasPress ? ints(o['press'], 'press', players * 2, INT32_MIN, INT32_MAX) : drag.flatMap((k, p) => (k < 0 ? [0, 0] : [ducks[p * ducksPer + k]!.x, ducks[p * ducksPer + k]!.y]));
  const aimed = hasPress ? ints(o['aimed'], 'aimed', players, 0, 1).map((v) => v === 1) : drag.map((k) => k >= 0);
  // Saves from before house players carry none: every seat was the host's.
  const hasHouse = o['house'] !== undefined;
  const house = hasHouse ? ints(o['house'], 'house', players, 0, 1).map((v) => v === 1) : Array.from({ length: players }, () => false);
  const houseRng = hasHouse ? arr(o['houseRng'], 'houseRng', players).map((r) => Uint32Array.from(ints(r, 'houseRng', RNG_STATE_WORDS, 0, 0xffffffff))) : house.map(() => new Uint32Array(RNG_STATE_WORDS));
  const levelOf = (v: JsonValue | undefined, what: string): BotLevel => {
    if (v !== 'easy' && v !== 'normal' && v !== 'hard') throw new Error(`save: bad ${what}`);
    return v;
  };
  const houseLevel = hasHouse ? levelOf(o['houseLevel'], 'houseLevel') : 'normal';
  const botLevel = o['botLevel'] === undefined || o['botLevel'] === null ? null : levelOf(o['botLevel'], 'botLevel');
  return {
    seed: int(o['seed'], 'seed', 0, 0xffffffff),
    players,
    ducksPer,
    planLimit,
    rng: Uint32Array.from(rng),
    match: int(o['match'], 'match', 0, 1_000_000),
    round: int(o['round'], 'round', 0, 1_000),
    phase: phase as Phase,
    phaseFrames: int(o['phaseFrames'], 'phaseFrames', 0, 0x7fff),
    floe: floeOf(o['floe'], 'floe'),
    nextFloe: floeOf(o['nextFloe'], 'nextFloe'),
    oldFloe: floeOf(o['oldFloe'], 'oldFloe'),
    ducks,
    plans: plansOf(o['plans'], 'plans', players),
    locked: ints(o['locked'], 'locked', players, 0, 1).map((v) => v === 1),
    revealed: plansOf(revealedRaw, 'revealed', revealedCount),
    cursor: ints(o['cursor'], 'cursor', players, 0, ducksPer - 1),
    drag,
    press,
    aimed,
    paused,
    winner: int(o['winner'], 'winner', -2, players - 1),
    wins: ints(o['wins'], 'wins', players, 0, 1_000_000),
    knockoffs: ints(o['knockoffs'], 'knockoffs', players, 0, 1_000),
    house,
    houseLevel,
    houseRng,
    botLevel,
    setup: null,
    // Saves before the field were local matches with the person in seat 0.
    person: o['person'] === undefined ? 0 : int(o['person'], 'person', -1, players - 1),
    attract: false,
    lan: false,
    musicOn,
    events: [],
  };
}

function obj(v: JsonValue | undefined, what: string): Json {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error(`save: ${what} is not an object`);
  return v as Json;
}

function arr(v: JsonValue | undefined, what: string, n: number): readonly JsonValue[] {
  if (!Array.isArray(v) || v.length !== n) throw new Error(`save: bad ${what}`);
  return v as readonly JsonValue[];
}

function int(v: JsonValue | undefined, what: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`save: bad ${what}`);
  return v;
}

function ints(v: JsonValue | undefined, what: string, n: number, min: number, max: number): number[] {
  return arr(v, what, n).map((x) => int(x, what, min, max));
}

function floeOf(v: JsonValue | undefined, what: string): Floe {
  const o = obj(v, what);
  return { cx: int(o['cx'], what, -0x200000, 0x200000), cy: int(o['cy'], what, -0x200000, 0x200000), r: int(o['r'], what, 0, 0x200000) };
}
