/**
 * Token Muncher on the engine: the match state and the pure 60 Hz `step`.
 *
 * The rules are the original game's, unchanged: `logic.ts` (the same file the classic Ink game in
 * index.tsx runs) and its three mazes, with the bug pen and its pink door. This module only drives
 * them and adds what the engine needs around them:
 *
 * - **The clock.** `logic.tick(core, dt)` takes milliseconds. Every step passes a whole number of
 *   them, 17, 17, 16 in turn (`stepMs`), so three steps are exactly 50 ms and the rules' timers and
 *   clock stay integers. The pattern is keyed to the count of core ticks, which the state carries, so
 *   a replay, a restored save and a live run give the same ticks in the same order.
 * - **The title screen** (`waiting`): the original showed its title until the first key; the rules
 *   only start ticking after it, straight into their READY! countdown.
 * - **Pause, restart, and click-to-walk** (`goal`): a clicked tile steers through the same latched
 *   turn (`setWant`) a key press uses, one tile ahead of the spark, so a click never moves it in a way
 *   keys could not.
 * - **The spark's trail** (`trail`): the renderer's fading glow, kept here because a renderer may
 *   not remember anything between frames.
 * - **Events**: the rules' own event list turned into sound cues, score, stats, achievements and
 *   the run's result.
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { DIRS, OPPOSITE, VEC, canMove, isOpen, newGame, setWant, tick, wrapX, type Dir, type Maze, type State } from './logic.js';
import { TOKEN_MUNCHER_ID } from './meta.js';
import type { TmInput } from './module-keymap.js';

export const SIM_HZ = 60;
/** Milliseconds per step, in turn: 17 + 17 + 16 = 50 ms every three steps (1000 ms every 60). */
export const STEP_MS: readonly number[] = Object.freeze([17, 17, 16]);
/**
 * Steps after the last life before the game-over card comes up. It takes keys from then on (the
 * original waited 400 ms, so a key held through the death does not skip the card).
 */
export const CARD_DELAY = 36;
/** Steps the title screen animates before it holds still (the loop may then sleep). */
export const TITLE_SETTLE = 60 * 30;
/** Trail samples kept (the newest is where the spark is now). */
export const TRAIL_LEN = 6;
/** Achievement thresholds. */
export const DEEP_STACK_LEVEL = 5;
export const LONG_STREAK = 40;
export const BUG_COUNT = 4;

/** Cues this game emits (namespaced `token-muncher/<name>`), plus the hub's pause and resume cues. */
export const CUE = Object.freeze({
  start: `${TOKEN_MUNCHER_ID}/start`,
  munch: `${TOKEN_MUNCHER_ID}/munch`,
  power: `${TOKEN_MUNCHER_ID}/power`,
  catch: `${TOKEN_MUNCHER_ID}/catch`,
  clean: `${TOKEN_MUNCHER_ID}/clean-build`,
  bonusOut: `${TOKEN_MUNCHER_ID}/bonus-out`,
  bonus: `${TOKEN_MUNCHER_ID}/bonus`,
  life: `${TOKEN_MUNCHER_ID}/extra-life`,
  death: `${TOKEN_MUNCHER_ID}/death`,
  clear: `${TOKEN_MUNCHER_ID}/clear`,
  level: `${TOKEN_MUNCHER_ID}/level`,
  best: `${TOKEN_MUNCHER_ID}/best`,
  over: `${TOKEN_MUNCHER_ID}/over`,
} as const);

export const CUES = Object.freeze([...Object.values(CUE), 'game.pause', 'game.resume'] as const);

/** The kit sound each game cue stands in for until the game has its own patches. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.start]: 'sfx.countdown',
  [CUE.munch]: 'sfx.step',
  [CUE.power]: 'sfx.powerup',
  [CUE.catch]: 'sfx.coin',
  [CUE.clean]: 'sfx.highscore',
  [CUE.bonusOut]: 'sfx.laser',
  [CUE.bonus]: 'sfx.coin',
  [CUE.life]: 'sfx.powerup',
  [CUE.death]: 'sfx.hurt',
  [CUE.clear]: 'sfx.win',
  [CUE.level]: 'sfx.countdown',
  [CUE.best]: 'sfx.highscore',
  [CUE.over]: 'sfx.lose',
} as const);

/** Achievement ids (stored as `token-muncher/<id>`). */
export const ACHIEVEMENT = Object.freeze({
  cleanBuild: 'clean-build',
  flawless: 'flawless',
  deepStack: 'deep-stack',
  longStreak: 'long-streak',
} as const);

