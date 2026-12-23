/**
 * Continue-shelf saves (contracts/game.ts `serialize`/`deserialize`, `meta.saveVersion`).
 *
 * A save is the whole state, so a restored run is the saved run exactly: the same future for the
 * same inputs. The city does not travel, only its seed. The title is not worth saving.
 *
 * Saves come from disk. `deserialize` checks every number against a range and every index against
 * the city it points into, and throws on anything else: it never builds a state the rules could
 * choke on. The tables below are both the format and the check.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { CARS } from './cars.js';
import { cityOf } from './city.js';
import { CITY_H, CITY_W, DISTRICTS, NO_DISTRICT, TILE, type City } from './city-types.js';
import { BARKS, GIGS, MISSIONS, SCRIPTS } from './missions.js';
import { CARGO_MAX, MAX_BROKEN, MAX_CARS, MAX_FX, MAX_SKIDS, NAB_STEPS } from './sim-tuning.js';
import { TRACK_CHASE, TRACK_TOWN, initCaper } from './module-state.js';
import { TOP_GEAR } from './sim-player.js';
import { GOODS } from './sim-trade.js';
import { BTN, FX, JOB, MODE, NOTE, PANEL, type CaperState, type Car, type Cone, type Fx, type Ped, type Skid } from './sim-types.js';

type Json = { readonly [key: string]: JsonValue };
type Row = Record<string, number>;
/** A field: its name, the least and the most it may be, and whether it has a fraction. */
type Field = readonly [key: string, min: number, max: number, real?: 1];

const X = CITY_W * TILE;
const Y = CITY_H * TILE;
const FAST = 2000;
const LONG = 1e9;
const TURN = 4096;

const at: readonly Field[] = [['x', -64, X + 64, 1], ['y', -64, Y + 64, 1]];
const speed: readonly Field[] = [['vx', -FAST, FAST, 1], ['vy', -FAST, FAST, 1]];

const PLAYER: readonly Field[] = [...at, ['a', 0, TURN, 1], ...speed, ['car', -1, LONG], ['hop', 0, 600], ['swim', 0, LONG], ['gait', 0, LONG], ['carry', 0, 1], ['boost', 0, 1, 1], ['drift', 0, LONG]];
const HEAT: readonly Field[] = [['pts', 0, 6, 1], ['unseen', -600, LONG], ['lx', -64, X + 64, 1], ['ly', -64, Y + 64, 1], ['nab', 0, NAB_STEPS + 1], ['copter', 0, LONG, 1], ['cx', -FAST, X + FAST, 1], ['cy', -FAST, Y + FAST, 1], ['wait', 0, LONG], ['blockWait', 0, LONG], ['run', 0, LONG], ['peak', 0, 5]];
const LOCK: readonly Field[] = [['car', -1, LONG], ['pin', 0, 9], ['pins', 1, 9], ['at', 0, 1, 1], ['way', -1, 1], ['notch', 0, 1, 1], ['half', 0, 0.5, 1], ['tries', 0, 9]];
const JOBS: readonly Field[] = [['kind', JOB.NONE, JOB.RACE], ['id', 0, 99], ['stage', 0, 99], ['left', -1, LONG, 1], ['t', 0, LONG], ['n', 0, LONG], ['bumps', 0, LONG], ['has', 0, 1], ['x', -64, X + 64, 1], ['y', -64, Y + 64, 1], ['hold', 0, 1, 1], ['pay', 0, LONG, 1], ['car', -1, LONG]];
const FXS: readonly Field[] = [['k', 0, Math.max(...Object.values(FX))], ['x', -FAST, X + FAST, 1], ['y', -FAST, Y + FAST, 1], ...speed, ['t', 0, 600], ['max', 1, 600]];
const SKIDS: readonly Field[] = [...at, ['a', 0, TURN, 1], ['f', 0, LONG]];
const CONES: readonly Field[] = [...at, ...speed, ['hit', 0, LONG]];
const PEDS: readonly Field[] = [['id', 0, LONG], ['kind', 0, 99], ...at, ['dir', 0, 3], ['mode', 0, 3], ['t', 0, LONG], ...speed, ['say', -1, BARKS.length - 1]];

const RETRY: readonly Field[] = [['kind', 0, JOB.RACE], ['id', 0, 99], ['stage', 0, 99], ['t', 0, LONG], ['tries', 0, LONG]];

function carFields(city: City): readonly Field[] {
  const edges = city.edges.length - 1;
  return [['id', 1, LONG], ['kind', 0, CARS.length - 1], ['paint', 0, 15], ...at, ...speed, ['a', 0, TURN, 1], ['hp', -LONG, 1000, 1], ['who', 0, 8], ['locked', 0, 1], ['tag', 0, 99], ['spot', -1, city.parked.length - 1], ['edge', -1, edges], ['dir', 0, 1], ['s', -FAST, 1e5, 1], ['next', -1, edges], ['turn', 0, 2, 1], ['pass', -FAST, FAST, 1], ['out', -FAST, FAST, 1], ['sp', -FAST, FAST, 1], ['rev', 0, 6000], ['stuck', 0, LONG], ['t', -LONG, LONG], ['role', -LONG, LONG], ['wet', 0, LONG], ['honk', 0, 6000], ['slip', 0, LONG, 1]];
}

