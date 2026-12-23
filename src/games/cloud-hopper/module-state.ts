/**
 * Cloud Hopper on the engine: the match state and the pure `step` around logic.ts.
 *
 * logic.ts is reused unchanged. What this wrapper adds:
 * - **A fixed world.** The legacy game sized the world from the window (`setView` every frame), so a
 *   resize changed the physics. Here the world is always WORLD_W units wide; the renderer moves a
 *   camera over it instead, so replays, previews and a same-seed race play the same at any size.
 * - **Seeded randomness.** Spires draw from a per-run sfc32 stream derived from the match seed and the
 *   run number only (`runSeed`), so run N of a seed has the same spires for everyone. Juice draws
 *   from a separate cosmetic stream (module-fx.ts).
 * - **Engine-independent hover.** logic.ts bobs Cinder on the Get Ready screen with `Math.sin`, whose
 *   last bits differ between JavaScript engines, and the run starts from wherever the bob left Cinder.
 *   After each ready step the wrapper recomputes the same bob from the fixed-point sine table, so a
 *   replay recorded on Node plays out identically on Bun. No other transcendental maths reaches the
 *   state.
 * - **Juice, pause, restart, the result card timing and game events** (cues, score, stats,
 *   achievements, the result), all inside the state so snapshots and replays carry them.
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { hash32, seedRng, sfc32Next } from '../../engine/contracts/index.js';
import { DT, MEDALS, START_Y, flap, medalFor, newState, pipXFor, spawnX, step as physicsStep, type HopEvent, type State } from './logic.js';
import { crashJuice, flapJuice, freshJuice, landJuice, resetJuice, scoreJuice, tableSin, tickJuice, type Juice } from './module-fx.js';
import type { HopInput } from './module-keymap.js';
import { CLOUD_HOPPER_ID } from './meta.js';

/**
 * Width of the simulated world in units (the sky is 100 tall). 180 is what a typical terminal showed
 * in the legacy game (80×24 and 160×48 both came to about 178), so the spacing, Cinder's position and
 * the spawn point feel the same as before.
 */
export const WORLD_W = 180;
/** Cinder's fixed x in the world. */
export const PIP_X = pipXFor(WORLD_W);
/** Where spires appear in the world (just past the right edge of a typical view). */
export const SPAWN_X = spawnX(newState(WORLD_W));
/** Seconds after landing before the game-over card comes up. */
export const CARD_DELAY_S = 0.85;
/** Seconds the card ignores flaps for, so a panicked tap does not skip it. */
export const RETRY_DELAY_S = 0.4;

/** Cues this game emits (namespaced: `cloud-hopper/<name>`), plus the hub's pause and resume cues. */
export const CUE = Object.freeze({
  hop: `${CLOUD_HOPPER_ID}/hop`,
  score: `${CLOUD_HOPPER_ID}/score`,
  medal: `${CLOUD_HOPPER_ID}/medal`,
  best: `${CLOUD_HOPPER_ID}/best`,
  crash: `${CLOUD_HOPPER_ID}/crash`,
  land: `${CLOUD_HOPPER_ID}/land`,
  over: `${CLOUD_HOPPER_ID}/over`,
} as const);

/** Every cue the game may emit, for `GameEvents.cues` (pre-rendering). */
export const CUES = Object.freeze([...Object.values(CUE), 'game.pause', 'game.resume'] as const);

/**
 * The shared kit sound each game cue stands in for until Cloud Hopper has its own patches, so the
 * audio engine can play something sensible for them on day one.
 */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.hop]: 'sfx.jump',
  [CUE.score]: 'sfx.coin',
  [CUE.medal]: 'sfx.powerup',
  [CUE.best]: 'sfx.highscore',
  [CUE.crash]: 'sfx.hit',
  [CUE.land]: 'sfx.land',
  [CUE.over]: 'sfx.lose',
} as const);

/** Achievement ids: one per medal, `<medal name in kebab case>`. */
export const MEDAL_ACHIEVEMENTS: readonly string[] = Object.freeze(MEDALS.map((m) => m.name.toLowerCase().replace(/\s+/g, '-')));

/** Bonus XP for the best medal of a run, in MEDALS order (copper, silver, gold, starfire). */
export const MEDAL_XP: readonly number[] = Object.freeze([5, 10, 15, 25]);
/** Bonus XP for beating the previous best. */
export const NEW_BEST_XP = 10;

