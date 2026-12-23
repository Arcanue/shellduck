/**
 * Featherstorm on the engine: the match state's life cycle and the pure, fixed-step `step`.
 *
 * One step, in order: inputs (merged by seat) → cards and pause → turn and move the player → Use →
 * weapons → doors → pickups → enemies → pellets → effects, zone, the seen map → win or lose.
 * Everything that changes is in the state, and every number comes from sim-tuning.ts, fixed-point
 * maths and the state's own sfc32 stream: the same seed and inputs replay to the same state on any
 * machine (golden.ts pins it).
 *
 * The control scheme is not the simulation's business, with one exception it cannot avoid: a
 * terminal without key-release events can only report taps, so "keep walking" has to be remembered
 * somewhere. It is remembered here (`latchMove` and the impulses), from the TAP bits of the input,
 * so a replay or a save of a latch-scheme run carries it like any other state.
 */

import type { Fixed, GameEvent, GameOpts, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { ANGLE_UNITS, fixedCos, fixedMul, fixedSin, hash32, seedRng, wrapAngle } from '../../engine/contracts/index.js';
import { F_WATER, T_EXIT, WATERWORKS, isDoorTile, type Level } from './level.js';
import { FEATHERSTORM_ID } from './meta.js';
import { CUE } from './module-cues.js';
import { spawnEnemy, stepEnemies, stepPellets } from './sim-enemies.js';
import { blocksMove, castGrid, cornerHelp, distance, gridHit, slideMove, tileCentre } from './sim-grid.js';
import { AMMO, CARD_DELAY, DOOR, LATCH, LET_GO, MAP_SCAN_FRAMES, MESSAGE_FRAMES, PLAYER, SCORE, SIM_HZ, START_HUSH, W_CANNON, W_POPPER, WEAPONS } from './sim-tuning.js';
import { BTN, BTN_MASK, BTN_START, FX, MODE, SCHEME_HOLD, SCHEME_LATCH, SCHEME_MOUSE, SCHEME_UNKNOWN, latches, type FsInput, type FsState, type Player } from './sim-types.js';
import { addFx, fireWeapon } from './sim-weapons.js';

/** The level of the slice. One for now; the state keeps no reference to it, so more can follow. */
export const LEVEL: Level = WATERWORKS;

/** 1/√2 in Q16.16: walking and sidestepping together is no faster than either. */
const DIAGONAL: Fixed = 46341;
/** Rays the seen-map scan casts around the player, and how far they reach (tiles). */
const SCAN_RAYS = 32;
const SCAN_REACH: Fixed = 9 << 16;

/** Achievement ids (the specs with their titles are in engine.ts). */
export const ACHIEVEMENT = Object.freeze({
  /** Found the Reed Cache. */
  secret: `${FEATHERSTORM_ID}/behind-the-reeds`,
  /** Popped every pest in one run. */
  sweep: `${FEATHERSTORM_ID}/clean-sweep`,
  /** Reached the hatch under par. */
  quick: `${FEATHERSTORM_ID}/quick-drain`,
  /** Reached the hatch with at least DRY_FLUFF fluff left. */
  dry: `${FEATHERSTORM_ID}/dry-feathers`,
});
/** Fluff to finish with for the Dry Feathers achievement. */
export const DRY_FLUFF = 75;

/** Seed of run `run`'s RNG stream. Frozen: changing it changes every replay (bump simAbi). */
export function runSeed(seed: number, run: number): number {
  return hash32(`${FEATHERSTORM_ID}/run/${seed >>> 0}/${run}`);
}

function bestOf(opts: Pick<GameOpts, 'best'>): number {
  const b = opts.best;
  return b !== undefined && Number.isFinite(b) && b > 0 ? Math.floor(b) : 0;
}

function freshPlayer(level: Level): Player {
  return {
    x: tileCentre(level.start.x),
    y: tileCentre(level.start.y),
    angle: wrapAngle(level.start.angle),
    vx: 0,
    vy: 0,
    hp: PLAYER.maxHp,
    weapon: W_POPPER,
    hasCannon: false,
    crumbs: WEAPONS[W_POPPER]!.capacity,
    crumbRegen: AMMO.crumbRegen,
    water: 0,
    wade: 0,
    valve: false,
    cooldown: 0,
    latchMove: 0,
    strafeImpulse: 0,
    turnPending: 0,
    fireBuffer: 0,
    stream: 0,
    flash: 0,
    hurt: 0,
    hurtFrom: 0,
    turned: 0,
  };
}

function freshState(seed: number, run: number, best: number): FsState {
  const level = LEVEL;
  const rng = seedRng(runSeed(seed, run));
  const state: FsState = {
    seed: seed >>> 0,
    run,
    rng,
    phase: 'ready',
    frame: 0,
    endT: 0,
    paused: false,
    scheme: SCHEME_UNKNOWN,
    mapOpen: false,
    player: freshPlayer(level),
    doorOpen: level.doors.map(() => 0),
    doorMove: level.doors.map(() => 0),
    doorHold: level.doors.map(() => 0),
    taken: level.pickups.map(() => false),
    enemies: level.enemies.map((spawn) => spawnEnemy(spawn, rng)),
    pellets: [],
    fx: [],
    seen: new Uint8Array(level.w * level.h),
    zone: 0,
    secrets: 0,
    secretFound: level.zones.map(() => false),
    pops: 0,
    score: 0,
    shots: 0,
    hits: 0,
    message: '',
    messageT: 0,
    best,
    resultSent: false,
    musicOn: false,
    events: [],
  };
  state.zone = level.zoneOf[(state.player.y >> 16) * level.w + (state.player.x >> 16)]!;
  scanSeen(state, level);
  return state;
}

/** `GameModule.init`. Deterministic in `seed` and `opts.best`; the viewport never matters. */
export function initFeatherstorm(seed: number, opts: Pick<GameOpts, 'best'>): FsState {
  return freshState(seed >>> 0, 0, bestOf(opts));
}

/** `GameEvents.drain`: the events since the last call, cleared from the state. */
export function drainFeatherstorm(state: FsState): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/** `GameModule.idle`: a paused run changes nothing until the next key, so the host may stop ticking. */
export function featherstormIdle(state: FsState): boolean {
  return state.paused;
}

/** Seconds on the level clock. */
export function levelSeconds(state: FsState): number {
  return Math.floor(state.frame / SIM_HZ);
}

/**
 * Base XP for a result (before the hub's curve and caps): nothing for an abandoned run or one that
 * popped nothing and got nowhere (risk R15), a little for a lost run that fought, and for a finished
 * level a base plus pops, secrets and beating par.
 */
export function featherstormXp(result: GameResultEvent): number {
  if (result.outcome === 'abandoned') return 0;
  const stats = result.stats ?? {};
  const pops = stats['pops'] ?? 0;
  const secrets = stats['secrets'] ?? 0;
  if (result.outcome !== 'win') return Math.min(15, pops * 2);
  return 40 + pops * 3 + secrets * 10 + (stats['underPar'] === 1 ? 15 : 0);
}

// ─── The step ────────────────────────────────────────────────────────────────────────────────────

/** `GameModule.step`. */
export function stepFeatherstorm(state: FsState, inputs: readonly SeatInput<FsInput>[]): void {
  const level = LEVEL;
  // Several inputs in one step (an event and a sample) act together: buttons add up, turns add up.
  let b = 0;
  let t = 0;
  for (const si of inputs) {
    if (si.player !== 0) continue;
    const input = si.input;
    if (typeof input?.b !== 'number' || typeof input.t !== 'number') continue;
    b |= input.b & BTN_MASK;
    t += Math.trunc(input.t) || 0;
  }
  if (inputs.length > 0) state.scheme = ((b & BTN.LATCH) !== 0 ? SCHEME_LATCH : SCHEME_HOLD) | ((b & BTN.MOUSE) !== 0 ? SCHEME_MOUSE : 0);
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.action' });
  }

  // Restart sits beside Use and Fire on a keyboard: mid-run it only works from the pause card.
  if ((b & BTN.RESTART) !== 0 && (state.phase === 'play' ? state.paused : state.phase !== 'ready' && state.endT >= CARD_DELAY)) {
    restart(state, b);
    return;
  }
  if (state.phase === 'ready') {
    if (!answers(state, b & BTN_START)) return;
    state.phase = 'play';
    state.events.push({ type: 'stat', key: 'runs', delta: 1 });
    // The key that started the run only starts it: no shot, no door, no step. A held W goes on
    // walking by being held; a latched W can only do the same if its one press is remembered.
    // A fire key or a click is down for a few frames more: the blaster waits them out.
    state.player.cooldown = START_HUSH;
    if ((b & BTN.TAP_FWD) !== 0) state.player.latchMove = 1;
    else if ((b & BTN.TAP_BACK) !== 0) state.player.latchMove = -1;
    return;
  }
  if (state.phase !== 'play') {
    state.endT++;
    tickFx(state);
    if (answers(state, b & (BTN.FIRE | BTN.TAP_FIRE | BTN.USE)) && state.endT >= CARD_DELAY) restart(state, b);
    return;
  }
  if (state.paused && (b & BTN.CLICK_AGAIN) !== 0) {
    restart(state, b);
    return;
  }
  const clicked = state.paused && (b & BTN.CLICK_GO) !== 0;
  if ((b & BTN.PAUSE) !== 0 || clicked) {
    state.paused = !state.paused;
    // As at the start of a run: the click that goes on is not a shot.
    if (clicked) state.player.cooldown = Math.max(state.player.cooldown, START_HUSH);
    state.events.push({ type: 'cue', cue: state.paused ? 'game.pause' : 'game.resume' });
  }
  if (state.paused) return;

  state.frame++;
  if ((b & BTN.MAP) !== 0) state.mapOpen = !state.mapOpen;
  const p = state.player;
  turnAndMove(state, level, p, b, t);
  if ((b & BTN.USE) !== 0) use(state, level);
  if (state.phase !== 'play') return;
  weapons(state, level, p, b);
  stepDoors(state, level);
  collect(state, level, p);
  stepEnemies(state, level);
  stepPellets(state, level, (x, y) => addFx(state, FX.SPLASH, x, y, 8));
  tickFx(state);
  if (p.hurt > 0) p.hurt--;
  if (state.messageT > 0 && --state.messageT === 0) state.message = '';
  enterZone(state, level, p);
  if (state.frame % MAP_SCAN_FRAMES === 0) scanSeen(state, level);
  if (p.hp <= 0) lose(state);
}

