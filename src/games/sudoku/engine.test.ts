import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent, InputEvent } from '../../engine/contracts/index.js';
import { validateGame } from '../../engine/contracts/index.js';
import { baseXpFor } from '../../engine/game/events.js';
import { canonicalHash, checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { sudoku } from './engine.js';
import { SUDOKU_GOLDEN, checkGolden } from './golden.js';
import { PEERS } from './logic.js';
import { SUDOKU_META } from './meta.js';
import { SUDOKU_KEYMAP, isSudokuInput } from './module-keymap.js';
import { deserializeSudoku, serializeSudoku } from './module-save.js';
import {
  ACHIEVEMENT,
  CUE,
  DEFAULT_HINTS,
  HINT_COST,
  MISTAKE_COST,
  INTRO_FRAMES,
  RETRY_DELAY,
  SIM_HZ,
  drainSudoku,
  hintTarget,
  initSudoku,
  isLocked,
  solveScore,
  stepSudoku,
  sudokuIdle,
  sudokuViewport,
  sudokuXp,
  wrongCells,
  type SudokuGame,
  type SudokuInput,
} from './module-state.js';
import { buttonAt, cellAt, cellRect, menuLayout, sudokuLayout } from './surface-layout.js';

/** Applies inputs one step each and returns every event. */
export function feed(st: SudokuGame, ...inputs: SudokuInput[]): GameEvent[] {
  const out: GameEvent[] = [];
  for (const input of inputs) {
    stepSudoku(st, [{ player: 0, input }]);
    out.push(...drainSudoku(st));
  }
  return out;
}

function idle(st: SudokuGame, steps: number): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < steps; i++) {
    stepSudoku(st, []);
    out.push(...drainSudoku(st));
  }
  return out;
}

const fresh = (diff = 'easy', seed = 11, extra: Record<string, string | number | boolean> = {}, best?: number): SudokuGame =>
  initSudoku(seed, { mode: 'solo', options: { difficulty: diff, ...extra }, viewport: { width: 80, height: 24 }, ...(best !== undefined ? { best } : {}) });

const open = (st: SudokuGame): number[] => st.values.flatMap((v, i) => (v === 0 ? [i] : []));

/** Fills every open cell with its right digit (select + digit). */
function solveAll(st: SudokuGame): GameEvent[] {
  const out: GameEvent[] = [];
  for (const i of open(st)) if (st.phase === 'play') out.push(...feed(st, { kind: 'select', cell: i }, { kind: 'digit', d: st.solution[i]! }));
  return out;
}

const results = (ev: readonly GameEvent[]): GameResultEvent[] => ev.filter((e): e is GameResultEvent => e.type === 'result');
const wrongDigit = (st: SudokuGame, i: number): number => (st.solution[i]! % 9) + 1;

