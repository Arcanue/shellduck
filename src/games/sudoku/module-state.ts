/**
 * Sudoku on the engine: the match state and the pure `step` around the legacy rules (logic.ts) and
 * the seeded generator (generator.ts).
 *
 * - **Phases**: the difficulty menu, a puzzle in play, and a solved puzzle. A match is any number of
 *   puzzles.
 * - **The puzzle** of board `round` is a pure function of the match seed, `round` and the difficulty
 *   (`puzzleFor`), generated under a solver-node budget rather than a clock, so the same seed is the
 *   same puzzle on every machine.
 * - **Entering**: a digit fills the cursor cell (or toggles a pencil mark in notes mode); placing a
 *   digit clears the marks it rules out in the cell's row, column and box. A digit that differs from
 *   the solution is a mistake; mistakes (and duplicate digits) are marked or not by a setting.
 *   Givens and hinted cells are locked. Undo walks back entries, erases and marks (not hints).
 * - **Hints** are a countable resource per puzzle (`hintsLeft`, from the difficulty or the `hints`
 *   option, the duck's hint tokens later): a hint writes the right digit into the cursor cell, or the
 *   next open cell after it when the cursor's cell is locked or already right, and locks it.
 * - **The clock** counts steps while a puzzle is being played and not paused (30 steps a second);
 *   the in-game pause hides the grid, so it gives no free thinking time.
 * - **Clicks** arrive as view coordinates plus the view size; the step resolves them with the same
 *   pure layout the renderer draws with (surface-layout.ts), so a replay resolves every click the
 *   same way.
 * - **Events**: semantic cues, the score when a puzzle is solved, the personal best once,
 *   achievements, and one result per puzzle (win, or abandoned when a puzzle in play is left).
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput, Size } from '../../engine/contracts/index.js';
import { puzzleFor } from './generator.js';
import { DIFFICULTIES, PEERS, type Difficulty } from './logic.js';
import { SUDOKU_ID } from './meta.js';
import { buttonAt, cellAt, menuEntryAt, menuLayout, padAt, sudokuLayout, type ButtonId } from './surface-layout.js';

/** Steps per second (meta.simHz). */
export const SIM_HZ = 30;
/** Steps a completed row, column, box or digit glows (cosmetic). */
export const FLASH_FRAMES = 24;
/** Steps the menu's title takes to settle (cosmetic). */
export const INTRO_FRAMES = 36;
/** Steps the solved celebration runs. */
export const WIN_ANIM = 60;
/** Steps after a puzzle is solved before Enter or a click starts the next one. */
export const RETRY_DELAY = 15;
/** Steps a status message stays. */
export const MSG_FRAMES = 90;
/** The clock stops at 99:59. */
export const MAX_FRAMES = 5999 * SIM_HZ;
/** Undo entries kept. */
export const UNDO_LIMIT = 200;
/** Hints per puzzle by difficulty, when the `hints` option does not say. */
export const DEFAULT_HINTS: readonly number[] = Object.freeze([5, 4, 3, 3]);
/** Most hints a puzzle may be given. */
export const MAX_HINTS = 9;
/** Points per difficulty for a solve, and the par time in seconds (beating par adds a point a second). */
export const BASE_SCORE: readonly number[] = Object.freeze([100, 200, 300, 400]);
export const PAR_SECONDS: readonly number[] = Object.freeze([480, 720, 960, 1200]);
/** What each hint and each mistake costs. */
export const HINT_COST = 25;
export const MISTAKE_COST = 10;

/** Cues (namespaced `sudoku/<name>`), plus the hub's pause, resume and menu-move cues. */
export const CUE = Object.freeze({
  start: `${SUDOKU_ID}/start`,
  place: `${SUDOKU_ID}/place`,
  note: `${SUDOKU_ID}/note`,
  erase: `${SUDOKU_ID}/erase`,
  wrong: `${SUDOKU_ID}/wrong`,
  unit: `${SUDOKU_ID}/unit`,
  hint: `${SUDOKU_ID}/hint`,
  undo: `${SUDOKU_ID}/undo`,
  bump: `${SUDOKU_ID}/bump`,
  solved: `${SUDOKU_ID}/solved`,
  best: `${SUDOKU_ID}/best`,
} as const);

export const CUES = Object.freeze([...Object.values(CUE), 'game.pause', 'game.resume', 'nav.move', 'ui.toggle'] as const);

