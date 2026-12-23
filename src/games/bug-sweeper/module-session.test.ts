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
import { bugSweeper } from './engine.js';
import { COVERED, REVEALED } from './logic.js';
import { SWEEP_KEYMAP } from './module-keymap.js';
import { CUE, type SweepGame, type SweepInput } from './module-state.js';
import { clampCamera, menuLayout, sweepLayout, tileRect } from './surface-layout.js';

/** Bug Sweeper in a real game session: host loop, keymap, pause menu, restart, saves. */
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
  const session = startGameSession<SweepGame, SweepInput>({
    game: bugSweeper,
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
    tracker: heldKeys !== undefined ? createActionTracker([SWEEP_KEYMAP], heldKeys) : fakeTracker([SWEEP_KEYMAP]),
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
    for (let guard = 0; guard < 200 && session.state.cursor !== cell; guard++) {
      const b = session.state.board;
      const cx = session.state.cursor % b.w;
      const cy = Math.floor(session.state.cursor / b.w);
      const tx = cell % b.w;
      const ty = Math.floor(cell / b.w);
      press(tx < cx ? 'left' : tx > cx ? 'right' : ty < cy ? 'up' : 'down');
    }
  };
  /** Clicks tile `cell` where the renderer draws it. */
  const click = (cell: number, button: 'left' | 'right' | 'middle' = 'left'): void => {
    const st = session.state;
    const b = st.board;
    const lay = sweepLayout(W, H, b.w, b.h);
    const r = tileRect(lay, clampCamera(lay, b.w, b.h, st.camX, st.camY), cell % b.w, Math.floor(cell / b.w));
    if (r === undefined) throw new Error(`tile ${cell} is off screen`);
    input.emit(mouse('down', r.x + 1, r.y, { button }));
    input.emit(mouse('up', r.x + 1, r.y, { button }));
    clock.advance(40);
  };
  const safeLeft = (): number[] => session.state.board.bug.flatMap((bug, i) => (!bug && session.state.board.state[i] === COVERED ? [i] : []));
  return { clock, display, input, audio, results, session, press, walk, click, safeLeft };
}

describe('Bug Sweeper in a game session', () => {
  it('launches on the size menu, starts a board from a digit and reveals with Space', () => {
    const { display, session, press, audio } = setup();
    expect(display.last).toContain('Beginner');
    expect(display.last).toContain('Monorepo');
    press('1');
    expect(session.state.phase).toBe('play');
    expect(display.last).toContain('first tile is');
    press('space');
    expect(session.state.board.status).toBe('playing');
    expect(audio.cues.map((c) => c.id)).toContain(CUE.start);
    expect(audio.tracks).toContain('bgm.calm');
    session.stop();
  });

  it('plays a whole board with the keyboard only: arrows, Space, F', () => {
    const { session, results, press, walk, safeLeft } = setup({ difficulty: 'beginner' });
    press('space');
    const bug = session.state.board.bug.findIndex((v, i) => v && session.state.board.state[i] === COVERED);
    walk(bug);
    press('f');
    expect(session.state.flagsPlaced).toBe(1);
    for (let cell = safeLeft()[0]; cell !== undefined && session.state.phase === 'play'; cell = safeLeft()[0]) {
      walk(cell);
      press('space');
    }
    expect(session.state.phase).toBe('over');
    expect(session.state.board.status).toBe('won');
    expect(results).toHaveLength(1);
    expect(results[0]!.result.outcome).toBe('win');
    expect(results[0]!.xp).toBeGreaterThan(0);
    session.stop();
  });

  it('plays a whole board with the mouse only: left reveals, right flags, a number chords, clicks start the next', () => {
    const { session, results, click, input, clock, safeLeft } = setup({ difficulty: 'beginner' });
    click(40);
    expect(session.state.board.state[40]).toBe(REVEALED);
    // Flag every bug next to an opened number, then chord the numbers.
    const b = session.state.board;
    for (let i = 0; i < 81; i++) if (b.bug[i] && session.state.board.state[i] === COVERED) click(i, 'right');
    expect(session.state.flagsPlaced).toBe(10);
    for (let i = 0; i < 81 && session.state.phase === 'play'; i++) {
      const s = session.state.board;
      if (s.state[i] === REVEALED && s.adj[i]! > 0) click(i, 'left');
    }
    expect(session.state.chords).toBeGreaterThan(0);
    for (let cell = safeLeft()[0]; cell !== undefined && session.state.phase === 'play'; cell = safeLeft()[0]) click(cell, 'left');
    expect(session.state.board.status).toBe('won');
    expect(results).toHaveLength(1);
    clock.advance(1000);
    input.emit(mouse('down', 5, 5));
    clock.advance(100);
    expect(session.state.phase).toBe('play');
    expect(session.state.round).toBe(1);
    session.stop();
  });

  it('picks a board from the menu with a click', () => {
    const { session, input, clock } = setup();
    const e = menuLayout(80, 24).entries[2]!;
    input.emit(mouse('down', e.x + 4, e.y));
    clock.advance(100);
    expect(session.state.phase).toBe('play');
    expect(session.state.diff).toBe(2);
    session.stop();
  });

  it('pauses on Esc (nothing advances), resumes, pauses in game on P, and restarts', () => {
    const { session, press, clock, input } = setup({ difficulty: 'expert' });
    press('space');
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
    // The game's own pause: the clock stops, the board hides.
    press('p');
    const frames = session.state.frames;
    clock.advance(2000);
    expect(session.state.frames).toBe(frames);
    press('p');
    clock.advance(1000);
    expect(session.state.frames).toBeGreaterThan(frames);
    session.restart();
    clock.advance(100);
    expect(session.state.board.status).toBe('ready');
    expect(session.state.round).toBe(0);
    session.stop();
  });

  it('scrolls a Monorepo board with the wheel at 80x24', () => {
    const { session, input, clock } = setup({ difficulty: 'monorepo' });
    const y0 = session.state.camY;
    input.emit({ ...mouse('wheel', 20, 10), button: 'none', wheel: 'down', notches: 1 });
    clock.advance(100);
    expect(session.state.camY).toBe(y0 + 3);
    session.stop();
  });

  it('saves mid-board and continues to the identical board', () => {
    const a = setup({ difficulty: 'intermediate' });
    a.press('space');
    a.press('left');
    a.press('f');
    a.clock.advance(1500);
    const data = a.session.serialize();
    expect(data).not.toBeNull();
    const savedFrame = a.session.frame;
    const core = (st: SweepGame) => canonicalHash({ ...st, events: [], musicOn: false, fresh: [], freshOrigin: 0, freshTick: 0, sinceAction: 0 });
    const saved = core(a.session.state);
    a.session.stop();
    const b = setup({ difficulty: 'intermediate', restore: { data: data as never, frame: savedFrame } });
    expect(core(b.session.state)).toBe(saved);
    b.session.stop();
  });

  it('plays the whole board on Tier B input (presses and repeats only, no key releases)', () => {
    const { session, results, press, walk, safeLeft } = setup({ tierB: true, difficulty: 'beginner' });
    press('space');
    for (let cell = safeLeft()[0]; cell !== undefined && session.state.phase === 'play'; cell = safeLeft()[0]) {
      walk(cell);
      press('enter');
    }
    expect(session.state.board.status).toBe('won');
    expect(results).toHaveLength(1);
    session.stop();
  });
});
