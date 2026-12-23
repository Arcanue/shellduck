/**
 * Bread Lobbers on the engine: the match and its pure `step`.
 *
 * A match goes to the first duck with MATCH_ROUNDS rounds; then the setup card comes back for the next
 * one. (Previews play on without end, and a LAN match is one round.) A round: 2–4 ducks on freshly generated pond
 * banks take turns; a turn is waddle, aim, pick a kind of bread and throw (or run out of time); the
 * bread flies under wind and gravity, craters open, sand collapses, ducks tumble and fall; a duck
 * with no health left, or one that ends up in the pond, is out; the last duck in play wins the round.
 * Each round ends with one result event from the step's neutral point of view ('win' naming the
 * winning seat, or 'draw').
 *
 * Every input names its seat and the step checks it, so a replay or a LAN relay cannot act out of
 * turn. Nothing in here reads a clock or a float: turn limits count steps, flight is Q16.16
 * (shot.ts), and wind, terrain and turn order draw from the RNG kept in the state.
 */

import type { CueId, GameEvent, GameOpts, GameResultEvent, OptionValue, SeatInfo, SeatInput } from '../../engine/contracts/index.js';
import { createRng, fixedAtan2, hash32, seedRng } from '../../engine/contracts/index.js';
import { CUE, cueEvent } from './cues.js';
import { clampInt, idiv, idivRound, isqrt, unitsToDeg } from './fx.js';
import {
  BANNER_FRAMES,
  BLAST_FRAMES,
  CLIMB,
  CRUMB,
  DUCK_H,
  DUCK_HALF_W,
  FALL_DAMAGE,
  FUEL,
  MAP_H,
  MAP_W,
  MATCH_ROUNDS,
  MAX_ANGLE,
  MAX_DUCKS,
  MAX_FALL_DAMAGE,
  MAX_POWER,
  MAX_TURN_SECONDS,
  MAX_WIND,
  MIN_ANGLE,
  MIN_DUCKS,
  MIN_POWER,
  NEXT_DELAY,
  SAFE_FALL,
  SETTLE_MIN,
  SETTLE_QUIET,
  SHOVE_PER,
  SIM_HZ,
  SPLASH,
  SPLASH_WET,
  START_HP,
  TIDE_RISE,
  TIDE_TURNS,
  TRAIL_MAX,
  TRIPLE,
  TRIPLE_SPREAD,
  TURN_SECONDS,
  WALK_STEPS,
  WARP,
  WATER_Y,
  WEAPONS,
  WEAPON_COUNT,
  WET,
  WIND_DRIFT,
} from './rules.js';
import { BOOM, FLYING, PLOP, WARPED, advanceShot, launch } from './shot.js';
import { bodyFree, carveDisc, collapseStep, generateMap, groundBelow, soakDisc, solidAt } from './terrain.js';
import {
  BANNER_DIRECT,
  BANNER_FIZZLE,
  BANNER_KO,
  BANNER_MISS,
  BANNER_SKIP,
  BANNER_SOAKED,
  BANNER_TIDE,
  BANNER_TIME_UP,
  BANNER_TURN,
  BANNER_WARP,
  CARD_HELP,
  CARD_NONE,
  CARD_PAUSED,
  CTRL_AGENT,
  CTRL_BOT,
  CTRL_HOUSE,
  CTRL_PERSON,
  IN_PLAY,
  LEVELS,
  OUT_KO,
  OUT_SOAKED,
  PUFF_OUT,
  PUFF_PLOP,
  PUFF_WARP,
  SETUP_DUCKS,
  SETUP_LESS,
  SETUP_LEVEL,
  SETUP_MORE,
  SETUP_MOVE,
  SETUP_ROWS,
  SETUP_START,
  SETUP_TIMER,
  TAP_BACK,
  TAP_BREADS,
  TAP_GO_ON,
  TAP_NEXT,
  TAP_SETUP,
  TURN_CHOICES,
  type Duck,
  type LobGame,
  type LobInput,
  type PullPhase,
  type Shot,
} from './types.js';

/** Achievement ids. */
export const ACHIEVEMENT = Object.freeze({ skipShot: 'skip-shot', delivery: 'special-delivery', dryFeathers: 'dry-feathers' } as const);

/** Water this deep at a duck's feet soaks it (ankle-deep is fine: it is a duck). */
export const SOAK_DEPTH = 2;
/** The tide never rises above this row. */
const TIDE_TOP = 12;
/** A slingshot pull shorter than this many map pixels is a click, not a throw. */
export const PULL_MIN = 5;
/** A pull this long is full power. */
export const PULL_FULL = 48;
/** Steps of tumble shown after a hard landing, and of flash after a hit. */
const TUMBLE_FRAMES = 16;
const HURT_FRAMES = 10;

/** The mouse lets go of whatever it was dragging. */
export function letGo(st: LobGame): void {
  st.pull = null;
  delete st.slide;
}

/** Queues a sound cue: `x` pans it to its map column, `level` is loudness in tenths. */
function cue(st: LobGame, name: CueId, x?: number, level = 10): void {
  st.events.push(cueEvent(name, x, level));
}

function banner(st: LobGame, kind: number, seat: number): void {
  st.banner = { kind, seat, frames: BANNER_FRAMES };
}

function newDuck(x: number, y: number): Duck {
  return {
    x,
    y,
    hp: START_HP,
    out: IN_PLAY,
    angle: x < MAP_W >> 1 ? 60 : 120,
    power: 55,
    weapon: CRUMB,
    ammo: WEAPONS.map((w) => w.ammo),
    fuel: FUEL,
    soggy: false,
    shove: 0,
    fall: 0,
    tumble: 0,
    hurt: 0,
    dealt: 0,
    taken: 0,
  };
}

