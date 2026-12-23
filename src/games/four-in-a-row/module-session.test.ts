import { describe, expect, it } from 'vitest';
import type { GameResultEvent, InputCaps } from '../../engine/contracts/index.js';
import { rect } from '../../engine/contracts/index.js';
import { startGameSession } from '../../engine/game/session.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, fakeTracker, key, mouse, recordingAudio } from '../../engine/game/testing/fakes.js';
import { createActionTracker, createHeldKeys } from '../../engine/input/index.js';
import { manualClock } from '../../engine/loop/index.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { fourInARow } from './engine.js';
import { FIAR_KEYMAP } from './module-keymap.js';
import { CUE, type FiarGame, type FiarInput } from './module-state.js';
import { colX, fiarLayout } from './surface-layout.js';

const W = 80;
const H = 24;

/** Four in a Row in a real game session: host loop, keymap, the bot seat, pause, restart, saves. */
function setup(options: { readonly restore?: { data: never; frame: number }; readonly tierB?: boolean } = {}) {
  const clock = manualClock();
  const surface = createSurface({ size: { width: W, height: H }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
  const display = fakeDisplay(surface);
  const input = fakeInput();
  const audio = recordingAudio();
  const results: { result: GameResultEvent; xp: number }[] = [];
  const heldKeys = options.tierB === true ? createHeldKeys(true) : undefined;
  const inputCaps: InputCaps = options.tierB === true ? { ...TIER_A_INPUT, releaseEvents: false, mouseMotion: false, baseLayoutKeys: false } : TIER_A_INPUT;
  const session = startGameSession<FiarGame, FiarInput>({
    game: fourInARow,
    seed: 0x4f,
    opts: {
      mode: 'vs-ai',
      seats: [
        { kind: 'local', name: 'You' },
        { kind: 'bot', name: 'Bot', level: 'easy' },
      ],
      viewport: { width: W, height: H },
      options: {},
      perks: [],
    },
    clock,
    display,
    input,
    tracker: heldKeys !== undefined ? createActionTracker([FIAR_KEYMAP], heldKeys) : fakeTracker([FIAR_KEYMAP]),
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
  const press = (name: Parameters<typeof key>[0]): void => input.emit(legacy ? { ...key(name, { time: clock.now() }), source: 'legacy' } : key(name));
  /** Waits (in engine time) until it is the local seat's turn again or the round is over. */
  const settle = (): void => {
    for (let i = 0; i < 100; i++) {
      clock.advance(100);
      const st = session.state;
      if (st.phase === 'over' || (st.turn === 0 && st.lastFrames > 20)) return;
    }
  };
  /** Plays the round out from the local seat with the engine's own best column, by digit keys. */
  const playOut = (): void => {
    for (let turn = 0; turn < 30 && session.state.phase === 'play'; turn++) {
      const best = fourInARow.candidates!(session.state, 0)[0];
      if (best === undefined || best.input.kind !== 'drop') break;
      press(String(best.input.col + 1) as Parameters<typeof key>[0]);
      settle();
    }
  };
  return { clock, display, input, audio, results, session, press, settle, playOut };
}

describe('Four in a Row in a game session', () => {
  it('launches on your move, drops on a digit, and the bot answers', () => {
    const { display, session, press, settle, audio } = setup();
    expect(display.last).toContain('Your move');
    press('4');
    settle();
    expect(session.state.moves).toBe(2);
    expect(session.state.board[5 * 7 + 3]).toBe(1);
    expect(audio.cues.map((c) => c.id)).toContain(CUE.drop);
    expect(audio.tracks).toContain('bgm.calm');
    expect(display.last).toContain('Your move');
    session.stop();
  });

  it('plays a round to its end with a result and XP, then the next round on Enter', () => {
    const { session, results, playOut, press, clock } = setup();
    playOut();
    expect(session.state.phase).toBe('over');
    expect(results).toHaveLength(1);
    expect(results[0]!.xp).toBeGreaterThan(0);
    clock.advance(1000);
    press('enter');
    clock.advance(200);
    expect(session.state.phase).toBe('play');
    expect(session.state.round).toBe(1);
    session.stop();
  });

  it('drops with the mouse: a click on a column', () => {
    const { session, input, clock } = setup();
    const lay = fiarLayout(W, H);
    input.emit(mouse('down', colX(lay, 5) + 2, lay.grid.y + 3));
    clock.advance(100);
    expect(session.state.board[5 * 7 + 5]).toBe(1);
    session.stop();
  });

  it('pauses on Esc (nothing advances), resumes, and restarts to a fresh match', () => {
    const { session, press, clock, input } = setup();
    press('4');
    clock.advance(100);
    input.emit(key('escape'));
    clock.advance(50);
    expect(session.menuOpen).toBe(true);
    const frame = session.frame;
    const before = canonicalHash(session.state);
    clock.advance(3000);
    expect(session.frame).toBe(frame);
    expect(canonicalHash(session.state)).toBe(before);
    input.emit(key('escape'));
    clock.advance(3000);
    expect(session.menuOpen).toBe(false);
    expect(session.frame).toBeGreaterThan(frame);
    expect(session.state.moves).toBe(2);
    session.restart();
    clock.advance(100);
    expect(session.state.moves).toBe(0);
    expect(session.state.round).toBe(0);
    session.stop();
  });

  it('saves mid-round and continues to the identical match', () => {
    const a = setup();
    a.press('3');
    a.settle();
    a.press('3');
    a.clock.advance(150);
    const data = a.session.serialize();
    expect(data).not.toBeNull();
    const savedFrame = a.session.frame;
    const savedHash = canonicalHash({ ...a.session.state, musicOn: false, events: [] });
    a.session.stop();
    const b = setup({ restore: { data: data as never, frame: savedFrame } });
    expect(canonicalHash({ ...b.session.state, musicOn: false, events: [] })).toBe(savedHash);
    b.settle();
    expect(b.session.state.moves).toBe(4);
    b.session.stop();
  });

  it('plays the whole round on Tier B input (presses only, no key releases)', () => {
    const { session, results, playOut } = setup({ tierB: true });
    playOut();
    expect(session.state.phase).toBe('over');
    expect(results).toHaveLength(1);
    session.stop();
  });
});
