import { describe, expect, it } from 'vitest';
import type { GameResultEvent, InputCaps, KeyName, OptionValue } from '../../engine/contracts/index.js';
import { rect } from '../../engine/contracts/index.js';
import { startGameSession } from '../../engine/game/session.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, fakeTracker, key, mouse, recordingAudio } from '../../engine/game/testing/fakes.js';
import { createActionTracker, createHeldKeys } from '../../engine/input/index.js';
import { manualClock } from '../../engine/loop/index.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { chess } from './engine.js';
import { parseSq } from './logic.js';
import { CHESS_KEYMAP } from './module-keymap.js';
import { CUE, turnSeat, type ChessGame, type ChessInput } from './module-state.js';
import { cellRect, chessLayout, setupLayout } from './surface-layout.js';

const W = 80;
const H = 24;

/** Chess in a real game session: host loop, keymap, the bot seat, pause, restart, saves. */
function setup(options: { readonly restore?: { data: never; frame: number }; readonly tierB?: boolean; readonly options?: Record<string, OptionValue> } = {}) {
  const clock = manualClock();
  const surface = createSurface({ size: { width: W, height: H }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
  const display = fakeDisplay(surface);
  const input = fakeInput();
  const audio = recordingAudio();
  const results: { result: GameResultEvent; xp: number }[] = [];
  const heldKeys = options.tierB === true ? createHeldKeys(true) : undefined;
  const inputCaps: InputCaps = options.tierB === true ? { ...TIER_A_INPUT, releaseEvents: false, mouseMotion: false, baseLayoutKeys: false } : TIER_A_INPUT;
  const session = startGameSession<ChessGame, ChessInput>({
    game: chess,
    seed: 0x3c,
    opts: {
      mode: 'vs-ai',
      seats: [
        { kind: 'local', name: 'You' },
        { kind: 'bot', name: 'Bot', level: 'easy' },
      ],
      viewport: { width: W, height: H },
      options: options.options ?? {},
      perks: [],
    },
    clock,
    display,
    input,
    tracker: heldKeys !== undefined ? createActionTracker([CHESS_KEYMAP], heldKeys) : fakeTracker([CHESS_KEYMAP]),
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
  const press = (name: KeyName, mods = 0): void => {
    input.emit(legacy ? { ...key(name, { time: clock.now(), mods }), source: 'legacy' } : key(name, { mods }));
    clock.advance(40);
  };
  /** Types characters one key at a time, as a keyboard would. */
  const type = (text: string): void => {
    for (const ch of text) press(ch as KeyName);
  };
  /** Waits (in engine time) until it is the local seat's turn again or the game is over. */
  const settle = (): void => {
    for (let i = 0; i < 100; i++) {
      clock.advance(100);
      const st = session.state;
      if (st.phase === 'over' || (st.phase === 'play' && turnSeat(st) === 0 && st.moveFrames > 10)) return;
    }
  };
  /** Plays the game out from the local seat with the engine's top candidate, typed as SAN. */
  const playOut = (maxMoves = 120): void => {
    for (let turn = 0; turn < maxMoves && session.state.phase === 'play'; turn++) {
      const st = session.state;
      const best = chess.candidates!(st, 0)[0];
      if (best === undefined || best.input.kind !== 'play') break;
      const { from, to, promo } = best.input;
      const i = st.legal.findIndex((m) => (m & 63) === from && ((m >> 6) & 63) === to && ((m >> 12) & 7) === promo);
      type(st.legalSan[i]!.replace(/[+#]$/, ''));
      press('enter');
      settle();
    }
  };
  return { clock, display, input, audio, results, session, press, type, settle, playOut };
}

describe('Chess in a game session', () => {
  it('opens on the setup card, starts on Enter, plays a typed move, and the bot answers', () => {
    const { display, session, press, type, settle, audio } = setup();
    expect(session.state.phase).toBe('setup');
    expect(display.last).toContain('NEW GAME');
    press('enter');
    expect(session.state.phase).toBe('play');
    expect(display.last).toContain('Your move');
    type('e4');
    expect(display.last).toContain('Enter plays e4');
    press('enter');
    settle();
    expect(session.state.moves).toHaveLength(2);
    expect(session.state.sans[0]).toBe('e4');
    expect(audio.cues.map((c) => c.id)).toContain(CUE.move);
    expect(audio.tracks).toContain('bgm.calm');
    expect(display.last).toContain('Your move');
    session.stop();
  });

  it('plays a game to its end with keys only, with a result and XP, then goes back to the setup card', () => {
    const { session, results, playOut, press, clock } = setup({ options: { side: 'white', level: 'easy' } });
    playOut();
    expect(session.state.phase).toBe('over');
    expect(results).toHaveLength(1);
    expect(results[0]!.xp).toBeGreaterThan(0);
    clock.advance(1000);
    press('enter');
    clock.advance(200);
    // A quick match (side named) goes straight into the next game, sides swapped.
    expect(session.state.phase).toBe('play');
    expect(session.state.game).toBe(1);
    session.stop();
  }, 60_000);

  it('plays the setup card and a move with the mouse: click, then drag', () => {
    const { session, input, clock, settle } = setup();
    const card = setupLayout(W, H);
    const clockRow = card.rows.find((r) => r.field === 'clock')!;
    input.emit(mouse('down', clockRow.items[1]!.x + 1, clockRow.y));
    clock.advance(50);
    expect(session.state.setup.clock).not.toBe(0);
    input.emit(mouse('down', card.start.x + 2, card.start.y));
    clock.advance(50);
    expect(session.state.phase).toBe('play');
    const lay = chessLayout(W, H);
    const at = (sq: string) => {
      const r = cellRect(lay, parseSq(sq));
      return [r.x + 1, r.y] as const;
    };
    input.emit(mouse('down', ...at('g1')));
    input.emit(mouse('up', ...at('g1')));
    clock.advance(50);
    expect(session.state.selected[0]).toBe(parseSq('g1'));
    input.emit(mouse('down', ...at('f3')));
    clock.advance(50);
    expect(session.state.sans[0]).toBe('Nf3');
    settle();
    input.emit(mouse('down', ...at('e2')));
    input.emit(mouse('drag', ...at('e3')));
    input.emit(mouse('up', ...at('e4')));
    clock.advance(50);
    expect(session.state.sans[2]).toBe('e4');
    session.stop();
  });

  it('pauses on Esc (nothing advances, the clock stops), resumes, and restarts to a fresh match', () => {
    const { session, press, clock, input, type } = setup({ options: { side: 'white', clock: '3' } });
    type('d4');
    press('enter');
    clock.advance(100);
    input.emit(key('escape'));
    clock.advance(50);
    expect(session.menuOpen).toBe(true);
    const frame = session.frame;
    const before = canonicalHash(session.state);
    const left = [...session.state.remaining];
    clock.advance(5000);
    expect(session.frame).toBe(frame);
    expect(canonicalHash(session.state)).toBe(before);
    expect(session.state.remaining).toEqual(left);
    input.emit(key('escape'));
    clock.advance(1000);
    expect(session.menuOpen).toBe(false);
    expect(session.frame).toBeGreaterThan(frame);
    expect(session.state.remaining[0]! + session.state.remaining[1]!).toBeLessThan(left[0]! + left[1]!);
    session.restart();
    clock.advance(100);
    expect(session.state.moves).toHaveLength(0);
    expect(session.state.game).toBe(0);
    session.stop();
  });

  it('saves mid-game and continues to the identical match', () => {
    const a = setup({ options: { side: 'white' } });
    a.type('Nf3');
    a.press('enter');
    a.settle();
    a.type('g3');
    a.press('enter');
    a.clock.advance(150);
    const data = a.session.serialize();
    expect(data).not.toBeNull();
    const savedFrame = a.session.frame;
    const savedHash = canonicalHash({ ...a.session.state, musicOn: false, events: [] });
    a.session.stop();
    const b = setup({ restore: { data: data as never, frame: savedFrame }, options: { side: 'white' } });
    expect(canonicalHash({ ...b.session.state, musicOn: false, events: [] })).toBe(savedHash);
    b.settle();
    expect(b.session.state.moves).toHaveLength(4);
    b.session.stop();
  });

  it('plays on Tier B input (presses only, no key releases): resign ends the game', () => {
    const { session, results, press, type, settle, clock } = setup({ tierB: true, options: { side: 'white' } });
    type('e4');
    press('enter');
    settle();
    expect(session.state.moves).toHaveLength(2);
    // Two separate presses (a second one 40 ms after the first would read as the key's own repeat).
    press('r', 4);
    clock.advance(700);
    press('r', 4);
    expect(session.state.phase).toBe('over');
    expect(session.state.reason).toBe('resign');
    expect(results).toHaveLength(1);
    session.stop();
  });
});