/** One trail sample: a tile, the way the spark faced, and its quarter-tile progress (0..3). */
export interface TrailPoint {
  readonly x: number;
  readonly y: number;
  readonly dir: Dir;
  readonly q: number;
}

/** The whole match. Plain data: the host hashes, snapshots and saves it. */
export interface TmGame {
  readonly seed: number;
  run: number;
  /** The classic rules' state (logic.ts). */
  core: State;
  /** On the title screen, waiting for the first key. */
  waiting: boolean;
  /** Steps spent on the title screen (its animation clock). */
  titleT: number;
  paused: boolean;
  /** Core ticks so far (picks the next tick's length from STEP_MS). */
  ticks: number;
  /** Unpaused steps. */
  frames: number;
  /** A clicked tile (y * width + x) the spark is steering for, or -1. */
  goal: number;
  /** Recent spark positions, oldest first; the newest is where it is now. */
  trail: TrailPoint[];
  overFrames: number;
  deathsThisBoard: number;
  /** Run counters for the result and achievements. */
  tokens: number;
  squashed: number;
  bonuses: number;
  streak: number;
  bestStreak: number;
  playFrames: number;
  best: number;
  newBest: boolean;
  bestCalled: boolean;
  awarded: string[];
  resultSent: boolean;
  musicOn: boolean;
  readonly attract: boolean;
  events: GameEvent[];
}

/** Seed of run `run`'s rules. Frozen: changing it changes every replay (bump simAbi). */
export function runSeed(seed: number, run: number): number {
  return hash32(`${TOKEN_MUNCHER_ID}/run/${seed >>> 0}/${run}`);
}

/** Milliseconds the `ticks`-th core tick lasts. */
export function stepMs(ticks: number): number {
  return STEP_MS[ticks % STEP_MS.length]!;
}

function bestOf(opts: Partial<Pick<GameOpts, 'best'>>): number {
  const b = opts.best;
  return b !== undefined && Number.isFinite(b) && b > 0 ? Math.floor(b) : 0;
}

/** A fresh match. Deterministic in `seed`, `opts.best` and `opts.mode`; ignores the viewport. */
export function initTokenMuncher(seed: number, opts: Partial<Pick<GameOpts, 'best' | 'mode'>>): TmGame {
  const s = seed >>> 0;
  const attract = opts.mode === 'attract';
  const core = newGame(runSeed(s, 0));
  return {
    seed: s,
    run: 0,
    core,
    // Attract mode skips the title: the preview goes straight to the maze.
    waiting: !attract,
    titleT: 0,
    paused: false,
    ticks: 0,
    frames: 0,
    goal: -1,
    trail: [],
    overFrames: 0,
    deathsThisBoard: 0,
    tokens: 0,
    squashed: 0,
    bonuses: 0,
    streak: 0,
    bestStreak: 0,
    playFrames: 0,
    best: bestOf(opts),
    newBest: false,
    bestCalled: false,
    awarded: [],
    resultSent: false,
    musicOn: false,
    attract,
    events: [],
  };
}

/** `GameModule.step`: applies the step's inputs in order, then advances one tick unless paused. */
export function stepTokenMuncher(state: TmGame, inputs: readonly SeatInput<TmInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.arcade' });
  }
  for (const si of inputs) applyInput(state, si.input);
  if (state.paused) return;
  state.frames++;
  if (state.waiting) {
    if (state.titleT < TITLE_SETTLE) state.titleT++;
    return;
  }
  const core = state.core;
  if (core.phase === 'over') {
    state.overFrames++;
    if (state.overFrames === CARD_DELAY) state.events.push({ type: 'cue', cue: CUE.over });
  }
  if (core.phase === 'play') {
    state.playFrames++;
    steerToGoal(state);
  }
  const before = { score: core.score, bonus: core.bonus !== null, x: core.player.x, y: core.player.y };
  tick(core, stepMs(state.ticks));
  state.ticks++;
  afterTick(state, before);
  sampleTrail(state);
}

