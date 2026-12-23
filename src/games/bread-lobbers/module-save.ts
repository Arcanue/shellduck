/**
 * Continue-shelf saves for Bread Lobbers (`meta.saveVersion`).
 *
 * A save is the whole match: banks as they stand (craters, soggy patches), every duck, the wind, the
 * turn and its timer, bread in the air, the tally and the RNG. Restoring one gives back the state
 * that was saved, field for field, with one kindness: a match saved in the middle of a turn comes
 * back with the pause card up, so a turn timer never runs before the player is looking. A match
 * saved while paused comes back exactly as it was.
 *
 * Nothing is worth saving before the first turn, in a preview or in a LAN match (one peer's file
 * cannot resume a shared match), so `serialize` returns null there.
 *
 * Who plays each duck, the bot levels and the house ducks' dice (`ctrl`, `levels`, `houseRng`) came
 * later than the first saves; a save without them still loads, as the match it was then: seat 0 a
 * person, every other seat a Normal bot seat, no house ducks.
 *
 * Saves come from disk: `deserialize` checks every field and throws on anything malformed, and it
 * never builds a state that `step` could choke on.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { seedRng } from '../../engine/contracts/index.js';
import { houseSeed } from './module-state.js';
import { BANNER_FRAMES, BLAST_FRAMES, MAP_H, MAP_W, MAX_ANGLE, MAX_DUCKS, MAX_POWER, MAX_TURN_SECONDS, MAX_WIND, MIN_ANGLE, MIN_DUCKS, MIN_POWER, SIM_HZ, START_HP, TRAIL_MAX, WEAPON_COUNT, WET } from './rules.js';
import { SHAPES } from './terrain.js';
import { BANNER_MISS, CARD_HELP, CARD_NONE, CARD_PAUSED, CTRL_BOT, CTRL_HOUSE, CTRL_PERSON, LEVELS, OUT_SOAKED, PUFF_OUT, SETUP_DUCKS, type Blast, type Duck, type LobGame, type Phase, type Shot, type ShotRecord } from './types.js';

type Json = { readonly [key: string]: JsonValue };

/** Format of the save's own fields (bumped with `meta.saveVersion`). */
export const SAVE_FORMAT = 1;

const BIG = 0x7fffffff;
const PHASES: readonly Phase[] = Object.freeze(['ready', 'aim', 'flight', 'settle', 'over']);

/** The map as runs, column by column (banks are tall runs of one thing): `[kind, length, kind, length, …]`. */
export function packCells(cells: Uint8Array): number[] {
  const out: number[] = [];
  let kind = -1;
  let run = 0;
  for (let x = 0; x < MAP_W; x++) {
    for (let y = 0; y < MAP_H; y++) {
      const k = cells[y * MAP_W + x]!;
      if (k === kind) {
        run++;
        continue;
      }
      if (run > 0) out.push(kind, run);
      kind = k;
      run = 1;
    }
  }
  if (run > 0) out.push(kind, run);
  return out;
}

/** The inverse of `packCells`. Throws unless the runs describe exactly one map. */
export function unpackCells(runs: readonly number[]): Uint8Array {
  const cells = new Uint8Array(MAP_W * MAP_H);
  let n = 0;
  for (let i = 0; i + 1 < runs.length; i += 2) {
    const kind = runs[i]!;
    const len = runs[i + 1]!;
    if (kind < 0 || kind > WET || len < 1 || n + len > cells.length) throw new Error('save: bad map');
    for (let k = 0; k < len; k++, n++) cells[(n % MAP_H) * MAP_W + Math.floor(n / MAP_H)] = kind;
  }
  if (n !== cells.length || runs.length % 2 !== 0) throw new Error('save: bad map');
  return cells;
}

const duckJson = (d: Duck): JsonValue => ({ ...d, ammo: [...d.ammo] });
const shotJson = (s: Shot): JsonValue => ({ ...s });
const recordJson = (r: ShotRecord): JsonValue => ({ ...r, damage: [...r.damage], outs: [...r.outs] });

