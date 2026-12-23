/**
 * Puddleton Caper's rules: a new run, and one step of a 60th of a second.
 *
 * The order of a step: the player, traffic, the patrol, townsfolk; then everybody against
 * everybody; then the job, the clock, what appears and what is forgotten. Nothing here reads a
 * clock or `Math.random`: the same seed and the same inputs are the same run.
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { seedRng } from '../../engine/contracts/index.js';
import { CAR, CARS } from './cars.js';
import { cityOf } from './city.js';
import { CITY_H, CITY_W, DISTRICTS, NO_DISTRICT, TILE, type City } from './city-types.js';
import { approach, clamp } from './math.js';
import { GIGS, SCRIPTS, STAGE } from './missions.js';
import { bump, coast, hurt, type Knock } from './sim-car.js';
import { cue, emit, fx } from './sim-events.js';
import { TAG, bringTo, failJob, noJob, stageOf, startGig, startMission, stepJob } from './sim-jobs.js';
import { addHeat, calm, dispatch, geese, loseGoose, stepCones, stepHeat, stepPatrol } from './sim-patrol.js';
import { populatePeds, stepPeds } from './sim-peds.js';
import { stepPlayer } from './sim-player.js';
import { forget, newCar, populateTraffic, setLoose, stepTraffic } from './sim-traffic.js';
import { GOODS, buy, sell, stepTips } from './sim-trade.js';
import { CARGO_MAX, DT, MINUTES_PER_SECOND, NAB_MOST, NAB_SHARE, NAB_STEPS, SKID_LIFE, SPAWN_FAR, START_CLOCK, START_CRUMBS } from './sim-tuning.js';
import { BTN, FX, JOB, MODE, NOTE, PANEL, WHO, type CaperInput, type CaperState, type Car } from './sim-types.js';

export const TRACK_TOWN = 'puddleton-caper/theme';
export const TRACK_CHASE = 'bgm.action';

/** Steps the "NABBED!" card stays. */
export const NABBED_STEPS = 190;
/** The script a tip-off is announced with. */
const TIP_SCRIPT = 24;

export function initCaper(seed: number, _opts?: Partial<GameOpts>): CaperState {
  const s = seed >>> 0;
  const city = cityOf(s);
  const home = city.places['bakery']!;
  const state: CaperState = {
    seed: s,
    rng: seedRng(s ^ 0x5eed),
    frame: 0,
    clock: START_CLOCK,
    mode: MODE.READY,
    modeT: 0,
    player: { x: home.ax, y: home.ay, a: 1024, vx: 0, vy: 0, car: -1, hop: 0, swim: 0, gait: 0, carry: 0, boost: 1, drift: 0 },
    camX: 0,
    camY: 0,
    cars: [],
    nextId: 1,
    peds: [],
    heat: { pts: 0, unseen: 0, lx: 0, ly: 0, nab: 0, copter: 0, cx: 0, cy: 0, wait: 0, blockWait: 0, run: 0, peak: 0 },
    cones: [],
    broken: [],
    fx: [],
    skids: [],
    lock: { car: -1, pin: 0, pins: 3, at: 0, way: 1, notch: 0.5, half: 0.1, tries: 3 },
    job: noJob(),
    talk: { set: -1, line: 0, t: 0 },
    note: { k: NOTE.NONE, n: 0, t: 0 },
    story: 0,
    retry: { kind: 0, id: 0, stage: 0, t: 0, tries: 0 },
    medals: GIGS.map(() => 0),
    times: GIGS.map(() => 0),
    golden: city.crumbs.map(() => 0),
    goldenFound: 0,
    crumbs: START_CRUMBS,
    earned: 0,
    cargo: GOODS.map(() => 0),
    cargoCost: GOODS.map(() => 0),
    tip: { good: 0, district: 0, until: 30 },
    visit: 0,
    minutes: 0,
    panel: PANEL.NONE,
    sel: 0,
    mapX: 0,
    mapY: 0,
    way: { on: 0, x: 0, y: 0 },
    taken: [],
    gear: 0,
    goalA: -1,
    walk: -1,
    held: 0,
    prev: 0,
    scheme: 0,
    district: home.district,
    tune: 0,
    got: 0,
    ev: [],
  };
  parkNearby(state, city, true);
  populateTraffic(state, city, true);
  populatePeds(state, city, true);
  return state;
}

