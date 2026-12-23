/**
 * Merge Up on the engine: the match state and the pure `step` around the legacy rules in logic.ts.
 *
 * logic.ts is reused unchanged (slide, merge, spawn, moves left). What this wrapper adds:
 * - **Seeded spawns.** Every run has its own sfc32 stream, derived from the match seed and the run
 *   number (`runSeed`). Only a move that changes the board draws from it, and undo puts the stream
 *   back with the board, so the spawn sequence is a function of the seed and the moves alone: the
 *   same seed and the same moves give the same tiles on any machine, at any speed (the same-seed race
 *   needs exactly that).
 * - **Instant moves, cosmetic animation.** A move changes the board in the step that receives it.
 *   The slide, the merge pop and the spawn pop are drawn from `anim` (the tiles' paths and an age in
 *   steps); a key during an animation applies at once and starts the next animation from the new
 *   board, so animation never blocks input or changes the outcome.
 * - **Phases, pause, undo, a two-press restart, callouts and game events** (cues, score, stats,
 *   achievements, best and results), all inside the state so saves and replays carry them.
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { SIZE, WIN_TILE, emptyBoard, hasMoves, isWon, maxTile, move, spawn, type Board, type Dir } from './logic.js';
import { MERGE_UP_ID } from './meta.js';
import type { MergeInput } from './module-keymap.js';

/** Steps per second (meta.simHz). */
export const SIM_HZ = 30;
/** Steps a slide takes on screen. */
export const SLIDE_STEPS = 4;
/** Steps the merge and spawn pops take after the slide. */
export const POP_STEPS = 5;
/** Steps until a move's animation has fully settled. */
export const ANIM_STEPS = SLIDE_STEPS + POP_STEPS;
/** Steps a callout ("DOUBLE MERGE", "NEW TILE 256") stays up. */
export const CALLOUT_STEPS = 54;
/** Steps the "+N" score popup floats. */
export const POPUP_STEPS = 30;
/** Steps a refused move nudges the board. */
export const BUMP_STEPS = 4;
/** Steps a first R waits for the second one before it lapses. */
export const CONFIRM_STEPS = 60;
/** Steps after the last move before the game-over card covers the board. */
export const CARD_DELAY = 18;
/** Steps the end card takes to open and count the score up. */
export const CARD_IN = 14;
/** Tile that earns the 512 achievement. */
export const HALFWAY_TILE = 512;
/** Merges in one move for the combo achievement. */
export const QUAD = 4;

/** Cues this game emits (namespaced `merge-up/<name>`), plus the hub's pause and resume cues. */
export const CUE = Object.freeze({
  start: `${MERGE_UP_ID}/start`,
  slide: `${MERGE_UP_ID}/slide`,
  merge: `${MERGE_UP_ID}/merge`,
  tile: `${MERGE_UP_ID}/tile`,
  bump: `${MERGE_UP_ID}/bump`,
  undo: `${MERGE_UP_ID}/undo`,
  ask: `${MERGE_UP_ID}/ask`,
  best: `${MERGE_UP_ID}/best`,
  goal: `${MERGE_UP_ID}/goal`,
  over: `${MERGE_UP_ID}/over`,
} as const);

/** Every cue the game may emit (`GameEvents.cues`). */
export const CUES = Object.freeze([...Object.values(CUE), 'game.pause', 'game.resume'] as const);

/** The kit sound each game cue stands in for until Merge Up has its own patches. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.start]: 'sfx.countdown',
  [CUE.slide]: 'sfx.step',
  [CUE.merge]: 'sfx.coin',
  [CUE.tile]: 'sfx.powerup',
  [CUE.bump]: 'ui.error',
  [CUE.undo]: 'ui.back',
  [CUE.ask]: 'alert.attention',
  [CUE.best]: 'sfx.highscore',
  [CUE.goal]: 'sfx.win',
  [CUE.over]: 'sfx.lose',
} as const);

/** Achievement ids (stored as `merge-up/<id>`). */
export const ACHIEVEMENT = Object.freeze({
  halfway: 'tile-512',
  goal: 'tile-2048',
  quad: 'quad-merge',
  clean: 'no-undo-2048',
  beyond: 'tile-4096',
} as const);

export type Phase = 'play' | 'won' | 'over';

/** One tile's path in the last move: from cell, to cell (row-major 0–15), with its value before the move. */
export interface Track {
  readonly from: number;
  readonly to: number;
  readonly value: number;
}

