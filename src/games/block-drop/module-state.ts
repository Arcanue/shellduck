/**
 * Block Drop on the engine: the match state and the pure `step` around the rules in rules.ts.
 *
 * What this wrapper adds to the rules:
 * - **Seeded randomness.** Pieces draw from a per-run sfc32 stream derived from the match seed and
 *   the run number (`runSeed`), the juice from a separate cosmetic stream, so a replay and a
 *   same-seed race deal every piece identically.
 * - **Phases**: the ready card, the run, and the end (the pond freezes over from where it filled,
 *   then the card). Pause, restart and "play again" are inputs like any other.
 * - **Pointing**: a press on the pond steers, turns or drops (`aim`), decided here where the piece is
 *   known.
 * - **Juice and game events** (cues, score, stats, achievements, results), all inside the state so
 *   snapshots, saves and replays carry them.
 */

import type { GameEvent, GameOpts, GameResultEvent, Rng, SeatInput } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { BLOCK_DROP_ID } from './meta.js';
import type { BlockDropInput } from './module-keymap.js';
import {
  POND_H,
  POND_W,
  cellsOf,
  hardDrop,
  landingY,
  newPond,
  shift,
  softDrop,
  tick,
  turn,
  usePocket,
  type PondRules,
  type Pt,
  type RuleEvent,
} from './rules.js';
import { cameraFocus, windowTop } from './surface-layout.js';

/** Steps per second (meta.simHz). */
export const SIM_HZ = 60;
/** Steps after the pond fills before the game-over card comes up (the freeze spreads meanwhile). */
export const CARD_DELAY = 48;
/** Steps the card ignores "play again" for, so a panicked key does not skip it. */
export const RETRY_DELAY = 72;
/** How fast the freeze spreads, in half-cells per step (2 = one cell a step). */
export const FREEZE_SPEED = 1;
/** Level for the deep-dive achievement, and the chain length for the long-chain one. */
export const DEEP_DIVE = 6;
export const LONG_CHAIN = 5;

/** Cues this game emits (namespaced `block-drop/<name>`), plus the hub's pause and resume cues. */
export const CUE = Object.freeze({
  start: `${BLOCK_DROP_ID}/start`,
  turn: `${BLOCK_DROP_ID}/turn`,
  drop: `${BLOCK_DROP_ID}/drop`,
  settle: `${BLOCK_DROP_ID}/settle`,
  clear: `${BLOCK_DROP_ID}/clear`,
  tidal: `${BLOCK_DROP_ID}/tidal`,
  chain: `${BLOCK_DROP_ID}/chain`,
  clean: `${BLOCK_DROP_ID}/clean`,
  deeper: `${BLOCK_DROP_ID}/deeper`,
  pocket: `${BLOCK_DROP_ID}/pocket`,
  best: `${BLOCK_DROP_ID}/best`,
  fill: `${BLOCK_DROP_ID}/fill`,
  over: `${BLOCK_DROP_ID}/over`,
} as const);

/** Every cue the game may emit (`GameEvents.cues`). */
export const CUES = Object.freeze([...Object.values(CUE), 'game.pause', 'game.resume'] as const);

/** The kit sound each game cue stands in for until Block Drop has its own patches. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.start]: 'sfx.countdown',
  [CUE.turn]: 'sfx.step',
  [CUE.drop]: 'sfx.land',
  [CUE.settle]: 'sfx.step',
  [CUE.clear]: 'sfx.coin',
  [CUE.tidal]: 'sfx.powerup',
  [CUE.chain]: 'sfx.coin',
  [CUE.clean]: 'sfx.win',
  [CUE.deeper]: 'sfx.powerup',
  [CUE.pocket]: 'sfx.jump',
  [CUE.best]: 'sfx.highscore',
  [CUE.fill]: 'sfx.hit',
  [CUE.over]: 'sfx.lose',
} as const);

/** Achievement ids (stored as `block-drop/<id>`). */
export const ACHIEVEMENT = Object.freeze({
  tidal: 'tidal-wave',
  deepDive: 'deep-dive',
  clearWater: 'clear-water',
  longChain: 'long-chain',
} as const);