/** The whole match. Plain data: the host hashes, snapshots and saves it. */
export interface HopperState extends Juice {
  /** Match seed (uint32). */
  readonly seed: number;
  /** Runs started before this one (restart count). */
  run: number;
  /** The physics (logic.ts), in a world WORLD_W units wide. */
  sim: State;
  /** sfc32 state of the current run's spire stream. */
  readonly world: Uint32Array;
  /** Best score before this run: the player's record at match start, raised by earlier runs. */
  best: number;
  /** This run's score is above `best`. */
  newBest: boolean;
  /** The "NEW BEST!" moment already happened this run. */
  bestCalled: boolean;
  /** In-game pause ('p'). Nothing advances while it is set. */
  paused: boolean;
  /** The game-over card is up. */
  over: boolean;
  /** Seconds since the card came up. */
  overT: number;
  /** This run's result event went out (once per run). */
  resultSent: boolean;
  /** The music cue went out (once per match). */
  musicOn: boolean;
  /** Flaps this run (for the result's stats). */
  flaps: number;
  /** Events produced since the last drain. */
  events: GameEvent[];
}

/** Seed of run `run`'s spire stream. Frozen: changing it changes every replay (bump simAbi). */
export function runSeed(seed: number, run: number): number {
  return hash32(`${CLOUD_HOPPER_ID}/run/${seed >>> 0}/${run}`);
}

/** Best score from options: a non-negative integer, else 0. */
function bestOf(opts: Pick<GameOpts, 'best'>): number {
  const b = opts.best;
  return b !== undefined && Number.isFinite(b) && b > 0 ? Math.floor(b) : 0;
}

/** A fresh match. Deterministic in `seed` and `opts.best`; ignores the viewport on purpose. */
export function initHopper(seed: number, opts: Pick<GameOpts, 'best'>): HopperState {
  const s = seed >>> 0;
  return {
    ...freshJuice(seedRng(hash32(`${CLOUD_HOPPER_ID}/fx/${s}`))),
    seed: s,
    run: 0,
    sim: newState(WORLD_W),
    world: seedRng(runSeed(s, 0)),
    best: bestOf(opts),
    newBest: false,
    bestCalled: false,
    paused: false,
    over: false,
    overT: 0,
    resultSent: false,
    musicOn: false,
    flaps: 0,
    events: [],
  };
}

/** `GameModule.step`: applies the step's inputs in order, then advances one 60 Hz tick unless paused. */
export function stepHopper(state: HopperState, inputs: readonly SeatInput<HopInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.arcade' });
  }
  for (const si of inputs) applyInput(state, si.input);
  if (!state.paused) advance(state);
}

/** `GameEvents.drain`: the events since the last call, cleared from the state. */
export function drainHopper(state: HopperState): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/** `GameModule.idle`: a paused run changes nothing until the next key, so the host may stop ticking. */
export function hopperIdle(state: HopperState): boolean {
  return state.paused;
}

/**
 * Base XP for a result (before the hub's curve and caps): nothing for an abandoned or empty run
 * (risk R15: no XP for zero effort), else one per spire, a bonus for the run's best medal and for a
 * new personal best.
 */
export function hopperXp(result: GameResultEvent): number {
  if (result.outcome === 'abandoned') return 0;
  const score = result.scores?.[0] ?? 0;
  if (!(Number.isFinite(score) && score > 0)) return 0;
  const medal = medalIndex(score);
  return Math.floor(score) + (medal >= 0 ? MEDAL_XP[medal]! : 0) + (result.stats?.['newBest'] === 1 ? NEW_BEST_XP : 0);
}

/** Index into MEDALS of the best medal for `score`, or -1. */
export function medalIndex(score: number): number {
  const m = medalFor(score);
  return m === undefined ? -1 : MEDALS.indexOf(m);
}

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

function applyInput(state: HopperState, input: HopInput): void {
  const s = state.sim;
  switch (input) {
    case 'flap':
      if (state.paused) return;
      if (state.over) {
        if (state.overT >= RETRY_DELAY_S) restart(state);
        return;
      }
      handle(state, flap(s));
      return;
    case 'pause':
      if (state.over || s.phase !== 'play') return;
      state.paused = !state.paused;
      state.events.push({ type: 'cue', cue: state.paused ? 'game.pause' : 'game.resume' });
      return;
    case 'restart':
      if (s.phase === 'ready' || (state.over && state.overT < RETRY_DELAY_S)) return;
      restart(state);
      return;
    default:
      // Unknown values from a corrupt replay are ignored rather than trusted.
      return;
  }
}