/** Kit stand-ins until the game has its own sounds. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.start]: 'sfx.countdown',
  [CUE.place]: 'sfx.step',
  [CUE.note]: 'sfx.land',
  [CUE.erase]: 'sfx.step',
  [CUE.wrong]: 'ui.error',
  [CUE.unit]: 'sfx.coin',
  [CUE.hint]: 'sfx.powerup',
  [CUE.undo]: 'ui.back',
  [CUE.bump]: 'ui.error',
  [CUE.solved]: 'sfx.win',
  [CUE.best]: 'sfx.highscore',
} as const);

/** Achievement ids (stored as `sudoku/<id>`). */
export const ACHIEVEMENT = Object.freeze({
  clean: 'clean-board',
  flawless: 'flawless',
  expert: 'expert-solve',
  speedy: 'quick-solve',
} as const);
/** Seconds under which an Easy solve earns `speedy`. */
export const SPEEDY_SECONDS = 240;

export type Dir = 'up' | 'down' | 'left' | 'right';
export type ClickButton = 'left' | 'right' | 'middle';

/**
 * What a step can be told:
 * - `move`: the cursor (in the menu: the highlighted difficulty).
 * - `select`: put the cursor on cell `cell` (bots, races, tests).
 * - `digit`: fill the cursor cell with `d`, or toggle the mark `d` in notes mode (menu: pick 1-4).
 * - `note`: toggle the pencil mark `d` in the cursor cell whatever the mode.
 * - `clear`, `hint`, `undo`, `notes` (the mode), `mistakes` (show or hide).
 * - `confirm`: start the highlighted difficulty in the menu, the next puzzle once one is solved.
 * - `click`: a mouse button at view cell (x, y) in a `vw × vh` view, resolved by the step.
 * - `pick`: start difficulty `diff`.
 * - `pause`, `new`, `menu`: the in-game pause, a fresh puzzle, the difficulty menu.
 */
export type SudokuInput =
  | { readonly kind: 'move'; readonly dir: Dir }
  | { readonly kind: 'select'; readonly cell: number }
  | { readonly kind: 'digit'; readonly d: number }
  | { readonly kind: 'note'; readonly d: number }
  | { readonly kind: 'clear' }
  | { readonly kind: 'hint' }
  | { readonly kind: 'undo' }
  | { readonly kind: 'notes' }
  | { readonly kind: 'mistakes' }
  | { readonly kind: 'confirm' }
  | { readonly kind: 'click'; readonly x: number; readonly y: number; readonly vw: number; readonly vh: number; readonly button: ClickButton }
  | { readonly kind: 'pick'; readonly diff: number }
  | { readonly kind: 'pause' }
  | { readonly kind: 'new' }
  | { readonly kind: 'menu' };

export type Phase = 'menu' | 'play' | 'over';

/** Status messages (the renderer words them). */
export type MsgId = '' | 'locked' | 'no-hints' | 'nothing-to-undo' | 'full-wrong' | 'unit' | 'hint' | 'notes-on' | 'notes-off' | 'shown' | 'hidden';

/** A completed unit glowing: 0-8 rows, 9-17 columns, 18-26 boxes, 27-35 all of a digit. */
export interface Flash {
  readonly unit: number;
  readonly tick: number;
  readonly origin: number;
}

/** The whole match. Plain data: the host hashes, saves and replays it. */
export interface SudokuGame {
  /** Match seed (uint32). */
  readonly seed: number;
  /** An attract-mode match (picker preview): no prompts, never idle. */
  readonly attract: boolean;
  /** Puzzles started before the current one (-1 before the first). */
  round: number;
  /** Difficulty index (DIFFICULTIES) of the current puzzle. */
  diff: number;
  /** Highlighted menu entry. */
  menuSel: number;
  phase: Phase;
  /** The puzzle: givens (0 = open), the solution, and what the player has. */
  given: number[];
  solution: number[];
  values: number[];
  /** Pencil marks per cell: bit d set = mark d. */
  notes: number[];
  /** Cells a hint filled (locked like givens). */
  hinted: boolean[];
  clues: number;
  cursor: number;
  notesMode: boolean;
  /** Mark wrong digits and duplicates (the setting; `mistakes` toggles it). */
  showMistakes: boolean;
  mistakes: number;
  hintsLeft: number;
  hintsUsed: number;
  /** Undo entries: each a flat list of (cell, value, marks) triples as they were before. */
  undo: number[][];
  /** Clock: steps played on this puzzle (paused time excluded). */
  frames: number;
  /** Steps since the match began, paused time excluded (cosmetic animation). */
  tick: number;
  paused: boolean;
  /** Steps since the puzzle was solved. */
  overFrames: number;
  /** Steps since the last input applied (bots pace themselves with it). */
  sinceAction: number;
  flashes: Flash[];
  msg: MsgId;
  /** What `msg` names (a unit for 'unit'). */
  msgArg: number;
  msgTick: number;
  /** Best score before this puzzle (GameOpts.best, raised by earlier puzzles). */
  best: number;
  /** Final score of the solved puzzle (0 while playing). */
  score: number;
  newBest: boolean;
  resultSent: boolean;
  /** Entries made on this puzzle (digits, marks, erases). */
  actions: number;
  /** The `hints` option, when it set the hint count. */
  readonly hintOption: number;
  musicOn: boolean;
  /** The view size clicks are resolved against (viewport, `onViewport`, clicks). */
  viewW: number;
  viewH: number;
  events: GameEvent[];
}

