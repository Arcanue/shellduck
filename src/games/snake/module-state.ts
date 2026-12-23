/**
 * Snake on the engine: the match state and the pure `step` around the legacy rules in logic.ts.
 *
 * logic.ts is reused unchanged (walls, queued turns, stones at every level, golden apples). What this
 * wrapper adds:
 * - **A fixed world.** The legacy game sized the garden from the window, so a resize changed the
 *   game. Here it is always WORLD_W × WORLD_H; the renderer scales and centres it in any view.
 * - **Seeded randomness.** Apples and stones draw from a per-run sfc32 stream derived from the match
 *   seed and the run number (`runSeed`), juice from a separate cosmetic stream, so a replay and a
 *   same-seed race place every apple identically.
 * - **Frame-counted speed.** logic.ts states its speed in milliseconds per move; an integer
 *   accumulator turns that into whole 60 Hz steps with no drift and no floating point.
 * - **Phases, pause, restart, juice and game events** (cues, score, stats, achievements, results),
 *   all inside the state so snapshots, saves and replays carry them.
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { hash32, seedRng, sfc32Next } from '../../engine/contracts/index.js';
import { OPPOSITE, enqueueTurn, newGame, step as rulesStep, stepInterval, type Dir, type SnakeEvent, type SnakeState } from './logic.js';
import { SNAKE_ID } from './meta.js';
import type { SnakeInput } from './module-keymap.js';
import { burst, popup, tickJuice, type Banner, type Popup, type Spark } from './module-fx.js';

/** Garden size in cells. Even height, so the half-block layout always ends on a whole row. */
export const WORLD_W = 28;
export const WORLD_H = 18;
/** Steps per second (meta.simHz). */
export const SIM_HZ = 60;
/** Accumulator units added per step; a move costs `stepInterval(ms) × SIM_HZ` units. */
export const ACC_PER_STEP = 1000;
/** Steps after a crash before the game-over card comes up. */
export const CARD_DELAY = 42;
/** Steps the card ignores "play again" for, so a panicked key does not skip it. */
export const RETRY_DELAY = 60;
/** Steps the renderer takes to let the snake in on the ready screen (cosmetic: the run can start at once). */
export const INTRO_FRAMES = 24;
/** Steps the score takes to count up on the game-over card (cosmetic too). */
export const COUNT_STEPS = 30;
/** Length that earns the long-tail achievement. */
export const LONG_TAIL = 25;
/** Golden apples in one run for the gold-digger achievement. */
export const GOLD_DIGGER = 3;
/** Level for the deep-garden achievement. */
export const DEEP_GARDEN = 5;

/** Cues this game emits (namespaced `snake/<name>`), plus the hub's pause and resume cues. */
export const CUE = Object.freeze({
  start: `${SNAKE_ID}/start`,
  eat: `${SNAKE_ID}/eat`,
  golden: `${SNAKE_ID}/golden`,
  wilt: `${SNAKE_ID}/wilt`,
  level: `${SNAKE_ID}/level`,
  best: `${SNAKE_ID}/best`,
  crash: `${SNAKE_ID}/crash`,
  over: `${SNAKE_ID}/over`,
  win: `${SNAKE_ID}/win`,
} as const);

/** Every cue the game may emit (`GameEvents.cues`). */
export const CUES = Object.freeze([...Object.values(CUE), 'game.pause', 'game.resume'] as const);

/** The kit sound each game cue stands in for until Snake has its own patches. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.start]: 'sfx.countdown',
  [CUE.eat]: 'sfx.coin',
  [CUE.golden]: 'sfx.powerup',
  [CUE.wilt]: 'sfx.step',
  [CUE.level]: 'sfx.powerup',
  [CUE.best]: 'sfx.highscore',
  [CUE.crash]: 'sfx.hit',
  [CUE.over]: 'sfx.lose',
  [CUE.win]: 'sfx.win',
} as const);

/** Achievement ids (stored as `snake/<id>`). */
export const ACHIEVEMENT = Object.freeze({
  longTail: 'long-tail',
  goldDigger: 'gold-digger',
  deepGarden: 'deep-garden',
  fullGarden: 'full-garden',
} as const);

/** Semitone offsets of the eat chime: a run of apples climbs a pentatonic scale. */
export const EAT_SCALE: readonly number[] = Object.freeze([0, 2, 4, 7, 9, 12, 14, 16]);

export type Phase = 'ready' | 'play' | 'over';
export type DeathReason = 'wall' | 'self' | 'block' | 'full';

export type { Banner, Popup, Spark } from './module-fx.js';

