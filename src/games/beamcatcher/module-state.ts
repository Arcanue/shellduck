/**
 * A run of Beamcatcher from the first card to the last: the phases around the rules in logic.ts,
 * the inputs, the events, and what a run is worth.
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { beginWave, cue, fireBlast, raiseShield, stepBlast, stepBolts, stepFoes, stepShip, stepShots, stepSweeps } from './logic.js';
import { BEAMCATCHER_ID } from './meta.js';
import { CUE } from './module-cues.js';
import { Bit, burst, popup, ring, tickFx } from './module-fx.js';
import { CARD_GUARD, CLEAR_STEPS, HULL_START, OVER_DELAY, SHIP_Y, WORLD_W, isBoss } from './tuning.js';
import { B, Phase, type BeamInput, type BeamState } from './types.js';
import { UPGRADES, drawCards, takeUpgrade } from './upgrades.js';

/** Seed of run `run`: run N of a seed meets the same flocks for everyone. */
export const runSeed = (seed: number, run: number): number => hash32(`${BEAMCATCHER_ID}/run/${seed >>> 0}/${run}`);

export function initBeam(seed: number, opts: Pick<GameOpts, 'best'>): BeamState {
  const s = seed >>> 0;
  const best = opts.best !== undefined && Number.isFinite(opts.best) && opts.best > 0 ? Math.floor(opts.best) : 0;
  return {
    seed: s,
    run: 0,
    rng: seedRng(runSeed(s, 0)),
    fxRng: seedRng(hash32(`${BEAMCATCHER_ID}/fx/${s}`)),
    phase: Phase.Ready,
    phaseT: 0,
    time: 0,
    paused: false,
    latch: false,
    wave: 0,
    waveT: 0,
    waveSize: 0,
    sink: 0,
    fireT: 0,
    waveHit: false,
    x: WORLD_W / 2,
    goal: -1,
    lean: 0,
    hull: HULL_START,
    safe: 0,
    shield: 0,
    shieldAge: 0,
    shieldWait: 0,
    charge: 0,
    blast: 0,
    blastLen: 0,
    blastPower: 0,
    blastKills: 0,
    gunT: 0,
    gunN: 0,
    slow: 0,
    score: 0,
    combo: 0,
    kills: 0,
    catches: 0,
    perfects: 0,
    bosses: 0,
    best,
    newBest: false,
    resultSent: false,
    musicOn: false,
    ups: UPGRADES.map(() => 0),
    offer: [],
    pick: 0,
    foes: [],
    bolts: [],
    sweeps: [],
    shots: [],
    nextId: 1,
    parts: [],
    rings: [],
    popups: [],
    shake: 0,
    events: [],
  };
}

function go(state: BeamState, phase: number): void {
  state.phase = phase;
  state.phaseT = 0;
}

/** `GameModule.step`. */
export function stepBeam(state: BeamState, inputs: readonly SeatInput<BeamInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.action' });
  }
  let move = 0;
  for (const { input } of inputs) {
    if (input.m !== 0) move = input.m > 0 ? 1 : -1;
    apply(state, input);
  }
  if (!state.paused) advance(state, move);
}

function apply(state: BeamState, i: BeamInput): void {
  const has = (bit: number): boolean => (i.b & bit) !== 0;
  if (has(B.Latch)) state.latch = true;
  else if (has(B.Hold)) state.latch = false;
  if (has(B.Pause) && state.phase !== Phase.Ready && state.phase !== Phase.Over) {
    state.paused = !state.paused;
    state.events.push({ type: 'cue', cue: state.paused ? 'game.pause' : 'game.resume' });
    return;
  }
  if (has(B.Restart) && state.phase !== Phase.Ready && (state.phase !== Phase.Over || state.phaseT >= OVER_DELAY + CARD_GUARD)) {
    restart(state);
    return;
  }
  if (state.paused) return;
  const yes = has(B.Shield | B.Blast | B.Click);
  switch (state.phase) {
    case Phase.Ready:
      if (yes) start(state);
      return;
    case Phase.Play:
    case Phase.Clear:
      if (Number.isFinite(i.x) && i.x >= 0) state.goal = Math.max(0, Math.min(WORLD_W, i.x));
      if (has(B.Shield)) raiseShield(state);
      if (has(B.Blast)) fireBlast(state);
      return;
    case Phase.Cards: {
      const n = state.offer.length;
      const lit = state.pick;
      if (has(B.Left)) state.pick = Math.max(0, state.pick - 1);
      if (has(B.Right)) state.pick = Math.min(n - 1, state.pick + 1);
      if (Number.isInteger(i.c) && i.c >= 0 && i.c < n) state.pick = i.c;
      const direct = has(B.Card1) ? 0 : has(B.Card2) ? 1 : has(B.Card3) ? 2 : has(B.Click) ? i.c : -1;
      if (state.phaseT >= CARD_GUARD) {
        if (direct >= 0 && direct < n) state.pick = direct;
        if ((direct >= 0 && direct < n) || has(B.Shield | B.Blast)) {
          takeCard(state);
          return;
        }
      }
      if (state.pick !== lit) state.events.push({ type: 'cue', cue: 'nav.move' });
      return;
    }
    default:
      if (yes && state.phaseT >= OVER_DELAY + CARD_GUARD) restart(state);
  }
}