function bestOf(opts: Partial<Pick<GameOpts, 'best'>>): number {
  const b = opts.best;
  return b !== undefined && Number.isFinite(b) && b > 0 ? Math.floor(b) : 0;
}

/** The difficulty `options.difficulty` names (an id or an index), or -1. */
export function chosenDifficulty(options: GameOpts['options'] | undefined): number {
  const v = options?.['difficulty'];
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < DIFFICULTIES.length) return v;
  return typeof v === 'string' ? DIFFICULTIES.findIndex((d) => d.id === v) : -1;
}

/** The `hints` option (0..MAX_HINTS), or -1 when unset. */
function hintOptionOf(options: GameOpts['options'] | undefined): number {
  const v = options?.['hints'];
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? Math.min(MAX_HINTS, v) : -1;
}

/** The `mistakes` option: 'hide' (or false) hides them; anything else shows them. */
function showMistakesOf(options: GameOpts['options'] | undefined): boolean {
  const v = options?.['mistakes'];
  return !(v === 'hide' || v === false);
}

const zeros = (): number[] => new Array<number>(81).fill(0);

/**
 * A fresh match. Deterministic in `seed`, `opts.best`, `opts.mode`, `opts.options` (difficulty,
 * hints, mistakes) and the starting viewport. With a difficulty option (or in attract mode) the first
 * puzzle starts at once; otherwise the match opens on the difficulty menu.
 */
export function initSudoku(seed: number, opts: Partial<Pick<GameOpts, 'best' | 'mode' | 'options' | 'viewport'>>): SudokuGame {
  const s = seed >>> 0;
  const attract = opts.mode === 'attract';
  const picked = chosenDifficulty(opts.options);
  const state: SudokuGame = {
    seed: s,
    attract,
    round: -1,
    diff: 0,
    menuSel: 0,
    phase: 'menu',
    given: zeros(),
    solution: zeros(),
    values: zeros(),
    notes: zeros(),
    hinted: new Array<boolean>(81).fill(false),
    clues: 0,
    cursor: 40,
    notesMode: false,
    showMistakes: showMistakesOf(opts.options),
    mistakes: 0,
    hintsLeft: 0,
    hintsUsed: 0,
    undo: [],
    frames: 0,
    tick: 0,
    paused: false,
    overFrames: 0,
    sinceAction: 0,
    flashes: [],
    msg: '',
    msgArg: 0,
    msgTick: 0,
    best: bestOf(opts),
    score: 0,
    newBest: false,
    resultSent: false,
    actions: 0,
    hintOption: hintOptionOf(opts.options),
    musicOn: false,
    viewW: Math.max(1, Math.floor(opts.viewport?.width ?? 80)),
    viewH: Math.max(1, Math.floor(opts.viewport?.height ?? 24)),
    events: [],
  };
  if (picked >= 0) startPuzzle(state, picked, false);
  else if (attract) startPuzzle(state, 0, false);
  return state;
}

/** The difficulty id of the current puzzle. */
export function difficultyOf(state: Pick<SudokuGame, 'diff'>): (typeof DIFFICULTIES)[number] {
  return DIFFICULTIES[state.diff] ?? DIFFICULTIES[0]!;
}

/** Whole seconds on the clock. */
export function secondsOf(state: Pick<SudokuGame, 'frames'>): number {
  return Math.floor(state.frames / SIM_HZ);
}

/** True when cell `i` cannot be changed (a given or a hinted cell). */
export function isLocked(state: Pick<SudokuGame, 'given' | 'hinted'>, i: number): boolean {
  return state.given[i]! > 0 || state.hinted[i] === true;
}

/** Filled cells (givens included). */
export function filledOf(state: Pick<SudokuGame, 'values'>): number {
  let n = 0;
  for (const v of state.values) if (v > 0) n++;
  return n;
}