/** `GameModule.serialize`: the match, or null when there is nothing worth resuming. */
export function serializeLob(st: LobGame): JsonValue | null {
  if (st.attract || !st.pausable) return null;
  if (st.phase === 'ready' && st.round === 0) return null;
  return {
    format: SAVE_FORMAT,
    seed: st.seed,
    rng: Array.from(st.rng),
    seats: st.seats,
    turnSteps: st.turnSteps,
    ctrl: [...st.ctrl],
    levels: [...st.levels],
    houseRng: Array.from(st.houseRng),
    round: st.round,
    wins: [...st.wins],
    draws: st.draws,
    shape: st.shape,
    cells: packCells(st.cells),
    waterY: st.waterY,
    ducks: st.ducks.map(duckJson),
    phase: st.phase,
    turn: st.turn,
    turnCount: st.turnCount,
    wind: st.wind,
    timer: st.timer,
    turnFrames: st.turnFrames,
    aimedAt: st.aimedAt,
    phaseFrames: st.phaseFrames,
    walk: st.walk,
    walkWait: st.walkWait,
    pull: st.pull === null ? null : { ...st.pull },
    shots: st.shots.map(shotJson),
    trail: [...st.trail],
    blasts: st.blasts.map((b) => ({ ...b })),
    dirty: { ...st.dirty },
    quiet: st.quiet,
    last: st.last === null ? null : recordJson(st.last),
    winner: st.winner,
    overFrames: st.overFrames,
    card: st.card,
    banner: st.banner === null ? null : { ...st.banner },
    frames: st.frames,
    musicOn: st.musicOn,
  };
}

function obj(v: JsonValue | undefined, what: string): Json {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error(`save: bad ${what}`);
  return v as Json;
}

function int(o: Json, key: string, min: number, max: number): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`save: bad ${key}`);
  return v;
}

function bool(o: Json, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw new Error(`save: bad ${key}`);
  return v;
}

function ints(v: JsonValue | undefined, what: string, min: number, max: number, length?: number, most = 1 << 20): number[] {
  if (!Array.isArray(v) || (length !== undefined && v.length !== length) || v.length > most) throw new Error(`save: bad ${what}`);
  return (v as readonly JsonValue[]).map((x) => {
    if (typeof x !== 'number' || !Number.isInteger(x) || x < min || x > max) throw new Error(`save: bad ${what}`);
    return x;
  });
}

function list(v: JsonValue | undefined, what: string, most: number): readonly JsonValue[] {
  if (!Array.isArray(v) || v.length > most) throw new Error(`save: bad ${what}`);
  return v as readonly JsonValue[];
}

function duck(v: JsonValue): Duck {
  const o = obj(v, 'duck');
  return {
    x: int(o, 'x', 0, MAP_W - 1),
    y: int(o, 'y', 0, MAP_H),
    hp: int(o, 'hp', 0, START_HP),
    out: int(o, 'out', 0, OUT_SOAKED),
    angle: int(o, 'angle', MIN_ANGLE, MAX_ANGLE),
    power: int(o, 'power', MIN_POWER, MAX_POWER),
    weapon: int(o, 'weapon', 0, WEAPON_COUNT - 1),
    ammo: ints(o['ammo'], 'ammo', -1, 99, WEAPON_COUNT),
    fuel: int(o, 'fuel', 0, 1000),
    soggy: bool(o, 'soggy'),
    shove: int(o, 'shove', -MAP_W, MAP_W),
    fall: int(o, 'fall', 0, MAP_H),
    tumble: int(o, 'tumble', 0, 1000),
    hurt: int(o, 'hurt', 0, 1000),
    dealt: int(o, 'dealt', 0, BIG),
    taken: int(o, 'taken', 0, BIG),
  };
}

