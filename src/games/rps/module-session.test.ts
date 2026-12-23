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
import { rps } from './engine.js';
import { RPS_KEYMAP } from './module-keymap.js';
import { CUE, type RpsGame, type RpsInput } from './module-state.js';
import { rpsLayout } from './surface-layout.js';

const W = 80;
const H = 24;

/** Rock Paper Scissors in a real game session: host loop, keymap, the bot seat, pause, restart, saves. */
function setup(options: { readonly restore?: { data: never; frame: number }; readonly tierB?: boolean } = {}) {
  const clock = manualClock();
  const surface = createSurface({ size: { width: W, height: H }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
  const display = fakeDisplay(surface);
  const input = fakeInput();
  const audio = recordingAudio();
  const results: { result: GameResultEvent; xp: number }[] = [];
  const heldKeys = options.tierB === true ? createHeldKeys(true) : undefined;
  const inputCaps: InputCaps = options.tierB === true ? { ...TIER_A_INPUT, releaseEvents: false, mouseMotion: false, baseLayoutKeys: false } : TIER_A_INPUT;
  const session = startGameSession<RpsGame, RpsInput>({
    game: rps,
    seed: 0x5250,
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
    tracker: heldKeys !== undefined ? createActionTracker([RPS_KEYMAP], heldKeys) : fakeTracker([RPS_KEYMAP]),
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
  const press = (name: Parameters<typeof key>[0]): void => {
    input.emit(legacy ? { ...key(name, { time: clock.now() }), source: 'legacy' } : key(name));
    clock.advance(40);
  };
  const click = (x: number, y: number): void => {
    input.emit(mouse('down', x, y));
    input.emit(mouse('up', x, y));
    clock.advance(40);
  };
  /** Waits (in engine time) until the round has been revealed or the match is over. */
  const settle = (): void => {
    for (let i = 0; i < 100; i++) {
      clock.advance(100);
      const p = session.state.phase;
      if (p === 'reveal' || p === 'over') return;
    }
  };
  /** Plays one round with `throwIt` (a key or a click), then goes on with `goOn` when not over. */
  const playRound = (throwIt: () => void, goOn: () => void): void => {
    throwIt();
    settle();
    if (session.state.phase === 'reveal') {
      clock.advance(800);
      goOn();
    }
  };
  return { clock, display, input, audio, results, session, press, click, settle, playRound };
}

describe('Rock Paper Scissors in a game session', () => {
  it('launches on the choice, throws on a key, the bot locks, and the count reveals both', () => {
    const { display, session, press, settle, audio } = setup();
    expect(display.last).toContain('your throw?');
    press('p');
    expect(session.state.locked[0]).toBe(true);
    expect(display.last).toContain('PAPER');
    settle();
    expect(session.state.phase).toBe('reveal');
    expect(session.state.shown[0]).toBe(1);
    expect(session.state.round).toBe(1);
    expect(audio.cues.map((c) => c.id)).toEqual(expect.arrayContaining([CUE.lock, CUE.beat, CUE.shoot]));
    expect(audio.tracks).toContain('bgm.calm');
    session.stop();
  });

  it('plays a whole match with keys to a result with XP, then the next match on Enter', () => {
    const { session, results, press, playRound, clock } = setup();
    const throws = ['r', 'p', 's'] as const;
    for (let i = 0; i < 40 && session.state.phase !== 'over'; i++) playRound(() => press(throws[i % 3]!), () => press('enter'));
    expect(session.state.phase).toBe('over');
    expect(results).toHaveLength(1);
    expect(results[0]!.result.outcome).toBe(session.state.matchWinner === 0 ? 'win' : 'loss');
    expect(results[0]!.xp).toBeGreaterThan(0);
    clock.advance(1000);
    press('enter');
    expect(session.state.phase).toBe('choose');
    expect(session.state.match).toBe(1);
    session.stop();
  });

  it('plays a whole match with the mouse only: clicks on the buttons, a click to go on', () => {
    const { session, results, click, playRound, clock } = setup();
    const lay = rpsLayout(W, H);
    for (let i = 0; i < 40 && session.state.phase !== 'over'; i++) {
      const b = lay.buttons[(i * 2) % 3]!;
      playRound(
        () => click(b.x + 2, b.y + Math.floor(b.height / 2)),
        () => click(1, 1),
      );
    }
    expect(session.state.phase).toBe('over');
    expect(results).toHaveLength(1);
    clock.advance(1000);
    click(1, 1);
    expect(session.state.phase).toBe('choose');
    expect(session.state.match).toBe(1);
    session.stop();
  });

  it('moves the cursor with arrows and throws it with Space', () => {
    const { session, press } = setup();
    press('right');
    press('right');
    expect(session.state.cursor[0]).toBe(2);
    press('space');
    expect(session.state.locked[0]).toBe(true);
    session.stop();
  });

  it('pauses on Esc (nothing advances), resumes, and restarts to a fresh match', () => {
    const { session, press, clock, input, settle } = setup();
    press('r');
    settle();
    input.emit(key('escape'));
    clock.advance(50);
    expect(session.menuOpen).toBe(true);
    const frame = session.frame;
    const before = canonicalHash(session.state);
    clock.advance(5000);
    expect(session.frame).toBe(frame);
    expect(canonicalHash(session.state)).toBe(before);
    input.emit(key('escape'));
    clock.advance(4000);
    expect(session.menuOpen).toBe(false);
    expect(session.frame).toBeGreaterThan(frame);
    expect(session.state.phase).toBe('choose');
    expect(session.state.round).toBe(1);
    session.restart();
    clock.advance(100);
    expect(session.state.round).toBe(0);
    expect(session.state.history).toEqual([[], []]);
    session.stop();
  });

  it('saves mid-count and continues to the identical match', () => {
    const a = setup();
    a.press('s');
    a.settle();
    a.clock.advance(1000);
    a.press('r');
    // Wait until the bot has locked too and the count is running.
    for (let i = 0; i < 40 && a.session.state.phase !== 'count'; i++) a.clock.advance(50);
    expect(a.session.state.phase).toBe('count');
    const data = a.session.serialize();
    expect(data).not.toBeNull();
    const savedFrame = a.session.frame;
    const core = (st: RpsGame) => canonicalHash({ ...st, musicOn: false, events: [] });
    const saved = core(a.session.state);
    a.settle();
    const after = core(a.session.state);
    a.session.stop();
    const b = setup({ restore: { data: data as never, frame: savedFrame } });
    expect(core(b.session.state)).toBe(saved);
    b.settle();
    expect(b.session.state.round).toBe(2);
    expect(b.session.state.shown).toEqual(a.session.state.shown);
    expect(core(b.session.state)).toBe(after);
    b.session.stop();
  });

  it('plays the whole match on Tier B input (presses only, no key releases)', () => {
    const { session, results, press, playRound } = setup({ tierB: true });
    for (let i = 0; i < 40 && session.state.phase !== 'over'; i++) playRound(() => press(i % 2 === 0 ? '2' : '3'), () => press('enter'));
    expect(session.state.phase).toBe('over');
    expect(results).toHaveLength(1);
    session.stop();
  });
});
