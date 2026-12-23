/**
 * Continue-shelf saves for Featherstorm (contracts/game.ts `serialize`/`deserialize`,
 * `meta.saveVersion`).
 *
 * Only a run in play is worth saving: the ready card and the end cards restart for free, so
 * `serialize` returns null there. A save is the **whole** simulation state, effects and all, so a
 * restored run is the saved run exactly: the same hash, and the same future for the same inputs
 * (module-save.test.ts continues a saved run and its original side by side). The level itself never
 * travels: a save names it and refers to doors, pickups and enemies by index.
 *
 * The one thing a restored state has that the saved one did not is a pending music event, so the
 * host starts the level's music again; it is gone with the first drain.
 *
 * Saves come from disk, so `deserialize` checks every field against what `step` assumes and throws
 * on anything else: it never builds a state the simulation could choke on.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { ENEMY_KINDS } from './level.js';
import { LEVEL, initFeatherstorm } from './module-state.js';
import { blocksMove } from './sim-grid.js';
import { DOOR, ENEMIES, LATCH, MESSAGE_FRAMES, PELLET, PLAYER, WEAPONS, W_CANNON, W_POPPER } from './sim-tuning.js';
import { FX, MODE, SCHEME_LATCH, SCHEME_MOUSE, SCHEME_UNKNOWN, type Effect, type Enemy, type FsState, type Pellet, type Player } from './sim-types.js';
import { MAX_FX } from './sim-weapons.js';

type Json = { readonly [key: string]: JsonValue };

/** Most pellets a save may hold (nine Herons could not fill it). */
const MAX_PELLETS = 64;
/** Longest HUD message a save may hold. */
const MAX_MESSAGE = 120;
const U32 = 0xffffffff;
const TURN = 4095;

/** `GameModule.serialize`: a save of a run in play, or null when there is nothing worth resuming. */
export function serializeFeatherstorm(state: FsState): JsonValue | null {
  if (state.phase !== 'play') return null;
  const p = state.player;
  return {
    level: LEVEL.name,
    seed: state.seed,
    run: state.run,
    rng: [...state.rng],
    frame: state.frame,
    paused: state.paused,
    scheme: state.scheme,
    mapOpen: state.mapOpen,
    player: [p.x, p.y, p.angle, p.vx, p.vy, p.hp, p.weapon, p.hasCannon ? 1 : 0, p.crumbs, p.crumbRegen, p.water, p.wade, p.valve ? 1 : 0, p.cooldown, p.latchMove, p.strafeImpulse, p.turnPending, p.fireBuffer, p.stream, p.flash, p.hurt, p.hurtFrom, p.turned],
    doorOpen: [...state.doorOpen],
    doorMove: [...state.doorMove],
    doorHold: [...state.doorHold],
    taken: state.taken.map((t) => (t ? 1 : 0)),
    enemies: state.enemies.map((e) => [e.kind, e.x, e.y, e.angle, e.hp, e.mode, e.timer, e.stun, e.hurt, e.routeAt, e.sees ? 1 : 0, e.lastX, e.lastY, e.lost, e.nav, e.navT, e.phase]),
    pellets: state.pellets.map((s) => [s.x, s.y, s.vx, s.vy, s.life, s.damage]),
    fx: state.fx.map((f) => [f.kind, f.x, f.y, f.t, f.max]),
    seen: Array.from(state.seen, (v) => (v === 1 ? '1' : '0')).join(''),
    zone: state.zone,
    secrets: state.secrets,
    secretFound: state.secretFound.map((t) => (t ? 1 : 0)),
    pops: state.pops,
    score: state.score,
    shots: state.shots,
    hits: state.hits,
    message: state.message,
    messageT: state.messageT,
    best: state.best,
  };
}

