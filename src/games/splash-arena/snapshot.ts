/**
 * Splash Arena's binary snapshots: `snapshotSplash` (save), `restoreSplash` (load) and `hashSplash`.
 *
 * The bytes are canonical: fixed field order, little-endian, nothing but the state's integers, so
 * equal states give equal bytes on every machine, and `snapshot(restore(b))` gives `b` back. A
 * snapshot is about 1.6 KB (the limit is 64 KB). `restoreSplash` trusts nothing: the bytes may come
 * from a LAN peer, so every field is range-checked and anything off throws.
 *
 * Layout, version 1:
 *   u8 version · u32 seed · 7 × u8 settings · u16 clock · u8 phase · u16 phaseT, tick, round · u32 matchNo ·
 *   4 × u8 layout, paused, help, menuRow · 2 × i8 winners · u8 sudden · u16 tideT · u8 tideN,
 *   chainBest, musicOn, played · 4 × u32 rng · 6 × 195 bytes of pond · 4 ducks × 33 × i16 ·
 *   u8 n + n seeds × 9 × u8 · u8 n + n marks × 5 × u8 · u16 n + n event quads × 4 × i32
 */

import { hash32 } from '../../engine/contracts/index.js';
import {
  BEST_OF,
  BLAST_TICKS,
  CELLS,
  FUSE_TICKS,
  GRID_H,
  GRID_W,
  ITEM_KINDS,
  LAYOUTS,
  MAX_DUCKS,
  MAX_EVENT_QUADS,
  MAX_FX,
  MAX_LIVE_SEEDS,
  MAX_RANGE,
  MAX_ROUND_SECONDS,
  MAX_SEEDS,
  MIN_ROUND_SECONDS,
  Phase,
  RESPAWN_TICKS,
  TICK_HZ,
  Tile,
  type Duck,
  type Fx,
  type Seed,
  type SplashState,
} from './rules.js';

/** Version of the byte layout. */
export const SNAPSHOT_VERSION = 1;

/** A duck's fields in snapshot order, with the range each must lie in. */
export const DUCK_FIELDS: readonly (readonly [keyof Duck, number, number])[] = Object.freeze([
  ['on', 0, 1],
  ['alive', 0, 1],
  ['x', 1, GRID_W - 2],
  ['y', 1, GRID_H - 2],
  ['fx', 1, GRID_W - 2],
  ['fy', 1, GRID_H - 2],
  ['moveT', 0, 3],
  ['moveN', 2, 3],
  ['moved', 0, 1],
  ['face', 1, 4],
  ['mask', 0, 63],
  ['want', 0, 4],
  ['queued', 0, 4],
  ['heading', 0, 4],
  ['turn', 0, 4],
  ['flip', 0, 1],
  ['latch', 0, 1],
  ['range', 1, MAX_RANGE],
  ['cap', 1, MAX_SEEDS],
  ['flippers', 0, 1],
  ['kick', 0, 1],
  ['shield', 0, 1],
  ['inv', 0, 255],
  ['respawn', 0, RESPAWN_TICKS],
  ['outTick', -1, 32767],
  ['soakT', 0, 255],
  ['wins', 0, 15],
  ['soaks', 0, 32767],
  ['points', -9, 32767],
  ['reeds', 0, 255],
  ['bot', 0, 1],
  ['level', 0, 2],
  ['think', 0, 255],
  ['goal', -1, CELLS - 1],
  ['alarm', 0, 255],
] as const);

const SEED_BYTES = 9;
const FX_BYTES = 5;
const FIXED_BYTES = 1 + 4 + 8 + 2 + 6 + 4 + 4 + 2 + 1 + 2 + 4 + 16 + 6 * CELLS + MAX_DUCKS * DUCK_FIELDS.length * 2;

function sizeOf(state: SplashState): number {
  return FIXED_BYTES + 1 + state.seeds.length * SEED_BYTES + 1 + state.fx.length * FX_BYTES + 2 + state.ev.length * 4;
}

/** The largest snapshot the rules allow (about 6 KB; a usual one is 1.6 KB). */
export const MAX_SNAPSHOT = FIXED_BYTES + 1 + MAX_LIVE_SEEDS * SEED_BYTES + 1 + MAX_FX * FX_BYTES + 2 + MAX_EVENT_QUADS * 16;

/** Written afresh by every `write`: nothing is read from it that the same call did not put there. */
const scratch = new Uint8Array(MAX_SNAPSHOT);