describe('sudoku module', () => {
  it('passes the contract checks', () => {
    expect(validateGame(sudoku)).toEqual([]);
    expect(sudoku.meta).toBe(SUDOKU_META);
    expect(sudoku.meta.id).toBe('sudoku');
    expect(sudoku.meta.needsReleaseEvents).toBe(false);
    for (const cue of sudoku.events?.cues ?? []) {
      if (cue.startsWith('sudoku/')) expect(sudoku.events?.cueFallbacks?.[cue], cue).toBeDefined();
    }
  });

  it('opens on the difficulty menu without a difficulty option, and starts a puzzle from it', () => {
    const st = initSudoku(1, { mode: 'solo' });
    expect(st.phase).toBe('menu');
    feed(st, { kind: 'move', dir: 'down' }, { kind: 'move', dir: 'down' });
    expect(st.menuSel).toBe(2);
    feed(st, { kind: 'move', dir: 'up' });
    const ev = feed(st, { kind: 'confirm' });
    expect(st.phase).toBe('play');
    expect(st.diff).toBe(1);
    expect(st.round).toBe(0);
    expect(st.clues).toBe(32);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.start });
    // Digits pick directly; a click on an entry starts it.
    const a = initSudoku(1, { mode: 'solo' });
    feed(a, { kind: 'digit', d: 4 });
    expect(a.diff).toBe(3);
    const b = initSudoku(1, { mode: 'solo', viewport: { width: 80, height: 24 } });
    const e = menuLayout(80, 24).entries[2]!;
    feed(b, { kind: 'click', x: e.x + 3, y: e.y, vw: 80, vh: 24, button: 'left' });
    expect(b.diff).toBe(2);
    expect(b.phase).toBe('play');
  });

  it('takes the puzzle from the seed, the board number and the difficulty only', () => {
    const a = fresh('medium', 99);
    const b = initSudoku(99, { mode: 'solo' });
    feed(b, { kind: 'move', dir: 'down' });
    idle(b, 77);
    sudokuViewport(b, { width: 120, height: 40 });
    feed(b, { kind: 'confirm' });
    expect(b.given).toEqual(a.given);
    expect(b.solution).toEqual(a.solution);
    feed(a, { kind: 'new' });
    expect(a.round).toBe(1);
    expect(a.given).not.toEqual(b.given);
  });

  it('fills, marks, clears and undoes; givens are locked', () => {
    const st = fresh();
    const given = st.given.findIndex((v) => v > 0);
    expect(feed(st, { kind: 'select', cell: given }, { kind: 'digit', d: 1 })).toContainEqual({ type: 'cue', cue: CUE.bump, volume: 0.5 });
    expect(st.msg).toBe('locked');
    const i = open(st)[0]!;
    feed(st, { kind: 'select', cell: i }, { kind: 'note', d: 3 }, { kind: 'note', d: 5 });
    expect(st.notes[i]).toBe((1 << 3) | (1 << 5));
    feed(st, { kind: 'note', d: 3 });
    expect(st.notes[i]).toBe(1 << 5);
    // Notes mode: digits toggle marks.
    feed(st, { kind: 'notes' }, { kind: 'digit', d: 7 });
    expect(st.notes[i]).toBe((1 << 5) | (1 << 7));
    expect(st.values[i]).toBe(0);
    feed(st, { kind: 'notes' });
    // Placing a digit clears the cell's marks and the same mark in its peers.
    const d = st.solution[i]!;
    const peer = PEERS[i]!.find((p) => st.values[p] === 0)!;
    feed(st, { kind: 'select', cell: peer }, { kind: 'note', d }, { kind: 'select', cell: i }, { kind: 'digit', d });
    expect(st.values[i]).toBe(d);
    expect(st.notes[i]).toBe(0);
    expect(st.notes[peer]! & (1 << d)).toBe(0);
    // Undo brings back the marks it cleared.
    feed(st, { kind: 'undo' });
    expect(st.values[i]).toBe(0);
    expect(st.notes[i]).toBe((1 << 5) | (1 << 7));
    expect(st.notes[peer]! & (1 << d)).not.toBe(0);
    // The same digit again erases; clear erases marks too.
    feed(st, { kind: 'digit', d }, { kind: 'digit', d });
    expect(st.values[i]).toBe(0);
    feed(st, { kind: 'clear' });
    expect(st.notes[i]).toBe(0);
    feed(st, { kind: 'undo' }, { kind: 'undo' }, { kind: 'undo' }, { kind: 'undo' }, { kind: 'undo' }, { kind: 'undo' }, { kind: 'undo' }, { kind: 'undo' });
    expect(feed(st, { kind: 'undo' })).toContainEqual({ type: 'cue', cue: CUE.bump, volume: 0.5 });
    expect(st.msg).toBe('nothing-to-undo');
  });

  it('counts mistakes, and shows or hides them by the setting (the sound never tells when hidden)', () => {
    const st = fresh();
    const i = open(st)[0]!;
    const ev = feed(st, { kind: 'select', cell: i }, { kind: 'digit', d: wrongDigit(st, i) });
    expect(st.mistakes).toBe(1);
    expect(ev).toContainEqual(expect.objectContaining({ type: 'cue', cue: CUE.wrong }));
    expect(wrongCells(st)[i]).toBe(true);
    feed(st, { kind: 'mistakes' });
    expect(st.showMistakes).toBe(false);
    const j = open(st)[0]!;
    const ev2 = feed(st, { kind: 'select', cell: j }, { kind: 'digit', d: wrongDigit(st, j) });
    expect(st.mistakes).toBe(2);
    expect(ev2.some((e) => e.type === 'cue' && e.cue === CUE.wrong)).toBe(false);
    expect(ev2).toContainEqual(expect.objectContaining({ type: 'cue', cue: CUE.place }));
    // The option starts them hidden.
    expect(fresh('easy', 11, { mistakes: 'hide' }).showMistakes).toBe(false);
    expect(fresh('easy', 11).showMistakes).toBe(true);
  });

  it('spends hints as a countable resource: by difficulty, by option, and none when they run out', () => {
    expect(fresh('easy').hintsLeft).toBe(DEFAULT_HINTS[0]);
    expect(fresh('expert', 3).hintsLeft).toBe(DEFAULT_HINTS[3]);
    const st = fresh('easy', 11, { hints: 2 });
    expect(st.hintsLeft).toBe(2);
    const given = st.given.findIndex((v) => v > 0);
    feed(st, { kind: 'select', cell: given });
    const target = hintTarget(st);
    expect(target).not.toBe(given);
    const ev = feed(st, { kind: 'hint' });
    expect(st.values[target]).toBe(st.solution[target]);
    expect(st.hinted[target]).toBe(true);
    expect(isLocked(st, target)).toBe(true);
    expect(st.cursor).toBe(target);
    expect(ev).toContainEqual({ type: 'stat', key: 'hints', delta: 1 });
    // A hint fixes a wrong digit in the cursor cell.
    const k = open(st)[0]!;
    feed(st, { kind: 'select', cell: k }, { kind: 'digit', d: wrongDigit(st, k) }, { kind: 'hint' });
    expect(st.values[k]).toBe(st.solution[k]);
    expect(st.hintsLeft).toBe(0);
    expect(st.hintsUsed).toBe(2);
    feed(st, { kind: 'select', cell: open(st)[0]! });
    expect(feed(st, { kind: 'hint' })).toContainEqual({ type: 'cue', cue: CUE.bump, volume: 0.5 });
    expect(st.msg).toBe('no-hints');
    // Undo leaves a hinted cell alone.
    feed(st, { kind: 'undo' });
    expect(st.values[k]).toBe(st.solution[k]);
  });

  it('plays a puzzle to a solve: score, best, achievements and one result', () => {
    const st = fresh('easy', 21, {}, 50);
    idle(st, SIM_HZ * 10);
    const ev = solveAll(st);
    expect(st.phase).toBe('over');
    // Ten idle seconds plus two steps per entry.
    const secs = Math.floor(st.frames / SIM_HZ);
    expect(secs).toBe(10 + Math.floor((2 * 41) / SIM_HZ));
    const score = solveScore(0, secs, 0, 0);
    expect(st.score).toBe(score);
    expect(ev).toContainEqual({ type: 'score', player: 0, score });
    expect(ev).toContainEqual({ type: 'best', player: 0, score, previous: 50 });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.clean });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.flawless });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.speedy });
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.solved });
    expect(ev.some((e) => e.type === 'cue' && e.cue === CUE.unit)).toBe(true);
    const r = results(ev);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ outcome: 'win', scores: [score], stats: { difficulty: 0, seconds: secs, filled: 81, hints: 0, mistakes: 0, newBest: 1 } });
    expect(baseXpFor(sudoku, r[0]!, 0)).toBe(sudokuXp(r[0]!));
    expect(sudokuXp(r[0]!)).toBe(10 + 5 + 3);
    // Enter is held off for a moment, then starts the next puzzle.
    feed(st, { kind: 'confirm' });
    expect(st.phase).toBe('over');
    idle(st, RETRY_DELAY);
    feed(st, { kind: 'confirm' });
    expect(st.phase).toBe('play');
    expect(st.round).toBe(1);
  });

  it('scores hints and mistakes against the solve, and says when a full grid is wrong', () => {
    expect(solveScore(1, 100, 2, 3)).toBe(200 + 620 - 2 * HINT_COST - 3 * MISTAKE_COST);
    expect(solveScore(0, 99999, 9, 99)).toBe(10);
    const st = fresh('easy', 5);
    const cells = open(st);
    const last = cells[cells.length - 1]!;
    for (const i of cells.slice(0, -1)) feed(st, { kind: 'select', cell: i }, { kind: 'digit', d: st.solution[i]! });
    feed(st, { kind: 'select', cell: last }, { kind: 'digit', d: wrongDigit(st, last) });
    expect(st.phase).toBe('play');
    expect(st.msg).toBe('full-wrong');
    const ev = feed(st, { kind: 'digit', d: st.solution[last]! });
    expect(st.phase).toBe('over');
    const r = results(ev)[0]!;
    expect(r.stats).toMatchObject({ mistakes: 1, hints: 0 });
    expect(ev.some((e) => e.type === 'achievement' && e.id === ACHIEVEMENT.flawless)).toBe(false);
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.clean });
  });

  it('abandons a puzzle in play on New or Menu', () => {
    const st = fresh('easy', 3);
    const ev = feed(st, { kind: 'new' });
    expect(results(ev)).toHaveLength(1);
    expect(results(ev)[0]!.outcome).toBe('abandoned');
    expect(baseXpFor(sudoku, results(ev)[0]!, 0)).toBe(0);
    expect(st.round).toBe(1);
    const m = feed(st, { kind: 'menu' });
    expect(results(m)[0]!.outcome).toBe('abandoned');
    expect(st.phase).toBe('menu');
    expect(st.menuSel).toBe(0);
    // Leaving a solved puzzle reports nothing more.
    const won = fresh('easy', 4);
    solveAll(won);
    expect(results(feed(won, { kind: 'menu' }))).toEqual([]);
  });

  it('pauses: the clock stops, the grid ignores input, and a click resumes', () => {
    const st = fresh('easy', 8);
    expect(feed(st, { kind: 'pause' })).toContainEqual({ type: 'cue', cue: 'game.pause' });
    const frames = st.frames;
    const before = st.values.slice();
    idle(st, 90);
    feed(st, { kind: 'move', dir: 'left' }, { kind: 'digit', d: 3 }, { kind: 'hint' });
    expect(st.frames).toBe(frames);
    expect(st.values).toEqual(before);
    expect(sudokuIdle(st)).toBe(true);
    expect(feed(st, { kind: 'click', x: 0, y: 0, vw: 80, vh: 24, button: 'left' })).toContainEqual({ type: 'cue', cue: 'game.resume' });
    idle(st, 30);
    expect(st.frames).toBe(frames + 31);
  });

  it('is idle only when nothing can change without input', () => {
    const menu = initSudoku(1, { mode: 'solo' });
    expect(sudokuIdle(menu)).toBe(false); // the title settles
    for (let i = 0; i < INTRO_FRAMES; i++) stepSudoku(menu, []);
    expect(sudokuIdle(menu)).toBe(true);
    const st = fresh('easy', 2);
    expect(sudokuIdle(st)).toBe(false);
    solveAll(st);
    expect(sudokuIdle(st)).toBe(false);
    idle(st, 200);
    expect(sudokuIdle(st)).toBe(true);
    expect(sudokuIdle(initSudoku(1, { mode: 'attract' }))).toBe(false);
  });

  it('gives XP by how a puzzle went', () => {
    const win = (difficulty: number, newBest = 0, hints = 1): GameResultEvent => ({ type: 'result', outcome: 'win', stats: { difficulty, newBest, hints } });
    expect(sudokuXp(win(0))).toBe(10);
    expect(sudokuXp(win(3, 1, 0))).toBe(10 + 15 + 5 + 3);
    expect(sudokuXp({ type: 'result', outcome: 'abandoned', stats: { difficulty: 2 } })).toBe(0);
  });

  it('is deterministic over bot puzzles', () => {
    const seats = [{ kind: 'bot' as const, name: 'Bot', level: 'hard' as const }];
    expect(checkDeterminism({ game: sudoku, seed: 5, steps: 60 * SIM_HZ, opts: { seats, mode: 'attract', options: { difficulty: 'easy' } } })).toEqual({ ok: true });
    expect(checkDeterminism({ game: sudoku, seed: 6, steps: 30 * SIM_HZ, opts: { seats, mode: 'attract', options: { difficulty: 'expert' }, viewport: { width: 80, height: 24 } } })).toEqual({ ok: true });
  });

  it('replays a recorded run (no bots) to the same hash', () => {
    const seats = [{ kind: 'bot' as const, name: 'Bot', level: 'hard' as const }];
    const a = runSimulation({ game: sudoku, seed: 31, steps: 30 * SIM_HZ, opts: { seats, mode: 'attract', options: { difficulty: 'medium' } } });
    const recording = a.inputs.flatMap((list, frame) => list.map((si) => ({ frame, player: si.player, input: si.input })));
    const b = runSimulation({ game: sudoku, seed: 31, steps: 30 * SIM_HZ, bots: false, inputs: recording, opts: { seats, mode: 'attract', options: { difficulty: 'medium' } } });
    expect(b.hash).toBe(a.hash);
  });

  it('replays the golden runs to their pinned hashes', () => {
    for (const run of SUDOKU_GOLDEN) expect(run.hashes.length).toBe(run.steps / 300);
    expect(checkGolden()).toEqual([]);
  });
});