function start(state: BeamState): void {
  state.events.push({ type: 'stat', key: 'runs', delta: 1 });
  cue(state, CUE.card);
  go(state, Phase.Play);
  beginWave(state, createRng(state.rng));
}

function takeCard(state: BeamState): void {
  const i = state.offer[state.pick];
  if (i !== undefined) takeUpgrade(state, i);
  cue(state, CUE.card);
  nextWave(state);
}

function nextWave(state: BeamState): void {
  state.wave++;
  state.offer = [];
  state.pick = 0;
  go(state, Phase.Play);
  beginWave(state, createRng(state.rng));
}

function restart(state: BeamState): void {
  endRun(state, 'abandoned');
  const fresh = initBeam(state.seed, { best: Math.max(state.best, state.score) });
  const { latch, run, events } = state;
  fresh.rng.set(seedRng(runSeed(state.seed, run + 1)));
  const { rng, fxRng } = state;
  rng.set(fresh.rng);
  Object.assign(state, fresh, { rng, fxRng, latch, run: run + 1, events, musicOn: true });
  start(state);
}

/** One step of whatever is on. */
function advance(state: BeamState, move: number): void {
  state.phaseT++;
  const fx = createRng(state.fxRng);
  switch (state.phase) {
    case Phase.Play:
    case Phase.Clear: {
      const rng = createRng(state.rng);
      stepShip(state, move, fx);
      // After a perfect catch the sky runs at half speed for a moment, the rocket does not.
      const held = state.slow > 0 && (state.slow-- & 1) === 1;
      if (!held) {
        state.time++;
        state.waveT++;
        stepShots(state, fx);
        stepBlast(state, fx);
        stepFoes(state, rng, fx);
        stepSweeps(state, fx);
        stepBolts(state, fx);
      }
      if (state.hull <= 0) {
        goDown(state, fx);
        break;
      }
      if (state.phase === Phase.Play && state.foes.length === 0) waveClear(state);
      else if (state.phase === Phase.Clear && state.phaseT >= CLEAR_STEPS && state.blast === 0) deal(state);
      break;
    }
    case Phase.Over:
      if (state.phaseT === OVER_DELAY) {
        endRun(state, 'complete');
        cue(state, CUE.over);
      }
      break;
    default:
      state.time++;
  }
  tickFx(state);
}

function waveClear(state: BeamState): void {
  go(state, Phase.Clear);
  // What still falls turns into points.
  state.score += state.bolts.length * 5;
  for (const b of state.bolts) if (!b.thorn) ring(state, b.x, b.y, Bit.Spark);
  state.bolts.length = 0;
  state.sweeps.length = 0;
  state.events.push({ type: 'stat', key: 'waves', delta: 1 });
  if (!state.waveHit) {
    state.score += 100 * (state.wave + 1);
    state.events.push({ type: 'stat', key: 'clean-waves', delta: 1 });
    popup(state, WORLD_W / 2, 50, `Untouched +${100 * (state.wave + 1)}`);
  }
  state.events.push({ type: 'score', player: 0, score: state.score });
  cue(state, CUE.clear);
}

function deal(state: BeamState): void {
  state.offer = drawCards(state, createRng(state.rng));
  state.pick = state.offer.length > 1 ? 1 : 0;
  state.shots.length = 0;
  state.goal = -1;
  if (state.offer.length === 0) nextWave(state);
  else go(state, Phase.Cards);
}

function goDown(state: BeamState, fx: ReturnType<typeof createRng>): void {
  go(state, Phase.Over);
  state.hull = 0;
  state.shield = 0;
  state.blast = 0;
  state.shots.length = 0;
  state.bolts.length = 0;
  state.sweeps.length = 0;
  state.shake = 24;
  burst(state, fx, state.x, SHIP_Y, 40, [Bit.Ember, Bit.Spark, Bit.FeatherLight], 1.5);
  ring(state, state.x, SHIP_Y, Bit.Ember);
}

/** Sends the run's result, once. */
function endRun(state: BeamState, outcome: 'complete' | 'abandoned'): void {
  if (state.resultSent || state.phase === Phase.Ready) return;
  state.resultSent = true;
  state.events.push({
    type: 'result',
    outcome,
    scores: [state.score],
    stats: { waves: state.wave, ships: state.kills, catches: state.catches, perfects: state.perfects, bosses: state.bosses, seconds: Math.floor(state.time / 60), newBest: state.newBest ? 1 : 0 },
  });
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/** `GameEvents.drain`. */
export function drainBeam(state: BeamState): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

/** `GameModule.idle`: a paused run waits for a key. */
export const beamIdle = (state: BeamState): boolean => state.paused;

/** Base XP: a little for each ship and wave, more for each flagship. Nothing for a run thrown away. */
export function beamXp(result: GameResultEvent): number {
  if (result.outcome === 'abandoned') return 0;
  const n = (key: string): number => Math.max(0, Math.floor(result.stats?.[key] ?? 0));
  if (n('ships') === 0) return 0;
  return Math.floor(n('ships') / 8) + 2 * n('waves') + 10 * n('bosses') + (n('newBest') === 1 ? 10 : 0);
}

/** The flagship in the sky, if there is one. */
export const bossIn = (state: BeamState): BeamState['foes'][number] | undefined => state.foes.find((f) => isBoss(f.k));