/** Writes the state into the scratch buffer and returns its length. */
function write(state: SplashState): number {
  const size = sizeOf(state);
  if (size > MAX_SNAPSHOT) fail(`a state of ${size} bytes holds more than the rules allow`);
  const out = scratch;
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  let o = 0;
  const u8 = (v: number): void => {
    out[o++] = v;
  };
  const u16 = (v: number): void => {
    view.setUint16(o, v, true);
    o += 2;
  };
  const u32 = (v: number): void => {
    view.setUint32(o, v >>> 0, true);
    o += 4;
  };
  u8(SNAPSHOT_VERSION);
  u32(state.seed);
  u8(state.attract);
  u8(state.seats);
  u8(state.ducksN);
  u8(state.level);
  u8(state.mode);
  u8(state.rounds);
  u8(state.arenaPick);
  u16(state.clock);
  u8(state.phase);
  u16(state.phaseT);
  u16(state.tick);
  u16(state.round);
  u32(state.matchNo);
  u8(state.layout);
  u8(state.paused);
  u8(state.help);
  u8(state.menuRow);
  view.setInt8(o++, state.roundWinner);
  view.setInt8(o++, state.matchWinner);
  u8(state.sudden);
  u16(state.tideT);
  u8(state.tideN);
  u8(state.chainBest);
  u8(state.musicOn);
  u8(state.played);
  for (let i = 0; i < 4; i++) u32(state.rng[i]!);
  for (const grid of [state.tiles, state.hidden, state.items, state.wet, state.wetBy, state.wetAx]) {
    out.set(grid, o);
    o += CELLS;
  }
  for (let i = 0; i < MAX_DUCKS; i++) {
    const d = state.ducks[i]!;
    for (const [key] of DUCK_FIELDS) {
      view.setInt16(o, d[key], true);
      o += 2;
    }
  }
  u8(state.seeds.length);
  for (const s of state.seeds) {
    u8(s.x);
    u8(s.y);
    u8(s.owner);
    u8(s.fuse);
    u8(s.range);
    u8(s.dir);
    u8(s.slid);
    u8(s.link);
    u8(s.root);
  }
  u8(state.fx.length);
  for (const f of state.fx) {
    u8(f.kind);
    u8(f.x);
    u8(f.y);
    u8(f.a);
    u8(f.t);
  }
  u16(state.ev.length >> 2);
  for (const v of state.ev) {
    view.setInt32(o, v, true);
    o += 4;
  }
  return o;
}

/** `GameModule.snapshot`: the whole state as canonical bytes. */
export function snapshotSplash(state: SplashState): Uint8Array {
  const n = write(state);
  return scratch.slice(0, n);
}

/** `GameModule.hash`: FNV-1a over the snapshot bytes, without copying them. */
export function hashSplash(state: SplashState): number {
  const n = write(state);
  return hash32(scratch.subarray(0, n));
}

function fail(what: string): never {
  throw new RangeError(`splash-arena snapshot: ${what}`);
}

