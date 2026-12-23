/**
 * Bug Sweeper on the engine: the match state and the pure `step` around the legacy rules (logic.ts).
 *
 * - **Phases**: the difficulty menu, a board in play (ready until the first reveal, then playing),
 *   and the end of a board (cleared or bug hit). A match is any number of boards.
 * - **The layout** of board `round` is a pure function of the match seed, `round`, the difficulty and
 *   the first revealed tile (`bugLayout`): bugs are placed at the first reveal, never in or next to
 *   it, from a stream seeded by `layoutSeed(seed, round)` alone. Cursor walks, flags, timing and
 *   window size never touch it, so a LAN host can send a race's layout as (seed, round, first tile).
 * - **The clock** counts steps while a board is being played and not paused (30 steps a second).
 * - **Clicks** arrive as view coordinates plus the view size; the step resolves them with the same
 *   pure layout the renderer draws with (surface-layout.ts) and the camera kept in the state, so a
 *   replay resolves every click the same way. The camera follows the keyboard cursor and scrolls
 *   with the wheel on boards too big for the view.
 * - **Events**: semantic cues, score at the end of a board, the personal best once, achievements,
 *   and one result per board (win, loss, or abandoned when a board in play is left).
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput, Size } from '../../engine/contracts/index.js';
import { createRng, hash32 } from '../../engine/contracts/index.js';
import { DIFFICULTIES, clearScore, difficultyIndex, lossScore, type SweepDifficulty } from './difficulty.js';
import { COVERED, FLAGGED, REVEALED, activate, chord, flagCount, newBoard, reveal, toggleFlag, type Board } from './logic.js';
import { SWEEP_ID } from './meta.js';
import { buttonAt, clampCamera, followCamera, menuEntryAt, menuLayout, sweepLayout, tileAt, type ButtonId } from './surface-layout.js';

/** Steps per second (meta.simHz). */
export const SIM_HZ = 30;
/** Steps the opening wave of a cascade lasts (cosmetic). */
export const CASCADE_FRAMES = 20;
/** Steps the menu's title takes to settle (cosmetic). */
export const INTRO_FRAMES = 36;
/** Steps over which a lost board shows its bugs, and the win wave runs. */
export const LOSS_ANIM = 36;
export const WIN_ANIM = 45;
/** Steps after a board ends before Enter or a click starts the next one (no accidental restarts). */
export const RETRY_DELAY = 12;
/** The clock stops at 99:59. */
export const MAX_FRAMES = 5999 * SIM_HZ;
/** Rows the wheel scrolls per notch. */
export const WHEEL_ROWS = 3;

/** Cues (namespaced `bug-sweeper/<name>`), plus the hub's pause, resume and menu-move cues. */
export const CUE = Object.freeze({
  start: `${SWEEP_ID}/start`,
  reveal: `${SWEEP_ID}/reveal`,
  cascade: `${SWEEP_ID}/cascade`,
  flag: `${SWEEP_ID}/flag`,
  unflag: `${SWEEP_ID}/unflag`,
  chord: `${SWEEP_ID}/chord`,
  bump: `${SWEEP_ID}/bump`,
  boom: `${SWEEP_ID}/boom`,
  over: `${SWEEP_ID}/over`,
  clear: `${SWEEP_ID}/clear`,
  best: `${SWEEP_ID}/best`,
} as const);

export const CUES = Object.freeze([...Object.values(CUE), 'game.pause', 'game.resume', 'nav.move'] as const);

/** Kit stand-ins until the game has its own sounds. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.start]: 'sfx.countdown',
  [CUE.reveal]: 'sfx.step',
  [CUE.cascade]: 'sfx.coin',
  [CUE.flag]: 'sfx.land',
  [CUE.unflag]: 'sfx.step',
  [CUE.chord]: 'sfx.coin',
  [CUE.bump]: 'ui.error',
  [CUE.boom]: 'sfx.explode',
  [CUE.over]: 'sfx.lose',
  [CUE.clear]: 'sfx.win',
  [CUE.best]: 'sfx.highscore',
} as const);

/** Achievement ids (stored as `bug-sweeper/<id>`). */
export const ACHIEVEMENT = Object.freeze({
  noFlags: 'no-flags',
  expert: 'expert-clear',
  speedy: 'speed-sweep',
  monorepo: 'monorepo-clear',
} as const);
/** Seconds under which a Beginner clear earns `speedy`. */
export const SPEEDY_SECONDS = 15;