/** The seats still in the round, in seat order. */
export function inPlay(st: LobGame): number[] {
  const out: number[] = [];
  for (let i = 0; i < st.ducks.length; i++) if (st.ducks[i]!.out === IN_PLAY) out.push(i);
  return out;
}

/**
 * Option keys read from `GameOpts.options` (all optional; the hub's Options screen can offer them,
 * and the match-setup card offers the same choices before the first turn):
 * - `ducks`: 2–4, ducks in the match. Seats beyond the host's are house ducks (types.ts CTRL_HOUSE).
 * - `level`: 'easy' | 'normal' | 'hard', the house ducks' level (default: the first bot seat's, else normal).
 * - `turnSeconds`: 0–120, the turn limit (0: none; default TURN_SECONDS).
 */
export const OPTION = Object.freeze({ ducks: 'ducks', level: 'level', turnSeconds: 'turnSeconds' } as const);

const levelIndex = (v: unknown): number => {
  const i = LEVELS.indexOf(v as never);
  return i >= 0 ? i : -1;
};

/** How a seat is played (types.ts CTRL_*). Peer-neutral: in LAN both people are CTRL_PERSON. */
function ctrlOf(seat: SeatInfo | undefined): number {
  if (seat === undefined) return CTRL_HOUSE;
  return seat.kind === 'bot' ? CTRL_BOT : seat.kind === 'provider' ? CTRL_AGENT : CTRL_PERSON;
}

/** The house ducks' dice: their own stream, from the match seed alone. */
export function houseSeed(seed: number): number {
  return (hash32('bread-lobbers/house') ^ seed) >>> 0;
}

/**
 * A fresh match. Deterministic in `(seed, seat count and kinds, mode, options)`; `seats` kinds only
 * decide who plays which duck (types.ts CTRL_*), never anything a LAN peer could see differently.
 */
export function initLob(seed: number, opts: Partial<Pick<GameOpts, 'mode' | 'seats' | 'options'>> = {}): LobGame {
  const given = opts.seats ?? [];
  const options: Readonly<Record<string, OptionValue>> = opts.options ?? {};
  const askedDucks = options[OPTION.ducks];
  const wanted = typeof askedDucks === 'number' && Number.isInteger(askedDucks) ? askedDucks : 0;
  const seats = clampInt(Math.max(given.length, wanted), MIN_DUCKS, MAX_DUCKS);
  const asked = options[OPTION.turnSeconds];
  const turnSeconds = typeof asked === 'number' && Number.isInteger(asked) ? clampInt(asked, 0, MAX_TURN_SECONDS) : TURN_SECONDS;
  const firstBot = given.find((s) => s.kind === 'bot')?.level;
  const houseLevel = levelIndex(options[OPTION.level]) >= 0 ? levelIndex(options[OPTION.level]) : levelIndex(firstBot) >= 0 ? levelIndex(firstBot) : 1;
  const ctrl: number[] = [];
  const levels: number[] = [];
  for (let i = 0; i < seats; i++) {
    const s = i < MAX_DUCKS ? given[i] : undefined;
    ctrl.push(ctrlOf(s));
    levels.push(s === undefined ? houseLevel : levelIndex(s.level) >= 0 ? levelIndex(s.level) : 1);
  }
  const st: LobGame = {
    seed: seed >>> 0,
    rng: seedRng(seed >>> 0),
    seats,
    attract: opts.mode === 'attract',
    pausable: opts.mode !== 'lan',
    turnSteps: turnSeconds * SIM_HZ,
    ctrl,
    levels,
    houseRng: seedRng(houseSeed(seed >>> 0)),
    setupRow: SETUP_DUCKS,
    round: 0,
    wins: new Array<number>(seats).fill(0),
    draws: 0,
    shape: 0,
    cells: new Uint8Array(0),
    waterY: WATER_Y,
    ducks: [],
    phase: 'ready',
    turn: 0,
    turnCount: 0,
    wind: 0,
    timer: 0,
    turnFrames: 0,
    aimedAt: -1,
    phaseFrames: 0,
    walk: 0,
    walkWait: 0,
    pull: null,
    shots: [],
    trail: [],
    blasts: [],
    dirty: { x0: 0, x1: -1 },
    quiet: 0,
    last: null,
    winner: -2,
    overFrames: 0,
    card: CARD_NONE,
    banner: null,
    frames: 0,
    musicOn: false,
    events: [],
  };
  startRound(st);
  return st;
}

/** Fresh banks, ducks and wind for round `st.round`; the seat that starts rotates. */
function startRound(st: LobGame): void {
  const rng = createRng(st.rng);
  const map = generateMap(rng, st.seats);
  st.cells = map.cells;
  st.shape = map.shape;
  st.waterY = WATER_Y;
  st.ducks = map.spawns.map((sp) => newDuck(sp.x, sp.y));
  st.wind = rng.range(-6, 6);
  st.turnCount = 0;
  st.shots = [];
  st.trail = [];
  st.blasts = [];
  st.dirty = { x0: 0, x1: -1 };
  st.last = null;
  st.winner = -2;
  st.overFrames = 0;
  st.banner = null;
  letGo(st);
  st.walk = 0;
  st.quiet = 0;
  const first = st.round % st.seats;
  if (st.round === 0 && !st.attract) {
    // The how-to-play card: the first turn (and its timer) starts with the first key.
    st.phase = 'ready';
    st.turn = first;
    st.timer = st.turnSteps;
    st.turnFrames = 0;
    st.phaseFrames = 0;
    return;
  }
  beginTurn(st, first, false);
}