/**
 * True when `keys` (the ones that answer the card on screen) are down after having been up. Fire is
 * often still held when a run ends: without this it would answer the end card, and the start card
 * after it, before anybody has read them.
 */
function answers(state: FsState, keys: number): boolean {
  const p = state.player;
  if (keys === 0) {
    if (p.cooldown > 0) p.cooldown--;
    return false;
  }
  const fresh = p.cooldown === 0;
  p.cooldown = latches(state.scheme) ? LET_GO.taps : LET_GO.hold;
  return fresh;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function say(state: FsState, text: string): void {
  state.message = text;
  state.messageT = MESSAGE_FRAMES;
}

function turnAndMove(state: FsState, level: Level, p: Player, b: number, t: number): void {
  // Turning: held keys, the latch scheme's impulse, then the mouse on top.
  let turn = 0;
  if ((b & BTN.TURN_L) !== 0) turn -= PLAYER.turnHold;
  if ((b & BTN.TURN_R) !== 0) turn += PLAYER.turnHold;
  if ((b & BTN.TAP_TURN_L) !== 0) p.turnPending = clamp(p.turnPending - LATCH.turnTap, -LATCH.turnPendingMax, LATCH.turnPendingMax);
  if ((b & BTN.TAP_TURN_R) !== 0) p.turnPending = clamp(p.turnPending + LATCH.turnTap, -LATCH.turnPendingMax, LATCH.turnPendingMax);
  if (p.turnPending !== 0) {
    const owed = p.turnPending < 0 ? -p.turnPending : p.turnPending;
    const pay = Math.min(owed, owed > LATCH.turnTap ? LATCH.turnRateFast : LATCH.turnRate);
    turn += p.turnPending < 0 ? -pay : pay;
    p.turnPending += p.turnPending < 0 ? pay : -pay;
  }
  // Aiming: slow while held, a hair per tap.
  if ((b & BTN.AIM_L) !== 0) turn -= PLAYER.turnAim;
  if ((b & BTN.AIM_R) !== 0) turn += PLAYER.turnAim;
  if ((b & BTN.TAP_AIM_L) !== 0) turn -= LATCH.aimTap;
  if ((b & BTN.TAP_AIM_R) !== 0) turn += LATCH.aimTap;
  turn += clamp(t, -PLAYER.turnInputMax, PLAYER.turnInputMax);
  p.angle = wrapAngle(p.angle + turn);
  p.turned = turn;

  // Walking: held keys win; with none held the latch and the sidestep impulse carry on.
  if ((b & BTN.TAP_FWD) !== 0) p.latchMove = 1;
  if ((b & BTN.TAP_BACK) !== 0) p.latchMove = p.latchMove > 0 ? 0 : -1;
  if ((b & BTN.TAP_STOP) !== 0) {
    p.latchMove = 0;
    p.strafeImpulse = 0;
  }
  if ((b & BTN.TAP_LEFT) !== 0) p.strafeImpulse = -LATCH.strafeFrames;
  if ((b & BTN.TAP_RIGHT) !== 0) p.strafeImpulse = LATCH.strafeFrames;
  let fwd = ((b & BTN.FWD) !== 0 ? 1 : 0) - ((b & BTN.BACK) !== 0 ? 1 : 0);
  let side = ((b & BTN.RIGHT) !== 0 ? 1 : 0) - ((b & BTN.LEFT) !== 0 ? 1 : 0);
  if ((b & (BTN.FWD | BTN.BACK)) !== 0) p.latchMove = 0;
  else fwd = p.latchMove;
  if ((b & (BTN.LEFT | BTN.RIGHT)) !== 0) {
    p.strafeImpulse = 0;
  } else if (p.strafeImpulse > 0) {
    side = 1;
    p.strafeImpulse--;
  } else if (p.strafeImpulse < 0) {
    side = -1;
    p.strafeImpulse++;
  }
  let along = fwd > 0 ? PLAYER.walk : fwd < 0 ? -PLAYER.back : 0;
  let across = side * PLAYER.strafe;
  if (along !== 0 && across !== 0) {
    along = fixedMul(along, DIAGONAL);
    across = fixedMul(across, DIAGONAL);
  }
  // Facing is (cos, sin); the player's right is (-sin, cos) (angles grow clockwise on the map).
  const c = fixedCos(p.angle);
  const s = fixedSin(p.angle);
  const wantX = fixedMul(along, c) - fixedMul(across, s);
  const wantY = fixedMul(along, s) + fixedMul(across, c);
  p.vx = ease(p.vx, wantX);
  p.vy = ease(p.vy, wantY);
  if (p.vx !== 0 || p.vy !== 0) {
    cornerHelp(level, state.doorOpen, p, p.vx, p.vy, PLAYER.radius, PLAYER.nudge);
    slideMove(level, state.doorOpen, p, p.vx, p.vy, PLAYER.radius);
  }
}

/** Moves `v` a quarter of the way to `want` (and all the way once it is within a hair). */
function ease(v: Fixed, want: Fixed): Fixed {
  const gap = want - v;
  if (gap > -8 && gap < 8) return want;
  return v + (gap >> PLAYER.accelShift);
}

const useHit = gridHit();

/** Use: whatever the player faces within reach. Doors open, the gate wants its wheel, the hatch ends the level. */
function use(state: FsState, level: Level): void {
  const p = state.player;
  // Shut doors stop this ray even when half open, so Use always finds the thing in front.
  const closed = state.doorOpen.map((open) => (open >= DOOR.pass ? open : 0));
  castGrid(level, closed, p.x, p.y, fixedCos(p.angle), fixedSin(p.angle), PLAYER.useReach, useHit);
  if (!useHit.hit) return;
  const i = useHit.ty * level.w + useHit.tx;
  const tile = level.tiles[i]!;
  if (tile === T_EXIT) {
    win(state, level);
    return;
  }
  if (!isDoorTile(tile)) return;
  const d = level.doorAt[i]!;
  const door = level.doors[d]!;
  if (state.doorMove[d] === 1 || state.doorOpen[d]! >= DOOR.travel) return;
  if (door.kind === 'gate') {
    if (!p.valve) {
      say(state, 'The sluice gate needs a valve wheel.');
      state.events.push({ type: 'cue', cue: CUE.locked });
      return;
    }
    say(state, 'The valve wheel bites. The sluice gate grinds open.');
    state.events.push({ type: 'cue', cue: CUE.gate });
  } else if (door.kind === 'secret') {
    say(state, 'The loose reeds swing aside.');
    state.events.push({ type: 'cue', cue: CUE.door });
  } else {
    state.events.push({ type: 'cue', cue: CUE.door });
  }
  state.doorMove[d] = 1;
  state.doorHold[d] = door.kind === 'door' ? DOOR.hold : -1;
}

function stepDoors(state: FsState, level: Level): void {
  for (let d = 0; d < level.doors.length; d++) {
    const move = state.doorMove[d]!;
    if (move > 0) {
      if (++state.doorOpen[d]! >= DOOR.travel) {
        state.doorOpen[d] = DOOR.travel;
        state.doorMove[d] = 0;
      }
    } else if (move < 0) {
      if (doorway(state, level, d)) {
        // Somebody stepped in: open again rather than shut on them.
        state.doorMove[d] = 1;
      } else if (--state.doorOpen[d]! <= 0) {
        state.doorOpen[d] = 0;
        state.doorMove[d] = 0;
      }
    } else if (state.doorOpen[d]! > 0 && state.doorHold[d]! >= 0) {
      if (state.doorHold[d]! > 0) state.doorHold[d]!--;
      else if (!doorway(state, level, d)) state.doorMove[d] = -1;
    }
  }
}

/** True while the player or a living enemy stands in or right beside door `d`'s tile. */
function doorway(state: FsState, level: Level, d: number): boolean {
  const door = level.doors[d]!;
  const cx = tileCentre(door.x);
  const cy = tileCentre(door.y);
  const near = (x: Fixed, y: Fixed): boolean => Math.abs(x - cx) < 0xe000 && Math.abs(y - cy) < 0xe000;
  if (near(state.player.x, state.player.y)) return true;
  for (const e of state.enemies) if (e.mode !== MODE.GONE && near(e.x, e.y)) return true;
  return false;
}

function weapons(state: FsState, level: Level, p: Player, b: number): void {
  // Switching.
  let want = p.weapon;
  if ((b & BTN.WEAPON_1) !== 0) want = W_POPPER;
  if ((b & BTN.WEAPON_2) !== 0) want = W_CANNON;
  if ((b & BTN.WEAPON_NEXT) !== 0) want = p.weapon === W_POPPER ? W_CANNON : W_POPPER;
  if (want !== p.weapon) {
    if (want === W_CANNON && !p.hasCannon) {
      say(state, 'No second blaster yet.');
    } else {
      p.weapon = want;
      p.stream = 0;
      p.fireBuffer = 0;
      p.cooldown = Math.max(p.cooldown, 8);
      state.events.push({ type: 'cue', cue: CUE.swap });
    }
  }
  // Ammo that comes back by itself: crumbs always, water while wading in the channel.
  if (p.crumbs < WEAPONS[W_POPPER]!.capacity && --p.crumbRegen <= 0) {
    p.crumbs++;
    p.crumbRegen = AMMO.crumbRegen;
  }
  if (p.hasCannon && p.water < WEAPONS[W_CANNON]!.capacity && level.floor[(p.y >> 16) * level.w + (p.x >> 16)] === F_WATER) {
    if (++p.wade >= AMMO.wadeRefill) {
      p.wade = 0;
      p.water++;
    }
  }
  if (p.cooldown > 0) p.cooldown--;
  if (p.flash > 0) p.flash--;

  // Firing: a held button, or what a tap left behind (latch scheme).
  if ((b & BTN.TAP_FIRE) !== 0) {
    if (p.weapon === W_CANNON) p.stream = LATCH.streamFrames;
    else p.fireBuffer = LATCH.fireBuffer;
  }
  const held = (b & BTN.FIRE) !== 0;
  const wants = held || (p.weapon === W_CANNON ? p.stream > 0 : p.fireBuffer > 0);
  if (p.stream > 0) p.stream--;
  if (p.fireBuffer > 0) p.fireBuffer--;
  if (!wants || p.cooldown > 0) return;
  const spec = WEAPONS[p.weapon]!;
  const ammo = p.weapon === W_POPPER ? p.crumbs : p.water;
  if (ammo < spec.cost) {
    state.events.push({ type: 'cue', cue: CUE.dry });
    if (p.weapon === W_CANNON) {
      // A dry Cannon hands over to the Popper, which always has a crumb coming: nobody should have
      // to find the 1 key with a Snapjaw at their feet. A tapped shot is kept for the Popper.
      p.weapon = W_POPPER;
      p.cooldown = 8;
      p.fireBuffer = p.stream > 0 ? LATCH.fireBuffer : 0;
      p.stream = 0;
      say(state, 'The Squirt Cannon is dry: wade into water to fill it. Crumb Popper out.');
      return;
    }
    p.cooldown = 20;
    p.fireBuffer = 0;
    say(state, 'Out of crumbs: they come back in a moment.');
    return;
  }
  if (p.weapon === W_POPPER) {
    p.crumbs -= spec.cost;
    p.fireBuffer = 0;
  } else {
    p.water -= spec.cost;
  }
  p.cooldown = spec.cooldown;
  p.flash = p.weapon === W_POPPER ? 5 : spec.cooldown + 2;
  state.events.push({ type: 'cue', cue: p.weapon === W_POPPER ? CUE.popper : CUE.squirt });
  fireWeapon(state, level);
}

function collect(state: FsState, level: Level, p: Player): void {
  for (let i = 0; i < level.pickups.length; i++) {
    if (state.taken[i]) continue;
    const pickup = level.pickups[i]!;
    if (distance(p.x, p.y, tileCentre(pickup.x), tileCentre(pickup.y)) > PLAYER.pickupReach) continue;
    switch (pickup.kind) {
      case 'bread':
        if (p.hp >= PLAYER.maxHp) continue;
        p.hp = Math.min(PLAYER.maxHp, p.hp + AMMO.bread);
        say(state, 'Warm bread. Feathers fluffed.');
        break;
      case 'canister':
        if (p.water >= WEAPONS[W_CANNON]!.capacity) continue;
        p.water = Math.min(WEAPONS[W_CANNON]!.capacity, p.water + AMMO.canister);
        say(state, p.hasCannon ? 'A water canister.' : 'A water canister, for a blaster you have yet to find.');
        break;
      case 'valve':
        p.valve = true;
        say(state, 'The valve wheel! The sluice gate will turn now.');
        state.events.push({ type: 'cue', cue: CUE.valve });
        break;
      case 'cannon':
        p.hasCannon = true;
        p.weapon = W_CANNON;
        p.water = Math.max(p.water, AMMO.cannonStart);
        p.cooldown = Math.max(p.cooldown, 12);
        say(state, 'The Squirt Cannon! Short reach, wide stream, and it shoves.');
        state.events.push({ type: 'cue', cue: CUE.valve });
        break;
      case 'crumb':
        state.score += SCORE.crumb;
        say(state, 'A golden crumb!');
        state.events.push({ type: 'score', player: 0, score: state.score });
        break;
    }
    state.taken[i] = true;
    state.events.push({ type: 'cue', cue: CUE.pickup }, { type: 'stat', key: `pickup-${pickup.kind}`, delta: 1 });
  }
}

function tickFx(state: FsState): void {
  let kept = 0;
  for (const f of state.fx) if (++f.t < f.max) state.fx[kept++] = f;
  state.fx.length = kept;
}

function enterZone(state: FsState, level: Level, p: Player): void {
  const zone = level.zoneOf[(p.y >> 16) * level.w + (p.x >> 16)]!;
  if (zone === state.zone) return;
  state.zone = zone;
  if (zone === 0) return;
  const z = level.zones[zone - 1]!;
  if (z.secret !== true || state.secretFound[zone - 1]) return;
  state.secretFound[zone - 1] = true;
  state.secrets++;
  state.score += SCORE.secret;
  say(state, `A secret: the ${z.name}!`);
  state.events.push({ type: 'cue', cue: CUE.secret }, { type: 'score', player: 0, score: state.score }, { type: 'stat', key: 'secrets', delta: 1 }, { type: 'achievement', id: ACHIEVEMENT.secret });
}

const scanHit = gridHit();

/** Marks what the player can see from where they stand on the seen map (a ring of grid walks). */
function scanSeen(state: FsState, level: Level): void {
  const p = state.player;
  for (let r = 0; r < SCAN_RAYS; r++) {
    const a = (r * ANGLE_UNITS) / SCAN_RAYS;
    castGrid(level, state.doorOpen, p.x, p.y, fixedCos(a), fixedSin(a), SCAN_REACH, scanHit, state.seen);
  }
}

function win(state: FsState, level: Level): void {
  const seconds = levelSeconds(state);
  const underPar = seconds < level.parSeconds;
  state.score += SCORE.finish + (underPar ? (level.parSeconds - seconds) * SCORE.perSecondUnderPar : 0) + state.player.hp * SCORE.perHp;
  state.phase = 'won';
  state.endT = 0;
  state.mapOpen = false;
  state.events.push({ type: 'cue', cue: CUE.win }, { type: 'score', player: 0, score: state.score }, { type: 'music', track: null });
  if (state.best > 0 && state.score > state.best) state.events.push({ type: 'best', player: 0, score: state.score, previous: state.best });
  if (state.pops === level.enemies.length) state.events.push({ type: 'achievement', id: ACHIEVEMENT.sweep });
  if (underPar) state.events.push({ type: 'achievement', id: ACHIEVEMENT.quick });
  if (state.player.hp >= DRY_FLUFF) state.events.push({ type: 'achievement', id: ACHIEVEMENT.dry });
  endRun(state, 'win');
}

function lose(state: FsState): void {
  state.phase = 'lost';
  state.endT = 0;
  state.mapOpen = false;
  state.events.push({ type: 'cue', cue: CUE.lose }, { type: 'music', track: null });
  endRun(state, 'loss');
}

/** Sends the run's result once: at the hatch, when soaked, or when a restart cuts the run short. */
function endRun(state: FsState, outcome: 'win' | 'loss' | 'abandoned'): void {
  if (state.resultSent) return;
  state.resultSent = true;
  const level = LEVEL;
  const seconds = levelSeconds(state);
  state.events.push({
    type: 'result',
    outcome,
    scores: [state.score],
    stats: {
      pops: state.pops,
      enemies: level.enemies.length,
      secrets: state.secrets,
      seconds,
      underPar: outcome === 'win' && seconds < level.parSeconds ? 1 : 0,
      hp: state.player.hp,
      shots: state.shots,
      hits: state.hits,
    },
  });
}

/** Ends the current run (reporting it if nobody saw its result yet) and shows the start card of the next one. `b` asked for it. */
function restart(state: FsState, b: number): void {
  if (state.phase === 'play') endRun(state, 'abandoned');
  const events = state.events;
  const fresh = freshState(state.seed, state.run + 1, Math.max(state.best, state.phase === 'won' ? state.score : 0));
  // The same keyboard plays the next run: its ready card shows the same keys.
  fresh.scheme = state.scheme;
  // The key that asked for the run is still down: it does not start it as well.
  if ((b & BTN_START) !== 0) fresh.player.cooldown = latches(state.scheme) ? LET_GO.firstRepeat : LET_GO.hold;
  Object.assign(state, fresh);
  state.events = events;
}

/** True when `(tx, ty)` is a tile the player could stand on right now (for the autopilot and tests). */
export function walkable(state: FsState, tx: number, ty: number): boolean {
  return !blocksMove(LEVEL, state.doorOpen, tx, ty);
}