/** The last move's animation. `age` counts steps since the move (0 = just made). */
export interface Anim {
  tracks: Track[];
  /** Cells holding a freshly merged tile. */
  merged: number[];
  /** Cells holding a freshly spawned tile. */
  spawned: number[];
  age: number;
}

export type CalloutTone = 'combo' | 'tile' | 'best' | 'goal' | 'info' | 'warn';

export interface Callout {
  readonly text: string;
  readonly tone: CalloutTone;
  life: number;
  readonly max: number;
}

/** What undo puts back. */
export interface UndoPoint {
  readonly board: Board;
  readonly score: number;
  readonly moves: number;
  readonly merges: number;
  /** The spawn stream as it was before the move, so a redo draws the same tile. */
  readonly rng: Uint32Array;
}

/** The whole match. Plain data: the host hashes, snapshots and saves it. */
export interface MergeGame {
  /** Match seed (uint32). */
  readonly seed: number;
  /** Runs started before this one. */
  run: number;
  board: Board;
  /** sfc32 state of this run's spawn stream. */
  readonly rng: Uint32Array;
  phase: Phase;
  score: number;
  moves: number;
  merges: number;
  bestCombo: number;
  /** Undos used this run. */
  undos: number;
  undo: UndoPoint | null;
  /** The 2048 tile was reached this run (the result is then a win, however the run ends). */
  reachedGoal: boolean;
  /** The player chose to keep going after reaching it. */
  continued: boolean;
  /** In-game pause ('p'). Nothing advances while it is set. */
  paused: boolean;
  /** Best score before this run (the record at match start, raised by earlier runs). */
  best: number;
  newBest: boolean;
  bestCalled: boolean;
  /** Steps left in which a second restart press starts a new game. */
  confirm: number;
  /** Steps since the run ended. */
  overFrames: number;
  /** Steps since this run began. */
  frames: number;
  /** Achievement ids already sent this run. */
  awarded: string[];
  resultSent: boolean;
  musicOn: boolean;
  /** An attract-mode match (picker preview): no prompts, no records. */
  readonly attract: boolean;
  // ── juice ──
  anim: Anim;
  callout: Callout | null;
  /** The last move's points, floating by the score. */
  popup: { readonly value: number; readonly combo: number; life: number } | null;
  /** A refused move nudges the board towards its direction. */
  bump: { readonly dir: Dir; life: number } | null;
  /** Events produced since the last drain. */
  events: GameEvent[];
}

/** Seed of run `run`'s spawn stream. Frozen: changing it changes every replay (bump simAbi). */
export function runSeed(seed: number, run: number): number {
  return hash32(`${MERGE_UP_ID}/run/${seed >>> 0}/${run}`);
}

function bestOf(opts: Partial<Pick<GameOpts, 'best'>>): number {
  const b = opts.best;
  return b !== undefined && Number.isFinite(b) && b > 0 ? Math.floor(b) : 0;
}

/** `[0, 1)` draws from a spawn stream, the shape logic.ts's `spawn` wants. */
function randOf(rng: Uint32Array): () => number {
  const r = createRng(rng);
  return () => r.next();
}

/** A new board with its two opening tiles, drawn from `rng`; returns the board and the spawn cells. */
export function openingBoard(rng: Uint32Array): { board: Board; cells: number[] } {
  let board = emptyBoard();
  const cells: number[] = [];
  const rand = randOf(rng);
  for (let i = 0; i < 2; i++) {
    const s = spawn(board, rand)!;
    board = s.board;
    cells.push(s.cell[0] * SIZE + s.cell[1]);
  }
  return { board, cells };
}

const settledAnim = (spawned: number[] = []): Anim => ({ tracks: [], merged: [], spawned, age: spawned.length > 0 ? SLIDE_STEPS : ANIM_STEPS });

/** A fresh match. Deterministic in `seed`, `opts.best` and `opts.mode`; ignores the viewport. */
export function initMerge(seed: number, opts: Partial<Pick<GameOpts, 'best' | 'mode'>>): MergeGame {
  const s = seed >>> 0;
  const rng = seedRng(runSeed(s, 0));
  const open = openingBoard(rng);
  const state: MergeGame = {
    seed: s,
    run: 0,
    board: open.board,
    rng,
    phase: 'play',
    score: 0,
    moves: 0,
    merges: 0,
    bestCombo: 0,
    undos: 0,
    undo: null,
    reachedGoal: false,
    continued: false,
    paused: false,
    best: bestOf(opts),
    newBest: false,
    bestCalled: false,
    confirm: 0,
    overFrames: 0,
    frames: 0,
    awarded: [],
    resultSent: false,
    musicOn: false,
    attract: opts.mode === 'attract',
    anim: settledAnim(open.cells),
    callout: null,
    popup: null,
    bump: null,
    events: [{ type: 'cue', cue: CUE.start }, { type: 'stat', key: 'runs', delta: 1 }],
  };
  return state;
}