/** Puts the city's parked cars out when the player comes near, unless they were taken. */
function parkNearby(state: CaperState, city: City, all: boolean): void {
  const p = state.player;
  for (let i = 0; i < city.parked.length; i++) {
    const k = city.parked[i]!;
    const far = Math.max(Math.abs(k.x - p.x), Math.abs(k.y - p.y));
    if (far > SPAWN_FAR || (!all && far < 130) || state.taken.includes(i)) continue;
    if (state.cars.some((c) => c.spot === i || (Math.abs(c.x - k.x) < 9 && Math.abs(c.y - k.y) < 9))) continue;
    const c = newCar(state, k.kind, k.paint, k.x, k.y, k.a, WHO.NONE);
    c.spot = i;
  }
  // Where a car was taken, another is parked once the player is well away.
  if (!all && state.taken.length > 24) state.taken.splice(0, 8);
}

export function stepCaper(state: CaperState, inputs: readonly SeatInput<CaperInput>[]): CaperState {
  const input = inputs[0]?.input ?? { b: 0 };
  const b = input.b;
  const pressed = b & ~state.prev;
  state.prev = b;
  state.frame++;
  state.modeT++;
  state.scheme = (b & BTN.CRUISE) !== 0 ? 1 : 0;
  const city = cityOf(state.seed);
  if (state.tune === 0) {
    state.tune = 1;
    emit(state, { type: 'music', track: TRACK_TOWN });
  }
  switch (state.mode) {
    case MODE.READY:
      live(state, city, 0, 0);
      if ((pressed & (BTN.USE | BTN.BRAKE | BTN.CLICK | BTN.UP | BTN.TAP_UP)) !== 0) {
        state.mode = MODE.PLAY;
        state.modeT = 0;
        startMission(state, city, state.story, false);
      }
      return state;
    case MODE.PAUSED:
      if ((pressed & (BTN.PAUSE | BTN.USE)) !== 0) {
        state.mode = MODE.PLAY;
        state.modeT = 0;
        cue(state, 'resume');
      }
      return state;
    case MODE.NABBED:
      if (state.modeT > NABBED_STEPS || (state.modeT > 60 && (pressed & BTN.USE) !== 0)) release(state, city);
      return state;
    default:
  }
  if ((pressed & BTN.PAUSE) !== 0) {
    state.mode = MODE.PAUSED;
    state.modeT = 0;
    cue(state, 'pause');
    return state;
  }
  if (state.panel !== PANEL.NONE) {
    stepPanel(state, input, pressed);
    return state;
  }
  if ((pressed & BTN.MAP) !== 0) {
    state.panel = PANEL.MAP;
    state.mapX = state.player.x;
    state.mapY = state.player.y;
    cue(state, 'talk');
    return state;
  }
  if ((pressed & BTN.LOG) !== 0) {
    state.panel = PANEL.LOG;
    cue(state, 'talk');
    return state;
  }
  if ((pressed & BTN.RETRY) !== 0 && state.retry.t > 0 && state.job.kind === JOB.NONE) {
    if (state.retry.kind === JOB.MISSION) startMission(state, city, state.retry.id, true, state.retry.stage);
    else startGig(state, city, GIGS.findIndex((g) => g.kind === state.retry.kind && g.id === state.retry.id), true);
    return state;
  }
  live(state, city, b, pressed);
  return state;
}

const KNOCK: Knock = { hit: 0 };