/** What a clear of n rows is called (n = 1..4). Our own words. */
export const CLEAR_WORDS: readonly string[] = Object.freeze(['', 'RIPPLE', 'SPLASH', 'WAVE', 'TIDAL!']);
/** Semitone lift of the clear cue by rows cleared. */
export const CLEAR_PITCH: readonly number[] = Object.freeze([0, 0, 3, 7, 12]);

export type Phase = 'ready' | 'play' | 'over';

/** A rising bubble from an evaporating row (pond coordinates, cells). */
export interface Bubble {
  x: number;
  y: number;
  vy: number;
  life: number;
  readonly max: number;
  /** The kind whose colour it carries. */
  readonly kind: number;
}

/** A floating text over the pond. */
export interface Popup {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  life: number;
  readonly max: number;
  readonly tone: 'points' | 'word' | 'best';
}

/** A banner across the pond ("DEEPER · 3", "NEW BEST!"). */
export interface Banner {
  readonly text: string;
  life: number;
  readonly max: number;
  readonly tone: 'level' | 'best' | 'clean';
}

/** The last settled piece's cells, glinting for a moment, and a hard drop's wake. */
export interface Glint {
  readonly cells: readonly Pt[];
  life: number;
}
export interface Wake {
  /** Columns the dropped piece covered, its old top row and its landing top row. */
  readonly cols: readonly number[];
  readonly fromY: number;
  readonly toY: number;
  readonly kind: number;
  life: number;
}

export const GLINT_FRAMES = 10;
export const WAKE_FRAMES = 8;

/** The whole match. Plain data: the host hashes, snapshots and saves it. */
export interface BlockDropGame {
  /** Match seed (uint32). */
  readonly seed: number;
  /** Runs started before this one. */
  run: number;
  rules: PondRules;
  /** sfc32 state of this run's piece stream. */
  readonly deal: Uint32Array;
  /** sfc32 state of the cosmetic stream (bubbles). */
  readonly fx: Uint32Array;
  phase: Phase;
  /** Steps since this run began (ready screen included). */
  frames: number;
  /** Steps spent in play this run. */
  playFrames: number;
  /** Steps since the pond filled. */
  overFrames: number;
  /** Where the pond filled (the freeze spreads from there). */
  overAt: Pt | null;
  /** In-game pause. Nothing advances while it is set. */
  paused: boolean;
  /** Best score before this run (the record at match start, raised by earlier runs). */
  best: number;
  newBest: boolean;
  bestCalled: boolean;
  /** Four-row clears and the longest chain this run. */
  tidals: number;
  bestChain: number;
  /** Achievement ids already sent this run. */
  awarded: string[];
  resultSent: boolean;
  musicOn: boolean;
  /** An attract-mode match (picker preview): no prompts. */
  readonly attract: boolean;
  // ── juice ──
  bubbles: Bubble[];
  popups: Popup[];
  banner: Banner | null;
  glint: Glint | null;
  wake: Wake | null;
  /** Events produced since the last drain. */
  events: GameEvent[];
}

/** Seed of run `run`'s piece stream. Frozen: changing it changes every replay (bump simAbi). */
export function runSeed(seed: number, run: number): number {
  return hash32(`${BLOCK_DROP_ID}/run/${seed >>> 0}/${run}`);
}

function bestOf(opts: Partial<Pick<GameOpts, 'best'>>): number {
  const b = opts.best;
  return b !== undefined && Number.isFinite(b) && b > 0 ? Math.floor(b) : 0;
}

/** The run's piece stream as an Rng over the state's own words (advancing them in place). */
export function dealRng(state: Pick<BlockDropGame, 'deal'>): Rng {
  return createRng(state.deal);
}