function shot(v: JsonValue, seats: number): Shot {
  const o = obj(v, 'shot');
  return {
    kind: int(o, 'kind', 0, WEAPON_COUNT - 1),
    seat: int(o, 'seat', 0, seats - 1),
    x: int(o, 'x', -BIG, BIG),
    y: int(o, 'y', -BIG, BIG),
    vx: int(o, 'vx', -BIG, BIG),
    vy: int(o, 'vy', -BIG, BIG),
    age: int(o, 'age', 0, BIG),
    bounces: int(o, 'bounces', 0, 100),
    skipped: bool(o, 'skipped'),
    dig: int(o, 'dig', 0, MAP_W),
    dirX: int(o, 'dirX', -65536, 65536),
    dirY: int(o, 'dirY', -65536, 65536),
    dug: int(o, 'dug', 0, MAP_W),
    live: bool(o, 'live'),
    hitX: int(o, 'hitX', -BIG, BIG),
    hitY: int(o, 'hitY', -BIG, BIG),
    hitDuck: int(o, 'hitDuck', -1, seats - 1),
    bounced: bool(o, 'bounced'),
    entered: bool(o, 'entered'),
  };
}

function blast(v: JsonValue): Blast {
  const o = obj(v, 'blast');
  return { x: int(o, 'x', -MAP_W, 2 * MAP_W), y: int(o, 'y', -MAP_H, 2 * MAP_H), r: int(o, 'r', 0, MAP_W), age: int(o, 'age', 0, BLAST_FRAMES), kind: int(o, 'kind', 0, PUFF_OUT) };
}

function record(v: JsonValue, seats: number): ShotRecord {
  const o = obj(v, 'last');
  return {
    seat: int(o, 'seat', 0, seats - 1),
    weapon: int(o, 'weapon', 0, WEAPON_COUNT - 1),
    angle: int(o, 'angle', MIN_ANGLE - 10, MAX_ANGLE + 10),
    power: int(o, 'power', MIN_POWER, MAX_POWER),
    hitX: int(o, 'hitX', -BIG, BIG),
    hitY: int(o, 'hitY', -BIG, BIG),
    damage: ints(o['damage'], 'damage', 0, BIG, seats),
    outs: ints(o['outs'], 'outs', 0, OUT_SOAKED, seats),
    bounces: int(o, 'bounces', 0, BIG),
    skipped: bool(o, 'skipped'),
    direct: bool(o, 'direct'),
    warped: bool(o, 'warped'),
    done: bool(o, 'done'),
  };
}