/** One step of the living city. */
function live(state: CaperState, city: City, b: number, pressed: number): void {
  if (state.mode === MODE.PLAY) stepPlayer(state, city, b, pressed, KNOCK);
  const mine = state.cars.find((c) => c.id === state.player.car);
  stepTraffic(state, city, KNOCK);
  stepPatrol(state, city, mine, KNOCK);
  stepPeds(state, city);
  for (const c of state.cars) {
    if (c.who === WHO.NONE || c.who === WHO.WRECK || c.who === WHO.BLOCK) coast(state, city, c, KNOCK);
    if (c.who === WHO.WRECK && c.wet === 0 && state.frame % 9 === c.id % 9) fx(state, FX.SMOKE, c.x, c.y, 6, -9, 50);
  }
  collide(state, mine);
  stepCones(state);
  stepHeat(state, city, mine);
  dispatch(state, city, mine);
  if (state.mode === MODE.PLAY) {
    stepJob(state, city, mine, KNOCK);
    if (state.heat.nab >= NAB_STEPS) nab(state);
  }

  // ── Clocks ──
  if (state.mode === MODE.PLAY) {
    state.minutes += MINUTES_PER_SECOND * DT;
    if (stepTips(state) && state.story > 1 && state.talk.set < 0) state.talk = { set: TIP_SCRIPT, line: 0, t: 0 };
  }
  state.clock += MINUTES_PER_SECOND * DT;
  if (state.clock >= 1440) state.clock -= 1440;
  if (state.note.k !== NOTE.NONE && ++state.note.t > 200) state.note = { k: NOTE.NONE, n: 0, t: 0 };
  stepTalk(state, (pressed & BTN.USE) !== 0);
  stepFx(state);

  // ── The camera leads a little ──
  const p = state.player;
  const vx = mine !== undefined ? mine.vx : p.vx * 0.5;
  const vy = mine !== undefined ? mine.vy : p.vy * 0.5;
  state.camX += (clamp(vx * 0.42, -34, 34) - state.camX) * 0.045;
  state.camY += (clamp(vy * 0.46, -34, 34) - state.camY) * 0.045;

  // ── The bubble of life ──
  if (state.frame % 6 === 0) {
    populateTraffic(state, city, false);
    populatePeds(state, city, false);
  }
  if (state.frame % 30 === 0) {
    parkNearby(state, city, false);
    forget(state);
    const tx = Math.floor(p.x / TILE);
    const ty = Math.floor(p.y / TILE);
    const d = tx >= 0 && ty >= 0 && tx < CITY_W && ty < CITY_H ? city.district[ty * CITY_W + tx]! : NO_DISTRICT;
    if (d < DISTRICTS && d !== state.district) {
      state.district = d;
      if (state.note.k === NOTE.NONE) state.note = { k: NOTE.DISTRICT, n: d, t: 0 };
    }
  }
  const tune = geese(state) >= 2 ? 2 : 1;
  if (tune !== state.tune && (tune === 2 || geese(state) === 0)) {
    state.tune = tune;
    emit(state, { type: 'music', track: tune === 2 ? TRACK_CHASE : TRACK_TOWN });
  }
}

/** Everybody against everybody. Two cars in their lanes never touch. */
function collide(state: CaperState, mine: Car | undefined): void {
  const cars = state.cars;
  for (let i = 0; i < cars.length; i++) {
    const a = cars[i]!;
    if (a.wet > 0) continue;
    for (let j = i + 1; j < cars.length; j++) {
      const c = cars[j]!;
      if (c.wet > 0 || Math.abs(a.x - c.x) > 19 || Math.abs(a.y - c.y) > 19) continue;
      if (a.who === WHO.TRAFFIC && (c.who === WHO.TRAFFIC || c.who === WHO.NONE)) continue;
      if (c.who === WHO.TRAFFIC && a.who === WHO.NONE) continue;
      const hit = bump(state, a, c);
      if (hit <= 0) continue;
      if (hit > 3) {
        if (a.who === WHO.TRAFFIC) setLoose(a);
        if (c.who === WHO.TRAFFIC) setLoose(c);
      }
      if (hit > 22) {
        // Heavy ones shrug it off. Light ones are thrown aside, which is punishment enough.
        hurt(a, (hit * 0.16) / Math.max(1, CARS[a.kind]!.mass));
        hurt(c, (hit * 0.16) / Math.max(1, CARS[c.kind]!.mass));
      }
      if (mine !== undefined && (a === mine || c === mine)) bumped(state, a === mine ? c : a, hit);
      else if (hit > 26) cue(state, 'bump', a.x, a.y);
    }
  }
  for (const c of cars) {
    if (c.hp > 0 || c.who === WHO.WRECK || c.who === WHO.PLAYER) continue;
    const goose = c.who === WHO.PATROL;
    c.who = WHO.WRECK;
    for (let n = 0; n < 6; n++) fx(state, FX.SMOKE, c.x, c.y, n * 7 - 18, -10 - n * 3, 44);
    cue(state, 'crash', c.x, c.y);
    if (goose) loseGoose(state);
  }
}