/** The whole match. Plain data: the host hashes, snapshots and saves it. */
export interface SnakeGame {
  /** Match seed (uint32). */
  readonly seed: number;
  /** Runs started before this one. */
  run: number;
  /** The rules state (logic.ts) on the WORLD_W × WORLD_H garden. */
  rules: SnakeState;
  /** sfc32 state of this run's apple and stone stream. */
  readonly world: Uint32Array;
  /** sfc32 state of the cosmetic stream (spark jitter). */
  readonly fx: Uint32Array;
  phase: Phase;
  /** Move accumulator (see ACC_PER_STEP). */
  acc: number;
  /** Steps since this run began (ready screen included). */
  frames: number;
  /** Steps spent in play this run. */
  playFrames: number;
  /** Steps since the crash. */
  overFrames: number;
  deathReason: DeathReason | null;
  /** In-game pause ('p'). Nothing advances while it is set. */
  paused: boolean;
  /** Best score before this run (the record at match start, raised by earlier runs). */
  best: number;
  newBest: boolean;
  bestCalled: boolean;
  /** Golden apples eaten this run. */
  goldenEaten: number;
  /** Achievement ids already sent this run. */
  awarded: string[];
  resultSent: boolean;
  musicOn: boolean;
  /** An attract-mode match (picker preview): no prompts. */
  readonly attract: boolean;
  // ── juice ──
  sparks: Spark[];
  popups: Popup[];
  banner: Banner | null;
  /** Steps of crash flash left. */
  flash: number;
  /** Steps since the last apple (the head bulges for a moment). */
  eatAge: number;
  /** Events produced since the last drain. */
  events: GameEvent[];
}

/** Seed of run `run`'s apple stream. Frozen: changing it changes every replay (bump simAbi). */
export function runSeed(seed: number, run: number): number {
  return hash32(`${SNAKE_ID}/run/${seed >>> 0}/${run}`);
}

function bestOf(opts: Partial<Pick<GameOpts, 'best'>>): number {
  const b = opts.best;
  return b !== undefined && Number.isFinite(b) && b > 0 ? Math.floor(b) : 0;
}

/** Draws from the run's apple stream as [0, 1), the shape logic.ts wants. */
function worldRand(state: Pick<SnakeGame, 'world'>): () => number {
  const w = state.world;
  return () => sfc32Next(w) / 0x100000000;
}

/** A fresh match. Deterministic in `seed`, `opts.best` and `opts.mode`; ignores the viewport. */
export function initSnake(seed: number, opts: Partial<Pick<GameOpts, 'best' | 'mode'>>): SnakeGame {
  const s = seed >>> 0;
  const world = seedRng(runSeed(s, 0));
  const state: SnakeGame = {
    seed: s,
    run: 0,
    rules: newGame(WORLD_W, WORLD_H, worldRand({ world })),
    world,
    fx: seedRng(hash32(`${SNAKE_ID}/fx/${s}`)),
    phase: 'ready',
    acc: 0,
    frames: 0,
    playFrames: 0,
    overFrames: 0,
    deathReason: null,
    paused: false,
    best: bestOf(opts),
    newBest: false,
    bestCalled: false,
    goldenEaten: 0,
    awarded: [],
    resultSent: false,
    musicOn: false,
    attract: opts.mode === 'attract',
    sparks: [],
    popups: [],
    banner: null,
    flash: 0,
    eatAge: 255,
    events: [],
  };
  return state;
}

/** Steps until the next move, counting this one (1 = the snake moves in this step). */
export function stepsToMove(state: Pick<SnakeGame, 'acc' | 'rules'>): number {
  const cost = stepInterval(state.rules) * SIM_HZ;
  return Math.max(1, Math.ceil((cost - state.acc) / ACC_PER_STEP));
}

/** `GameModule.step`: applies the step's inputs in order, then advances one 60 Hz tick unless paused. */
export function stepSnake(state: SnakeGame, inputs: readonly SeatInput<SnakeInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.arcade' });
  }
  for (const si of inputs) applyInput(state, si.input);
  if (state.paused) return;
  state.frames++;
  tickJuice(state);
  if (state.phase === 'play') {
    state.playFrames++;
    state.acc += ACC_PER_STEP;
    const cost = stepInterval(state.rules) * SIM_HZ;
    if (state.acc >= cost) {
      state.acc -= cost;
      move(state);
    }
  } else if (state.phase === 'over') {
    state.overFrames++;
    if (state.overFrames === CARD_DELAY) state.events.push({ type: 'cue', cue: CUE.over });
  }
}