/** Plain numbers of the state itself. */
const SELF: readonly Field[] = [
  ['frame', 0, LONG], ['clock', 0, 1440, 1], ['mode', MODE.PLAY, MODE.PAUSED], ['modeT', 0, LONG], ['camX', -99, 99, 1], ['camY', -99, 99, 1], ['nextId', 1, LONG],
  ['story', 0, MISSIONS.length], ['crumbs', 0, LONG], ['earned', 0, LONG], ['visit', -LONG, LONG, 1], ['minutes', 0, LONG, 1], ['panel', PANEL.NONE, PANEL.MARKET], ['sel', 0, GOODS.length - 1],
  ['mapX', -64, X + 64, 1], ['mapY', -64, Y + 64, 1], ['gear', -1, TOP_GEAR], ['goalA', -1, TURN, 1], ['walk', -1, 3], ['held', 0, LONG], ['prev', 0, BTN.BACK * 2 - 1], ['scheme', 0, 1], ['tune', 0, 2], ['got', 0, 255],
];

const pack = (row: unknown, fields: readonly Field[]): number[] => fields.map(([k]) => (row as Row)[k]!);

/** `GameModule.serialize`: a save of a run, or null on the title. */
export function serializeCaper(state: CaperState): JsonValue | null {
  if (state.mode === MODE.READY) return null;
  const cars = carFields(cityOf(state.seed));
  return {
    seed: state.seed,
    rng: [...state.rng],
    self: pack(state, SELF),
    player: pack(state.player, PLAYER),
    heat: pack(state.heat, HEAT),
    lock: pack(state.lock, LOCK),
    job: pack(state.job, JOBS),
    cars: state.cars.map((c) => pack(c, cars)),
    peds: state.peds.map((p) => pack(p, PEDS)),
    cones: state.cones.map((c) => pack(c, CONES)),
    fx: state.fx.map((e) => pack(e, FXS)),
    skids: state.skids.map((k) => pack(k, SKIDS)),
    broken: [...state.broken],
    taken: [...state.taken],
    talk: [state.talk.set, state.talk.line, state.talk.t],
    note: [state.note.k, state.note.n, state.note.t],
    retry: [state.retry.kind, state.retry.id, state.retry.stage, state.retry.t, state.retry.tries],
    way: [state.way.on, state.way.x, state.way.y],
    tip: [state.tip.good, state.tip.district, state.tip.until],
    medals: [...state.medals],
    times: [...state.times],
    golden: state.golden.join(''),
    cargo: [...state.cargo],
    cargoCost: [...state.cargoCost],
    district: state.district,
  };
}