/** `GameModule.deserialize`. Throws on a malformed or impossible save. */
export function deserializeLob(data: JsonValue): LobGame {
  const o = obj(data, 'save');
  if (o['format'] !== SAVE_FORMAT) throw new Error('save: unknown format');
  const seats = int(o, 'seats', MIN_DUCKS, MAX_DUCKS);
  const phase = o['phase'];
  if (typeof phase !== 'string' || !PHASES.includes(phase as Phase)) throw new Error('save: bad phase');
  const ducks = list(o['ducks'], 'ducks', MAX_DUCKS).map(duck);
  if (ducks.length !== seats) throw new Error('save: bad ducks');
  const turn = int(o, 'turn', 0, seats - 1);
  const winner = int(o, 'winner', -2, seats - 1);
  if ((phase === 'over') !== (winner !== -2)) throw new Error('save: bad winner');
  const shots = list(o['shots'], 'shots', 8).map((s) => shot(s, seats));
  if (phase === 'flight' && !shots.some((s) => s.live)) throw new Error('save: a flight with no bread');
  const pullRaw = o['pull'];
  const pullObj = pullRaw === null ? null : obj(pullRaw, 'pull');
  const bannerRaw = o['banner'];
  const bannerObj = bannerRaw === null ? null : obj(bannerRaw, 'banner');
  const dirty = obj(o['dirty'], 'dirty');
  const lastRaw = o['last'];
  const seed = int(o, 'seed', 0, 0xffffffff);
  // Older saves (see the file comment): seat 0 a person, the others bot seats at Normal.
  const ctrl = o['ctrl'] === undefined ? Array.from({ length: seats }, (_, i) => (i === 0 ? CTRL_PERSON : CTRL_BOT)) : ints(o['ctrl'], 'ctrl', CTRL_PERSON, CTRL_HOUSE, seats);
  const levels = o['levels'] === undefined ? new Array<number>(seats).fill(1) : ints(o['levels'], 'levels', 0, LEVELS.length - 1, seats);
  const houseRng = o['houseRng'] === undefined ? seedRng(houseSeed(seed)) : Uint32Array.from(ints(o['houseRng'], 'houseRng', 0, 0xffffffff, 4));
  let card = int(o, 'card', CARD_NONE, CARD_HELP);
  // Saved mid-turn with no card up: come back paused, so the turn timer waits for the player.
  if (card === CARD_NONE && (phase === 'aim' || phase === 'flight' || phase === 'settle')) card = CARD_PAUSED;
  return {
    seed,
    rng: Uint32Array.from(ints(o['rng'], 'rng', 0, 0xffffffff, 4)),
    seats,
    attract: false,
    pausable: true,
    turnSteps: int(o, 'turnSteps', 0, MAX_TURN_SECONDS * SIM_HZ),
    ctrl,
    levels,
    houseRng,
    setupRow: SETUP_DUCKS,
    round: int(o, 'round', 0, BIG),
    wins: ints(o['wins'], 'wins', 0, BIG, seats),
    draws: int(o, 'draws', 0, BIG),
    shape: int(o, 'shape', 0, SHAPES.length - 1),
    cells: unpackCells(ints(o['cells'], 'cells', 0, MAP_H * MAP_W, undefined, 4 * MAP_W * MAP_H)),
    waterY: int(o, 'waterY', 0, MAP_H),
    ducks,
    phase: phase as Phase,
    turn,
    turnCount: int(o, 'turnCount', 0, BIG),
    wind: int(o, 'wind', -MAX_WIND, MAX_WIND),
    timer: int(o, 'timer', 0, MAX_TURN_SECONDS * SIM_HZ),
    turnFrames: int(o, 'turnFrames', 0, 0x7fff),
    aimedAt: int(o, 'aimedAt', -1, 0x7fff),
    phaseFrames: int(o, 'phaseFrames', 0, 0x7fff),
    walk: int(o, 'walk', -MAP_W, MAP_W),
    walkWait: int(o, 'walkWait', -BIG, BIG),
    pull: pullObj === null ? null : { ax: int(pullObj, 'ax', -MAP_W, 2 * MAP_W), ay: int(pullObj, 'ay', -MAP_H, 2 * MAP_H), px: int(pullObj, 'px', -MAP_W, 2 * MAP_W), py: int(pullObj, 'py', -MAP_H, 2 * MAP_H) },
    shots,
    trail: ints(o['trail'], 'trail', 0, MAP_H * 256, undefined, TRAIL_MAX),
    blasts: list(o['blasts'], 'blasts', 64).map(blast),
    dirty: { x0: int(dirty, 'x0', 0, MAP_W), x1: int(dirty, 'x1', -1, MAP_W - 1) },
    quiet: int(o, 'quiet', 0, BIG),
    last: lastRaw === null ? null : record(lastRaw as JsonValue, seats),
    winner,
    overFrames: int(o, 'overFrames', 0, 0x7fff),
    card,
    banner: bannerObj === null ? null : { kind: int(bannerObj, 'kind', 0, BANNER_MISS), seat: int(bannerObj, 'seat', -1, seats - 1), frames: int(bannerObj, 'frames', 1, BANNER_FRAMES) },
    frames: int(o, 'frames', 0, BIG),
    musicOn: false,
    events: [],
  };
}