/** Ends the current run (reporting it if nobody saw its result yet) and starts the next one. */
function restart(state: HopperState): void {
  endRun(state, state.sim.phase === 'play' ? 'abandoned' : 'complete');
  state.best = Math.max(state.best, state.sim.score);
  state.run++;
  state.world.set(seedRng(runSeed(state.seed, state.run)));
  state.sim = newState(WORLD_W);
  resetJuice(state);
  state.newBest = false;
  state.bestCalled = false;
  state.paused = false;
  state.over = false;
  state.overT = 0;
  state.resultSent = false;
  state.flaps = 0;
}

// ─── The tick ────────────────────────────────────────────────────────────────────────────────────

function advance(state: HopperState): void {
  const s = state.sim;
  const world = state.world;
  handle(state, physicsStep(s, () => sfc32Next(world) / 0x100000000, DT));
  if (s.phase === 'ready') {
    // Same bob as logic.ts, from the fixed-point table (see the file comment).
    s.y = START_Y + tableSin(s.t * 3.2) * 2.2;
    s.angle = tableSin(s.t * 3.2 + 1.2) * 0.08;
  }
  tickJuice(state, s, DT);
  if (s.phase === 'dead' && s.grounded && s.deadT > CARD_DELAY_S && !state.over) {
    state.over = true;
    state.overT = 0;
    endRun(state, 'complete');
    state.events.push({ type: 'cue', cue: CUE.over });
  }
  if (state.over) state.overT += DT;
}

/** Semitone offsets of the score chime through one sky stage (10 spires): a major scale and a bit. */
export const SCORE_SCALE: readonly number[] = Object.freeze([0, 2, 4, 5, 7, 9, 11, 12, 14, 16]);

/** Pan of sounds from Cinder: it sits left of centre. */
const PIP_PAN = (PIP_X / WORLD_W) * 2 - 1;

/** Turns physics events into juice and game events. */
function handle(state: HopperState, events: readonly HopEvent[]): void {
  const s = state.sim;
  const out = state.events;
  for (const e of events) {
    switch (e.type) {
      case 'start':
        out.push({ type: 'stat', key: 'runs', delta: 1 });
        break;
      case 'flap':
        state.flaps++;
        flapJuice(state, s);
        out.push({ type: 'cue', cue: CUE.hop, pan: PIP_PAN });
        break;
      case 'score': {
        const beat = scoreJuice(state, s, e.pillar, e.score, state.best, state.bestCalled);
        // Each sky stage climbs a major scale, so a streak sounds like it is going somewhere.
        out.push({ type: 'cue', cue: CUE.score, pitch: SCORE_SCALE[(e.score - 1) % SCORE_SCALE.length]! }, { type: 'score', player: 0, score: e.score }, { type: 'stat', key: 'spires', delta: 1 });
        const medal = MEDALS.findIndex((m) => m.at === e.score);
        if (medal >= 0) out.push({ type: 'cue', cue: CUE.medal }, { type: 'achievement', id: MEDAL_ACHIEVEMENTS[medal]! });
        if (!state.newBest && e.score > state.best) state.newBest = true;
        if (beat) {
          state.bestCalled = true;
          out.push({ type: 'cue', cue: CUE.best }, { type: 'stat', key: 'new-best', delta: 1 }, { type: 'best', player: 0, score: e.score, previous: state.best });
        }
        break;
      }
      case 'crash':
        crashJuice(state, s, e.cause);
        out.push({ type: 'cue', cue: CUE.crash, pan: PIP_PAN });
        break;
      case 'landed':
        landJuice(state, s);
        out.push({ type: 'cue', cue: CUE.land, pan: PIP_PAN, volume: 0.7 });
        break;
      case 'spawn':
        break;
    }
  }
}

/** Sends the run's result once: when the card comes up, or when a restart cuts the run short. */
function endRun(state: HopperState, outcome: 'complete' | 'abandoned'): void {
  if (state.resultSent) return;
  state.resultSent = true;
  const s = state.sim;
  state.events.push({
    type: 'result',
    outcome,
    scores: [s.score],
    stats: {
      spires: s.score,
      flaps: state.flaps,
      seconds: Math.floor(s.playT),
      newBest: state.newBest ? 1 : 0,
      medal: medalIndex(s.score) + 1,
    },
  });
}
