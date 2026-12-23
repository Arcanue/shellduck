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
import { hangman } from './engine.js';
import { SECRETS } from './lexicon.js';
import { HM_KEYMAP } from './module-keymap.js';
import { CUE, NEXT_DELAY, type HmGame, type HmInput } from './module-state.js';
import { hmLayout } from './surface-layout.js';

const W = 80;
const H = 24;

type KeyName = Parameters<typeof key>[0];

/** Hangman in a real game session: host loop, keymap, the bot seat setting the word, pause, restart, saves. */
function setup(options: { readonly restore?: { data: never; frame: number }; readonly tierB?: boolean; readonly role?: 'set' } = {}) {
  const clock = manualClock();
  const surface = createSurface({ size: { width: W, height: H }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
  const display = fakeDisplay(surface);
  const input = fakeInput();
  const audio = recordingAudio();
  const results: { result: GameResultEvent; xp: number }[] = [];
  const heldKeys = options.tierB === true ? createHeldKeys(true) : undefined;
  const inputCaps: InputCaps = options.tierB === true ? { ...TIER_A_INPUT, releaseEvents: false, mouseMotion: false, baseLayoutKeys: false } : TIER_A_INPUT;
  const session = startGameSession<HmGame, HmInput>({
    game: hangman,
    seed: 0x4a,
    opts: {
      mode: 'vs-ai',
      seats: [
        { kind: 'local', name: 'You' },
        { kind: 'bot', name: 'Bot', level: 'normal' },
      ],
      viewport: { width: W, height: H },
      options: options.role === 'set' ? { role: 'set' } : {},
      perks: [],
    },
    clock,
    display,
    input,
    tracker: heldKeys !== undefined ? createActionTracker([HM_KEYMAP], heldKeys) : fakeTracker([HM_KEYMAP]),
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
    clock.advance(60);
  };
  const click = (x: number, y: number): void => {
    input.emit(mouse('down', x, y));
    input.emit(mouse('up', x, y));
    clock.advance(60);
  };
  /** Waits (in engine time) until the bot has set the word. */
  const awaitWord = (): void => {
    for (let i = 0; i < 100 && session.state.phase === 'pick'; i++) clock.advance(100);
  };
  /** The likeliest untried letter, as the engine's own candidates for the guesser rank them. */
  const nextLetter = (): string => {
    const best = hangman.candidates!(session.state, 0)[0];
    if (best === undefined || best.input.kind !== 'guess') throw new Error('no letter to guess');
    return best.input.letter;
  };
  /** Plays the round out as the guesser, by keys or by clicks on the on-screen keyboard. */
  const playOut = (by: 'keys' | 'mouse'): void => {
    awaitWord();
    const lay = hmLayout(W, H);
    for (let turn = 0; turn < 30 && session.state.phase === 'guess'; turn++) {
      const letter = nextLetter();
      if (by === 'keys') press(letter as KeyName);
      else {
        const r = lay.keys[letter.charCodeAt(0) - 97]!;
        click(r.x + Math.floor(r.width / 2), r.y);
      }
    }
  };
  return { clock, display, input, audio, results, session, press, click, awaitWord, playOut };
}

describe('Hangman in a game session', () => {
  it('launches with you guessing, the bot sets a word, a letter key guesses it', () => {
    const { display, session, press, awaitWord, audio } = setup();
    expect(session.state.phase).toBe('pick');
    expect(session.state.guesser).toBe(0);
    awaitWord();
    expect(session.state.phase).toBe('guess');
    expect(display.last).toContain('Type a letter');
    press('e');
    expect(session.state.guessed).toContain('e');
    expect(audio.tracks).toContain('bgm.calm');
    expect(audio.cues.some((c) => c.id === CUE.hit || c.id === CUE.pop)).toBe(true);
    session.stop();
  });

  it('plays a round to its end by keys with a result and XP, then the next round on Enter', () => {
    const { session, results, playOut, press, clock } = setup();
    playOut('keys');
    expect(session.state.phase).toBe('over');
    clock.advance(1000);
    expect(results).toHaveLength(1);
    expect(results[0]!.xp).toBeGreaterThan(0);
    clock.advance((NEXT_DELAY / 30) * 1000);
    press('enter');
    expect(session.state.round).toBe(1);
    expect(session.state.phase).toBe('pick');
    session.stop();
  });

  it('plays a whole round with the mouse alone: keys on the on-screen keyboard, then the Next round button', () => {
    const { session, results, playOut, click, clock } = setup();
    playOut('mouse');
    expect(session.state.phase).toBe('over');
    clock.advance(1000 + (NEXT_DELAY / 30) * 1000);
    expect(results).toHaveLength(1);
    const next = hmLayout(W, H).actions[0];
    click(next.x + 1, next.y);
    expect(session.state.round).toBe(1);
    session.stop();
  });

  it('sets the word with the mouse when you are the setter: a click on an offer', () => {
    const { session, click } = setup({ role: 'set' });
    expect(session.state.guesser).toBe(1);
    const offer = hmLayout(W, H).offers[2]!;
    const word = session.state.offers[2]!;
    click(offer.x + 2, offer.y);
    expect(session.state.phase).toBe('guess');
    expect(session.state.secret).toBe(SECRETS[word]!.word);
    session.stop();
  });

  it('pauses on Esc (nothing advances), resumes, and restarts to a fresh match', () => {
    const { session, press, clock, input, awaitWord } = setup();
    awaitWord();
    press('e');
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
    expect(session.state.guessed).toBe('e');
    session.restart();
    clock.advance(100);
    expect(session.state.guessed).toBe('');
    expect(session.state.round).toBe(0);
    session.stop();
  });

  it('saves mid-round and continues to the identical match', () => {
    const a = setup();
    a.awaitWord();
    a.press('e');
    a.press('a');
    const data = a.session.serialize();
    expect(data).not.toBeNull();
    const savedFrame = a.session.frame;
    const savedHash = canonicalHash({ ...a.session.state, musicOn: false, events: [] });
    a.session.stop();
    const b = setup({ restore: { data: data as never, frame: savedFrame } });
    expect(canonicalHash({ ...b.session.state, musicOn: false, events: [] })).toBe(savedHash);
    b.press('o');
    expect(b.session.state.guessed).toContain('o');
    b.session.stop();
  });

  it('plays the whole round on Tier B input (presses only, no key releases, no pointer motion)', () => {
    const { session, results, playOut, clock } = setup({ tierB: true });
    playOut('keys');
    expect(session.state.phase).toBe('over');
    clock.advance(1000);
    expect(results).toHaveLength(1);
    session.stop();
  });
});