describe('input', () => {
  const view = { width: 80, height: 24 };
  const map = (ev: InputEvent) => sudoku.input(ev, { actions: fakeTracker([SUDOKU_KEYMAP]).feed(ev), view } as never);

  it('maps keys', () => {
    expect(map(key('left'))).toEqual({ kind: 'move', dir: 'left' });
    expect(map(key('k'))).toEqual({ kind: 'move', dir: 'up' });
    expect(map(key('w'))).toEqual({ kind: 'move', dir: 'up' });
    expect(map(key('j'))).toEqual({ kind: 'move', dir: 'down' });
    expect(map(key('l'))).toEqual({ kind: 'move', dir: 'right' });
    for (let d = 1; d <= 9; d++) expect(map(key(String(d) as never))).toEqual({ kind: 'digit', d });
    expect(map(key('0'))).toEqual({ kind: 'clear' });
    expect(map(key('x'))).toEqual({ kind: 'clear' });
    expect(map(key('backspace'))).toEqual({ kind: 'clear' });
    expect(map(key('delete'))).toEqual({ kind: 'clear' });
    expect(map(key('n'))).toEqual({ kind: 'notes' });
    expect(map(key('h'))).toEqual({ kind: 'hint' });
    expect(map(key('u'))).toEqual({ kind: 'undo' });
    expect(map(key('e'))).toEqual({ kind: 'mistakes' });
    expect(map(key('enter'))).toEqual({ kind: 'confirm' });
    expect(map(key('space'))).toEqual({ kind: 'confirm' });
    expect(map(key('p'))).toEqual({ kind: 'pause' });
    expect(map(key('r'))).toEqual({ kind: 'new' });
    expect(map(key('m'))).toEqual({ kind: 'menu' });
    expect(map(key('q'))).toBeNull();
    expect(map(key('z'))).toBeNull();
    expect(map(key('5', { action: 'release' }))).toBeNull();
  });

  it('maps every mouse button to view-relative clicks', () => {
    expect(map(mouse('down', 10, 5))).toEqual({ kind: 'click', x: 10, y: 5, vw: 80, vh: 24, button: 'left' });
    expect(map(mouse('down', 10, 5, { button: 'right' }))).toEqual({ kind: 'click', x: 10, y: 5, vw: 80, vh: 24, button: 'right' });
    expect(map(mouse('down', 10, 5, { button: 'middle' }))).toEqual({ kind: 'click', x: 10, y: 5, vw: 80, vh: 24, button: 'middle' });
    expect(map(mouse('up', 10, 5))).toBeNull();
  });

  it('resolves clicks with the layout the renderer draws: a cell selects, a pad digit places, right marks or erases', () => {
    for (const [vw, vh] of [
      [80, 24],
      [120, 40],
      [200, 60],
      [44, 16],
    ] as const) {
      const st = fresh();
      sudokuViewport(st, { width: vw, height: vh });
      const lay = sudokuLayout(vw, vh);
      const i = open(st)[3]!;
      const r = cellRect(lay, i);
      feed(st, { kind: 'click', x: r.x + r.width - 1, y: r.y + r.height - 1, vw, vh, button: 'left' });
      expect(st.cursor, `${vw}x${vh}`).toBe(i);
      expect(cellAt(lay, r.x, r.y)).toBe(i);
      const padKey = (d: number) => lay.pad.find((k) => k.digit === d)!.rect;
      const wrong = wrongDigit(st, i);
      feed(st, { kind: 'click', x: padKey(wrong).x, y: padKey(wrong).y, vw, vh, button: 'right' });
      expect(st.notes[i]).toBe(1 << wrong);
      const d = st.solution[i]!;
      feed(st, { kind: 'click', x: padKey(d).x, y: padKey(d).y, vw, vh, button: 'left' });
      expect(st.values[i]).toBe(d);
      // Right click on the cell erases it.
      feed(st, { kind: 'click', x: r.x, y: r.y, vw, vh, button: 'right' });
      expect(st.values[i]).toBe(0);
      // A click on a box rule hits nothing.
      const before = canonicalHash(st.values);
      feed(st, { kind: 'click', x: lay.frame.x, y: lay.frame.y, vw, vh, button: 'left' });
      expect(canonicalHash(st.values)).toBe(before);
    }
  });

  it('presses the tool and system buttons with a click', () => {
    for (const [vw, vh] of [
      [120, 40],
      [80, 24],
      [60, 20],
    ] as const) {
      const st = fresh('easy', 4, { hints: 3 });
      sudokuViewport(st, { width: vw, height: vh });
      const lay = sudokuLayout(vw, vh);
      const at = (id: string) => {
        const b = lay.buttons.find((x) => x.id === id);
        expect(b, `${id} at ${vw}x${vh}`).toBeDefined();
        expect(buttonAt(lay, b!.rect.x, b!.rect.y)).toBe(id);
        return { kind: 'click' as const, x: b!.rect.x, y: b!.rect.y, vw, vh, button: 'left' as const };
      };
      feed(st, at('notes'));
      expect(st.notesMode).toBe(true);
      feed(st, at('notes'));
      feed(st, at('hint'));
      expect(st.hintsUsed).toBe(1);
      const i = open(st)[0]!;
      feed(st, { kind: 'select', cell: i }, { kind: 'digit', d: wrongDigit(st, i) }, at('erase'));
      expect(st.values[i]).toBe(0);
      feed(st, at('undo'));
      expect(st.values[i]).toBe(wrongDigit(st, i));
      feed(st, at('errors'));
      expect(st.showMistakes).toBe(false);
      feed(st, at('new'));
      expect(st.round).toBe(1);
      feed(st, at('menu'));
      expect(st.phase).toBe('menu');
    }
  });

  it('keeps New and Levels working while paused', () => {
    for (const [vw, vh] of [
      [80, 24],
      [120, 40],
    ] as const) {
      const lay = sudokuLayout(vw, vh);
      const at = (id: string) => {
        const b = lay.buttons.find((x) => x.id === id)!;
        return { kind: 'click' as const, x: b.rect.x, y: b.rect.y, vw, vh, button: 'left' as const };
      };
      const st = fresh();
      sudokuViewport(st, { width: vw, height: vh });
      feed(st, { kind: 'pause' }, at('menu'));
      expect(st.phase).toBe('menu');
      expect(st.paused).toBe(false);
      const st2 = fresh();
      sudokuViewport(st2, { width: vw, height: vh });
      feed(st2, { kind: 'pause' }, at('new'));
      expect(st2.round).toBe(1);
      expect(st2.paused).toBe(false);
    }
  });

  it('validates untrusted inputs, and the step ignores out-of-range ones', () => {
    expect(isSudokuInput({ kind: 'click', x: 1, y: 2, vw: 80, vh: 24, button: 'right' })).toBe(true);
    expect(isSudokuInput({ kind: 'click', x: 1, y: 2, vw: 0, vh: 24, button: 'right' })).toBe(false);
    expect(isSudokuInput({ kind: 'digit', d: 0 })).toBe(false);
    expect(isSudokuInput({ kind: 'digit', d: 9 })).toBe(true);
    expect(isSudokuInput({ kind: 'select', cell: 81 })).toBe(false);
    expect(isSudokuInput({ kind: 'pick', diff: 4 })).toBe(false);
    expect(isSudokuInput({ kind: 'move', dir: 'north' })).toBe(false);
    expect(isSudokuInput(null)).toBe(false);
    const st = fresh();
    const before = canonicalHash({ v: st.values, n: st.notes, c: st.cursor });
    feed(st, { kind: 'select', cell: 81 }, { kind: 'select', cell: -1 }, { kind: 'digit', d: 10 }, { kind: 'note', d: 0 });
    expect(canonicalHash({ v: st.values, n: st.notes, c: st.cursor })).toBe(before);
  });
});