/** `GameModule.deserialize`: the saved run. Throws on a malformed save. */
export function deserializeCaper(data: JsonValue): CaperState {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('save: not an object');
  const o = data as Json;
  const seed = num(o['seed'], 'seed', 0, 0xffffffff);
  const city = cityOf(seed);
  const st = initCaper(seed);
  const row = (key: string, fields: readonly Field[]): Row => unpack(o[key], key, fields);
  const rows = (key: string, fields: readonly Field[], most: number): Row[] => list(o[key], key, 0, most).map((v, i) => unpack(v, `${key}[${i}]`, fields));
  const ints = (key: string, length: readonly [number, number], max: number, min = 0): number[] => list(o[key], key, length[0], length[1]).map((v, i) => num(v, `${key}[${i}]`, min, max));

  st.rng = Uint32Array.from(ints('rng', [4, 4], 0xffffffff));
  Object.assign(st, row('self', SELF));
  st.player = row('player', PLAYER) as unknown as CaperState['player'];
  st.heat = row('heat', HEAT) as unknown as CaperState['heat'];
  st.lock = row('lock', LOCK) as unknown as CaperState['lock'];
  st.job = row('job', JOBS) as unknown as CaperState['job'];
  st.cars = rows('cars', carFields(city), MAX_CARS + 24) as unknown as Car[];
  st.peds = rows('peds', PEDS, 200) as unknown as Ped[];
  st.cones = rows('cones', CONES, 200) as unknown as Cone[];
  st.fx = rows('fx', FXS, MAX_FX * 2) as unknown as Fx[];
  st.skids = rows('skids', SKIDS, MAX_SKIDS * 2) as unknown as Skid[];
  st.broken = ints('broken', [0, MAX_BROKEN * 2], city.props.length - 1);
  st.taken = ints('taken', [0, 200], city.parked.length - 1);

  const [set, line, talkT] = triple(o['talk'], 'talk', [-1, SCRIPTS.length - 1], [0, 99], [0, LONG]);
  if (set! >= 0 && line! >= SCRIPTS[set!]!.length) throw new Error('save: bad talk');
  st.talk = { set: set!, line: line!, t: talkT! };
  const [k, n, noteT] = triple(o['note'], 'note', [0, NOTE.BEST], [-1, LONG], [0, 600]);
  if ((k === NOTE.MISSION && (n! < 0 || n! >= MISSIONS.length)) || (k === NOTE.GO && (n! < 0 || n! >= GIGS.length)) || (k === NOTE.MEDAL && (n! < 1 || n! > 3)) || (k === NOTE.DISTRICT && (n! < 0 || n! >= DISTRICTS))) throw new Error('save: bad note');
  st.note = { k: k!, n: n!, t: noteT! };
  const retry = row('retry', RETRY);
  job(retry['kind']!, retry['id']!, retry['stage']!, 'retry');
  st.retry = retry as unknown as CaperState['retry'];
  job(st.job.kind, st.job.id, st.job.stage, 'job');
  const [on, wx, wy] = triple(o['way'], 'way', [0, 1], [-64, X + 64], [-64, Y + 64], true);
  st.way = { on: on!, x: wx!, y: wy! };
  const [good, district, until] = triple(o['tip'], 'tip', [0, GOODS.length - 1], [0, DISTRICTS - 1], [0, LONG], true);
  if (!Number.isInteger(on) || !Number.isInteger(good) || !Number.isInteger(district)) throw new Error('save: bad tip');
  st.tip = { good: good!, district: district!, until: until! };

  st.medals = ints('medals', [GIGS.length, GIGS.length], 3);
  st.times = ints('times', [GIGS.length, GIGS.length], LONG);
  const golden = o['golden'];
  if (typeof golden !== 'string' || golden.length !== city.crumbs.length || !/^[01]*$/.test(golden)) throw new Error('save: bad golden');
  st.golden = Array.from(golden, Number);
  st.goldenFound = st.golden.reduce((sum, g) => sum + g, 0);
  st.cargo = ints('cargo', [GOODS.length, GOODS.length], CARGO_MAX);
  if (st.cargo.reduce((sum, c) => sum + c, 0) > CARGO_MAX) throw new Error('save: bad cargo');
  st.cargoCost = list(o['cargoCost'], 'cargoCost', GOODS.length, GOODS.length).map((v, i) => real(v, `cargoCost[${i}]`, -1, LONG));
  st.district = num(o['district'], 'district', 0, NO_DISTRICT);
  if (st.district >= DISTRICTS) throw new Error('save: bad district');

  const ids = new Set(st.cars.map((c) => c.id));
  if (ids.size !== st.cars.length || st.cars.some((c) => c.id >= st.nextId)) throw new Error('save: bad car ids');
  if (st.player.car >= 0 && !ids.has(st.player.car)) throw new Error('save: the player drives nothing');
  // The music was playing when the run was saved: ask the host for it again.
  st.ev = st.tune === 0 ? [] : [{ type: 'music', track: st.tune === 2 ? TRACK_CHASE : TRACK_TOWN }];
  return st;
}

/** A job, its number and its stage belong together. */
function job(kind: number, id: number, stage: number, what: string): void {
  if (kind === JOB.NONE) return;
  if (kind === JOB.MISSION) {
    if (id >= MISSIONS.length || stage >= MISSIONS[id]!.stages.length) throw new Error(`save: bad ${what}`);
  } else if (!GIGS.some((g) => g.kind === kind && g.id === id)) throw new Error(`save: bad ${what}`);
}

// ─── Checks ──────────────────────────────────────────────────────────────────────────────────────

function real(v: JsonValue | undefined, what: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`save: bad ${what}`);
  return v;
}

function num(v: JsonValue | undefined, what: string, min: number, max: number): number {
  const n = real(v, what, min, max);
  if (!Number.isInteger(n)) throw new Error(`save: bad ${what}`);
  return n;
}

function list(v: JsonValue | undefined, what: string, min: number, max: number): readonly JsonValue[] {
  if (!Array.isArray(v) || v.length < min || v.length > max) throw new Error(`save: bad ${what}`);
  return v as readonly JsonValue[];
}

function triple(v: JsonValue | undefined, what: string, a: readonly [number, number], b: readonly [number, number], c: readonly [number, number], fractions = false): number[] {
  const check = fractions ? real : num;
  return list(v, what, 3, 3).map((n, i) => check(n, `${what}[${i}]`, ...([a, b, c][i]!)));
}

function unpack(v: JsonValue | undefined, what: string, fields: readonly Field[]): Row {
  const row = list(v, what, fields.length, fields.length);
  const out: Row = {};
  fields.forEach(([key, min, max, fraction], i) => {
    out[key] = (fraction === 1 ? real : num)(row[i], `${what}.${key}`, min, max);
  });
  return out;
}
