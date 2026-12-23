import { describe, expect, it } from 'vitest';
import type { GameResultEvent, InputCaps, KeyName } from '../../engine/contracts/index.js';
import { rect } from '../../engine/contracts/index.js';
import { startGameSession } from '../../engine/game/session.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, fakeTracker, key, mouse, recordingAudio } from '../../engine/game/testing/fakes.js';
import { createActionTracker, createHeldKeys } from '../../engine/input/index.js';
import { manualClock } from '../../engine/loop/index.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { sudoku } from './engine.js';
import { SUDOKU_KEYMAP } from './module-keymap.js';
import { CUE, type SudokuGame, type SudokuInput } from './module-state.js';
import { cellRect, menuLayout, sudokuLayout } from './surface-layout.js';

/** Sudoku in a real game session: host loop, keymap, pause menu, restart, saves. */
function setup(options: { readonly restore?: { data: never; frame: number }; readonly tierB?: boolean; readonly difficulty?: string; readonly w?: number; readonly h?: number } = {}) {
  const W = options.w ?? 80;
  const H = options.h ?? 24;
  const clock = manualClock();
  const surface = createSurface({ size: { width: W, height: H }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
  const display = fakeDisplay(surface);
  const input = fakeInput();
  const audio = recordingAudio();
  const results: { result: GameResultEvent; xp: number }[] = [];
  const heldKeys = options.tierB === true ? createHeldKeys(true) : undefined;
  const inputCaps: InputCaps = options.tierB === true ? { ...TIER_A_INPUT, releaseEvents: false, mouseMotion: false, baseLayoutKeys: false } : TIER_A_INPUT;
  const session = startGameSession<SudokuGame, SudokuInput>({
    game: sudoku,
    seed: 0x5ee,
    opts: {
      mode: 'solo',
      seats: [{ kind: 'local', name: 'You' }],
      viewport: { width: W, height: H },
      options: options.difficulty !== undefined ? { difficulty: options.difficulty } : {},
      perks: [],
    },
    clock,
    display,
    input,
    tracker: heldKeys !== undefined ? createActionTracker([SUDOKU_KEYMAP], heldKeys) : fakeTracker([SUDOKU_KEYMAP]),
    ...(heldKeys !== undefined ? { heldKeys } : {}),
    inputCaps,
    viewport: rect(0, 0, W, H),
    theme: TEST_THEME,
    audio,
    ...(options.restore !== undefined ? { restore: options.restore } : {}),
    hooks: { onResult: (result, xp) => results.push({ result, xp }) },
  });
  clock.flush();
  const legacy = options.tierB === true;
  const press = (name: KeyName): void => {
    input.emit(legacy ? { ...key(name, { time: clock.now() }), source: 'legacy' } : key(name));
    clock.advance(40);
  };
  /** Walks the cursor to `cell` with arrow keys. */
  const walk = (cell: number): void => {
    for (let guard = 0; guard < 40 && session.state.cursor !== cell; guard++) {
      const cx = session.state.cursor % 9;
      const cy = Math.floor(session.state.cursor / 9);
      const tx = cell % 9;
      const ty = Math.floor(cell / 9);
      press(tx < cx ? 'left' : tx > cx ? 'right' : ty < cy ? 'up' : 'down');
    }
  };
  const tap = (x: number, y: number, button: 'left' | 'right' | 'middle' = 'left'): void => {
    input.emit(mouse('down', x, y, { button }));
    input.emit(mouse('up', x, y, { button }));
    clock.advance(40);
  };
  /** Clicks cell `i` where the renderer draws it. */
  const clickCell = (i: number, button: 'left' | 'right' = 'left'): void => {
    const r = cellRect(sudokuLayout(W, H), i);
    tap(r.x + Math.floor(r.width / 2), r.y, button);
  };
  /** Clicks digit `d` on the pad. */
  const clickPad = (d: number, button: 'left' | 'right' = 'left'): void => {
    const k = sudokuLayout(W, H).pad.find((p) => p.digit === d)!;
    tap(k.rect.x + 1, k.rect.y, button);
  };
  const openCells = (): number[] => session.state.values.flatMap((v, i) => (v === 0 ? [i] : []));
  return { clock, display, input, audio, results, session, press, walk, tap, clickCell, clickPad, openCells };
}

describe('Sudoku in a game session', () => {
  it('launches on the difficulty menu, starts a puzzle from a digit', () => {
    const { display, session, press, audio } = setup();
    expect(display.last).toContain('Easy');
    expect(display.last).toContain('Expert');
    press('1');
    expect(session.state.phase).toBe('play');
    expect(audio.cues.map((c) => c.id)).toContain(CUE.start);
    expect(audio.tracks).toContain('bgm.calm');
    session.stop();
  });

  it('plays a whole puzzle with the keyboard only: arrows, digits, N for marks', () => {
    const { session, results, press, walk, openCells } = setup({ difficulty: 'easy' });
    const first = openCells()[0]!;
    walk(first);
    press('n');
    press('3');
    expect(session.state.notes[first]).toBe(1 << 3);
    press('n');
    for (let cell = openCells()[0]; cell !== undefined && session.state.phase === 'play'; cell = openCells()[0]) {
      walk(cell);
      press(String(session.state.solution[cell]) as KeyName);
    }
    expect(session.state.phase).toBe('over');
    expect(results).toHaveLength(1);
    expect(results[0]!.result.outcome).toBe('win');
    expect(results[0]!.xp).toBeGreaterThan(0);
    session.stop();
  });

  it('plays a whole puzzle with the mouse only: click a cell, click a digit, right-click marks, click for the next', () => {
    const { session, results, clickCell, clickPad, tap, clock, openCells } = setup({ difficulty: 'easy', w: 120, h: 40 });
    const first = openCells()[0]!;
    clickCell(first);
    clickPad(5, 'right');
    expect(session.state.notes[first]).toBe(1 << 5);
    for (let cell = openCells()[0]; cell !== undefined && session.state.phase === 'play'; cell = openCells()[0]) {
      clickCell(cell);
      clickPad(session.state.solution[cell]!);
    }
    expect(session.state.phase).toBe('over');
    expect(results).toHaveLength(1);
    clock.advance(1000);
    tap(5, 5);
    expect(session.state.phase).toBe('play');
    expect(session.state.round).toBe(1);
    session.stop();
  });

  it('picks a difficulty from the menu with a click', () => {
    const { session, tap } = setup();
    const e = menuLayout(80, 24).entries[2]!;
    tap(e.x + 4, e.y);
    expect(session.state.phase).toBe('play');
    expect(session.state.diff).toBe(2);
    session.stop();
  });

  it('pauses on Esc (nothing advances), resumes, pauses in game on P, and restarts', () => {
    const { session, press, clock, input } = setup({ difficulty: 'medium' });
    input.emit(key('escape'));
    clock.advance(50);
    expect(session.menuOpen).toBe(true);
    const frame = session.frame;
    const before = canonicalHash(session.state);
    clock.advance(3000);
    expect(session.frame).toBe(frame);
    expect(canonicalHash(session.state)).toBe(before);
    input.emit(key('escape'));
    clock.advance(1000);
    expect(session.menuOpen).toBe(false);
    expect(session.frame).toBeGreaterThan(frame);
    press('p');
    const frames = session.state.frames;
    clock.advance(2000);
    expect(session.state.frames).toBe(frames);
    press('p');
    clock.advance(1000);
    expect(session.state.frames).toBeGreaterThan(frames);
    session.restart();
    clock.advance(100);
    expect(session.state.round).toBe(0);
    expect(session.state.values).toEqual(session.state.given);
    session.stop();
  });

  it('saves mid-puzzle and continues to the identical puzzle', () => {
    const a = setup({ difficulty: 'hard' });
    const cell = a.openCells()[0]!;
    a.walk(cell);
    a.press(String(a.session.state.solution[cell]) as KeyName);
    a.press('n');
    a.press('right');
    a.press('4');
    a.clock.advance(1500);
    const data = a.session.serialize();
    expect(data).not.toBeNull();
    const savedFrame = a.session.frame;
    const core = (st: SudokuGame) => canonicalHash({ ...st, events: [], musicOn: false, flashes: [], msg: '', msgArg: 0, msgTick: 0, sinceAction: 0 });
    const saved = core(a.session.state);
    a.session.stop();
    const b = setup({ difficulty: 'hard', restore: { data: data as never, frame: savedFrame } });
    expect(core(b.session.state)).toBe(saved);
    b.session.stop();
  });

  it('plays the whole puzzle on Tier B input (presses only, no key releases)', () => {
    const { session, results, press, walk, openCells } = setup({ tierB: true, difficulty: 'easy' });
    for (let cell = openCells()[0]; cell !== undefined && session.state.phase === 'play'; cell = openCells()[0]) {
      walk(cell);
      press(String(session.state.solution[cell]) as KeyName);
    }
    expect(session.state.phase).toBe('over');
    expect(results).toHaveLength(1);
    session.stop();
  });
});