/** Starts `seat`'s turn. `drift`: the wind shifts (not on a round's first turn, which rolled its own). */
function beginTurn(st: LobGame, seat: number, drift: boolean): void {
  st.turn = seat;
  st.phase = 'aim';
  st.phaseFrames = 0;
  st.turnFrames = 0;
  st.aimedAt = -1;
  st.timer = st.turnSteps;
  st.walk = 0;
  st.walkWait = 0;
  letGo(st);
  st.quiet = 0;
  st.dirty = { x0: 0, x1: -1 };
  st.turnCount++;
  const d = st.ducks[seat]!;
  d.fuel = d.soggy ? FUEL >> 1 : FUEL;
  d.soggy = false;
  if (drift) st.wind = clampInt(st.wind + createRng(st.rng).range(-WIND_DRIFT, WIND_DRIFT), -MAX_WIND, MAX_WIND);
  if (st.banner === null || st.banner.kind === BANNER_TURN) banner(st, BANNER_TURN, seat);
  cue(st, CUE.turn, d.x, 5);
}

/** Takes `amount` health from duck `i`, on behalf of seat `by` (-1: nobody). */
function hurt(st: LobGame, i: number, amount: number, by: number): void {
  const d = st.ducks[i]!;
  const lost = Math.min(d.hp, amount);
  if (lost <= 0) return;
  d.hp -= lost;
  d.taken += lost;
  d.hurt = HURT_FRAMES;
  if (st.last !== null && !st.last.done) st.last.damage[i]! += lost;
  if (by >= 0 && by !== i) st.ducks[by]!.dealt += lost;
}

/** Puts duck `i` out of the round. */
function putOut(st: LobGame, i: number, why: number): void {
  const d = st.ducks[i]!;
  if (d.out !== IN_PLAY) return;
  d.out = why;
  d.shove = 0;
  d.fall = 0;
  if (st.last !== null && !st.last.done) st.last.outs[i] = why;
  st.blasts.push({ x: d.x, y: Math.min(d.y, MAP_H) - 2, r: 6, age: 0, kind: why === OUT_SOAKED ? PUFF_PLOP : PUFF_OUT });
  banner(st, why === OUT_SOAKED ? BANNER_SOAKED : BANNER_KO, i);
  cue(st, why === OUT_SOAKED ? CUE.splash : CUE.out, d.x);
  st.events.push({ type: 'stat', key: why === OUT_SOAKED ? 'soaked' : 'knockouts', delta: 1 });
}

/**
 * Health a blast of bread `kind` takes from a duck whose middle is `dist` pixels from it: the bread's
 * full damage at the centre, falling off in a straight line to nothing at its reach, and never less
 * than 1 inside it.
 */
export function blastDamage(kind: number, dist: number): number {
  const w = WEAPONS[kind];
  if (w === undefined || w.damage <= 0 || dist < 0 || dist >= w.reach) return 0;
  return Math.max(1, idivRound(w.damage * (w.reach - dist), w.reach));
}

/** A blast of bread `kind` at `(x, y)`, thrown by `seat`: crater, damage, shove, and soaking for a Splash Bomb. */
function explode(st: LobGame, x: number, y: number, kind: number, seat: number): void {
  const w = WEAPONS[kind]!;
  carveDisc(st.cells, x, y, w.radius, st.dirty);
  if (kind === SPLASH) soakDisc(st.cells, x, y, SPLASH_WET);
  st.blasts.push({ x, y, r: kind === SPLASH ? SPLASH_WET : w.radius, age: 0, kind });
  for (let i = 0; i < st.ducks.length; i++) {
    const d = st.ducks[i]!;
    if (d.out !== IN_PLAY) continue;
    const dx = d.x - x;
    const dy = d.y - 3 - y;
    const dist = isqrt(dx * dx + dy * dy);
    const dmg = blastDamage(kind, dist);
    if (dmg <= 0) continue;
    hurt(st, i, dmg, seat);
    const push = idiv(dmg, SHOVE_PER);
    // A blast dead centre pushes even seats right and odd seats left, so it never depends on chance.
    d.shove += dx > 0 || (dx === 0 && (i & 1) === 0) ? push : -push;
    if (kind === SPLASH) d.soggy = true;
  }
  cue(st, kind === SPLASH ? CUE.splash : CUE.boom, x);
}

/** A Feather Warp came to rest at `(x, y)`: the thrower appears there if there is dry room to stand. */
function warp(st: LobGame, s: Shot): void {
  const d = st.ducks[s.seat]!;
  const tx = clampInt(s.hitX, DUCK_HALF_W + 1, MAP_W - 2 - DUCK_HALF_W);
  const gy = groundBelow(st.cells, tx, Math.max(0, s.hitY));
  let ok = d.out === IN_PLAY && gy < MAP_H && gy < st.waterY + SOAK_DEPTH && bodyFree(st.cells, tx, gy);
  for (let i = 0; ok && i < st.ducks.length; i++) {
    const o = st.ducks[i]!;
    if (i !== s.seat && o.out === IN_PLAY && Math.abs(o.x - tx) <= 2 * DUCK_HALF_W && Math.abs(o.y - gy) <= DUCK_H) ok = false;
  }
  if (!ok) {
    banner(st, BANNER_FIZZLE, s.seat);
    st.blasts.push({ x: s.hitX, y: s.hitY, r: 3, age: 0, kind: PUFF_WARP });
    cue(st, CUE.bump, s.hitX);
    return;
  }
  st.blasts.push({ x: d.x, y: d.y - 3, r: 5, age: 0, kind: PUFF_WARP });
  d.x = tx;
  d.y = gy;
  d.fall = 0;
  d.shove = 0;
  st.blasts.push({ x: tx, y: gy - 3, r: 5, age: 0, kind: PUFF_WARP });
  if (st.last !== null) st.last.warped = true;
  banner(st, BANNER_WARP, s.seat);
  cue(st, CUE.warp, tx);
}