/** `GameModule.deserialize`: the saved run. Throws on a malformed save. */
export function deserializeFeatherstorm(data: JsonValue): FsState {
  const level = LEVEL;
  const o = obj(data, 'save');
  if (o['level'] !== level.name) throw new Error('save: another level');
  const st = initFeatherstorm(int(o, 'seed', 0, U32), {});
  const tilesX = level.w << 16;
  const tilesY = level.h << 16;
  /** A position on the map that a walker can stand on (doors count: one may be saved in a doorway). */
  const position = (x: number, y: number, what: string): void => {
    if (x < 0 || y < 0 || x >= tilesX || y >= tilesY) throw new Error(`save: ${what} is off the map`);
    const tile = level.tiles[(y >> 16) * level.w + (x >> 16)]!;
    if (tile !== 0 && level.doorAt[(y >> 16) * level.w + (x >> 16)]! < 0) throw new Error(`save: ${what} is inside a wall`);
  };

  const pl = list(o['player'], 'player', 23, 23);
  const n = (i: number, min: number, max: number): number => num(pl[i], `player[${i}]`, min, max);
  const player: Player = {
    x: n(0, 0, tilesX - 1),
    y: n(1, 0, tilesY - 1),
    angle: n(2, 0, TURN),
    vx: n(3, -PLAYER.walk, PLAYER.walk),
    vy: n(4, -PLAYER.walk, PLAYER.walk),
    hp: n(5, 1, PLAYER.maxHp),
    weapon: n(6, W_POPPER, W_CANNON),
    hasCannon: n(7, 0, 1) === 1,
    crumbs: n(8, 0, WEAPONS[W_POPPER]!.capacity),
    crumbRegen: n(9, 0, 1000),
    water: n(10, 0, WEAPONS[W_CANNON]!.capacity),
    wade: n(11, 0, 1000),
    valve: n(12, 0, 1) === 1,
    cooldown: n(13, 0, 1000),
    latchMove: n(14, -1, 1),
    strafeImpulse: n(15, -LATCH.strafeFrames, LATCH.strafeFrames),
    turnPending: n(16, -LATCH.turnPendingMax, LATCH.turnPendingMax),
    fireBuffer: n(17, 0, LATCH.fireBuffer),
    stream: n(18, 0, LATCH.streamFrames),
    flash: n(19, 0, 1000),
    hurt: n(20, 0, 1000),
    hurtFrom: n(21, 0, TURN),
    turned: n(22, -4096, 4096),
  };
  position(player.x, player.y, 'the player');
  if (player.weapon === W_CANNON && !player.hasCannon) throw new Error('save: holding a blaster that was never found');

  const doors = level.doors.length;
  const doorOpen = list(o['doorOpen'], 'doorOpen', doors, doors).map((v, i) => num(v, `doorOpen[${i}]`, 0, DOOR.travel));
  const doorMove = list(o['doorMove'], 'doorMove', doors, doors).map((v, i) => num(v, `doorMove[${i}]`, -1, 1));
  const doorHold = list(o['doorHold'], 'doorHold', doors, doors).map((v, i) => num(v, `doorHold[${i}]`, -1, DOOR.hold));
  if (blocksMove(level, doorOpen, player.x >> 16, player.y >> 16)) throw new Error('save: the player is inside a shut door');
  const taken = flags(o['taken'], 'taken', level.pickups.length);
  const secretFound = flags(o['secretFound'], 'secretFound', level.zones.length);

  const enemies: Enemy[] = list(o['enemies'], 'enemies', level.enemies.length, level.enemies.length).map((raw, i) => {
    const e = list(raw, `enemies[${i}]`, 17, 17);
    const f = (k: number, min: number, max: number): number => num(e[k], `enemies[${i}][${k}]`, min, max);
    const kind = f(0, 0, ENEMY_KINDS.length - 1);
    if (ENEMY_KINDS[kind] !== level.enemies[i]!.kind) throw new Error(`save: enemies[${i}] is the wrong kind`);
    const enemy: Enemy = {
      kind,
      x: f(1, 0, tilesX - 1),
      y: f(2, 0, tilesY - 1),
      angle: f(3, 0, TURN),
      hp: f(4, 0, ENEMIES[ENEMY_KINDS[kind]!]!.hp),
      mode: f(5, MODE.POST, MODE.GONE),
      timer: f(6, 0, 10_000),
      stun: f(7, 0, 10_000),
      hurt: f(8, 0, 10_000),
      routeAt: f(9, 0, Math.max(0, level.enemies[i]!.route.length - 1)),
      sees: f(10, 0, 1) === 1,
      lastX: f(11, 0, tilesX - 1),
      lastY: f(12, 0, tilesY - 1),
      lost: f(13, 0, 1_000_000),
      nav: f(14, -1, level.w * level.h - 1),
      navT: f(15, -10_000, 10_000),
      phase: f(16, 0, Number.MAX_SAFE_INTEGER),
    };
    position(enemy.x, enemy.y, `enemies[${i}]`);
    if ((enemy.mode === MODE.GONE) !== (enemy.hp === 0)) throw new Error(`save: enemies[${i}] is neither alive nor popped`);
    return enemy;
  });

  const pellets: Pellet[] = list(o['pellets'], 'pellets', 0, MAX_PELLETS).map((raw, i) => {
    const s = list(raw, `pellets[${i}]`, 6, 6);
    const f = (k: number, min: number, max: number): number => num(s[k], `pellets[${i}][${k}]`, min, max);
    return { x: f(0, 0, tilesX - 1), y: f(1, 0, tilesY - 1), vx: f(2, -PELLET.speed, PELLET.speed), vy: f(3, -PELLET.speed, PELLET.speed), life: f(4, 1, PELLET.life), damage: f(5, 0, 100) };
  });
  const fx: Effect[] = list(o['fx'], 'fx', 0, MAX_FX).map((raw, i) => {
    const s = list(raw, `fx[${i}]`, 5, 5);
    const f = (k: number, min: number, max: number): number => num(s[k], `fx[${i}][${k}]`, min, max);
    const max = f(4, 1, 1000);
    return { kind: f(0, FX.POP, FX.SPLASH), x: f(1, -tilesX, 2 * tilesX), y: f(2, -tilesY, 2 * tilesY), t: f(3, 0, max - 1), max };
  });

  const seenText = o['seen'];
  if (typeof seenText !== 'string' || seenText.length !== level.w * level.h || !/^[01]*$/.test(seenText)) throw new Error('save: bad seen');
  const message = o['message'];
  if (typeof message !== 'string' || message.length > MAX_MESSAGE) throw new Error('save: bad message');
  const pops = int(o, 'pops', 0, level.enemies.length);
  if (pops !== enemies.filter((e) => e.mode === MODE.GONE).length) throw new Error('save: pops do not match the enemies');
  const secrets = int(o, 'secrets', 0, level.secrets);
  if (secrets !== secretFound.filter((found, i) => found && level.zones[i]!.secret === true).length) throw new Error('save: secrets do not match the zones');

  st.run = int(o, 'run', 0);
  st.rng.set(rngState(o['rng']));
  st.phase = 'play';
  st.frame = int(o, 'frame', 0);
  st.endT = 0;
  st.paused = bool(o, 'paused');
  st.scheme = int(o, 'scheme', SCHEME_UNKNOWN, SCHEME_LATCH | SCHEME_MOUSE);
  st.mapOpen = bool(o, 'mapOpen');
  st.player = player;
  st.doorOpen = doorOpen;
  st.doorMove = doorMove;
  st.doorHold = doorHold;
  st.taken = taken;
  st.enemies = enemies;
  st.pellets = pellets;
  st.fx = fx;
  for (let i = 0; i < seenText.length; i++) st.seen[i] = seenText.charCodeAt(i) === 49 ? 1 : 0;
  st.zone = int(o, 'zone', 0, level.zones.length);
  st.secrets = secrets;
  st.secretFound = secretFound;
  st.pops = pops;
  st.score = int(o, 'score', 0);
  st.shots = int(o, 'shots', 0);
  st.hits = int(o, 'hits', 0, st.shots);
  st.message = message;
  st.messageT = int(o, 'messageT', 0, MESSAGE_FRAMES);
  st.best = int(o, 'best', 0);
  st.resultSent = false;
  // The music was playing when the run was saved; ask the host for it again.
  st.musicOn = true;
  st.events = [{ type: 'music', track: 'bgm.action' }];
  return st;
}

// ─── Validation helpers ──────────────────────────────────────────────────────────────────────────

function obj(v: JsonValue | undefined, what: string): Json {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error(`save: ${what} is not an object`);
  return v as Json;
}

function num(v: JsonValue | undefined, what: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`save: bad ${what}`);
  return v;
}

function int(o: Json, key: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  return num(o[key], key, min, max);
}

function bool(o: Json, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw new Error(`save: bad ${key}`);
  return v;
}

function list(v: JsonValue | undefined, what: string, min: number, max: number): readonly JsonValue[] {
  if (!Array.isArray(v) || v.length < min || v.length > max) throw new Error(`save: bad ${what}`);
  return v as readonly JsonValue[];
}

function flags(v: JsonValue | undefined, what: string, length: number): boolean[] {
  return list(v, what, length, length).map((f, i) => num(f, `${what}[${i}]`, 0, 1) === 1);
}

function rngState(v: JsonValue | undefined): Uint32Array {
  const words = list(v, 'rng', 4, 4).map((w, i) => num(w, `rng[${i}]`, 0, U32));
  return Uint32Array.from(words);
}
