import { describe, expect, it } from 'vitest';
import type { GameResultEvent, InputCaps } from '../../engine/contracts/index.js';
import { rect } from '../../engine/contracts/index.js';
import { startGameSession } from '../../engine/game/session.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, fakeTracker, key, mouse, recordingAudio } from '../../engine/game/testing/fakes.js';
import { createActionTracker, createHeldKeys } from '../../engine/input/index.js';
import { manualClock } from '../../engine/loop/index.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { mergeUp } from './engine.js';
import { MERGE_UP_KEYMAP, type MergeInput } from './module-keymap.js';
import { CUE, mergeXp, type MergeGame } from './module-state.js';
import { mergeLayout } from './surface-layout.js';

const W = 80;
const H = 24;

/** Merge Up in a real game session: host loop, keymap resolution, clicks, audio and results. */
function setup(options: { tierB?: boolean; board?: number[][] } = {}) {
  const clock = manualClock();
  const surface = createSurface({ size: { width: W, height: H }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: options.tierB === true ? '256' : 'truecolor' }, measure: defaultMeasure });
  const display = fakeDisplay(surface);
  const input = fakeInput();
  const audio = recordingAudio();
  const results: { result: GameResultEvent; xp: number }[] = [];
  const heldKeys = createHeldKeys(true);
  const caps: InputCaps = options.tierB === true ? { ...TIER_A_INPUT, releaseEvents: false, mouseMotion: false, baseLayoutKeys: false } : TIER_A_INPUT;
  const board = options.board;
  const game = board === undefined ? mergeUp : { ...mergeUp, init: (seed: number, opts: Parameters<typeof mergeUp.init>[1]) => Object.assign(mergeUp.init(seed, opts), { board: board.map((r) => [...r]) }) };
  const session = startGameSession<MergeGame, MergeInput>({
    game,
    seed: 0x5eed,
    opts: { mode: 'solo', seats: [{ kind: 'local', name: 'me' }], viewport: { width: W, height: H }, options: {}, perks: [] },
    clock,
    display,
    input,
    tracker: options.tierB === true ? createActionTracker([MERGE_UP_KEYMAP], heldKeys) : fakeTracker([MERGE_UP_KEYMAP]),
    ...(options.tierB === true ? { heldKeys } : {}),
    inputCaps: caps,
    viewport: rect(0, 0, W, H),
    theme: TEST_THEME,
    audio,
    hooks: { onResult: (result, xp) => results.push({ result, xp }) },
  });
  clock.flush();
  return { clock, display, input, audio, results, session };
}

const legacy = (name: string, t: number) => ({ ...key(name, { time: t }), source: 'legacy' as const });

describe('Merge Up in a game session (keys and mouse)', () => {
  it('slides on arrow keys, plays the cues and starts the music', () => {
    const { clock, display, input, audio, session } = setup();
    expect(display.last).toContain('Arrows slide');
    let moves = 0;
    for (const k of ['left', 'down', 'right', 'up', 'left', 'down']) {
      input.emit(key(k));
      clock.advance(100);
      moves = session.state.moves;
    }
    expect(moves).toBeGreaterThanOrEqual(3);
    expect(audio.tracks).toContain('bgm.calm');
    expect(audio.cues.some((c) => c.id === CUE.slide || c.id === CUE.merge)).toBe(true);
    session.stop();
  });

  it('plays with the mouse alone: board clicks slide, the buttons undo and pause', () => {
    const { clock, input, session } = setup();
    const lay = mergeLayout(W, H);
    const b = lay.board;
    const edges = [
      [b.x + 1, b.y + Math.floor(b.height / 2)],
      [b.x + Math.floor(b.width / 2), b.y + b.height - 1],
      [b.x + b.width - 2, b.y + Math.floor(b.height / 2)],
      [b.x + Math.floor(b.width / 2), b.y],
    ] as const;
    for (let round = 0; round < 2; round++) {
      for (const [x, y] of edges) {
        input.emit(mouse('click', x, y));
        clock.advance(100);
      }
    }
    const moves = session.state.moves;
    expect(moves).toBeGreaterThanOrEqual(4);
    const undo = lay.buttons.find((s) => s.id === 'undo')!.rect;
    input.emit(mouse('click', undo.x + 1, undo.y));
    clock.advance(100);
    expect(session.state.undos).toBe(1);
    expect(session.state.moves).toBe(moves - 1);
    session.stop();
  });

  it('reaches the goal and keeps going by clicking the card, then plays on', () => {
    const { clock, input, session } = setup({ board: [[1024, 1024, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] });
    input.emit(key('left'));
    clock.advance(100);
    expect(session.state.phase).toBe('won');
    const go = mergeLayout(W, H).card.go;
    input.emit(mouse('click', go.x + 2, go.y));
    clock.advance(100);
    expect(session.state.phase).toBe('play');
    expect(session.state.continued).toBe(true);
    session.stop();
  });

  it('reports the end of a run as a result with its XP, and Enter deals a new game', () => {
    const { clock, input, results, session } = setup({ board: [[2, 4, 8, 16], [32, 64, 128, 256], [512, 1024, 2, 4], [8, 16, 32, 0]] });
    input.emit(key('right'));
    clock.advance(1500);
    expect(session.state.phase).toBe('over');
    expect(results).toHaveLength(1);
    expect(results[0]!.result).toMatchObject({ outcome: 'complete', stats: { top: 1024, moves: 1 } });
    expect(results[0]!.xp).toBe(mergeXp(results[0]!.result));
    input.emit(key('enter'));
    clock.advance(100);
    expect(session.state.phase).toBe('play');
    expect(session.state.run).toBe(1);
    session.stop();
  });

  it("pauses with 'p' and lets the host stop ticking; saves a run for the Continue shelf", () => {
    const { clock, input, session } = setup();
    input.emit(key('left'));
    clock.advance(500);
    expect(session.serialize()).not.toBeNull();
    input.emit(key('p'));
    clock.advance(100);
    expect(session.state.paused).toBe(true);
    const moves = session.state.moves;
    input.emit(key('down'));
    clock.advance(200);
    expect(session.state.moves).toBe(moves);
    input.emit(key('p'));
    clock.advance(100);
    expect(session.state.paused).toBe(false);
    session.stop();
  });
});

describe('Merge Up on Tier B input (legacy keys, no release events)', () => {
  it('every tap slides once; a held key (auto-repeat) never slides at the repeat rate', () => {
    const { clock, input, session } = setup({ tierB: true });
    const dirs = ['left', 'down', 'right', 'down', 'left', 'down'];
    let refusedOrMoved = 0;
    for (const d of dirs) {
      const before = session.state.moves + (session.state.bump === null ? 0 : 1000);
      input.emit(legacy(d, clock.now()));
      clock.advance(400);
      if (session.state.moves + (session.state.bump === null ? 0 : 1000) !== before) refusedOrMoved++;
    }
    expect(refusedOrMoved).toBeGreaterThanOrEqual(4);
    // Auto-repeat of one key: a press, then repeats every 33 ms.
    const before = session.state.moves;
    for (let i = 0; i < 20; i++) {
      input.emit(legacy('down', clock.now()));
      clock.advance(33);
    }
    expect(session.state.moves - before).toBeLessThanOrEqual(2);
    session.stop();
  });
});