/** Throws with the turn's duck's current aim and bread. */
function fire(st: LobGame, seat: number): void {
  const d = st.ducks[seat]!;
  const w = d.weapon;
  if (d.ammo[w] === 0) {
    cue(st, CUE.bump, d.x, 6);
    return;
  }
  if (d.ammo[w]! > 0) d.ammo[w]!--;
  st.shots =
    w === TRIPLE
      ? [launch(d, seat, w, d.angle + TRIPLE_SPREAD, d.power), launch(d, seat, w, d.angle, d.power), launch(d, seat, w, d.angle - TRIPLE_SPREAD, d.power)]
      : [launch(d, seat, w, d.angle, d.power)];
  st.trail = [];
  st.last = {
    seat,
    weapon: w,
    angle: d.angle,
    power: d.power,
    hitX: -1,
    hitY: -1,
    damage: new Array<number>(st.seats).fill(0),
    outs: new Array<number>(st.seats).fill(0),
    bounces: 0,
    skipped: false,
    direct: false,
    warped: false,
    done: false,
  };
  st.phase = 'flight';
  st.phaseFrames = 0;
  letGo(st);
  st.walk = 0;
  st.dirty = { x0: 0, x1: -1 };
  st.banner = null;
  // The last of a kind is gone: the next turn starts on the loaf that never runs out.
  if (d.ammo[w] === 0) d.weapon = CRUMB;
  cue(st, CUE.fire, d.x);
  st.events.push({ type: 'stat', key: 'throws', delta: 1 });
}

/** One pixel of the turn's duck's waddle, or the end of it. */
function waddle(st: LobGame): void {
  const d = st.ducks[st.turn]!;
  const dir = st.walk > 0 ? 1 : -1;
  const nx = d.x + dir;
  const stop = (): void => {
    st.walk = 0;
    cue(st, CUE.bump, d.x, 4);
  };
  if (nx < DUCK_HALF_W + 1 || nx > MAP_W - 2 - DUCK_HALF_W) return stop();
  const gy = groundBelow(st.cells, nx, d.y - CLIMB);
  // Not into the pond, not off a drop that would hurt, not through a wall or a low ceiling.
  if (gy >= MAP_H || gy > st.waterY || gy - d.y > SAFE_FALL || !bodyFree(st.cells, nx, gy)) return stop();
  for (let i = 0; i < st.ducks.length; i++) {
    const o = st.ducks[i]!;
    if (i !== st.turn && o.out === IN_PLAY && Math.abs(o.x - nx) <= 2 * DUCK_HALF_W && Math.abs(o.y - gy) <= DUCK_H) return stop();
  }
  const cost = (gy < d.y ? 2 : 1) * (st.cells[gy * MAP_W + nx] === WET ? 3 : 1);
  if (d.fuel < cost) return stop();
  d.fuel -= cost;
  d.x = nx;
  d.y = gy;
  st.walk -= dir;
  if ((d.x & 1) === 0) cue(st, CUE.waddle, d.x, 3);
}

