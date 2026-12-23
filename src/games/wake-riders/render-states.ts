/**
 * States worth drawing, for the renderer's tests (pictures, contrast, bytes): one of every screen
 * the game has, reached by playing. Nothing here is used by the game.
 */

import { createRng, type RenderCtx } from '../../engine/contracts/index.js';
import { RIGHT, GRID_W } from './arena.js';
import { decide, wakeBot } from './bot.js';
import { DEMO_OPTIONS } from './demo.js';
import { restoreWake, snapshotWake } from './module-save.js';
import { PHASE_MATCH_END, PHASE_RACE, PHASE_ROUND_END, drainWake, initWake, type WakeState } from './module-state.js';
import { stepWake } from './module-step.js';
import { place, run, seatsOf, tick, wakeOpts } from './testing.js';

/** A state, the mode it is drawn in, and what it shows. */
export type Shown = readonly [name: string, state: WakeState, mode: RenderCtx['mode']];

/** A copy of `s`. */
export function copyOf(s: WakeState): WakeState {
  return restoreWake(snapshotWake(s));
}

/** One step of a solo match with the person's seat steered by a hard pilot. */
export function pilotStep(s: WakeState, rng: ReturnType<typeof createRng>): void {
  stepWake(s, [
    { player: 0, input: decide(s, 0, 2, rng) },
    { player: 1, input: wakeBot(s, 1, 'normal', rng) },
  ]);
  drainWake(s);
}

/** A solo match (one person, three rivals) past its setup card. */
export function soloMatch(seed: number, options: Record<string, string | number | boolean> = {}): WakeState {
  return initWake(seed, wakeOpts(seatsOf(1, 1), { setup: false, riders: 4, rounds: 2, ...options }));
}

/** Plays `s` with a pilot until `done` (at most `max` steps); returns whether it got there. */
export function playUntil(s: WakeState, done: (s: WakeState) => boolean, max = 60_000, seed = 1): boolean {
  const rng = createRng(seed);
  for (let k = 0; k < max; k++) {
    if (done(s)) return true;
    pilotStep(s, rng);
  }
  return done(s);
}

/** Every screen of the game. Built once per call: about 20,000 steps. */
export function shownStates(): Shown[] {
  const setup = initWake(1, wakeOpts(seatsOf(1, 1)));
  const count = soloMatch(2);
  run(count, 50);
  // A race with long wakes, two rings of reeds and the third sprouting.
  const reeds = soloMatch(3, { pond: 'stones' });
  playUntil(reeds, (s) => s.phase === PHASE_RACE && s.rings >= 2 && s.roundStep % 150 === 100);
  const early = soloMatch(4, { pond: 'isles' });
  playUntil(early, (s) => s.phase === PHASE_RACE && s.roundStep >= 200);
  // The person is out, the rest ride on at three times the speed.
  const out = copyOf(early);
  place(out, 0, GRID_W - 1, 12, RIGHT);
  tick(out);
  const paused = copyOf(early);
  paused.paused = true;
  const roundEnd = soloMatch(5, { pond: 'narrows' });
  playUntil(roundEnd, (s) => s.phase === PHASE_ROUND_END && s.t >= 40);
  const matchEnd = soloMatch(6, { rounds: 2, pond: 'open' });
  playUntil(matchEnd, (s) => s.phase === PHASE_MATCH_END && s.t >= 50);
  const attract = initWake(7, wakeOpts(seatsOf(0, 2, 'hard'), DEMO_OPTIONS, 'attract'));
  const rng = createRng(9);
  for (let k = 0; k < 700; k++) {
    stepWake(attract, [0, 1].map((player) => ({ player, input: wakeBot(attract, player, 'hard', rng) })));
    drainWake(attract);
  }
  return [
    ['setup card', setup, 'vs-ai'],
    ['countdown', count, 'vs-ai'],
    ['race', early, 'vs-ai'],
    ['race with reeds', reeds, 'vs-ai'],
    ['thrown, watching', out, 'vs-ai'],
    ['paused', paused, 'vs-ai'],
    ['round end', roundEnd, 'vs-ai'],
    ['match end', matchEnd, 'vs-ai'],
    ['attract', attract, 'attract'],
  ];
}