describe('saves', () => {
  /** The state minus what a save drops on purpose (pending events, music, flashes, the status line, bot pacing). */
  const core = (st: SudokuGame) => canonicalHash({ ...st, events: [], musicOn: false, flashes: [], msg: '', msgArg: 0, msgTick: 0, sinceAction: 0, overFrames: 0, paused: false });

  it('saves nothing in the menu or after a solve', () => {
    expect(serializeSudoku(initSudoku(1, { mode: 'solo' }))).toBeNull();
    const st = fresh();
    expect(serializeSudoku(st)).not.toBeNull();
    solveAll(st);
    expect(serializeSudoku(st)).toBeNull();
  });

  it('round-trips a puzzle in play to the identical state, and both play on the same', () => {
    for (const diff of ['easy', 'expert']) {
      const st = fresh(diff, 17, { hints: 4, mistakes: 'hide' });
      const cells = open(st);
      feed(st, { kind: 'select', cell: cells[0]! }, { kind: 'digit', d: st.solution[cells[0]!]! }, { kind: 'select', cell: cells[1]! }, { kind: 'note', d: 2 }, { kind: 'note', d: 6 }, { kind: 'hint' }, { kind: 'notes' });
      feed(st, { kind: 'select', cell: cells[5]! }, { kind: 'digit', d: wrongDigit(st, cells[5]!) });
      idle(st, 95);
      const back = deserializeSudoku(JSON.parse(JSON.stringify(serializeSudoku(st))));
      expect(core(back)).toBe(core(st));
      const moves: SudokuInput[] = [{ kind: 'move', dir: 'down' }, { kind: 'digit', d: 4 }, { kind: 'notes' }, { kind: 'undo' }, { kind: 'hint' }, { kind: 'move', dir: 'right' }, { kind: 'digit', d: 2 }];
      feed(st, ...moves);
      feed(back, ...moves);
      idle(st, 40);
      idle(back, 40);
      expect(core(back)).toBe(core(st));
    }
  });

  it('rejects malformed or impossible saves', () => {
    const st = fresh();
    const i = open(st)[0]!;
    feed(st, { kind: 'hint' });
    const good = serializeSudoku(st) as Record<string, unknown>;
    const sol = good['solution'] as string;
    const given = good['given'] as string;
    const values = good['values'] as string;
    const g0 = given.search(/[1-9]/);
    const swap = (s: string, k: number, c: string): string => s.slice(0, k) + c + s.slice(k + 1);
    const bad = [
      null,
      [],
      { ...good, diff: 9 },
      { ...good, solution: sol.slice(1) },
      { ...good, solution: swap(sol, 0, sol[1]!) },
      { ...good, given: swap(given, g0, String((Number(given[g0]) % 9) + 1)) },
      { ...good, values: swap(values, g0, '0') },
      { ...good, values: sol },
      { ...good, hinted: '0'.repeat(81) },
      { ...good, clues: 30 },
      { ...good, notes: new Array(81).fill(1) },
      { ...good, undo: [[81, 0, 0]] },
      { ...good, cursor: 81 },
      { ...good, frames: -1 },
      { ...good, hintsLeft: 99 },
      { ...good, view: [0, 24] },
      { ...good, notesMode: 'yes' },
    ];
    expect(i).toBeGreaterThanOrEqual(0);
    for (const b of bad) expect(() => deserializeSudoku(b as never), JSON.stringify(b)?.slice(0, 80)).toThrow(/save/);
  });
});