/** The next kind of bread in stock from `from`, stepping by `dir`. */
function cycleWeapon(d: Duck, dir: number): number {
  const step = dir < 0 ? WEAPON_COUNT - 1 : 1;
  let w = d.weapon;
  for (let k = 0; k < WEAPON_COUNT; k++) {
    w = (w + step) % WEAPON_COUNT;
    if (d.ammo[w] !== 0) return w;
  }
  return d.weapon;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/**
 * Whether achievements may go to `seat`: the person at this keyboard, in a local match. A LAN match
 * awards none: the 'achievement' event names no seat (contracts/game.ts), and in a LAN match the
 * state does not say which person is the local one (it must look the same on both peers).
 */
function earnsAchievements(st: LobGame, seat: number): boolean {
  return !st.attract && st.pausable && st.ctrl[seat] === CTRL_PERSON;
}

// ─── The match-setup card ────────────────────────────────────────────────────────────────────────
// Before the first turn of a local match the how-to-play card doubles as the match setup: how many
// ducks (the host's seats plus house ducks), each bot duck's level and the turn limit. Keys: ↑/↓ pick
// a row, ←/→ change it; the mouse clicks a chip, an arrow or START (`pull.pick`), and nothing else on
// this screen answers it. Nothing here can change once the first turn has begun, and a LAN match has
// no setup (its opts come from the handshake).

/** The setup card is up and takes changes. */
export function setupOpen(st: LobGame): boolean {
  return st.phase === 'ready' && st.round === 0 && !st.attract && st.pausable;
}

/** The fewest ducks the setup may choose: every seat the host filled stays. */
export function setupMinDucks(st: LobGame): number {
  let n = 0;
  for (const c of st.ctrl) if (c !== CTRL_HOUSE) n++;
  return Math.max(MIN_DUCKS, n);
}

/** Whether setup row `row` (types.ts SETUP_*) can be changed in this match. */
export function setupEditable(st: LobGame, row: number): boolean {
  if (row === SETUP_DUCKS) return setupMinDucks(st) < MAX_DUCKS;
  if (row === SETUP_TIMER) return true;
  const seat = row - SETUP_LEVEL;
  return seat >= 0 && seat < st.seats && (st.ctrl[seat] === CTRL_BOT || st.ctrl[seat] === CTRL_HOUSE);
}

/** `n` ducks: house ducks join or leave at the end, and the banks are drawn afresh for that many. */
function setDucks(st: LobGame, n: number): void {
  const want = clampInt(n, setupMinDucks(st), MAX_DUCKS);
  if (want === st.seats) return;
  while (st.ctrl.length > want) {
    st.ctrl.pop();
    st.levels.pop();
  }
  while (st.ctrl.length < want) {
    const prev = st.ctrl.length - 1;
    st.levels.push(st.ctrl[prev] === CTRL_BOT || st.ctrl[prev] === CTRL_HOUSE ? st.levels[prev]! : 1);
    st.ctrl.push(CTRL_HOUSE);
  }
  st.seats = want;
  st.wins = new Array<number>(want).fill(0);
  st.draws = 0;
  // The very banks and wind a match started with `options.ducks = want` gets.
  st.rng = seedRng(st.seed);
  st.houseRng = seedRng(houseSeed(st.seed));
  startRound(st);
}

function setTurnLimit(st: LobGame, seconds: number): void {
  st.turnSteps = clampInt(seconds, 0, MAX_TURN_SECONDS) * SIM_HZ;
  st.timer = st.turnSteps;
}

/** Sets setup `item` to `value` (a click on a chip). Out-of-range or locked choices change nothing. */
function applySetup(st: LobGame, item: number, value: number): void {
  if (!setupEditable(st, item)) return;
  if (item === SETUP_DUCKS) setDucks(st, value);
  else if (item === SETUP_TIMER) {
    if (value < 0 || value >= TURN_CHOICES.length) return;
    setTurnLimit(st, TURN_CHOICES[value]!);
  } else {
    if (value < 0 || value >= LEVELS.length) return;
    st.levels[item - SETUP_LEVEL] = value;
  }
  st.setupRow = item;
  cue(st, CUE.select);
}

/** Keys on the setup card: `dp` (↑ is +1) moves between the rows that can change, `da` (← is +1) changes the row. */
function setupKey(st: LobGame, da: number, dp: number): void {
  if (dp !== 0) {
    const dir = dp > 0 ? -1 : 1;
    for (let r = st.setupRow + dir; r >= 0 && r < SETUP_ROWS; r += dir) {
      if (setupEditable(st, r)) {
        st.setupRow = r;
        cue(st, CUE.select, undefined, 5);
        break;
      }
    }
    return;
  }
  if (da === 0) return;
  const step = da > 0 ? -1 : 1;
  const row = st.setupRow;
  if (!setupEditable(st, row)) return;
  if (row === SETUP_DUCKS) applySetup(st, row, st.seats + step);
  else if (row === SETUP_TIMER) {
    const at = TURN_CHOICES.indexOf(idiv(st.turnSteps, SIM_HZ));
    applySetup(st, row, at < 0 ? 0 : clampInt(at + step, 0, TURN_CHOICES.length - 1));
  } else applySetup(st, row, clampInt(st.levels[row - SETUP_LEVEL]! + step, 0, LEVELS.length - 1));
}

/** A press on the setup card (`setupPick`): what is drawn there answers, and nothing else does. */
function setupPress(st: LobGame, pick: number): void {
  const item = pick >> 3;
  const value = pick & 7;
  if (item === SETUP_START) beginTurn(st, st.turn, false);
  else if (item === SETUP_MOVE) setupKey(st, 0, value === 0 ? 1 : -1);
  else if (item === SETUP_LESS || item === SETUP_MORE) {
    // The arrows stand on the focused row alone.
    if (value === st.setupRow) setupKey(st, item === SETUP_LESS ? 1 : -1, 0);
  } else applySetup(st, item, value);
}

/** The match is over: somebody has the rounds it takes. */
export function matchOver(st: LobGame): boolean {
  return !st.attract && st.pausable && st.phase === 'over' && st.winner >= 0 && st.wins[st.winner]! >= MATCH_ROUNDS;
}

/** On from a finished round: the next one, or after the last one the setup of a new match. */
function goOn(st: LobGame): void {
  if (st.overFrames < NEXT_DELAY) return;
  if (matchOver(st)) return backToSetup(st);
  st.round++;
  startRound(st);
  cue(st, CUE.round, undefined, 5);
}

/** From the end of a round to the setup card, with its choices as they were and new banks. */
function backToSetup(st: LobGame): void {
  if (st.attract || !st.pausable || st.overFrames < NEXT_DELAY) return;
  // From here on it is the match that this seed starts.
  st.seed = createRng(st.rng).u32();
  st.rng = seedRng(st.seed);
  st.houseRng = seedRng(houseSeed(st.seed));
  st.round = 0;
  st.wins = new Array<number>(st.seats).fill(0);
  st.draws = 0;
  startRound(st);
  cue(st, CUE.select);
}

/** The slingshot: the throw goes opposite to the pull, as hard as the pull is long. */
function pull(st: LobGame, seat: number, phase: PullPhase, x: number, y: number, power: number | undefined): void {
  if (phase === 'start') {
    letGo(st);
    st.pull = { ax: x, ay: y, px: x, py: y };
    st.walk = 0;
    return;
  }
  if (phase === 'cancel') return letGo(st);
  if (phase === 'press') {
    letGo(st);
    if (power !== undefined) st.slide = true;
  }
  if (st.slide === true) {
    if (isInt(power)) {
      st.ducks[seat]!.power = clampInt(power, MIN_POWER, MAX_POWER);
      st.aimedAt = st.turnFrames;
    }
    if (phase === 'end') letGo(st);
    return;
  }
  if (st.pull === null) return;
  st.pull.px = x;
  st.pull.py = y;
  const vx = st.pull.ax - x;
  const vy = st.pull.ay - y;
  const len = isqrt(vx * vx + vy * vy);
  if (len >= PULL_MIN) {
    const d = st.ducks[seat]!;
    // Screen rows grow downwards and aim angles turn upwards, hence the minus.
    const deg = unitsToDeg(fixedAtan2(-vy, vx));
    d.angle = deg <= MAX_ANGLE ? deg : deg >= 270 ? MIN_ANGLE : MAX_ANGLE;
    d.power = clampInt(idivRound(len * MAX_POWER, PULL_FULL), MIN_POWER, MAX_POWER);
    st.aimedAt = st.turnFrames;
  }
  if (phase === 'end') {
    st.pull = null;
    if (len >= PULL_MIN) fire(st, seat);
  }
}

/** Applies one seat's input. Exported for predictions (predict.ts); matches go through `stepLob`. */
export function applyLobInput(st: LobGame, seat: number, input: LobInput): void {
  if (!isInt(seat) || seat < 0 || seat >= st.seats || input === null || typeof input !== 'object') return;
  if (input.kind === 'pause' || input.kind === 'help') {
    if (!st.pausable || st.phase === 'ready') return;
    const card = input.kind === 'pause' ? CARD_PAUSED : CARD_HELP;
    // The button of the mouse may come up while the card is there: a drag ends here.
    letGo(st);
    st.card = st.card === card ? CARD_NONE : card;
    cue(st, CUE.select);
    return;
  }
  const confirm = input.kind === 'fire' || input.kind === 'next';
  const press = input.kind === 'pull' && (input.phase === 'start' || input.phase === 'press') ? input : undefined;
  const taps = (bit: number): boolean => isInt(press?.card) && (press.card & bit) !== 0;
  if (st.card !== CARD_NONE) {
    if (st.card === CARD_PAUSED && taps(TAP_BREADS)) st.card = CARD_HELP;
    else if (confirm || taps(st.card === CARD_PAUSED ? TAP_GO_ON : TAP_BACK)) st.card = CARD_NONE;
    else return;
    cue(st, CUE.select);
    return;
  }
  if (st.phase === 'ready') {
    if (setupOpen(st)) {
      if (input.kind === 'aim') {
        if (isInt(input.da) && isInt(input.dp)) setupKey(st, input.da, input.dp);
        return;
      }
      if (press !== undefined) {
        if (isInt(press.pick) && press.pick >= 0) setupPress(st, press.pick);
        return;
      }
    }
    if (confirm || press !== undefined) beginTurn(st, st.turn, false);
    return;
  }
  if (st.phase === 'over') {
    if (confirm || taps(TAP_NEXT)) goOn(st);
    // The last card of a match has one way on, and it leads to the setup already.
    else if (input.kind === 'setup' || (taps(TAP_SETUP) && !matchOver(st))) backToSetup(st);
    return;
  }
  if (st.phase !== 'aim' || seat !== st.turn) return;
  const d = st.ducks[seat]!;
  switch (input.kind) {
    case 'aim':
      // A nudge of nothing is the codec's "nothing pressed" (module-net.ts): it must change nothing.
      if (!isInt(input.da) || !isInt(input.dp) || (input.da === 0 && input.dp === 0)) return;
      // Keys take over from a drag, also from one whose end never came (the button came up while the match was held).
      letGo(st);
      d.angle = clampInt(d.angle + clampInt(input.da, -MAX_ANGLE, MAX_ANGLE), MIN_ANGLE, MAX_ANGLE);
      d.power = clampInt(d.power + clampInt(input.dp, -MAX_POWER, MAX_POWER), MIN_POWER, MAX_POWER);
      st.aimedAt = st.turnFrames;
      return;
    case 'set':
      if (!validAim(input.angle, input.power)) return;
      if (input.weapon !== undefined) {
        if (!validWeapon(input.weapon) || d.ammo[input.weapon] === 0) return;
        d.weapon = input.weapon;
      }
      d.angle = input.angle;
      d.power = input.power;
      st.aimedAt = st.turnFrames;
      return;
    case 'weapon':
      if (!validWeapon(input.weapon)) return;
      if (d.ammo[input.weapon] === 0) {
        cue(st, CUE.bump, d.x, 6);
        return;
      }
      if (d.weapon !== input.weapon) cue(st, CUE.select, d.x, 6);
      d.weapon = input.weapon;
      return;
    case 'cycle': {
      if (!isInt(input.dir)) return;
      const w = cycleWeapon(d, input.dir);
      if (w !== d.weapon) cue(st, CUE.select, d.x, 6);
      d.weapon = w;
      return;
    }
    case 'walk': {
      if (!isInt(input.dx) || input.dx === 0) return;
      letGo(st);
      const dx = clampInt(input.dx, -MAP_W, MAP_W);
      // More of the same direction adds on; the other direction turns round.
      st.walk = st.walk !== 0 && st.walk > 0 === dx > 0 ? clampInt(st.walk + dx, -MAP_W, MAP_W) : dx;
      return;
    }
    case 'fire':
    case 'throw':
      fire(st, seat);
      return;
    case 'shot':
      if (!validAim(input.angle, input.power) || !validWeapon(input.weapon) || d.ammo[input.weapon] === 0) return;
      d.angle = input.angle;
      d.power = input.power;
      d.weapon = input.weapon;
      fire(st, seat);
      return;
    case 'pull':
      if (!isInt(input.x) || !isInt(input.y)) return;
      if (!PULL_PHASES.includes(input.phase)) return;
      pull(st, seat, input.phase, clampInt(input.x, -MAP_W, 2 * MAP_W), clampInt(input.y, -MAP_H, 2 * MAP_H), input.power);
      return;
    case 'pass':
      banner(st, BANNER_TIME_UP, seat);
      endTurn(st);
      return;
    default:
      return;
  }
}

const PULL_PHASES: readonly PullPhase[] = Object.freeze(['start', 'press', 'move', 'end', 'cancel']);

function validAim(angle: unknown, power: unknown): boolean {
  return isInt(angle) && angle >= MIN_ANGLE && angle <= MAX_ANGLE && isInt(power) && power >= MIN_POWER && power <= MAX_POWER;
}

function validWeapon(w: unknown): w is number {
  return isInt(w) && w >= 0 && w < WEAPON_COUNT;
}

/** The round is decided: tally it and report. */
function finish(st: LobGame): void {
  const alive = inPlay(st);
  st.phase = 'over';
  st.phaseFrames = 0;
  st.overFrames = 0;
  st.shots = [];
  letGo(st);
  st.walk = 0;
  st.winner = alive.length === 1 ? alive[0]! : -1;
  const stats = { round: st.round + 1, turns: st.turnCount, ducks: st.seats };
  const scores = st.ducks.map((d) => d.dealt);
  cue(st, CUE.round);
  st.events.push({ type: 'stat', key: 'rounds', delta: 1 });
  if (st.winner >= 0) {
    st.wins[st.winner]!++;
    st.events.push({ type: 'score', player: st.winner, score: st.wins[st.winner]! });
    // Achievements belong to the person at the keyboard, whichever seat that is.
    if (earnsAchievements(st, st.winner) && st.ducks[st.winner]!.taken === 0) st.events.push({ type: 'achievement', id: ACHIEVEMENT.dryFeathers });
    st.events.push({ type: 'result', outcome: 'win', winner: st.winner, scores, stats });
  } else {
    st.draws++;
    st.events.push({ type: 'result', outcome: 'draw', scores, stats });
  }
}

/** The turn is over: knock out the spent, let the tide in, pass the turn on (or end the round). */
function endTurn(st: LobGame): void {
  const last = st.last;
  for (let i = 0; i < st.ducks.length; i++) if (st.ducks[i]!.out === IN_PLAY && st.ducks[i]!.hp <= 0) putOut(st, i, OUT_KO);
  if (last !== null && !last.done) {
    last.done = true;
    const hitOther = last.damage.some((v, i) => v > 0 && i !== last.seat) || last.outs.some((v, i) => v !== 0 && i !== last.seat);
    if (earnsAchievements(st, last.seat)) {
      if (last.skipped && hitOther) st.events.push({ type: 'achievement', id: ACHIEVEMENT.skipShot });
      if (last.direct && hitOther) st.events.push({ type: 'achievement', id: ACHIEVEMENT.delivery });
    }
    if (st.banner === null) {
      if (last.skipped && hitOther) banner(st, BANNER_SKIP, last.seat);
      else if (last.direct && hitOther) banner(st, BANNER_DIRECT, last.seat);
      else if (!hitOther && !last.warped && WEAPONS[last.weapon]!.damage > 0) banner(st, BANNER_MISS, last.seat);
    }
  }
  if (inPlay(st).length <= 1) return finish(st);
  // The tide: once everyone has had TIDE_TURNS turns the pond rises before every turn.
  if (st.turnCount >= TIDE_TURNS * st.seats && st.waterY > TIDE_TOP) {
    st.waterY = Math.max(TIDE_TOP, st.waterY - TIDE_RISE);
    banner(st, BANNER_TIDE, -1);
    for (let i = 0; i < st.ducks.length; i++) if (st.ducks[i]!.out === IN_PLAY && st.ducks[i]!.y >= st.waterY + SOAK_DEPTH) putOut(st, i, OUT_SOAKED);
    if (inPlay(st).length <= 1) return finish(st);
  }
  let next = st.turn;
  do next = (next + 1) % st.seats;
  while (st.ducks[next]!.out !== IN_PLAY);
  beginTurn(st, next, true);
}

/** A duck during a settle: shoved, shaken out of fallen sand, falling, landing. Returns whether it moved. */
function settleDuck(st: LobGame, i: number): boolean {
  const d = st.ducks[i]!;
  const cells = st.cells;
  let moved = false;
  if (d.shove !== 0) {
    const dir = d.shove > 0 ? 1 : -1;
    const nx = d.x + dir;
    // The edge of the map, or a bank two pixels high, stops a shove.
    if (nx < DUCK_HALF_W + 1 || nx > MAP_W - 2 - DUCK_HALF_W || solidAt(cells, nx, d.y - 2)) {
      d.shove = 0;
    } else {
      d.x = nx;
      d.shove -= dir;
      if (solidAt(cells, nx, d.y - 1)) d.y -= 1;
      moved = true;
    }
  }
  // Sand fell on it: it shakes free and comes up a row a step.
  if (solidAt(cells, d.x, d.y - 1)) {
    d.y -= 1;
    d.fall = 0;
    return true;
  }
  for (let k = 0; k < 2 && d.y < MAP_H && !solidAt(cells, d.x, d.y); k++) {
    d.y += 1;
    d.fall += 1;
    moved = true;
  }
  if (d.y >= st.waterY + SOAK_DEPTH) {
    putOut(st, i, OUT_SOAKED);
    return true;
  }
  if (d.fall > 0 && solidAt(cells, d.x, d.y)) {
    if (d.fall > SAFE_FALL) {
      hurt(st, i, Math.min(MAX_FALL_DAMAGE, (d.fall - SAFE_FALL) * FALL_DAMAGE), st.last !== null ? st.last.seat : -1);
      d.tumble = TUMBLE_FRAMES;
      cue(st, CUE.tumble, d.x);
    } else if (d.fall > 2) {
      d.tumble = TUMBLE_FRAMES >> 1;
    }
    d.fall = 0;
  }
  return moved;
}

function stepFlight(st: LobGame): void {
  const last = st.last;
  let live = 0;
  for (const s of st.shots) {
    if (!s.live) continue;
    const code = advanceShot(st.cells, st.waterY, st.ducks, st.wind, s, st.dirty);
    if (s.bounced) {
      cue(st, s.skipped ? CUE.splash : CUE.bounce, s.x >> 16, 7);
      if (last !== null) {
        last.bounces++;
        if (s.skipped) last.skipped = true;
      }
    }
    if (s.entered) cue(st, CUE.dig, s.x >> 16);
    if (code === FLYING) {
      live++;
      if ((s.age & 1) === 0) {
        const x = s.x >> 16;
        const y = s.y >> 16;
        if (x >= 0 && x < MAP_W && y >= 0 && y < MAP_H) {
          st.trail.push(y * 256 + x);
          if (st.trail.length > TRAIL_MAX) st.trail.shift();
        }
      }
      continue;
    }
    if (last !== null && last.hitX < 0 && (code === BOOM || code === PLOP || code === WARPED)) {
      last.hitX = s.hitX;
      last.hitY = s.hitY;
    }
    if (code === BOOM) {
      if (last !== null && s.hitDuck >= 0 && s.hitDuck !== s.seat) last.direct = true;
      explode(st, s.hitX, s.hitY, s.kind, s.seat);
    } else if (code === PLOP) {
      st.blasts.push({ x: s.hitX, y: st.waterY, r: 4, age: 0, kind: PUFF_PLOP });
      cue(st, CUE.splash, s.hitX, 7);
      // A feather that lands in the pond takes nobody anywhere.
      if (s.kind === WARP) banner(st, BANNER_FIZZLE, s.seat);
    } else if (code === WARPED) {
      warp(st, s);
    }
  }
  if (live === 0) {
    st.phase = 'settle';
    st.phaseFrames = 0;
    st.quiet = 0;
  }
}

function stepSettle(st: LobGame): void {
  let moved = false;
  if (st.dirty.x1 >= st.dirty.x0) moved = collapseStep(st.cells, st.dirty.x0, st.dirty.x1);
  for (let i = 0; i < st.ducks.length; i++) if (st.ducks[i]!.out === IN_PLAY && settleDuck(st, i)) moved = true;
  st.quiet = moved ? 0 : st.quiet + 1;
  if (st.quiet >= SETTLE_QUIET && st.phaseFrames >= SETTLE_MIN) endTurn(st);
}

function stepAim(st: LobGame): void {
  st.turnFrames = Math.min(st.turnFrames + 1, 0x7fff);
  if (st.walk !== 0 && --st.walkWait <= 0) {
    waddle(st);
    st.walkWait = WALK_STEPS;
  }
  if (st.turnSteps <= 0) return;
  st.timer--;
  if (st.timer > 0 && st.timer <= 5 * SIM_HZ && st.timer % SIM_HZ === 0) cue(st, CUE.tick, undefined, 5);
  if (st.timer <= 0) {
    banner(st, BANNER_TIME_UP, st.turn);
    cue(st, CUE.timeUp);
    endTurn(st);
  }
}

/** `GameModule.step`. */
export function stepLob(st: LobGame, inputs: readonly SeatInput<LobInput>[]): void {
  if (!st.musicOn) {
    st.musicOn = true;
    st.events.push({ type: 'music', track: 'bgm.party' });
  }
  for (const si of inputs) applyLobInput(st, si.player, si.input);
  // A card freezes everything: a paused match is exactly the match it was.
  if (st.card !== CARD_NONE || st.phase === 'ready') return;
  st.frames++;
  st.phaseFrames = Math.min(st.phaseFrames + 1, 0x7fff);
  for (const d of st.ducks) {
    if (d.tumble > 0) d.tumble--;
    if (d.hurt > 0) d.hurt--;
  }
  if (st.blasts.length > 0) {
    for (const b of st.blasts) b.age++;
    st.blasts = st.blasts.filter((b) => b.age < BLAST_FRAMES);
  }
  if (st.banner !== null && --st.banner.frames <= 0) st.banner = null;
  switch (st.phase) {
    case 'aim':
      stepAim(st);
      return;
    case 'flight':
      stepFlight(st);
      return;
    case 'settle':
      stepSettle(st);
      return;
    case 'over':
      st.overFrames = Math.min(st.overFrames + 1, 0x7fff);
      return;
    default:
      return;
  }
}

/** `GameEvents.drain`. */
export function drainLob(st: LobGame): readonly GameEvent[] {
  if (st.events.length === 0) return NO_EVENTS;
  const out = st.events;
  st.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/** Steps the picture of a finished round keeps moving once its card is up (the winner's hops). */
const OVER_MOVES = 60;

/**
 * `GameModule.idle`: nothing will change without input while a card is up, on the setup card,
 * and once a finished round has settled. Attract matches never idle (rounds follow one another).
 */
export function lobIdle(st: LobGame): boolean {
  if (st.attract) return false;
  if (st.card !== CARD_NONE || st.phase === 'ready') return true;
  return st.phase === 'over' && st.overFrames > NEXT_DELAY + OVER_MOVES && st.banner === null;
}

/** Base XP of a finished round, by how it went for the local seat. */
export const LOB_XP = Object.freeze({ win: 30, draw: 12, loss: 8 });

/**
 * `GameEvents.xpFor`: a round won, drawn or lost by `player` (results are neutral and name the
 * `winner`). An abandoned round earns nothing, and neither does one that ended before the second
 * turn (risk R15: no XP for nothing).
 */
export function lobXp(result: GameResultEvent, player = 0): number {
  if (result.outcome === 'abandoned') return 0;
  const turns = result.stats?.['turns'];
  if (turns !== undefined && !(turns > 1)) return 0;
  if (result.outcome === 'draw') return LOB_XP.draw;
  if (result.outcome === 'loss') return LOB_XP.loss;
  if (result.outcome === 'win') return result.winner === undefined || result.winner === player ? LOB_XP.win : LOB_XP.loss;
  return 0;
}
