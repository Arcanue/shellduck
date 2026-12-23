/** Helpers of the tests: a run that has started, a player put where a test wants one. Only test files import this. */

import type { GameEvent } from '../../engine/contracts/index.js';
import { createRng, seedRng } from '../../engine/contracts/index.js';
import { caperBot } from './bot.js';
import { cityOf } from './city.js';
import { drainCaper, initCaper, stepCaper } from './module-state.js';
import { CAR } from './cars.js';
import { MISSIONS } from './missions.js';
import { bringTo, startGig, startMission } from './sim-jobs.js';
import { setHeat } from './sim-patrol.js';
import { newCar } from './sim-traffic.js';
import { BTN, JOB, MODE, NOTE, WHO, type CaperState, type Car } from './sim-types.js';

/** A run past the title with no job on, music events drained. */
export function started(seed = 7, story = 0): CaperState {
  const s = initCaper(seed);
  s.story = story;
  s.mode = MODE.PLAY;
  // (Past the opening iris.)
  s.modeT = 200;
  s.tune = 1;
  drainCaper(s);
  return s;
}

/** Steps `n` times with the same input held and returns every event. */
export function hold(s: CaperState, n: number, b = 0): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < n; i++) {
    stepCaper(s, [{ player: 0, input: { b } }]);
    out.push(...drainCaper(s));
  }
  return out;
}

/** One press: down for a step, up for a step. `level` stays on (the Cruise bit). */
export function tap(s: CaperState, b: number, level = 0): GameEvent[] {
  return [...hold(s, 1, b | level), ...hold(s, 1, level)];
}

/** The player on foot at a place (or a point), with nobody about. */
export function standAt(s: CaperState, place: string | { x: number; y: number }): void {
  const city = cityOf(s.seed);
  const p = typeof place === 'string' ? city.places[place]! : place;
  bringTo(s, city, p.x, p.y);
  alone(s);
}

/** Takes everybody else off the streets for now. */
export function alone(s: CaperState): void {
  s.cars = s.cars.filter((c) => c.id === s.player.car || c.tag > 0);
  s.peds = [];
}

/** Puts the player at the wheel, on an empty street, heading `a`. */
export function driveFrom(s: CaperState, kind: number, x: number, y: number, a: number): Car {
  bringTo(s, cityOf(s.seed), x, y);
  const c = newCar(s, kind, 1, x, y, a, WHO.PLAYER);
  s.player.car = c.id;
  alone(s);
  return c;
}

/** The longest straight street of the city: where it begins, its heading and length. */
export function longStreet(seed: number): { x: number; y: number; a: number; len: number } {
  const city = cityOf(seed);
  const e = [...city.edges].sort((p, q) => q.len - p.len)[0]!;
  const n = city.nodes[e.a]!;
  return { x: e.vertical ? n.x - e.lane : n.x + 20, y: e.vertical ? n.y + 20 : n.y + e.lane, a: e.vertical ? 1024 : 0, len: e.len };
}

/** Lets the autopilot play until `done`, or `steps`. */
export function autoplay(s: CaperState, steps: number, done?: (s: CaperState, events: readonly GameEvent[]) => boolean): GameEvent[] {
  const rng = createRng(seedRng(1));
  const out: GameEvent[] = [];
  for (let i = 0; i < steps; i++) {
    const input = caperBot(s, 0, 'normal', rng);
    stepCaper(s, input === null ? [] : [{ player: 0, input }]);
    const events = drainCaper(s);
    out.push(...events);
    if (done?.(s, events) === true) break;
  }
  return out;
}

/** One state of every kind of screen the game has, by name. */
export function scenes(): [string, CaperState][] {
  const at = (story: number, clock: number, set: (s: CaperState) => void, seed = 7): CaperState => {
    const s = started(seed, story);
    s.clock = clock;
    set(s);
    drainCaper(s);
    return s;
  };
  const city = cityOf(7);
  // Downtown, where there is most to draw.
  const road = city.places['race-1']!;
  const van = (s: CaperState, kind: number = CAR.VAN): void => void driveFrom(s, kind, road.x, road.y, 0);
  return [
    ['title', initCaper(7)],
    ['first words', at(0, 9 * 60, (s) => (startMission(s, city, 0, false), hold(s, 30)))],
    ['driving by day', at(2, 11 * 60, (s) => (van(s), autoplay(s, 240)))],
    ['driving at dusk', at(2, 18 * 60 + 30, (s) => (van(s), hold(s, 100, BTN.UP)))],
    ['driving at night, chased', at(5, 23 * 60, (s) => (van(s), setHeat(s, 5), hold(s, 200, BTN.UP)))],
    ['on foot', at(1, 14 * 60, (s) => standAt(s, 'home-1'))],
    ['a lock', at(2, 15 * 60, (s) => {
      standAt(s, 'home-1');
      const c = newCar(s, CAR.VAN, 0, s.player.x + 8, s.player.y, 1024, WHO.NONE);
      c.locked = 1;
      tap(s, BTN.USE);
      hold(s, 20);
    })],
    ['nabbed', at(3, 17 * 60, (s) => {
      van(s);
      s.mode = MODE.NABBED;
      s.modeT = 60;
      s.note = { k: NOTE.NABBED, n: 20, t: 0 };
    })],
    ['paused', at(3, 12 * 60, (s) => (van(s), tap(s, BTN.PAUSE)))],
    ['map', at(4, 12 * 60, (s) => (startMission(s, city, 4, false), hold(s, 5), tap(s, BTN.MAP)))],
    ['jobs', at(4, 12 * 60, (s) => ((s.medals[0] = 3), (s.times[0] = 3000), tap(s, BTN.LOG)))],
    ['market', at(4, 12 * 60, (s) => {
      standAt(s, 'market-2');
      s.crumbs = 90;
      s.cargo[1] = 3;
      s.cargoCost[1] = 40;
      s.tip = { good: 1, district: 2, until: s.minutes + 300 };
      tap(s, BTN.USE);
    })],
    ['a race about to start', at(3, 16 * 60, (s) => (startGig(s, city, 4, true), hold(s, 40)))],
    ['a race', at(3, 16 * 60, (s) => (startGig(s, city, 4, true), autoplay(s, 600)))],
    ['a taxi fare', at(3, 13 * 60, (s) => (startGig(s, city, 3, true), autoplay(s, 500)))],
    ['a medal', at(3, 13 * 60, (s) => (van(s), (s.note = { k: NOTE.MEDAL, n: 3, t: 20 })))],
    ['a job done', at(4, 13 * 60, (s) => (van(s), (s.note = { k: NOTE.DONE, n: 3, t: 20 })))],
    ['a job failed', at(4, 13 * 60, (s) => (van(s), (s.note = { k: NOTE.FAILED, n: 0, t: 20 }), (s.retry = { kind: JOB.MISSION, id: 4, stage: 1, t: 1000, tries: 1 })))],
    ['everything done', at(MISSIONS.length, 13 * 60, (s) => (van(s), hold(s, 20)))],
  ];
}