/** `GameEvents.drain`: the events since the last call, cleared from the state. */
export function drainTokenMuncher(state: TmGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * `GameModule.idle`: nothing changes without a key while paused, once the title screen has settled,
 * and once the game-over card is up with its pop-ups gone. Attract matches never idle.
 */
export function tokenMuncherIdle(state: TmGame): boolean {
  if (state.paused) return true;
  if (state.attract) return false;
  if (state.waiting) return state.titleT >= TITLE_SETTLE;
  return state.core.phase === 'over' && state.overFrames > CARD_DELAY && state.core.popups.length === 0;
}

/**
 * Base XP for a result: nothing for an abandoned run or one without a token, else one per ten
 * tokens, two per squashed bug, five per level past the first and ten for a new best.
 */
export function tokenMuncherXp(result: GameResultEvent): number {
  if (result.outcome === 'abandoned') return 0;
  const stats = result.stats ?? {};
  const tokens = stats['tokens'] ?? 0;
  if (!(Number.isFinite(tokens) && tokens > 0)) return 0;
  const bugs = Math.max(0, stats['bugs'] ?? 0);
  const level = Math.max(1, stats['level'] ?? 1);
  return Math.floor(tokens / 10 + bugs * 2 + (level - 1) * 5 + (stats['newBest'] === 1 ? 10 : 0));
}

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

function applyInput(state: TmGame, input: TmInput): void {
  const phase = state.core.phase;
  switch (input.kind) {
    case 'dir':
      if (state.paused) return;
      if (phase === 'over') {
        if (state.overFrames >= CARD_DELAY) {
          restart(state);
          setWant(state.core, input.dir);
        }
        return;
      }
      if (state.waiting) start(state);
      setWant(state.core, input.dir);
      state.goal = -1;
      return;
    case 'goto': {
      if (state.paused) {
        setPaused(state, false);
        return;
      }
      if (phase === 'over') {
        if (state.overFrames >= CARD_DELAY) restart(state);
        return;
      }
      if (state.waiting) start(state);
      const t = nearestOpen(state.core.maze, input.x, input.y);
      if (t >= 0) state.goal = t;
      return;
    }
    case 'go':
      if (state.paused) setPaused(state, false);
      else if (state.waiting) start(state);
      else if (phase === 'over' && state.overFrames >= CARD_DELAY) restart(state);
      return;
    case 'pause':
      if (state.waiting || phase === 'over') return;
      setPaused(state, !state.paused);
      return;
    case 'restart':
      if (state.waiting || (phase === 'over' && state.overFrames < CARD_DELAY)) return;
      restart(state);
      return;
    default:
      // A corrupt replay's unknown input is ignored rather than trusted.
      return;
  }
}

function setPaused(state: TmGame, paused: boolean): void {
  if (state.paused === paused) return;
  state.paused = paused;
  state.events.push({ type: 'cue', cue: paused ? 'game.pause' : 'game.resume' });
}

/** Leaves the title screen: the rules start with their READY! countdown. */
function start(state: TmGame): void {
  if (!state.waiting) return;
  state.waiting = false;
  state.events.push({ type: 'cue', cue: CUE.start }, { type: 'stat', key: 'runs', delta: 1 });
}

/** Ends the current run (reporting it if nobody heard its result yet) and starts the next one. */
function restart(state: TmGame): void {
  if (!state.resultSent) endRun(state, 'abandoned');
  const best = Math.max(state.best, state.core.score);
  const run = state.run + 1;
  const fresh = initTokenMuncher(state.seed, { best, mode: state.attract ? 'attract' : 'solo' });
  fresh.core = newGame(runSeed(state.seed, run));
  const events = state.events;
  Object.assign(state, fresh, { run, events, musicOn: state.musicOn, waiting: false });
  state.events.push({ type: 'cue', cue: CUE.start }, { type: 'stat', key: 'runs', delta: 1 });
}

// ─── Click to walk ───────────────────────────────────────────────────────────────────────────────

/** Path distances over a maze from one tile, per maze and tile (layouts never change, so they are derived data, not state). */
const DIST = new Map<string, Int16Array>();

/** Path distances (tiles) from `goal` over the open maze, -1 where unreachable. */
export function distFrom(m: Maze, goal: number): Int16Array {
  const key = `${m.index}/${goal}`;
  const hit = DIST.get(key);
  if (hit !== undefined) return hit;
  const out = new Int16Array(m.w * m.h).fill(-1);
  out[goal] = 0;
  const q = [goal];
  for (let i = 0; i < q.length; i++) {
    const t = q[i]!;
    const x = t % m.w;
    const y = Math.floor(t / m.w);
    for (const d of DIRS) {
      const [dx, dy] = VEC[d];
      const nx = wrapX(m, x + dx);
      const ny = y + dy;
      if (!isOpen(m, nx, ny)) continue;
      const n = ny * m.w + nx;
      if (out[n] !== -1) continue;
      out[n] = out[t]! + 1;
      q.push(n);
    }
  }
  if (DIST.size > 4096) DIST.clear();
  DIST.set(key, out);
  return out;
}

/** The open tile nearest (x, y), or -1 off the maze. Walls, the door and the pen snap to the nearest corridor. */
export function nearestOpen(m: Maze, x: number, y: number): number {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= m.w || y >= m.h) return -1;
  if (isOpen(m, x, y)) return y * m.w + x;
  let best = -1;
  let bestD = Infinity;
  for (let ty = 0; ty < m.h; ty++) {
    for (let tx = 0; tx < m.w; tx++) {
      if (!isOpen(m, tx, ty)) continue;
      const d = (tx - x) ** 2 + (ty - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = ty * m.w + tx;
      }
    }
  }
  return best;
}