/** `GameModule.step`: applies the step's inputs in order, then advances the animations one tick. */
export function stepMerge(state: MergeGame, inputs: readonly SeatInput<MergeInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.calm' });
  }
  for (const si of inputs) applyInput(state, si.input);
  if (state.paused) return;
  state.frames++;
  if (state.anim.age < ANIM_STEPS) state.anim.age++;
  if (state.callout !== null && --state.callout.life <= 0) state.callout = null;
  if (state.popup !== null && --state.popup.life <= 0) state.popup = null;
  if (state.bump !== null && --state.bump.life <= 0) state.bump = null;
  if (state.confirm > 0) state.confirm--;
  if (state.phase === 'over') {
    state.overFrames++;
    if (state.overFrames === CARD_DELAY) state.events.push({ type: 'cue', cue: CUE.over });
  }
}

/** `GameEvents.drain`: the events since the last call, cleared from the state. */
export function drainMerge(state: MergeGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * `GameModule.idle`: nothing changes until a key once the last move has settled (its animation,
 * callout, popup and any pending restart prompt) and, after the end, once the card has settled. Attract
 * matches never idle (the bot drives them).
 */
export function mergeIdle(state: MergeGame): boolean {
  if (state.paused) return true;
  if (state.attract) return false;
  const settled = state.anim.age >= ANIM_STEPS && state.callout === null && state.popup === null && state.bump === null && state.confirm === 0;
  if (state.phase === 'over') return settled && state.overFrames >= CARD_DELAY + CARD_IN;
  return settled;
}

/**
 * Base XP for a result (before the hub's curve and caps): nothing for an abandoned or empty run, else
 * one per 200 points, plus the top tile's rung on the ladder (log2), a bonus for a new best and a big
 * one for reaching 2048.
 */
export function mergeXp(result: GameResultEvent): number {
  if (result.outcome === 'abandoned') return 0;
  const score = result.scores?.[0] ?? 0;
  if (!(Number.isFinite(score) && score > 0)) return 0;
  const stats = result.stats ?? {};
  const top = Math.max(2, stats['top'] ?? 2);
  const rung = Math.floor(Math.log2(top));
  return Math.floor(score / 200 + rung * 2 + (stats['newBest'] === 1 ? 10 : 0) + (result.outcome === 'win' ? 50 : 0));
}

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

function applyInput(state: MergeGame, input: MergeInput): void {
  switch (input.kind) {
    case 'slide':
      if (state.paused || state.phase !== 'play') return;
      slide(state, input.dir);
      return;
    case 'tap':
      // A click on the board: a slide while playing, a card button while a card covers the board.
      if (state.paused) return;
      if (state.phase === 'play') slide(state, input.dir);
      else if (state.phase === 'won' && input.card === 'go') keepGoing(state);
      else if (state.phase === 'won' && input.card === 'new') newRun(state);
      else if (state.phase === 'over' && input.card !== undefined && state.overFrames >= CARD_DELAY) newRun(state);
      return;
    case 'undo':
      if (state.paused) return;
      undo(state);
      return;
    case 'go':
      if (state.paused) return;
      if (state.phase === 'won') keepGoing(state);
      else if (state.phase === 'over' && state.overFrames >= CARD_DELAY) newRun(state);
      return;
    case 'pause':
      if (state.phase === 'over') return;
      state.paused = !state.paused;
      state.events.push({ type: 'cue', cue: state.paused ? 'game.pause' : 'game.resume' });
      return;
    case 'restart':
      if (state.paused) return;
      restart(state);
      return;
    default:
      // A corrupt replay's unknown input is ignored rather than trusted.
      return;
  }
}

/** The paths every tile takes when `board` slides towards `dir` (merging pairs share a destination). */
export function tracksFor(board: Board, dir: Dir): Track[] {
  const out: Track[] = [];
  for (let k = 0; k < SIZE; k++) {
    const cells = lineCells(k, dir);
    const tiles = cells.filter((i) => cellValue(board, i) !== 0);
    let dest = 0;
    for (let i = 0; i < tiles.length; i++) {
      const a = tiles[i]!;
      const v = cellValue(board, a);
      const b = tiles[i + 1];
      if (b !== undefined && cellValue(board, b) === v) {
        out.push({ from: a, to: cells[dest]!, value: v }, { from: b, to: cells[dest]!, value: v });
        i++;
      } else {
        out.push({ from: a, to: cells[dest]!, value: v });
      }
      dest++;
    }
  }
  return out;
}

const cellValue = (board: Board, i: number): number => board[Math.floor(i / SIZE)]![i % SIZE]!;

/** The cells of line `k` (row-major indexes), ordered from the edge the tiles slide toward. */
function lineCells(k: number, dir: Dir): number[] {
  const out: number[] = [];
  for (let i = 0; i < SIZE; i++) {
    switch (dir) {
      case 'left':
        out.push(k * SIZE + i);
        break;
      case 'right':
        out.push(k * SIZE + (SIZE - 1 - i));
        break;
      case 'up':
        out.push(i * SIZE + k);
        break;
      case 'down':
        out.push((SIZE - 1 - i) * SIZE + k);
        break;
    }
  }
  return out;
}

const COMBO_WORDS = ['', '', 'DOUBLE MERGE', 'TRIPLE MERGE', 'QUAD MERGE', 'MEGA MERGE'];

function slide(state: MergeGame, dir: Dir): void {
  const before = state.board;
  const res = move(before, dir);
  if (!res.changed) {
    state.bump = { dir, life: BUMP_STEPS };
    state.events.push({ type: 'cue', cue: CUE.bump, volume: 0.4 });
    return;
  }
  state.undo = { board: before, score: state.score, moves: state.moves, merges: state.merges, rng: Uint32Array.from(state.rng) };
  const sp = spawn(res.board, randOf(state.rng));
  const board = sp !== null ? sp.board : res.board;
  const combo = res.merged.length;
  const oldTop = maxTile(before);
  const newTop = maxTile(res.board);
  state.board = board;
  state.score += res.gained;
  state.moves++;
  state.merges += combo;
  state.bestCombo = Math.max(state.bestCombo, combo);
  state.confirm = 0;
  state.anim = {
    tracks: tracksFor(before, dir),
    merged: res.merged.map(([r, c]) => r * SIZE + c),
    spawned: sp !== null ? [sp.cell[0] * SIZE + sp.cell[1]] : [],
    age: 0,
  };
  const out = state.events;
  if (combo > 0) {
    let biggest = 0;
    for (const [r, c] of res.merged) biggest = Math.max(biggest, res.board[r]![c]!);
    // The merge chime climbs with the tile it made: a 4 is the root, every doubling a semitone up.
    out.push(
      { type: 'cue', cue: CUE.merge, pitch: Math.min(24, Math.log2(biggest) - 2) },
      { type: 'score', player: 0, score: state.score },
      { type: 'stat', key: 'merges', delta: combo },
    );
    state.popup = { value: res.gained, combo, life: POPUP_STEPS };
  } else {
    out.push({ type: 'cue', cue: CUE.slide, volume: 0.5 });
  }
  if (newTop > oldTop && newTop >= 64) {
    state.callout = { text: `NEW TILE ${newTop}`, tone: 'tile', life: CALLOUT_STEPS, max: CALLOUT_STEPS };
    out.push({ type: 'cue', cue: CUE.tile, pitch: Math.min(12, Math.log2(newTop) - 6) });
  } else if (combo >= 2) {
    state.callout = { text: COMBO_WORDS[Math.min(5, combo)]!, tone: 'combo', life: CALLOUT_STEPS, max: CALLOUT_STEPS };
  }
  if (newTop >= HALFWAY_TILE) award(state, ACHIEVEMENT.halfway);
  if (combo >= QUAD) award(state, ACHIEVEMENT.quad);
  if (newTop >= WIN_TILE * 2) award(state, ACHIEVEMENT.beyond);
  scored(state);
  if (!state.reachedGoal && isWon(state.board)) {
    state.reachedGoal = true;
    state.callout = { text: `${WIN_TILE}!`, tone: 'goal', life: CALLOUT_STEPS, max: CALLOUT_STEPS };
    out.push({ type: 'cue', cue: CUE.goal }, { type: 'stat', key: 'goal', delta: 1 });
    award(state, ACHIEVEMENT.goal);
    if (state.undos === 0) award(state, ACHIEVEMENT.clean);
    if (!state.continued) {
      state.phase = 'won';
      return;
    }
  }
  if (!hasMoves(state.board)) end(state);
}

/** One step back: the board, the score and the spawn stream as they were before the last move. */
function undo(state: MergeGame): void {
  const u = state.undo;
  if (u === null || state.phase === 'over') return;
  state.board = u.board;
  state.score = u.score;
  state.moves = u.moves;
  state.merges = u.merges;
  state.rng.set(u.rng);
  state.undo = null;
  state.undos++;
  state.phase = 'play';
  state.confirm = 0;
  state.anim = settledAnim();
  state.popup = null;
  state.callout = { text: 'UNDONE', tone: 'info', life: CALLOUT_STEPS / 2, max: CALLOUT_STEPS / 2 };
  state.events.push({ type: 'cue', cue: CUE.undo }, { type: 'score', player: 0, score: state.score }, { type: 'stat', key: 'undos', delta: 1 });
}

/** From the goal card back to the board (or straight to the end if no move is left). */
function keepGoing(state: MergeGame): void {
  state.continued = true;
  state.phase = 'play';
  if (!hasMoves(state.board)) end(state);
}

/**
 * Restart: at once from the goal card and after the end, else it asks first ("press R again") so a
 * stray key never throws away a long run.
 */
function restart(state: MergeGame): void {
  // A fresh board has nothing to lose, and re-dealing it on demand would let a race fish for openings.
  if (state.phase === 'play' && state.moves === 0) return;
  if (state.phase !== 'play' || state.confirm > 0) {
    newRun(state);
    return;
  }
  state.confirm = CONFIRM_STEPS;
  state.callout = { text: 'R again for a new game', tone: 'warn', life: CONFIRM_STEPS, max: CONFIRM_STEPS };
  state.events.push({ type: 'cue', cue: CUE.ask, volume: 0.6 });
}

/** No move is left: the run ends and reports. */
function end(state: MergeGame): void {
  state.phase = 'over';
  state.overFrames = 0;
  state.callout = null;
  endRun(state, state.reachedGoal ? 'win' : 'complete');
}

/** Ends the current run (reporting it if nobody heard its result yet) and deals the next one. */
function newRun(state: MergeGame): void {
  if (!state.resultSent) endRun(state, state.reachedGoal ? 'win' : 'abandoned');
  state.best = Math.max(state.best, state.score);
  state.run++;
  state.rng.set(seedRng(runSeed(state.seed, state.run)));
  const open = openingBoard(state.rng);
  state.board = open.board;
  state.phase = 'play';
  state.score = 0;
  state.moves = 0;
  state.merges = 0;
  state.bestCombo = 0;
  state.undos = 0;
  state.undo = null;
  state.reachedGoal = false;
  state.continued = false;
  state.paused = false;
  state.newBest = false;
  state.bestCalled = false;
  state.confirm = 0;
  state.overFrames = 0;
  state.frames = 0;
  state.awarded = [];
  state.resultSent = false;
  state.anim = settledAnim(open.cells);
  state.callout = null;
  state.popup = null;
  state.bump = null;
  state.events.push({ type: 'cue', cue: CUE.start }, { type: 'stat', key: 'runs', delta: 1 });
}

/** After any score change: the "new best" moment, once per run, and only over a real record. */
function scored(state: MergeGame): void {
  if (state.attract) return;
  const score = state.score;
  if (score > state.best) state.newBest = true;
  if (!state.bestCalled && state.best > 0 && score > state.best) {
    state.bestCalled = true;
    state.callout = { text: 'NEW BEST!', tone: 'best', life: CALLOUT_STEPS, max: CALLOUT_STEPS };
    state.events.push({ type: 'cue', cue: CUE.best }, { type: 'stat', key: 'new-best', delta: 1 }, { type: 'best', player: 0, score, previous: state.best });
  }
}

function award(state: MergeGame, id: string): void {
  if (state.awarded.includes(id)) return;
  state.awarded.push(id);
  state.events.push({ type: 'achievement', id });
}

/** Sends the run's result once: when no move is left, or when a new game cuts the run short. */
function endRun(state: MergeGame, outcome: 'complete' | 'abandoned' | 'win'): void {
  if (state.resultSent) return;
  state.resultSent = true;
  state.events.push({
    type: 'result',
    outcome,
    scores: [state.score],
    stats: {
      top: maxTile(state.board),
      moves: state.moves,
      merges: state.merges,
      bestCombo: state.bestCombo,
      undos: state.undos,
      newBest: state.newBest ? 1 : 0,
    },
  });
}