export type Dir = 'up' | 'down' | 'left' | 'right';
export type ClickButton = 'left' | 'right' | 'middle';
export type CellOp = 'reveal' | 'flag' | 'chord';

/**
 * What a step can be told:
 * - `move`: the keyboard cursor (in the menu: the highlighted difficulty).
 * - `reveal`, `flag`, `chord`: act on the tile under the cursor (reveal on a number chords).
 *   `reveal` also starts the highlighted difficulty in the menu and the next board after one ends.
 * - `click`: a mouse button at view cell (x, y) in a `vw × vh` view, resolved by the step.
 * - `scroll`: the wheel, in notches (the camera on big boards, the highlight in the menu).
 * - `pick`: start difficulty `diff` (menu digits).
 * - `cell`: an operation on tile `cell` (bots, races, tests).
 * - `pause`, `new`, `menu`: the in-game pause, a fresh board, the difficulty menu.
 */
export type SweepInput =
  | { readonly kind: 'move'; readonly dir: Dir }
  | { readonly kind: 'reveal' }
  | { readonly kind: 'flag' }
  | { readonly kind: 'chord' }
  | { readonly kind: 'click'; readonly x: number; readonly y: number; readonly vw: number; readonly vh: number; readonly button: ClickButton }
  | { readonly kind: 'scroll'; readonly dx: number; readonly dy: number; readonly vw: number; readonly vh: number }
  | { readonly kind: 'pick'; readonly diff: number }
  | { readonly kind: 'cell'; readonly op: CellOp; readonly cell: number }
  | { readonly kind: 'pause' }
  | { readonly kind: 'new' }
  | { readonly kind: 'menu' };

export type Phase = 'menu' | 'play' | 'over';

/** The whole match. Plain data: the host hashes, saves and replays it. */
export interface SweepGame {
  /** Match seed (uint32). */
  readonly seed: number;
  /** An attract-mode match (picker preview): no prompts, never idle. */
  readonly attract: boolean;
  /** Boards started before the current one (-1 before the first). */
  round: number;
  /** Difficulty index (DIFFICULTIES) of the current board. */
  diff: number;
  /** Highlighted menu entry. */
  menuSel: number;
  phase: Phase;
  board: Board;
  /** Keyboard cursor (tile index). */
  cursor: number;
  /** Camera: the top-left visible tile on boards that scroll. */
  camX: number;
  camY: number;
  /** The view size clicks and the camera are resolved against (viewport, `onViewport`, clicks). */
  viewW: number;
  viewH: number;
  /** Clock: steps played on this board (from the first reveal, paused time excluded). */
  frames: number;
  /** Steps since the match began, paused time excluded (cosmetic animation). */
  tick: number;
  /** In-game pause ('p'): the clock stops and the board is hidden. */
  paused: boolean;
  /** Steps since the board ended. */
  overFrames: number;
  /** Steps since the last input applied (bots pace themselves with it). */
  sinceAction: number;
  /** Tiles the last action opened, where it happened, and when (the cascade wave). */
  fresh: number[];
  freshOrigin: number;
  freshTick: number;
  /** On a loss: the other bugs, nearest the hit first (shown one by one). */
  lossOrder: number[];
  /** Best score before this board (GameOpts.best, raised by earlier boards). */
  best: number;
  /** Final score of the board that ended (0 while playing). */
  score: number;
  newBest: boolean;
  /** This board's result has been sent. */
  resultSent: boolean;
  /** Counters of this board. */
  flagsPlaced: number;
  chords: number;
  actions: number;
  musicOn: boolean;
  events: GameEvent[];
}

/** Seed of board `round`'s bug stream. Frozen: changing it changes every replay (bump simAbi). */
export function layoutSeed(seed: number, round: number): number {
  return hash32(`${SWEEP_ID}/layout/${seed >>> 0}/${round}`);
}

/**
 * The bug tiles of board `round` (sorted) when the first reveal is `first`: all a LAN host needs to
 * send, or all a peer needs to rebuild a race's board from (seed, round, difficulty, first tile).
 */