/** The player's vehicle touched another. */
function bumped(state: CaperState, other: Car, hit: number): void {
  if (hit < 9) return;
  state.job.bumps++;
  cue(state, hit > 40 ? 'crash' : 'bump');
  if (other.tag === TAG.LIMO && stageOf(state)?.k === STAGE.RAM) {
    if (hit > 13 && other.t === 0) {
      other.t = 50;
      state.job.n++;
      for (let n = 0; n < 8; n++) fx(state, FX.CRUMB, other.x, other.y, n * 10 - 35, 30 - n * 8, 34);
      cue(state, 'step');
    }
    return;
  }
  if (state.job.kind === JOB.RACE) return;
  if (other.who === WHO.PATROL || other.who === WHO.BLOCK) {
    if (hit > 34) addHeat(state, 0.12);
  } else if (hit > 26 && (other.who === WHO.LOOSE || other.who === WHO.TRAFFIC)) addHeat(state, hit > 60 ? 0.42 : 0.24);
}

function nab(state: CaperState): void {
  const fee = Math.min(NAB_MOST, Math.floor(state.crumbs * NAB_SHARE));
  state.crumbs -= fee;
  if (state.job.kind !== JOB.NONE) failJob(state);
  state.note = { k: NOTE.NABBED, n: fee, t: 0 };
  state.mode = MODE.NABBED;
  state.modeT = 0;
  state.heat.run = 0;
  cue(state, 'nabbed');
}

/** Let go again, on the steps of the Goose Patrol. */
function release(state: CaperState, city: City): void {
  state.heat.peak = 0;
  state.heat.pts = 0;
  calm(state);
  state.mode = MODE.PLAY;
  state.modeT = 0;
  state.note = { k: NOTE.NONE, n: 0, t: 0 };
  const hq = city.places['hq']!;
  bringTo(state, city, hq.ax, hq.ay);
  // One of theirs stands outside, unlocked. Tempting.
  const upright = Math.abs(hq.ax - hq.x) > Math.abs(hq.ay - hq.y);
  newCar(state, CAR.SCOOTER, 1, hq.ax + (upright ? 0 : 12), hq.ay + (upright ? 12 : 0), upright ? 1024 : 0, WHO.NONE);
  newCar(state, CAR.CRUISER, 0, hq.ax - (upright ? 0 : 18), hq.ay - (upright ? 18 : 0), upright ? 1024 : 0, WHO.NONE);
  parkNearby(state, city, true);
}

function stepTalk(state: CaperState, skip: boolean): void {
  const t = state.talk;
  if (t.set < 0) return;
  const lines = SCRIPTS[t.set]!;
  t.t++;
  const len = lines[t.line]!.text.length;
  if (t.t > 70 + len * 3.2 || (skip && t.t > 20 && state.player.hop === 0)) {
    t.line++;
    t.t = 0;
    if (t.line >= lines.length) state.talk = { set: -1, line: 0, t: 0 };
    else cue(state, 'talk');
  }
}

function stepFx(state: CaperState): void {
  let over = false;
  for (const e of state.fx) {
    e.t++;
    e.x += e.vx * DT;
    e.y += e.vy * DT;
    e.vx = approach(e.vx, 0, 1.1);
    e.vy = approach(e.vy, 0, 1.1);
    if (e.t >= e.max) over = true;
  }
  if (over) state.fx = state.fx.filter((e) => e.t < e.max);
  while (state.skids.length > 0 && state.frame - state.skids[0]!.f > SKID_LIFE) state.skids.shift();
}

// ─── Panels ──────────────────────────────────────────────────────────────────────────────────────