/** `GameModule.step`: applies the step's inputs in order, then advances one tick unless paused. */
export function stepSudoku(state: SudokuGame, inputs: readonly SeatInput<SudokuInput>[]): void {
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
  if (state.flashes.length > 0 && state.tick - state.flashes[0]!.tick > FLASH_FRAMES + 20) state.flashes = state.flashes.filter((f) => state.tick - f.tick <= FLASH_FRAMES + 20);
  if (state.msg !== '' && state.tick - state.msgTick > MSG_FRAMES) state.msg = '';
  if (state.phase === 'play') {
    if (state.frames < MAX_FRAMES) state.frames++;
  } else if (state.phase === 'over') {
    if (state.overFrames < 0xffff) state.overFrames++;
  }
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/** `GameEvents.drain`. */
export function drainSudoku(state: SudokuGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

/**
 * `GameModule.idle`: nothing changes without input in the menu once its title has settled, while paused, and once a solved
 * puzzle has finished celebrating. A puzzle in play is never idle: its clock runs. Attract matches
 * never idle (the bot drives them).
 */
export function sudokuIdle(state: SudokuGame): boolean {
  if (state.paused) return true;
  if (state.attract) return false;
  if (state.phase === 'menu') return state.msg === '' && state.tick >= INTRO_FRAMES;
  if (state.phase === 'play') return false;
  return state.overFrames > Math.max(WIN_ANIM, RETRY_DELAY, FLASH_FRAMES + 20) && state.msg === '';
}

/** `GameModule.onViewport` (solo only): clicks follow the new view size. */
export function sudokuViewport(state: SudokuGame, size: Size): void {
  state.viewW = Math.max(1, Math.floor(size.width));
  state.viewH = Math.max(1, Math.floor(size.height));
}

/**
 * Base XP for a result: a solve earns 10, 5 more per difficulty step, 5 for a new best and 3 for a
 * solve without hints; an abandoned puzzle earns nothing (risk R15).
 */
export function sudokuXp(result: GameResultEvent): number {
  if (result.outcome !== 'win') return 0;
  const stats = result.stats ?? {};
  const diff = Math.max(0, Math.min(DIFFICULTIES.length - 1, stats['difficulty'] ?? 0));
  return 10 + 5 * diff + (stats['newBest'] === 1 ? 5 : 0) + ((stats['hints'] ?? 1) === 0 ? 3 : 0);
}

/** The score of a solve: base by difficulty, a point per second under par, less hints and mistakes. */
export function solveScore(diff: number, seconds: number, hints: number, mistakes: number): number {
  const base = BASE_SCORE[diff] ?? BASE_SCORE[0]!;
  const par = PAR_SECONDS[diff] ?? PAR_SECONDS[0]!;
  return Math.max(10, base + Math.max(0, par - seconds) - HINT_COST * hints - MISTAKE_COST * mistakes);
}

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

function applyInput(state: SudokuGame, input: SudokuInput): void {
  if (state.phase === 'menu') menuInput(state, input);
  else if (state.phase === 'play') playInput(state, input);
  else overInput(state, input);
}

function menuInput(state: SudokuGame, input: SudokuInput): void {
  const n = DIFFICULTIES.length;
  switch (input.kind) {
    case 'move':
      if (input.dir === 'up' || input.dir === 'down') {
        state.menuSel = (state.menuSel + (input.dir === 'up' ? n - 1 : 1)) % n;
        state.events.push({ type: 'cue', cue: 'nav.move' });
      }
      return;
    case 'confirm':
      startPuzzle(state, state.menuSel, true);
      return;
    case 'digit':
    case 'pick': {
      const i = input.kind === 'digit' ? input.d - 1 : input.diff;
      if (Number.isInteger(i) && i >= 0 && i < n) startPuzzle(state, i, true);
      return;
    }
    case 'click': {
      if (input.button !== 'left') return;
      viewFrom(state, input.vw, input.vh);
      const i = menuEntryAt(menuLayout(state.viewW, state.viewH), input.x, input.y);
      if (i !== undefined) startPuzzle(state, i, true);
      return;
    }
    default:
      return;
  }
}

function playInput(state: SudokuGame, input: SudokuInput): void {
  if (state.paused) {
    // While the grid is hidden: New and Levels work; any other left
    // click resumes; nothing else touches the puzzle.
    if (input.kind === 'click' && input.button === 'left') {
      viewFrom(state, input.vw, input.vh);
      const btn = buttonAt(sudokuLayout(state.viewW, state.viewH), input.x, input.y);
      if (btn === 'new' || btn === 'menu') pressButton(state, btn);
      else togglePause(state);
    } else if (input.kind === 'pause') togglePause(state);
    else if (input.kind === 'new') newPuzzle(state);
    else if (input.kind === 'menu') toMenu(state);
    return;
  }
  switch (input.kind) {
    case 'move': {
      const r = Math.floor(state.cursor / 9);
      const c = state.cursor % 9;
      if (input.dir === 'up') state.cursor = ((r + 8) % 9) * 9 + c;
      else if (input.dir === 'down') state.cursor = ((r + 1) % 9) * 9 + c;
      else if (input.dir === 'left') state.cursor = r * 9 + ((c + 8) % 9);
      else state.cursor = r * 9 + ((c + 1) % 9);
      return;
    }
    case 'select':
      if (Number.isInteger(input.cell) && input.cell >= 0 && input.cell < 81) state.cursor = input.cell;
      return;
    case 'digit':
      if (validDigit(input.d)) (state.notesMode ? toggleNote : fill)(state, input.d);
      return;
    case 'note':
      if (validDigit(input.d)) toggleNote(state, input.d);
      return;
    case 'clear':
      clear(state);
      return;
    case 'hint':
      hint(state);
      return;
    case 'undo':
      undo(state);
      return;
    case 'notes':
      state.notesMode = !state.notesMode;
      say(state, state.notesMode ? 'notes-on' : 'notes-off');
      state.events.push({ type: 'cue', cue: 'ui.toggle' });
      return;
    case 'mistakes':
      toggleMistakes(state);
      return;
    case 'click':
      click(state, input);
      return;
    case 'pause':
      togglePause(state);
      return;
    case 'new':
      newPuzzle(state);
      return;
    case 'menu':
      toMenu(state);
      return;
    default:
      return;
  }
}

function overInput(state: SudokuGame, input: SudokuInput): void {
  const ready = state.overFrames >= RETRY_DELAY;
  switch (input.kind) {
    case 'confirm':
    case 'new':
      if (ready) newPuzzle(state);
      return;
    case 'menu':
      toMenu(state);
      return;
    case 'mistakes':
      toggleMistakes(state);
      return;
    case 'click': {
      if (input.button !== 'left') return;
      viewFrom(state, input.vw, input.vh);
      const btn = buttonAt(sudokuLayout(state.viewW, state.viewH), input.x, input.y);
      if (btn === 'menu') toMenu(state);
      else if (ready && (btn === undefined || btn === 'new')) newPuzzle(state);
      return;
    }
    default:
      return;
  }
}

const validDigit = (d: number): boolean => Number.isInteger(d) && d >= 1 && d <= 9;

function click(state: SudokuGame, input: Extract<SudokuInput, { kind: 'click' }>): void {
  viewFrom(state, input.vw, input.vh);
  const lay = sudokuLayout(state.viewW, state.viewH);
  const d = padAt(lay, input.x, input.y);
  if (d !== undefined) {
    // Left places (a mark in notes mode); right and middle always toggle a mark.
    if (input.button === 'left') (state.notesMode ? toggleNote : fill)(state, d);
    else toggleNote(state, d);
    return;
  }
  const cell = cellAt(lay, input.x, input.y);
  if (cell !== undefined) {
    state.cursor = cell;
    if (input.button === 'right') clear(state);
    return;
  }
  if (input.button !== 'left') return;
  const btn = buttonAt(lay, input.x, input.y);
  if (btn !== undefined) pressButton(state, btn);
}

function pressButton(state: SudokuGame, btn: ButtonId): void {
  switch (btn) {
    case 'notes':
      playInput(state, { kind: 'notes' });
      return;
    case 'erase':
      clear(state);
      return;
    case 'hint':
      hint(state);
      return;
    case 'undo':
      undo(state);
      return;
    case 'errors':
      toggleMistakes(state);
      return;
    case 'new':
      newPuzzle(state);
      return;
    case 'menu':
      toMenu(state);
      return;
  }
}

function clampInt(v: number, min: number, max: number): number {
  return Number.isFinite(v) ? Math.max(min, Math.min(max, Math.trunc(v))) : min;
}

/** Takes a click's view size as the current one (it is the size the player clicked in). */
function viewFrom(state: SudokuGame, vw: number, vh: number): void {
  state.viewW = clampInt(vw, 1, 4096);
  state.viewH = clampInt(vh, 1, 4096);
}

function togglePause(state: SudokuGame): void {
  if (state.phase !== 'play') return;
  state.paused = !state.paused;
  state.events.push({ type: 'cue', cue: state.paused ? 'game.pause' : 'game.resume' });
}

function toggleMistakes(state: SudokuGame): void {
  state.showMistakes = !state.showMistakes;
  say(state, state.showMistakes ? 'shown' : 'hidden');
  state.events.push({ type: 'cue', cue: 'ui.toggle' });
}

function say(state: SudokuGame, msg: MsgId, arg = 0): void {
  state.msg = msg;
  state.msgArg = arg;
  state.msgTick = state.tick;
}

function bump(state: SudokuGame, msg: MsgId): void {
  say(state, msg);
  state.events.push({ type: 'cue', cue: CUE.bump, volume: 0.5 });
}

// ─── Entering ────────────────────────────────────────────────────────────────────────────────────

/** Records cells as they are now, as one undo entry. */
function remember(state: SudokuGame, cells: readonly number[]): void {
  const entry: number[] = [];
  for (const i of cells) entry.push(i, state.values[i]!, state.notes[i]!);
  state.undo.push(entry);
  if (state.undo.length > UNDO_LIMIT) state.undo.splice(0, state.undo.length - UNDO_LIMIT);
}

/** Peers whose marks include `d` (placing `d` in `i` clears them). */
function peersMarked(state: SudokuGame, i: number, d: number): number[] {
  const bit = 1 << d;
  return PEERS[i]!.filter((p) => (state.notes[p]! & bit) !== 0);
}

function fill(state: SudokuGame, d: number): void {
  const i = state.cursor;
  if (isLocked(state, i)) {
    bump(state, 'locked');
    return;
  }
  state.actions = Math.min(state.actions + 1, 0xffffff);
  const pan = ((i % 9) / 8) * 1.2 - 0.6;
  if (state.values[i] === d) {
    remember(state, [i]);
    state.values[i] = 0;
    state.events.push({ type: 'cue', cue: CUE.erase, pan });
    return;
  }
  const marked = peersMarked(state, i, d);
  remember(state, [i, ...marked]);
  const before = state.values.slice();
  state.values[i] = d;
  state.notes[i] = 0;
  for (const p of marked) state.notes[p] = state.notes[p]! & ~(1 << d);
  if (d !== state.solution[i]) {
    state.mistakes = Math.min(state.mistakes + 1, 0xffffff);
    state.events.push({ type: 'stat', key: 'mistakes', delta: 1 });
    // A wrong digit sounds wrong only when mistakes are shown (else the sound would tell).
    state.events.push({ type: 'cue', cue: state.showMistakes ? CUE.wrong : CUE.place, pan, pitch: d - 5 });
  } else {
    state.events.push({ type: 'cue', cue: CUE.place, pan, pitch: d - 5 });
  }
  afterEntry(state, before, i);
}

function toggleNote(state: SudokuGame, d: number): void {
  const i = state.cursor;
  if (isLocked(state, i)) {
    bump(state, 'locked');
    return;
  }
  if (state.values[i]! > 0) {
    bump(state, '');
    return;
  }
  remember(state, [i]);
  state.notes[i] = state.notes[i]! ^ (1 << d);
  state.actions = Math.min(state.actions + 1, 0xffffff);
  state.events.push({ type: 'cue', cue: CUE.note, volume: 0.6, pitch: d - 5 });
}

function clear(state: SudokuGame): void {
  const i = state.cursor;
  if (isLocked(state, i)) {
    bump(state, 'locked');
    return;
  }
  if (state.values[i] === 0 && state.notes[i] === 0) return;
  remember(state, [i]);
  state.values[i] = 0;
  state.notes[i] = 0;
  state.actions = Math.min(state.actions + 1, 0xffffff);
  state.events.push({ type: 'cue', cue: CUE.erase });
}

function undo(state: SudokuGame): void {
  const entry = state.undo.pop();
  if (entry === undefined) {
    bump(state, 'nothing-to-undo');
    return;
  }
  for (let k = 0; k + 2 < entry.length; k += 3) {
    const i = entry[k]!;
    // A hint since then locked the cell: it keeps the hint.
    if (isLocked(state, i)) continue;
    state.values[i] = entry[k + 1]!;
    state.notes[i] = entry[k + 2]!;
  }
  state.cursor = entry[0] ?? state.cursor;
  state.events.push({ type: 'cue', cue: CUE.undo });
}

/** The cell a hint fills: the cursor's when it is open or wrong, else the next such cell after it. */
export function hintTarget(state: Pick<SudokuGame, 'cursor' | 'values' | 'solution' | 'given' | 'hinted'>): number {
  for (let k = 0; k < 81; k++) {
    const i = (state.cursor + k) % 81;
    if (!isLocked(state, i) && state.values[i] !== state.solution[i]) return i;
  }
  return -1;
}

function hint(state: SudokuGame): void {
  if (state.hintsLeft <= 0) {
    bump(state, 'no-hints');
    return;
  }
  const i = hintTarget(state);
  if (i < 0) return;
  const d = state.solution[i]!;
  const before = state.values.slice();
  state.values[i] = d;
  state.notes[i] = 0;
  for (const p of PEERS[i]!) state.notes[p] = state.notes[p]! & ~(1 << d);
  state.hinted[i] = true;
  state.cursor = i;
  state.hintsLeft--;
  state.hintsUsed++;
  say(state, 'hint', d);
  state.events.push({ type: 'cue', cue: CUE.hint }, { type: 'stat', key: 'hints', delta: 1 });
  afterEntry(state, before, i);
}

/** Units of cell `i`: its row, column and box (indexes into UNITS). */
function unitsOf(i: number): readonly number[] {
  const r = Math.floor(i / 9);
  const c = i % 9;
  return [r, 9 + c, 18 + Math.floor(r / 3) * 3 + Math.floor(c / 3)];
}

/** The 27 units (rows, columns, boxes) as cell lists. */
export const UNITS: readonly (readonly number[])[] = Object.freeze(
  Array.from({ length: 27 }, (_, u) => {
    const k = u % 9;
    if (u < 9) return Object.freeze(Array.from({ length: 9 }, (_, c) => k * 9 + c));
    if (u < 18) return Object.freeze(Array.from({ length: 9 }, (_, r) => r * 9 + k));
    return Object.freeze(Array.from({ length: 9 }, (_, j) => (Math.floor(k / 3) * 3 + Math.floor(j / 3)) * 9 + (k % 3) * 3 + (j % 3)));
  }),
);

/** The cells a flash covers. */
export function flashCells(state: Pick<SudokuGame, 'solution'>, unit: number): readonly number[] {
  if (unit < 27) return UNITS[unit]!;
  const d = unit - 26;
  const out: number[] = [];
  for (let i = 0; i < 81; i++) if (state.solution[i] === d) out.push(i);
  return out;
}

/** Whether `cells` are done: right (mistakes shown) or full with no repeated digit (hidden). */
function done(state: SudokuGame, values: readonly number[], cells: readonly number[], byDigit: boolean): boolean {
  if (state.showMistakes || byDigit) {
    for (const i of cells) if (values[i] !== state.solution[i]) return false;
    return true;
  }
  let seen = 0;
  for (const i of cells) {
    const v = values[i]!;
    if (v === 0 || seen & (1 << v)) return false;
    seen |= 1 << v;
  }
  return true;
}

/** After a digit went into cell `i`: completed units glow, the puzzle may be solved. */
function afterEntry(state: SudokuGame, before: readonly number[], i: number): void {
  let first = -1;
  for (const u of unitsOf(i)) {
    const cells = UNITS[u]!;
    if (done(state, state.values, cells, false) && !done(state, before, cells, false)) {
      state.flashes.push({ unit: u, tick: state.tick, origin: i });
      if (first < 0) first = u;
    }
  }
  const d = state.values[i]!;
  // All nine of a digit placed glows too, only when mistakes are shown (it tells right from wrong).
  if (state.showMistakes && d === state.solution[i]) {
    const cells = flashCells(state, 26 + d);
    if (done(state, state.values, cells, true) && !done(state, before, cells, true)) {
      state.flashes.push({ unit: 26 + d, tick: state.tick, origin: i });
      if (first < 0) first = 26 + d;
    }
  }
  if (first >= 0) {
    say(state, 'unit', first);
    state.events.push({ type: 'cue', cue: CUE.unit, volume: 0.8 });
  }
  let solved = true;
  let full = true;
  for (let k = 0; k < 81; k++) {
    if (state.values[k] !== state.solution[k]) solved = false;
    if (state.values[k] === 0) full = false;
  }
  if (solved) win(state);
  else if (full) say(state, 'full-wrong');
}

// ─── Puzzles ─────────────────────────────────────────────────────────────────────────────────────

/** Starts a fresh puzzle of difficulty `diff` (the next round). */
function startPuzzle(state: SudokuGame, diff: number, cue: boolean): void {
  const d = DIFFICULTIES[diff] ?? DIFFICULTIES[0]!;
  state.round++;
  state.diff = DIFFICULTIES.indexOf(d);
  state.menuSel = state.diff;
  state.phase = 'play';
  const p = puzzleFor(state.seed, state.round, d.id as Difficulty);
  state.given = p.puzzle.slice();
  state.solution = p.solution.slice();
  state.values = p.puzzle.slice();
  state.notes = zeros();
  state.hinted = new Array<boolean>(81).fill(false);
  state.clues = p.clues;
  // The first open cell from the centre on.
  state.cursor = 40;
  for (let k = 0; k < 81; k++) {
    if (state.values[(40 + k) % 81] === 0) {
      state.cursor = (40 + k) % 81;
      break;
    }
  }
  state.notesMode = false;
  state.mistakes = 0;
  state.hintsLeft = state.hintOption >= 0 ? state.hintOption : (DEFAULT_HINTS[state.diff] ?? 3);
  state.hintsUsed = 0;
  state.undo = [];
  state.frames = 0;
  state.paused = false;
  state.overFrames = 0;
  state.flashes = [];
  state.msg = '';
  state.score = 0;
  state.newBest = false;
  state.resultSent = false;
  state.actions = 0;
  state.events.push({ type: 'stat', key: 'puzzles', delta: 1 });
  if (cue) state.events.push({ type: 'cue', cue: CUE.start });
}

/** Leaves the current puzzle (reporting it as abandoned when it was being played) for a new one. */
function newPuzzle(state: SudokuGame): void {
  abandon(state);
  state.best = Math.max(state.best, state.score);
  startPuzzle(state, state.diff, true);
}

function toMenu(state: SudokuGame): void {
  abandon(state);
  state.best = Math.max(state.best, state.score);
  state.phase = 'menu';
  state.paused = false;
  state.menuSel = state.diff;
  state.msg = '';
  state.events.push({ type: 'cue', cue: 'nav.move' });
}

function abandon(state: SudokuGame): void {
  if (state.phase !== 'play' || state.resultSent) return;
  state.resultSent = true;
  state.events.push({ type: 'result', outcome: 'abandoned', scores: [0], stats: statsOf(state, 0) });
}

function statsOf(state: SudokuGame, score: number): Record<string, number> {
  return {
    difficulty: state.diff,
    seconds: secondsOf(state),
    filled: filledOf(state),
    mistakes: state.mistakes,
    hints: state.hintsUsed,
    actions: state.actions,
    newBest: state.newBest ? 1 : 0,
    score,
  };
}

function win(state: SudokuGame): void {
  state.phase = 'over';
  state.overFrames = 0;
  state.paused = false;
  state.notesMode = false;
  const secs = Math.max(1, secondsOf(state));
  const score = solveScore(state.diff, secs, state.hintsUsed, state.mistakes);
  state.score = score;
  state.events.push({ type: 'cue', cue: CUE.solved }, { type: 'score', player: 0, score }, { type: 'stat', key: 'solved', delta: 1 });
  if (score > state.best) {
    state.newBest = true;
    if (state.best > 0) state.events.push({ type: 'cue', cue: CUE.best }, { type: 'stat', key: 'new-best', delta: 1 }, { type: 'best', player: 0, score, previous: state.best });
  }
  const d = difficultyOf(state);
  if (state.hintsUsed === 0) state.events.push({ type: 'achievement', id: ACHIEVEMENT.clean });
  if (state.mistakes === 0 && state.hintsUsed === 0) state.events.push({ type: 'achievement', id: ACHIEVEMENT.flawless });
  if (d.id === 'expert') state.events.push({ type: 'achievement', id: ACHIEVEMENT.expert });
  if (d.id === 'easy' && secondsOf(state) < SPEEDY_SECONDS) state.events.push({ type: 'achievement', id: ACHIEVEMENT.speedy });
  state.resultSent = true;
  state.events.push({ type: 'result', outcome: 'win', scores: [score], stats: statsOf(state, score) });
}

/** Cells whose digit is wrong (against the solution) or repeats a peer's: what "mistakes shown" marks. */
export function wrongCells(state: Pick<SudokuGame, 'values' | 'solution'>): boolean[] {
  const out = new Array<boolean>(81).fill(false);
  for (let i = 0; i < 81; i++) {
    const v = state.values[i]!;
    if (v === 0) continue;
    if (v !== state.solution[i]) {
      out[i] = true;
      continue;
    }
    for (const p of PEERS[i]!) {
      if (state.values[p] === v) {
        out[i] = true;
        break;
      }
    }
  }
  return out;
}

/** How many of each digit are still to place (index 1..9; negative when over-placed). */
export function remainingOf(state: Pick<SudokuGame, 'values'>): number[] {
  const r = [0, 9, 9, 9, 9, 9, 9, 9, 9, 9];
  for (const v of state.values) if (v) r[v]!--;
  return r;
}