export function bugLayout(seed: number, round: number, diff: number, first: number): number[] {
  const d = DIFFICULTIES[diff]!;
  const b = reveal(newBoard(d.w, d.h, d.bugs), first, rngFor(seed, round));
  const out: number[] = [];
  for (let i = 0; i < b.bug.length; i++) if (b.bug[i]) out.push(i);
  return out;
}

function rngFor(seed: number, round: number): () => number {
  const rng = createRng(layoutSeed(seed, round));
  return () => rng.next();
}

function bestOf(opts: Partial<Pick<GameOpts, 'best'>>): number {
  const b = opts.best;
  return b !== undefined && Number.isFinite(b) && b > 0 ? Math.floor(b) : 0;
}

/** The difficulty `opts.options.difficulty` names (an id or an index), or -1. */
export function chosenDifficulty(options: GameOpts['options'] | undefined): number {
  const v = options?.['difficulty'];
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < DIFFICULTIES.length) return v;
  return difficultyIndex(v);
}

/**
 * A fresh match. Deterministic in `seed`, `opts.best`, `opts.mode`, `opts.options.difficulty` and
 * the starting viewport. With a difficulty option (or in attract mode) the first board starts at
 * once; otherwise the match opens on the difficulty menu.
 */
export function initSweep(seed: number, opts: Partial<Pick<GameOpts, 'best' | 'mode' | 'options' | 'viewport'>>): SweepGame {
  const s = seed >>> 0;
  const attract = opts.mode === 'attract';
  const picked = chosenDifficulty(opts.options);
  const d = DIFFICULTIES[0]!;
  const state: SweepGame = {
    seed: s,
    attract,
    round: -1,
    diff: 0,
    menuSel: 0,
    phase: 'menu',
    board: newBoard(d.w, d.h, d.bugs),
    cursor: 0,
    camX: 0,
    camY: 0,
    viewW: Math.max(1, Math.floor(opts.viewport?.width ?? 80)),
    viewH: Math.max(1, Math.floor(opts.viewport?.height ?? 24)),
    frames: 0,
    tick: 0,
    paused: false,
    overFrames: 0,
    sinceAction: 0,
    fresh: [],
    freshOrigin: -1,
    freshTick: 0,
    lossOrder: [],
    best: bestOf(opts),
    score: 0,
    newBest: false,
    resultSent: false,
    flagsPlaced: 0,
    chords: 0,
    actions: 0,
    musicOn: false,
    events: [],
  };
  if (picked >= 0) startBoard(state, picked, false);
  else if (attract) startBoard(state, s % 3, false);
  return state;
}

/** The difficulty of the current board. */
export function difficultyOf(state: Pick<SweepGame, 'diff'>): SweepDifficulty {
  return DIFFICULTIES[state.diff]!;
}

/** Whole seconds on the clock. */
export function secondsOf(state: Pick<SweepGame, 'frames'>): number {
  return Math.floor(state.frames / SIM_HZ);
}

/** `GameModule.step`: applies the step's inputs in order, then advances one tick unless paused. */
export function stepSweep(state: SweepGame, inputs: readonly SeatInput<SweepInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.calm' });
  }
  for (const si of inputs) {
    if (si.player !== 0) continue;
    applyInput(state, si.input);
    state.sinceAction = 0;
  }
  if (state.paused) return;
  state.tick = Math.min(state.tick + 1, 0x3fffffff);
  if (state.sinceAction < 0xffff) state.sinceAction++;
  if (state.phase === 'play' && state.board.status === 'playing') {
    if (state.frames < MAX_FRAMES) state.frames++;
  } else if (state.phase === 'over') {
    if (state.overFrames < 0xffff) state.overFrames++;
    if (state.board.status === 'lost' && state.overFrames === LOSS_ANIM) state.events.push({ type: 'cue', cue: CUE.over, volume: 0.7 });
  }
}