/** The way out of tile (x, y) that gets closer to the goal, preferring `prefer`, or null. */
function wayToward(m: Maze, dist: Int16Array, x: number, y: number, prefer: Dir): Dir | null {
  const here = dist[y * m.w + x]!;
  for (const d of [prefer, ...DIRS]) {
    if (!canMove(m, x, y, d)) continue;
    const [dx, dy] = VEC[d];
    const n = dist[(y + dy) * m.w + wrapX(m, x + dx)]!;
    if (n >= 0 && n < here) return d;
  }
  return null;
}

/**
 * Steers towards a clicked tile with the same latched turn a key sets: from the tile the spark is
 * about to reach, the way that gets closer; a goal behind it turns it round. Ends on arrival.
 */
function steerToGoal(state: TmGame): void {
  if (state.goal < 0) return;
  const m = state.core.maze;
  const p = state.core.player;
  if (p.y * m.w + p.x === state.goal) {
    state.goal = -1;
    return;
  }
  const dist = distFrom(m, state.goal);
  const here = dist[p.y * m.w + p.x]!;
  if (here < 0) {
    state.goal = -1;
    return;
  }
  if (!p.moving) {
    const d = wayToward(m, dist, p.x, p.y, p.dir);
    if (d !== null) setWant(state.core, d);
    return;
  }
  const [dx, dy] = VEC[p.dir];
  const nx = wrapX(m, p.x + dx);
  const ny = p.y + dy;
  const ahead = dist[ny * m.w + nx]!;
  if (ahead < 0 || ahead > here) {
    setWant(state.core, OPPOSITE[p.dir]);
    return;
  }
  if (ny * m.w + nx === state.goal) {
    p.want = null;
    return;
  }
  const d = wayToward(m, dist, nx, ny, p.dir);
  // A turn the rules would take on the spot (just past an opening) waits until it is meant for the
  // next tile, so the spark never cuts a corner the path does not take.
  if (d === null || (d !== p.dir && p.acc < 0.35 && canMove(m, p.x, p.y, d))) p.want = null;
  else setWant(state.core, d);
}

// ─── After each tick: events, achievements, trail ────────────────────────────────────────────────