/** A fresh match. Deterministic in `seed`, `opts.best` and `opts.mode`; ignores the viewport. */
export function initBlockDrop(seed: number, opts: Partial<Pick<GameOpts, 'best' | 'mode'>>): BlockDropGame {
  const s = seed >>> 0;
  const deal = seedRng(runSeed(s, 0));
  return {
    seed: s,
    run: 0,
    rules: newPond(createRng(deal)),
    deal,
    fx: seedRng(hash32(`${BLOCK_DROP_ID}/fx/${s}`)),
    phase: 'ready',
    frames: 0,
    playFrames: 0,
    overFrames: 0,
    overAt: null,
    paused: false,
    best: bestOf(opts),
    newBest: false,
    bestCalled: false,
    tidals: 0,
    bestChain: 0,
    awarded: [],
    resultSent: false,
    musicOn: false,
    attract: opts.mode === 'attract',
    bubbles: [],
    popups: [],
    banner: null,
    glint: null,
    wake: null,
    events: [],
  };
}

/** `GameModule.step`: applies the step's inputs in order, then advances one 60 Hz tick unless paused. */
export function stepBlockDrop(state: BlockDropGame, inputs: readonly SeatInput<BlockDropInput>[]): void {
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
    const before = state.rules.score;
    const out: RuleEvent[] = [];
    tick(state.rules, dealRng(state), out);
    handle(state, out, before);
  } else if (state.phase === 'over') {
    state.overFrames++;
    if (state.overFrames === CARD_DELAY) state.events.push({ type: 'cue', cue: CUE.over });
  }
}