/** `GameEvents.drain`. */
export function drainSweep(state: SweepGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * `GameModule.idle`: nothing changes without input in the menu (once its title has settled), while paused, before the first
 * reveal (once a cascade has settled) and once an ended board has finished animating. A board in
 * play is never idle: its clock runs. Attract matches never idle (the bot drives them).
 */
export function sweepIdle(state: SweepGame): boolean {
  if (state.paused) return true;
  if (state.attract) return false;
  if (state.phase === 'menu') return state.tick >= INTRO_FRAMES;
  if (state.phase === 'play') return state.board.status === 'ready' && state.tick - state.freshTick > CASCADE_FRAMES;
  return state.overFrames > Math.max(LOSS_ANIM, WIN_ANIM, RETRY_DELAY);
}

/** `GameModule.onViewport` (solo only): clicks and the camera follow the new view size. */
export function sweepViewport(state: SweepGame, size: Size): void {
  state.viewW = Math.max(1, Math.floor(size.width));
  state.viewH = Math.max(1, Math.floor(size.height));
  follow(state);
}

/**
 * Base XP for a result: a clear earns 10 plus a point per 4 bugs on the board and 5 for a new best;
 * a loss earns up to half that in proportion to the board cleared, nothing when only the opening
 * reveal happened; an abandoned board earns nothing (risk R15).
 */
export function sweepXp(result: GameResultEvent): number {
  if (result.outcome === 'abandoned') return 0;
  const stats = result.stats ?? {};
  const d = DIFFICULTIES[stats['difficulty'] ?? 0] ?? DIFFICULTIES[0]!;
  const full = 10 + Math.floor(d.bugs / 4);
  if (result.outcome === 'win') return full + (stats['newBest'] === 1 ? 5 : 0);
  if (result.outcome !== 'loss') return 0;
  if (!((stats['actions'] ?? 0) >= 2)) return 0;
  const cleared = Math.max(0, Math.min(100, stats['cleared'] ?? 0));
  return Math.floor((full * cleared) / 200);
}

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

function applyInput(state: SweepGame, input: SweepInput): void {
  switch (state.phase) {
    case 'menu':
      menuInput(state, input);
      return;
    case 'play':
      playInput(state, input);
      return;
    case 'over':
      overInput(state, input);
      return;
    default:
      return;
  }
}

function menuInput(state: SweepGame, input: SweepInput): void {
  const n = DIFFICULTIES.length;
  switch (input.kind) {
    case 'move':
      if (input.dir === 'up' || input.dir === 'down') {
        state.menuSel = (state.menuSel + (input.dir === 'up' ? n - 1 : 1)) % n;
        state.events.push({ type: 'cue', cue: 'nav.move' });
      }
      return;
    case 'scroll':
      if (input.dy !== 0) {
        state.menuSel = Math.max(0, Math.min(n - 1, state.menuSel + Math.sign(input.dy)));
        state.events.push({ type: 'cue', cue: 'nav.move' });
      }
      return;
    case 'reveal':
      startBoard(state, state.menuSel, true);
      return;
    case 'pick':
      if (Number.isInteger(input.diff) && input.diff >= 0 && input.diff < n) startBoard(state, input.diff, true);
      return;
    case 'click': {
      if (input.button !== 'left') return;
      viewFrom(state, input.vw, input.vh);
      const i = menuEntryAt(menuLayout(state.viewW, state.viewH), input.x, input.y);
      if (i !== undefined) startBoard(state, i, true);
      return;
    }
    default:
      return;
  }
}

function playInput(state: SweepGame, input: SweepInput): void {
  if (state.paused) {
    // While the board is hidden: New and Boards work; any other left click resumes;
    // nothing else touches the board.
    if (input.kind === 'click' && input.button === 'left') {
      viewFrom(state, input.vw, input.vh);
      const btn = buttonAt(sweepLayout(state.viewW, state.viewH, state.board.w, state.board.h), input.x, input.y);
      if (btn !== undefined) pressButton(state, btn);
      else togglePause(state);
    } else if (input.kind === 'pause') togglePause(state);
    else if (input.kind === 'new') newBoard_(state);
    else if (input.kind === 'menu') toMenu(state);
    return;
  }
  const b = state.board;
  switch (input.kind) {
    case 'move': {
      const x = state.cursor % b.w;
      const y = Math.floor(state.cursor / b.w);
      const nx = input.dir === 'left' ? Math.max(0, x - 1) : input.dir === 'right' ? Math.min(b.w - 1, x + 1) : x;
      const ny = input.dir === 'up' ? Math.max(0, y - 1) : input.dir === 'down' ? Math.min(b.h - 1, y + 1) : y;
      state.cursor = ny * b.w + nx;
      follow(state);
      return;
    }
    case 'reveal':
      act(state, state.cursor, 'reveal');
      return;
    case 'flag':
      act(state, state.cursor, 'flag');
      return;
    case 'chord':
      act(state, state.cursor, 'chord');
      return;
    case 'cell':
      if (!Number.isInteger(input.cell) || input.cell < 0 || input.cell >= b.w * b.h) return;
      state.cursor = input.cell;
      follow(state);
      act(state, input.cell, input.op);
      return;
    case 'click': {
      viewFrom(state, input.vw, input.vh);
      const lay = sweepLayout(state.viewW, state.viewH, b.w, b.h);
      if (input.button === 'left') {
        const btn = buttonAt(lay, input.x, input.y);
        if (btn !== undefined) {
          pressButton(state, btn);
          return;
        }
      }
      const cam = clampCamera(lay, b.w, b.h, state.camX, state.camY);
      const t = tileAt(lay, cam, input.x, input.y);
      if (t === undefined) return;
      const cell = t[1] * b.w + t[0];
      state.cursor = cell;
      const st = b.state[cell];
      const op: CellOp = input.button === 'left' ? 'reveal' : input.button === 'middle' ? 'chord' : st === REVEALED ? 'chord' : 'flag';
      act(state, cell, op);
      return;
    }
    case 'scroll': {
      viewFrom(state, input.vw, input.vh);
      const lay = sweepLayout(state.viewW, state.viewH, b.w, b.h);
      const cam = clampCamera(lay, b.w, b.h, state.camX + clampInt(input.dx, -50, 50) * WHEEL_ROWS, state.camY + clampInt(input.dy, -50, 50) * WHEEL_ROWS);
      state.camX = cam.x;
      state.camY = cam.y;
      return;
    }
    case 'pause':
      togglePause(state);
      return;
    case 'new':
      newBoard_(state);
      return;
    case 'menu':
      toMenu(state);
      return;
    default:
      return;
  }
}

function overInput(state: SweepGame, input: SweepInput): void {
  const ready = state.overFrames >= RETRY_DELAY;
  switch (input.kind) {
    case 'reveal':
    case 'new':
      if (ready) newBoard_(state);
      return;
    case 'menu':
      toMenu(state);
      return;
    case 'click': {
      if (input.button !== 'left') return;
      viewFrom(state, input.vw, input.vh);
      const lay = sweepLayout(state.viewW, state.viewH, state.board.w, state.board.h);
      const btn = buttonAt(lay, input.x, input.y);
      if (btn === 'menu') toMenu(state);
      else if (ready) newBoard_(state);
      return;
    }
    case 'scroll': {
      viewFrom(state, input.vw, input.vh);
      const b = state.board;
      const lay = sweepLayout(state.viewW, state.viewH, b.w, b.h);
      const cam = clampCamera(lay, b.w, b.h, state.camX + clampInt(input.dx, -50, 50) * WHEEL_ROWS, state.camY + clampInt(input.dy, -50, 50) * WHEEL_ROWS);
      state.camX = cam.x;
      state.camY = cam.y;
      return;
    }
    default:
      return;
  }
}

function pressButton(state: SweepGame, btn: ButtonId): void {
  if (btn === 'new') newBoard_(state);
  else toMenu(state);
}

function clampInt(v: number, min: number, max: number): number {
  return Number.isFinite(v) ? Math.max(min, Math.min(max, Math.trunc(v))) : 0;
}

/** Takes a click's view size as the current one (it is the size the player clicked in). */
function viewFrom(state: SweepGame, vw: number, vh: number): void {
  const w = clampInt(vw, 1, 4096);
  const h = clampInt(vh, 1, 4096);
  if (w === state.viewW && h === state.viewH) return;
  state.viewW = w;
  state.viewH = h;
  follow(state);
}

/** Keeps the cursor inside the camera (no-op on boards that fit). */
function follow(state: SweepGame): void {
  const b = state.board;
  const lay = sweepLayout(state.viewW, state.viewH, b.w, b.h);
  const cam = followCamera(lay, b.w, b.h, state.camX, state.camY, state.cursor % b.w, Math.floor(state.cursor / b.w));
  state.camX = cam.x;
  state.camY = cam.y;
}

function togglePause(state: SweepGame): void {
  if (state.phase !== 'play' || state.board.status !== 'playing') return;
  state.paused = !state.paused;
  state.events.push({ type: 'cue', cue: state.paused ? 'game.pause' : 'game.resume' });
}

// ─── Boards ──────────────────────────────────────────────────────────────────────────────────────

/** Starts a fresh board of difficulty `diff` (the next round). */
function startBoard(state: SweepGame, diff: number, cue: boolean): void {
  const d = DIFFICULTIES[diff]!;
  state.round++;
  state.diff = diff;
  state.menuSel = diff;
  state.phase = 'play';
  state.board = newBoard(d.w, d.h, d.bugs);
  state.cursor = Math.floor(d.h / 2) * d.w + Math.floor(d.w / 2);
  state.camX = 0;
  state.camY = 0;
  follow(state);
  state.frames = 0;
  state.paused = false;
  state.overFrames = 0;
  state.fresh = [];
  state.freshOrigin = -1;
  state.freshTick = state.tick - CASCADE_FRAMES - 1;
  state.lossOrder = [];
  state.score = 0;
  state.newBest = false;
  state.resultSent = false;
  state.flagsPlaced = 0;
  state.chords = 0;
  state.actions = 0;
  if (cue) state.events.push({ type: 'cue', cue: 'nav.move' });
}

/** Leaves the current board (reporting it as abandoned when it was being played) for a new one. */
function newBoard_(state: SweepGame): void {
  abandon(state);
  state.best = Math.max(state.best, state.score);
  startBoard(state, state.diff, false);
}

function toMenu(state: SweepGame): void {
  abandon(state);
  state.best = Math.max(state.best, state.score);
  state.phase = 'menu';
  state.paused = false;
  state.menuSel = state.diff;
  state.events.push({ type: 'cue', cue: 'nav.move' });
}

function abandon(state: SweepGame): void {
  if (state.phase !== 'play' || state.board.status !== 'playing' || state.resultSent) return;
  state.resultSent = true;
  state.events.push({ type: 'result', outcome: 'abandoned', scores: [0], stats: statsOf(state, 0) });
}

/** One operation on tile `cell`: the rules from logic.ts, then cues, the clock and the end. */
function act(state: SweepGame, cell: number, op: CellOp): void {
  const before = state.board;
  if (before.status === 'won' || before.status === 'lost') return;
  const st = before.state[cell];
  let after: Board;
  if (op === 'flag' && st !== REVEALED) after = toggleFlag(before, cell);
  else if (op === 'chord' || (op === 'flag' && st === REVEALED)) after = chord(before, cell);
  else after = activate(before, cell, rngFor(state.seed, state.round));
  state.actions = Math.min(state.actions + 1, 0xffffff);
  if (after === before) {
    // Nothing to do here: a flagged tile, an unsatisfied chord, an empty revealed tile.
    if (st === FLAGGED || (st === REVEALED && before.adj[cell]! > 0)) state.events.push({ type: 'cue', cue: CUE.bump, volume: 0.5 });
    return;
  }
  state.board = after;
  const pan = after.w > 1 ? ((cell % after.w) / (after.w - 1)) * 1.2 - 0.6 : 0;
  if (before.status === 'ready' && after.status !== 'ready') {
    state.events.push({ type: 'cue', cue: CUE.start }, { type: 'stat', key: 'boards', delta: 1 });
  }
  if (op === 'flag' && st !== REVEALED) {
    const placed = after.state[cell] === FLAGGED;
    if (placed) state.flagsPlaced++;
    state.events.push({ type: 'cue', cue: placed ? CUE.flag : CUE.unflag, pan });
    return;
  }
  const opened = after.opened - before.opened;
  const isChord = st === REVEALED;
  if (isChord) state.chords++;
  if (opened > 0) {
    const fresh: number[] = [];
    for (let i = 0; i < after.state.length; i++) if (after.state[i] === REVEALED && before.state[i] !== REVEALED && !after.bug[i]) fresh.push(i);
    state.fresh = fresh;
    state.freshOrigin = cell;
    state.freshTick = state.tick;
    if (isChord) state.events.push({ type: 'cue', cue: CUE.chord, pan });
    else if (opened > 1) state.events.push({ type: 'cue', cue: CUE.cascade, pan, volume: Math.min(1, 0.5 + opened / 60) });
    else state.events.push({ type: 'cue', cue: CUE.reveal, pan, pitch: Math.min(8, after.adj[cell] ?? 0) });
    state.events.push({ type: 'stat', key: 'tiles', delta: opened });
  }
  if (after.status === 'lost') lose(state);
  else if (after.status === 'won') win(state);
}

function statsOf(state: SweepGame, score: number): Record<string, number> {
  const b = state.board;
  const safe = b.w * b.h - b.bugCount;
  return {
    difficulty: state.diff,
    seconds: secondsOf(state),
    cleared: Math.floor((100 * b.opened) / safe),
    flags: state.flagsPlaced,
    chords: state.chords,
    actions: state.actions,
    newBest: state.newBest ? 1 : 0,
    score,
  };
}

/** The board's final score; a clear over the best so far is a new best (a loss never is). */
function endScore(state: SweepGame, score: number, cleared: boolean): void {
  state.score = score;
  state.events.push({ type: 'score', player: 0, score });
  if (cleared && score > state.best) {
    state.newBest = true;
    if (state.best > 0) {
      state.events.push({ type: 'cue', cue: CUE.best }, { type: 'stat', key: 'new-best', delta: 1 }, { type: 'best', player: 0, score, previous: state.best });
    }
  }
}

function lose(state: SweepGame): void {
  const b = state.board;
  state.phase = 'over';
  state.overFrames = 0;
  state.paused = false;
  state.lossOrder = lossOrderOf(b);
  state.events.push({ type: 'cue', cue: CUE.boom, pan: b.w > 1 ? ((b.hit % b.w) / (b.w - 1)) * 1.2 - 0.6 : 0 });
  endScore(state, lossScore(difficultyOf(state), b.opened), false);
  state.resultSent = true;
  state.events.push({ type: 'stat', key: 'losses', delta: 1 }, { type: 'result', outcome: 'loss', scores: [state.score], stats: statsOf(state, state.score) });
}

function win(state: SweepGame): void {
  const d = difficultyOf(state);
  state.phase = 'over';
  state.overFrames = 0;
  state.paused = false;
  state.events.push({ type: 'cue', cue: CUE.clear });
  const secs = Math.max(1, secondsOf(state));
  endScore(state, clearScore(d, secs), true);
  state.events.push({ type: 'stat', key: 'clears', delta: 1 });
  if (state.flagsPlaced === 0) state.events.push({ type: 'achievement', id: ACHIEVEMENT.noFlags });
  if (d.id === 'expert') state.events.push({ type: 'achievement', id: ACHIEVEMENT.expert });
  if (d.id === 'monorepo') state.events.push({ type: 'achievement', id: ACHIEVEMENT.monorepo });
  if (d.id === 'beginner' && secondsOf(state) < SPEEDY_SECONDS) state.events.push({ type: 'achievement', id: ACHIEVEMENT.speedy });
  state.resultSent = true;
  state.events.push({ type: 'result', outcome: 'win', scores: [state.score], stats: statsOf(state, state.score) });
}

/** The bugs other than the hit one, nearest first (squared distance, then index: exact everywhere). */
export function lossOrderOf(b: Board): number[] {
  const hx = b.hit % b.w;
  const hy = Math.floor(b.hit / b.w);
  const out: number[] = [];
  for (let i = 0; i < b.bug.length; i++) if (b.bug[i] && i !== b.hit) out.push(i);
  const d = (i: number): number => ((i % b.w) - hx) ** 2 + (Math.floor(i / b.w) - hy) ** 2;
  return out.sort((p, q) => d(p) - d(q) || p - q);
}

/** Bugs not yet flagged (negative when there are more flags than bugs). */
export function bugsLeft(state: Pick<SweepGame, 'board'>): number {
  return state.board.bugCount - flagCount(state.board);
}

/** Share of the safe tiles opened, 0..1. */
export function clearedOf(state: Pick<SweepGame, 'board'>): number {
  const b = state.board;
  return b.opened / Math.max(1, b.w * b.h - b.bugCount);
}

export { COVERED, FLAGGED, REVEALED };