function stepPanel(state: CaperState, input: CaperInput, pressed: number): void {
  const b = input.b;
  const up = (pressed & BTN.TAP_UP) !== 0;
  const down = (pressed & BTN.TAP_DOWN) !== 0;
  const left = (pressed & BTN.TAP_LEFT) !== 0;
  const right = (pressed & BTN.TAP_RIGHT) !== 0;
  const close = (): void => {
    state.panel = PANEL.NONE;
    state.gear = 0;
    state.goalA = -1;
    state.walk = -1;
    cue(state, 'talk');
  };
  if ((pressed & BTN.BACK) !== 0) {
    close();
    return;
  }
  switch (state.panel) {
    case PANEL.MAP: {
      if ((pressed & BTN.MAP) !== 0) {
        close();
        return;
      }
      if ((pressed & BTN.LOG) !== 0) {
        state.panel = PANEL.LOG;
        return;
      }
      // Taps step, holds glide.
      const dx = ((b & BTN.RIGHT) !== 0 ? 1 : 0) - ((b & BTN.LEFT) !== 0 ? 1 : 0);
      const dy = ((b & BTN.DOWN) !== 0 ? 1 : 0) - ((b & BTN.UP) !== 0 ? 1 : 0);
      const v = (b & BTN.CRUISE) !== 0 ? 0 : 5.5;
      const jump = (b & BTN.CRUISE) !== 0 ? 48 : 16;
      state.mapX = clamp(state.mapX + dx * v + ((right ? 1 : 0) - (left ? 1 : 0)) * jump, 90, CITY_W * TILE - 90);
      state.mapY = clamp(state.mapY + dy * v + ((down ? 1 : 0) - (up ? 1 : 0)) * jump, 90, CITY_H * TILE - 90);
      if ((pressed & BTN.CLICK) !== 0 && input.x !== undefined && input.y !== undefined) {
        state.mapX = clamp(input.x, 90, CITY_W * TILE - 90);
        state.mapY = clamp(input.y, 90, CITY_H * TILE - 90);
        pin(state);
      } else if ((pressed & (BTN.USE | BTN.BRAKE)) !== 0) pin(state);
      return;
    }
    case PANEL.LOG:
      if ((pressed & (BTN.LOG | BTN.USE)) !== 0) close();
      else if ((pressed & BTN.MAP) !== 0) {
        state.panel = PANEL.MAP;
        state.mapX = state.player.x;
        state.mapY = state.player.y;
      }
      return;
    default: {
      if ((pressed & (BTN.LOG | BTN.MAP | BTN.STOP)) !== 0) {
        close();
        return;
      }
      if (up) state.sel = (state.sel + GOODS.length - 1) % GOODS.length;
      if (down) state.sel = (state.sel + 1) % GOODS.length;
      if ((pressed & BTN.ROW) !== 0 && input.r !== undefined) state.sel = clamp(Math.trunc(input.r), 0, GOODS.length - 1);
      if (right) buy(state, state.sel, state.district);
      if (left) sell(state, state.sel, state.district);
      // Everything of a kind at once.
      if ((pressed & BTN.BRAKE) !== 0) for (let n = 0; n < CARGO_MAX && state.cargo[state.sel]! > 0; n++) sell(state, state.sel, state.district);
      if ((pressed & BTN.USE) !== 0) close();
    }
  }
}

/** Sets the waypoint at the map's cursor, or takes it away when it is there already. */
function pin(state: CaperState): void {
  const w = state.way;
  if (w.on === 1 && Math.abs(w.x - state.mapX) + Math.abs(w.y - state.mapY) < 40) w.on = 0;
  else state.way = { on: 1, x: state.mapX, y: state.mapY };
  cue(state, 'accept');
}

// ─── Events ──────────────────────────────────────────────────────────────────────────────────────

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

export function drainCaper(state: CaperState): readonly GameEvent[] {
  if (state.ev.length === 0) return NO_EVENTS;
  const out = state.ev;
  state.ev = [];
  return out;
}

/** XP of a finished job (sim-jobs.ts puts it in the result). */
export function caperXp(result: GameResultEvent): number {
  const xp = result.stats?.['xp'];
  return typeof xp === 'number' && Number.isFinite(xp) ? clamp(Math.round(xp), 0, 200) : 0;
}

/** Nothing moves: the host may sleep. */
export function caperIdle(state: CaperState): boolean {
  return state.mode === MODE.PAUSED;
}