function afterTick(state: TmGame, before: { score: number; bonus: boolean; x: number; y: number }): void {
  const core = state.core;
  let munched = false;
  for (const e of core.events) {
    switch (e) {
      case 'token':
        munched = true;
        state.tokens++;
        state.events.push({ type: 'cue', cue: CUE.munch, volume: 0.35 });
        break;
      case 'power':
        munched = true;
        state.events.push({ type: 'cue', cue: CUE.power });
        break;
      case 'squash':
        state.squashed++;
        state.events.push({ type: 'cue', cue: CUE.catch, pitch: (core.chain - 1) * 3 }, { type: 'stat', key: 'bugs', delta: 1 });
        if (core.chain === BUG_COUNT) {
          state.events.push({ type: 'cue', cue: CUE.clean });
          award(state, ACHIEVEMENT.cleanBuild);
        }
        break;
      case 'death':
        state.deathsThisBoard++;
        state.streak = 0;
        state.goal = -1;
        state.events.push({ type: 'cue', cue: CUE.death }, { type: 'stat', key: 'lives-lost', delta: 1 });
        break;
      case 'extra':
        state.events.push({ type: 'cue', cue: CUE.life });
        break;
      case 'bonus':
        state.bonuses++;
        state.events.push({ type: 'cue', cue: CUE.bonus }, { type: 'stat', key: 'bonuses', delta: 1 });
        break;
      case 'clear':
        state.goal = -1;
        state.events.push({ type: 'cue', cue: CUE.clear }, { type: 'stat', key: 'boards', delta: 1 });
        if (state.deathsThisBoard === 0) award(state, ACHIEVEMENT.flawless);
        break;
      case 'level':
        state.deathsThisBoard = 0;
        state.trail = [];
        state.events.push({ type: 'cue', cue: CUE.level });
        if (core.level >= DEEP_STACK_LEVEL) award(state, ACHIEVEMENT.deepStack);
        break;
      case 'gameover':
        state.overFrames = 0;
        endRun(state, 'complete');
        break;
    }
  }
  if (!before.bonus && core.bonus !== null) state.events.push({ type: 'cue', cue: CUE.bonusOut, volume: 0.6 });
  // A tile without a token breaks the munching streak (the Hot Path achievement).
  if (munched) {
    state.streak++;
    if (state.streak > state.bestStreak) state.bestStreak = state.streak;
    if (state.streak >= LONG_STREAK) award(state, ACHIEVEMENT.longStreak);
  } else if (core.player.x !== before.x || core.player.y !== before.y) state.streak = 0;
  if (core.score !== before.score) scored(state);
}

function scored(state: TmGame): void {
  const score = state.core.score;
  state.events.push({ type: 'score', player: 0, score });
  if (score > state.best) state.newBest = true;
  if (!state.bestCalled && state.best > 0 && score > state.best) {
    state.bestCalled = true;
    state.events.push({ type: 'cue', cue: CUE.best }, { type: 'stat', key: 'new-best', delta: 1 }, { type: 'best', player: 0, score, previous: state.best });
  }
}

/** Remembers where the spark is (at quarter-tile steps) for the renderer's fading trail. */
function sampleTrail(state: TmGame): void {
  const core = state.core;
  if (core.phase === 'dying' || core.phase === 'over') {
    if (state.trail.length > 0) state.trail = [];
    return;
  }
  const p = core.player;
  const moving = p.moving && core.phase === 'play' && core.freezeT <= 0;
  const q = moving ? Math.floor(Math.max(0, Math.min(0.999, p.acc)) * 4) : 0;
  const last = state.trail[state.trail.length - 1];
  if (last !== undefined && last.x === p.x && last.y === p.y && last.q === q && (q === 0 || last.dir === p.dir)) return;
  state.trail.push({ x: p.x, y: p.y, dir: p.dir, q });
  if (state.trail.length > TRAIL_LEN) state.trail.shift();
}

function award(state: TmGame, id: string): void {
  if (state.awarded.includes(id)) return;
  state.awarded.push(id);
  state.events.push({ type: 'achievement', id });
}

/** Sends the run's result once: at game over, or when a restart cuts the run short. */
function endRun(state: TmGame, outcome: 'complete' | 'abandoned'): void {
  if (state.resultSent) return;
  state.resultSent = true;
  const core = state.core;
  state.events.push({
    type: 'result',
    outcome,
    scores: [core.score],
    stats: {
      tokens: state.tokens,
      bugs: state.squashed,
      bonuses: state.bonuses,
      level: core.level,
      streak: state.bestStreak,
      seconds: Math.floor(state.playFrames / SIM_HZ),
      newBest: state.newBest ? 1 : 0,
    },
  });
}