/** `GameEvents.drain`: the events since the last call, cleared from the state. */
export function drainBlockDrop(state: BlockDropGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

function settled(state: BlockDropGame): boolean {
  return state.bubbles.length === 0 && state.popups.length === 0 && state.banner === null && state.glint === null && state.wake === null;
}

/**
 * `GameModule.idle`: nothing changes until a key while paused, on the ready screen, or once the
 * game-over card is up and the juice has settled. Attract matches never idle (the bot drives them).
 */
export function blockDropIdle(state: BlockDropGame): boolean {
  if (state.paused) return true;
  if (state.attract) return false;
  if (state.phase === 'ready') return settled(state);
  return state.phase === 'over' && state.overFrames > RETRY_DELAY && settled(state);
}

/**
 * Base XP for a result (before the hub's curve and caps): nothing for an abandoned run or one that
 * was hardly played, one for a run that stacked up without clearing a row, else two per line, six per four-row clear, three per level past the first, and a
 * bonus for a new best.
 */
/** Points of drops alone that show somebody was playing. */
const PLAYED_SCORE = 50;

export function blockDropXp(result: GameResultEvent): number {
  if (result.outcome === 'abandoned') return 0;
  const stats = result.stats ?? {};
  const lines = stats['lines'] ?? 0;
  if (!(Number.isFinite(lines) && lines > 0)) return (result.scores?.[0] ?? 0) >= PLAYED_SCORE ? 1 : 0;
  const tidal = Math.max(0, stats['tidal'] ?? 0);
  const level = Math.max(1, stats['level'] ?? 1);
  return Math.floor(lines * 2 + tidal * 6 + (level - 1) * 3 + (stats['newBest'] === 1 ? 10 : 0));
}

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

function applyInput(state: BlockDropGame, input: BlockDropInput): void {
  switch (input.kind) {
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
      break;
  }
  if (state.paused) {
    // A press on the pause card (or Enter) resumes; moves wait for the run to be back.
    if (input.kind === 'go' || input.kind === 'aim') {
      state.paused = false;
      state.events.push({ type: 'cue', cue: 'game.resume' });
    }
    return;
  }
  if (state.phase === 'over') {
    if ((input.kind === 'go' || input.kind === 'aim' || input.kind === 'drop') && state.overFrames >= RETRY_DELAY) {
      restart(state);
      start(state);
    }
    return;
  }
  if (state.phase === 'ready') {
    start(state);
    // A steering key that starts the run also steers; a drop or a click only starts it.
    if (input.kind !== 'shift' && input.kind !== 'turn') return;
  }
  const r = state.rules;
  const before = r.score;
  const out: RuleEvent[] = [];
  const rng = dealRng(state);
  switch (input.kind) {
    case 'shift':
      shift(r, input.dx, out);
      break;
    case 'turn':
      turn(r, input.dir, out);
      break;
    case 'sink':
      softDrop(r, out);
      break;
    case 'drop':
      hardDrop(r, rng, out);
      break;
    case 'pocket':
      usePocket(r, rng, out);
      break;
    case 'aim':
      aim(state, input.col, aimedRow(input, r.piece), rng, out);
      break;
    default:
      // 'go' mid-run does nothing; a corrupt replay's unknown input is ignored rather than trusted.
      break;
  }
  handle(state, out, before);
}

/**
 * The pond row an `aim` press stands for. A press in a cropped window (`win`) counts its row from the
 * window's top, which follows the piece exactly as the renderer's camera does (surface-layout.ts).
 */
export function aimedRow(input: { readonly row: number; readonly win?: number }, piece: Pick<PondRules, 'piece'>['piece']): number {
  if (input.win === undefined || input.row < 0) return input.row;
  return windowTop(input.win, cameraFocus(piece)) + input.row;
}

/** The column the piece's middle sits in (what a click lines up with the clicked column). */
export function pieceMiddle(r: Pick<PondRules, 'piece'>): number {
  const cells = r.piece === null ? [] : cellsOf(r.piece);
  if (cells.length === 0) return 0;
  let min = POND_W;
  let max = -1;
  for (const c of cells) {
    min = Math.min(min, c.x);
    max = Math.max(max, c.x);
  }
  return Math.floor((min + max) / 2);
}

/**
 * A press on pond cell (col, row): on the piece it turns it; otherwise the piece steers so its middle
 * lies in `col`, and when it got there and the press was at or below its landing spot, it drops.
 */
function aim(state: BlockDropGame, col: number, row: number, rng: Rng, out: RuleEvent[]): void {
  const r = state.rules;
  const p = r.piece;
  if (p === null || r.clearing.length > 0) return;
  if (row >= 0 && cellsOf(p).some((c) => c.x === col && c.y === row)) {
    turn(r, 1, out);
    return;
  }
  const want = col - pieceMiddle(r);
  const got = shift(r, want, out);
  // At a wall a wide piece cannot centre on the clicked column: lying over that column counts as arrived.
  if (row < 0 || r.piece === null) return;
  if (got !== want && !cellsOf(r.piece).some((c) => c.x === col)) return;
  const land = landingY(r.board, r.piece);
  const top = Math.min(...cellsOf({ ...r.piece, y: land }).map((c) => c.y));
  if (row >= top) hardDrop(r, rng, out);
}

/** Starts the run from the ready screen. */
function start(state: BlockDropGame): void {
  if (state.phase !== 'ready') return;
  state.phase = 'play';
  state.events.push({ type: 'cue', cue: CUE.start }, { type: 'stat', key: 'runs', delta: 1 });
}

/** Ends the current run (reporting it if nobody heard its result yet) and sets up the next one. */
function restart(state: BlockDropGame): void {
  if (!state.resultSent && state.phase === 'play') endRun(state, 'abandoned');
  state.best = Math.max(state.best, state.rules.score);
  state.run++;
  state.deal.set(seedRng(runSeed(state.seed, state.run)));
  state.rules = newPond(dealRng(state));
  state.phase = 'ready';
  state.frames = 0;
  state.playFrames = 0;
  state.overFrames = 0;
  state.overAt = null;
  state.paused = false;
  state.newBest = false;
  state.bestCalled = false;
  state.tidals = 0;
  state.bestChain = 0;
  state.awarded = [];
  state.resultSent = false;
  state.bubbles = [];
  state.popups = [];
  state.banner = null;
  state.glint = null;
  state.wake = null;
}

// ─── Rule events → juice and game events ─────────────────────────────────────────────────────────

function handle(state: BlockDropGame, events: readonly RuleEvent[], scoreBefore: number): void {
  const out = state.events;
  const r = state.rules;
  for (const e of events) {
    switch (e.type) {
      case 'rotate':
        out.push({ type: 'cue', cue: CUE.turn, volume: 0.5, ...(e.nudged ? { pitch: 2 } : {}) });
        break;
      case 'lock': {
        state.glint = { cells: e.cells.filter((c) => c.y >= 0), life: GLINT_FRAMES };
        out.push({ type: 'cue', cue: CUE.settle, volume: 0.6 }, { type: 'stat', key: 'pieces', delta: 1 });
        break;
      }
      case 'clear': {
        const n = e.rows.length;
        for (const y of e.rows) evaporate(state, y);
        const mid = e.rows[Math.floor(n / 2)]!;
        popup(state, Math.floor(POND_W / 2), mid, `+${e.points}`, 'points');
        if (n >= 2) popup(state, Math.floor(POND_W / 2), mid - 1, CLEAR_WORDS[n]!, 'word');
        out.push({ type: 'cue', cue: n >= 4 ? CUE.tidal : CUE.clear, pitch: CLEAR_PITCH[n]! }, { type: 'stat', key: 'lines', delta: n });
        if (n >= 4) {
          state.tidals++;
          out.push({ type: 'stat', key: 'tidal', delta: 1 });
          award(state, ACHIEVEMENT.tidal);
        }
        if (e.chain > 0) {
          state.bestChain = Math.max(state.bestChain, e.chain + 1);
          popup(state, Math.floor(POND_W / 2), mid + 1, `CHAIN ×${e.chain + 1}`, 'word');
          out.push({ type: 'cue', cue: CUE.chain, pitch: Math.min(12, e.chain * 2) });
          if (e.chain + 1 >= LONG_CHAIN) award(state, ACHIEVEMENT.longChain);
        } else {
          state.bestChain = Math.max(state.bestChain, 1);
        }
        if (e.clean) {
          state.banner = { text: 'CLEAR WATER!', life: 90, max: 90, tone: 'clean' };
          out.push({ type: 'cue', cue: CUE.clean });
          award(state, ACHIEVEMENT.clearWater);
        }
        break;
      }
      case 'level':
        if (state.banner === null || state.banner.tone !== 'clean') state.banner = { text: `DEEPER · ${e.level}`, life: 72, max: 72, tone: 'level' };
        out.push({ type: 'cue', cue: CUE.deeper });
        if (e.level >= DEEP_DIVE) award(state, ACHIEVEMENT.deepDive);
        break;
      case 'pocket':
        out.push({ type: 'cue', cue: CUE.pocket, volume: 0.6 });
        break;
      case 'over':
        state.phase = 'over';
        state.overFrames = 0;
        state.overAt = e.at;
        out.push({ type: 'cue', cue: CUE.fill });
        break;
      default:
        break;
    }
  }
  // A hard drop leaves a wake from where the piece was to where it settled.
  const drop = events.find((e): e is Extract<RuleEvent, { type: 'drop' }> => e.type === 'drop' && e.hard && e.rows > 0);
  const lock = events.find((e): e is Extract<RuleEvent, { type: 'lock' }> => e.type === 'lock');
  if (drop !== undefined && lock !== undefined) {
    const cols = [...new Set(lock.cells.map((c) => c.x))].sort((a, b) => a - b);
    const toY = Math.min(...lock.cells.map((c) => c.y));
    state.wake = { cols, fromY: toY - drop.rows, toY, kind: lock.kind, life: WAKE_FRAMES };
    out.push({ type: 'cue', cue: CUE.drop, volume: Math.min(1, 0.5 + drop.rows / 30) });
  }
  if (r.score !== scoreBefore) {
    out.push({ type: 'score', player: 0, score: r.score });
    scored(state);
  }
  if (state.phase === 'over') endRun(state, 'complete');
}

/** After any score change: the "new best" moment, once per run, and only over a real record. */
function scored(state: BlockDropGame): void {
  const score = state.rules.score;
  if (score > state.best) state.newBest = true;
  if (!state.bestCalled && state.best > 0 && score > state.best) {
    state.bestCalled = true;
    if (state.banner === null || state.banner.tone !== 'clean') state.banner = { text: 'NEW BEST!', life: 84, max: 84, tone: 'best' };
    state.events.push({ type: 'cue', cue: CUE.best }, { type: 'stat', key: 'new-best', delta: 1 }, { type: 'best', player: 0, score, previous: state.best });
  }
}

function award(state: BlockDropGame, id: string): void {
  if (state.awarded.includes(id)) return;
  state.awarded.push(id);
  state.events.push({ type: 'achievement', id });
}

/** Sends the run's result once: when the pond fills, or when a restart cuts the run short. */
function endRun(state: BlockDropGame, outcome: 'complete' | 'abandoned'): void {
  if (state.resultSent) return;
  state.resultSent = true;
  const r = state.rules;
  state.events.push({
    type: 'result',
    outcome,
    scores: [r.score],
    stats: {
      lines: r.lines,
      level: r.level,
      pieces: r.dealt,
      tidal: state.tidals,
      chain: state.bestChain,
      seconds: Math.floor(state.playFrames / SIM_HZ),
      newBest: state.newBest ? 1 : 0,
    },
  });
}

// ─── Juice ───────────────────────────────────────────────────────────────────────────────────────

/** Most bubbles alive at once (a four-row clear makes plenty). */
export const MAX_BUBBLES = 64;

/** Bubbles rise from an evaporating row, one for every other cell, each with its own drift. */
function evaporate(state: BlockDropGame, y: number): void {
  const rng = createRng(state.fx);
  const board = state.rules.board;
  for (let x = rng.int(2); x < POND_W; x += 2) {
    if (state.bubbles.length >= MAX_BUBBLES) return;
    const kind = Math.max(0, board[y * POND_W + x]! - 1);
    const max = 24 + rng.int(18);
    state.bubbles.push({ x: x + 0.5, y: y + 0.5, vy: 0.08 + rng.int(8) / 100, life: max, max, kind });
  }
}

function popup(state: BlockDropGame, x: number, y: number, text: string, tone: Popup['tone']): void {
  state.popups.push({ text, x, y: Math.max(0, Math.min(POND_H - 1, y)), life: 54, max: 54, tone });
  if (state.popups.length > 6) state.popups.shift();
}

/** One step of juice: bubbles rise, popups and banners run down. */
export function tickJuice(state: BlockDropGame): void {
  if (state.bubbles.length > 0) {
    const kept: Bubble[] = [];
    for (const b of state.bubbles) {
      b.y -= b.vy;
      b.life--;
      if (b.life > 0 && b.y > -1) kept.push(b);
    }
    state.bubbles = kept;
  }
  if (state.popups.length > 0) {
    for (const p of state.popups) p.life--;
    state.popups = state.popups.filter((p) => p.life > 0);
  }
  if (state.banner !== null && --state.banner.life <= 0) state.banner = null;
  if (state.glint !== null && --state.glint.life <= 0) state.glint = null;
  if (state.wake !== null && --state.wake.life <= 0) state.wake = null;
}

/**
 * How far the freeze has spread (in cells from where the pond filled) `overFrames` steps after the
 * end. Rendering reads it; it is a pure function of the state.
 */
export function freezeRadius(overFrames: number): number {
  return (overFrames * FREEZE_SPEED) / 2;
}