/** `GameEvents.drain`: the events since the last call, cleared from the state. */
export function drainSnake(state: SnakeGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * `GameModule.idle`: nothing changes until a key while paused, on the ready screen, or once the
 * game-over card is up and the juice has settled. Attract matches never idle (the bot drives them).
 */
export function snakeIdle(state: SnakeGame): boolean {
  if (state.paused) return true;
  if (state.attract) return false;
  const settled = state.sparks.length === 0 && state.popups.length === 0 && state.banner === null && state.flash === 0;
  if (state.phase === 'ready') return settled && state.frames >= INTRO_FRAMES;
  return state.phase === 'over' && state.overFrames > CARD_DELAY + COUNT_STEPS && settled;
}

/**
 * Base XP for a result (before the hub's curve and caps): nothing for an abandoned or empty run, else
 * one per apple, three per golden apple, two per level above the first, and a bonus for a new best.
 */
export function snakeXp(result: GameResultEvent): number {
  if (result.outcome === 'abandoned') return 0;
  const stats = result.stats ?? {};
  const apples = stats['apples'] ?? 0;
  if (!(Number.isFinite(apples) && apples > 0)) return 0;
  const golden = Math.max(0, stats['golden'] ?? 0);
  const level = Math.max(1, stats['level'] ?? 1);
  return Math.floor(apples + golden * 3 + (level - 1) * 2 + (stats['newBest'] === 1 ? 10 : 0) + (result.outcome === 'win' ? 50 : 0));
}

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

function applyInput(state: SnakeGame, input: SnakeInput): void {
  switch (input.kind) {
    case 'turn':
      if (state.paused) return;
      if (state.phase === 'over') {
        // Arrow mashers get a quick retry once the card has been up long enough to read.
        if (state.overFrames >= RETRY_DELAY) {
          restart(state);
          start(state, input.dir);
        }
        return;
      }
      start(state, input.dir);
      return;
    case 'aim': {
      if (state.paused || state.phase === 'over') return;
      const dir = aimDir(state.rules, input.x, input.y);
      if (state.phase === 'ready') start(state, dir ?? state.rules.dir);
      else if (dir !== undefined) state.rules = enqueueTurn(state.rules, dir);
      return;
    }
    case 'go':
      if (state.paused) return;
      if (state.phase === 'ready') start(state, state.rules.dir);
      else if (state.phase === 'over' && state.overFrames >= RETRY_DELAY) restart(state);
      return;
    case 'pause':
      if (state.phase !== 'play') return;
      state.paused = !state.paused;
      state.events.push({ type: 'cue', cue: state.paused ? 'game.pause' : 'game.resume' });
      return;
    case 'restart':
      if (state.phase === 'ready' || (state.phase === 'over' && state.overFrames < RETRY_DELAY)) return;
      restart(state);
      return;
    default:
      // A corrupt replay's unknown input is ignored rather than trusted.
      return;
  }
}

/** Starts the run from the ready screen (or queues a turn mid-run). */
function start(state: SnakeGame, dir: Dir): void {
  if (state.phase === 'play') {
    state.rules = enqueueTurn(state.rules, dir);
    return;
  }
  if (state.phase !== 'ready') return;
  state.phase = 'play';
  // The first move is due at once, so the snake answers the key that started it.
  state.acc = stepInterval(state.rules) * SIM_HZ - ACC_PER_STEP;
  if (dir !== OPPOSITE[state.rules.dir]) state.rules = enqueueTurn(state.rules, dir);
  state.events.push({ type: 'cue', cue: CUE.start }, { type: 'stat', key: 'runs', delta: 1 });
}

/** The turn towards world cell (x, y): across the current heading, so a click never reverses. */
export function aimDir(rules: Pick<SnakeState, 'snake' | 'dir' | 'queue'>, x: number, y: number): Dir | undefined {
  const head = rules.snake[0]!;
  const ref = rules.queue.length > 0 ? rules.queue[rules.queue.length - 1]! : rules.dir;
  const dx = x - head.x;
  const dy = y - head.y;
  if (ref === 'left' || ref === 'right') return dy === 0 ? undefined : dy > 0 ? 'down' : 'up';
  return dx === 0 ? undefined : dx > 0 ? 'right' : 'left';
}

/** Ends the current run (reporting it if nobody heard its result yet) and sets up the next one. */
function restart(state: SnakeGame): void {
  if (!state.resultSent && state.phase === 'play') endRun(state, 'abandoned');
  state.best = Math.max(state.best, state.rules.score);
  state.run++;
  state.world.set(seedRng(runSeed(state.seed, state.run)));
  state.rules = newGame(WORLD_W, WORLD_H, worldRand(state));
  state.phase = 'ready';
  state.acc = 0;
  state.frames = 0;
  state.playFrames = 0;
  state.overFrames = 0;
  state.deathReason = null;
  state.paused = false;
  state.newBest = false;
  state.bestCalled = false;
  state.goldenEaten = 0;
  state.awarded = [];
  state.resultSent = false;
  state.sparks = [];
  state.popups = [];
  state.banner = null;
  state.flash = 0;
  state.eatAge = 255;
}

// ─── A move ──────────────────────────────────────────────────────────────────────────────────────

function move(state: SnakeGame): void {
  const r = rulesStep(state.rules, worldRand(state));
  state.rules = r.state;
  for (const e of r.events) handle(state, e);
  const len = state.rules.snake.length + state.rules.grow;
  if (len >= LONG_TAIL) award(state, ACHIEVEMENT.longTail);
}

function handle(state: SnakeGame, e: SnakeEvent): void {
  const out = state.events;
  const rules = state.rules;
  switch (e.type) {
    case 'apple': {
      const n = rules.applesEaten;
      state.eatAge = 0;
      burst(state, e.pos, 8, 0, 0.16);
      popup(state, e.pos, `+${e.points}`, 'apple');
      out.push(
        { type: 'cue', cue: CUE.eat, pitch: EAT_SCALE[(n - 1) % EAT_SCALE.length]! },
        { type: 'score', player: 0, score: rules.score },
        { type: 'stat', key: 'apples', delta: 1 },
      );
      scored(state);
      return;
    }
    case 'golden':
      state.eatAge = 0;
      state.goldenEaten++;
      burst(state, e.pos, 14, 1, 0.22);
      popup(state, e.pos, `+${e.points}!`, 'gold');
      out.push({ type: 'cue', cue: CUE.golden }, { type: 'score', player: 0, score: rules.score }, { type: 'stat', key: 'golden', delta: 1 });
      if (state.goldenEaten >= GOLD_DIGGER) award(state, ACHIEVEMENT.goldDigger);
      scored(state);
      return;
    case 'goldenGone':
      out.push({ type: 'cue', cue: CUE.wilt, volume: 0.5 });
      return;
    case 'level':
      state.banner = { text: `LEVEL ${e.level}`, life: 72, max: 72, tone: 'level' };
      out.push({ type: 'cue', cue: CUE.level });
      if (e.level >= DEEP_GARDEN) award(state, ACHIEVEMENT.deepGarden);
      return;
    case 'dead': {
      state.phase = 'over';
      state.overFrames = 0;
      state.deathReason = e.reason;
      const head = rules.snake[0]!;
      if (e.reason === 'full') {
        burst(state, head, 16, 1, 0.24);
        out.push({ type: 'cue', cue: CUE.win });
        award(state, ACHIEVEMENT.fullGarden);
      } else {
        state.flash = 18;
        burst(state, head, 12, 2, 0.2);
        out.push({ type: 'cue', cue: CUE.crash });
      }
      endRun(state, e.reason === 'full' ? 'win' : 'complete');
      return;
    }
  }
}

/** After any score change: the "new best" moment, once per run, and only over a real record. */
function scored(state: SnakeGame): void {
  const score = state.rules.score;
  if (score > state.best) state.newBest = true;
  if (!state.bestCalled && state.best > 0 && score > state.best) {
    state.bestCalled = true;
    state.banner = { text: 'NEW BEST!', life: 84, max: 84, tone: 'best' };
    state.events.push({ type: 'cue', cue: CUE.best }, { type: 'stat', key: 'new-best', delta: 1 }, { type: 'best', player: 0, score, previous: state.best });
  }
}

function award(state: SnakeGame, id: string): void {
  if (state.awarded.includes(id)) return;
  state.awarded.push(id);
  state.events.push({ type: 'achievement', id });
}

/** Sends the run's result once: at the crash, or when a restart cuts the run short. */
function endRun(state: SnakeGame, outcome: 'complete' | 'abandoned' | 'win'): void {
  if (state.resultSent) return;
  state.resultSent = true;
  const r = state.rules;
  state.events.push({
    type: 'result',
    outcome,
    scores: [r.score],
    stats: {
      apples: r.applesEaten,
      golden: state.goldenEaten,
      length: r.snake.length + r.grow,
      level: r.level,
      seconds: Math.floor(state.playFrames / SIM_HZ),
      newBest: state.newBest ? 1 : 0,
    },
  });
}