/** `GameModule.restore`: rebuilds a state, checking every field. Throws on anything malformed. */
export function restoreSplash(bytes: Uint8Array): SplashState {
  if (!(bytes instanceof Uint8Array)) fail('not bytes');
  if (bytes.length < FIXED_BYTES + 4) fail('too short');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  const need = (n: number): void => {
    if (o + n > bytes.length) fail('truncated');
  };
  const u8 = (what: string, max: number, min = 0): number => {
    need(1);
    const v = bytes[o++]!;
    if (v < min || v > max) fail(`${what} out of range`);
    return v;
  };
  const u16 = (what: string, max: number): number => {
    need(2);
    const v = view.getUint16(o, true);
    o += 2;
    if (v > max) fail(`${what} out of range`);
    return v;
  };
  const u32 = (): number => {
    need(4);
    const v = view.getUint32(o, true);
    o += 4;
    return v;
  };
  const i8 = (what: string, min: number, max: number): number => {
    need(1);
    const v = view.getInt8(o++);
    if (v < min || v > max) fail(`${what} out of range`);
    return v;
  };
  if (u8('version', 255) !== SNAPSHOT_VERSION) fail('unknown version');
  const seed = u32();
  const attract = u8('attract', 1);
  const seats = u8('seats', MAX_DUCKS);
  const ducksN = u8('ducks', MAX_DUCKS, 2);
  const level = u8('level', 2);
  const mode = u8('mode', 1);
  const rounds = u8('rounds', BEST_OF.length - 1);
  const arenaPick = u8('arena', LAYOUTS);
  const clock = u16('clock', MAX_ROUND_SECONDS * TICK_HZ);
  if (clock < MIN_ROUND_SECONDS * TICK_HZ) fail('clock out of range');
  const phase = u8('phase', Phase.MatchOver);
  const phaseT = u16('phaseT', 0xffff);
  const tick = u16('tick', 0xffff);
  const round = u16('round', 0xffff);
  const matchNo = u32();
  const layout = u8('layout', LAYOUTS - 1);
  const paused = u8('paused', 1);
  const help = u8('help', 1);
  const menuRow = u8('menuRow', 15);
  const roundWinner = i8('roundWinner', -2, MAX_DUCKS - 1);
  const matchWinner = i8('matchWinner', -1, MAX_DUCKS - 1);
  const sudden = u8('sudden', 1);
  const tideT = u16('tideT', 0xffff);
  const tideN = u8('tideN', (GRID_W - 2) * (GRID_H - 2));
  const chainBest = u8('chainBest', 255);
  const musicOn = u8('musicOn', 1);
  const played = u8('played', 1);
  if (seats > ducksN) fail('more seats than ducks');
  const rng = new Uint32Array(4);
  for (let i = 0; i < 4; i++) rng[i] = u32();
  const grid = (what: string, max: number): Uint8Array => {
    need(CELLS);
    const g = bytes.slice(o, o + CELLS);
    o += CELLS;
    for (let c = 0; c < CELLS; c++) if (g[c]! > max) fail(`${what} out of range`);
    return g;
  };
  const tiles = grid('tiles', Tile.Deep);
  const hidden = grid('hidden', ITEM_KINDS);
  const items = grid('items', ITEM_KINDS);
  const wet = grid('wet', BLAST_TICKS);
  const wetBy = grid('wetBy', MAX_DUCKS);
  const wetAx = grid('wetAx', 15);
  // The bank ring is never anything but stone: bursts and walks rely on it to stay inside the grid.
  for (let c = 0; c < CELLS; c++) {
    const x = c % GRID_W;
    const edge = x === 0 || x === GRID_W - 1 || c < GRID_W || c >= CELLS - GRID_W;
    if (edge && tiles[c] !== Tile.Stone) fail('open bank');
  }
  const ducks: Duck[] = [];
  for (let i = 0; i < MAX_DUCKS; i++) {
    const d: Partial<Record<keyof Duck, number>> = {};
    for (const [key, min, max] of DUCK_FIELDS) {
      need(2);
      const v = view.getInt16(o, true);
      o += 2;
      if (v < min || v > max) fail(`duck ${key} out of range`);
      d[key] = v;
    }
    const duck = d as unknown as Duck;
    if (duck.moveT >= duck.moveN) fail('duck move out of range');
    // A move is one cell along a row or a column.
    const span = (duck.x > duck.fx ? duck.x - duck.fx : duck.fx - duck.x) + (duck.y > duck.fy ? duck.y - duck.fy : duck.fy - duck.y);
    if (span > 1) fail('duck move too long');
    ducks.push(duck);
  }
  const seedCount = u8('seeds', MAX_LIVE_SEEDS);
  const seeds: Seed[] = [];
  for (let i = 0; i < seedCount; i++) {
    seeds.push({
      x: u8('seed x', GRID_W - 2, 1),
      y: u8('seed y', GRID_H - 2, 1),
      owner: u8('seed owner', MAX_DUCKS - 1),
      fuse: u8('seed fuse', FUSE_TICKS, 1),
      range: u8('seed range', MAX_RANGE, 1),
      dir: u8('seed dir', 4),
      slid: u8('seed slid', 1),
      link: u8('seed link', 255),
      root: u8('seed root', MAX_DUCKS - 1),
    });
  }
  const fxCount = u8('marks', MAX_FX);
  const fx: Fx[] = [];
  for (let i = 0; i < fxCount; i++) {
    fx.push({ kind: u8('mark kind', 4, 1), x: u8('mark x', GRID_W - 1), y: u8('mark y', GRID_H - 1), a: u8('mark value', 255), t: u8('mark time', 255) });
  }
  const quads = u16('events', MAX_EVENT_QUADS);
  const ev: number[] = [];
  need(quads * 16);
  for (let i = 0; i < quads * 4; i++) {
    ev.push(view.getInt32(o, true));
    o += 4;
  }
  if (o !== bytes.length) fail('trailing bytes');
  return {
    seed,
    attract,
    seats,
    ducksN,
    level,
    mode,
    rounds,
    arenaPick,
    clock,
    phase,
    phaseT,
    tick,
    round,
    matchNo,
    layout,
    paused,
    help,
    menuRow,
    roundWinner,
    matchWinner,
    sudden,
    tideT,
    tideN,
    chainBest,
    played,
    rng,
    tiles,
    hidden,
    items,
    wet,
    wetBy,
    wetAx,
    ducks,
    seeds,
    fx,
    ev,
    musicOn,
  };
}
