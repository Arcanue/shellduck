/**
 * The talker inside a real session of a turn-based game: what the game is handed to draw, that a
 * game which stands still is drawn only while a line moves and then sleeps again, that nobody talks
 * under the pause menu, and that talk never steps or changes the match.
 */

import { describe, expect, it } from 'vitest';
import type { GameModule, TalkCue, TalkView } from '../contracts/index.js';
import { rect } from '../contracts/index.js';
import { startGameSession } from '../game/index.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, fakeTracker, key } from '../game/testing/fakes.js';
import { createTextSurface } from '../game/testing/text-surface.js';
import { turnGame, type TurnState } from '../game/testing/toy-games.js';
import { manualClock } from '../loop/index.js';
import { READ_MS, THINK_AFTER_MS, createTalker } from './talk.js';

const HELLO = 'Hello there.';
const NICE = 'Nice digit, really.';

/** The toy game with an opponent in seat 1: it greets, remarks on every digit, and thinks after a 7 for as long as nothing else is pressed. */
function setup(options: { readonly reducedMotion?: boolean; readonly talk?: boolean } = {}) {
  const drawn: (TalkView | undefined)[] = [];
  const game: GameModule<TurnState, number> = {
    ...turnGame,
    // The opponent never moves by itself: the test presses its digits as well.
    bot: () => null,
    render(state, view, ctx) {
      drawn.push(ctx.talk);
      turnGame.render(state, view, ctx);
    },
    talk: (state): TalkCue => {
      const n = state.moves.length;
      const thinks = state.moves.at(-1) === 7;
      return { id: String(n), mood: n === 0 ? 'greet' : 'took', big: !thinks, lines: thinks ? [] : [n === 0 ? HELLO : NICE], ...(thinks ? { thinking: { lines: ['Counting {n} digits'], from: 10, pace: 1000 } } : {}) };
    },
  };
  const clock = manualClock();
  const input = fakeInput();
  const session = startGameSession<TurnState, number>({
    game,
    seed: 1,
    opts: { mode: 'vs-ai', seats: [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot' }], viewport: { width: 40, height: 12 }, options: {}, perks: [] },
    clock,
    display: fakeDisplay(createTextSurface(40, 12)),
    input,
    tracker: fakeTracker([]),
    inputCaps: TIER_A_INPUT,
    viewport: rect(0, 0, 40, 12),
    theme: TEST_THEME,
    reducedMotion: options.reducedMotion ?? false,
    ...(options.talk === false ? {} : { talk: createTalker({ seat: 1, name: 'Bot', who: 'local', random: () => 0 }) }),
  });
  clock.flush();
  return { drawn, clock, input, session, last: () => drawn.at(-1) };
}

describe('a session with an opponent who talks', () => {
  it('types the line while the game itself stands still, then sleeps', () => {
    const t = setup();
    t.clock.advance(100);
    const steps = t.session.loopStats.frame;
    expect(t.last()).toMatchObject({ seat: 1, name: 'Bot', text: HELLO });
    expect(t.last()!.shown).toBeLessThan(HELLO.length);
    t.clock.advance(5000);
    expect(t.last()!.shown).toBe(HELLO.length);
    // Not one step more than without talk, and no timer is left.
    expect(t.session.loopStats.frame).toBe(steps);
    expect(t.clock.pending).toBe(0);
    const frames = t.drawn.length;
    t.clock.advance(60_000);
    expect(t.drawn).toHaveLength(frames);
  });

  it('counts while the opponent thinks and stops with its move', () => {
    const t = setup();
    t.clock.advance(5000);
    t.input.emit(key('7'));
    t.clock.advance(THINK_AFTER_MS + READ_MS + 1000);
    expect(t.last()).toMatchObject({ thinking: true });
    const before = t.last()!.text;
    t.clock.advance(1000);
    expect(t.last()!.text).not.toBe(before);
    t.input.emit(key('1'));
    t.clock.advance(5000);
    expect(t.last()).toMatchObject({ thinking: false, text: NICE });
    expect(t.clock.pending).toBe(0);
  });

  it('says nothing under the pause menu and asks for no frames there', () => {
    const t = setup();
    t.clock.advance(5000);
    t.input.emit(key('7'));
    t.clock.advance(6000);
    t.input.emit(key('escape'));
    t.clock.flush();
    expect(t.session.menuOpen).toBe(true);
    // The place stays (the picture does not jump), the words are gone.
    expect(t.last()).toMatchObject({ seat: 1, text: '', thinking: false });
    t.clock.advance(1000);
    const frames = t.drawn.length;
    t.clock.advance(30_000);
    expect(t.drawn).toHaveLength(frames);
    t.input.emit(key('escape'));
    t.clock.advance(5000);
    expect(t.last()).toMatchObject({ thinking: true });
  });

  it('greets again after a restart', () => {
    const t = setup();
    t.input.emit(key('3'));
    t.clock.advance(5000);
    expect(t.last()!.text).toBe(NICE);
    t.session.restart();
    t.clock.advance(3000);
    expect(t.last()!.text).toBe(HELLO);
  });

  it('has the line out at once with reduced motion, in a single frame', () => {
    const t = setup({ reducedMotion: true });
    expect(t.last()).toMatchObject({ text: HELLO, shown: HELLO.length });
    t.clock.advance(1000);
    expect(t.clock.pending).toBe(0);
  });

  it('plays the same match with and without it', () => {
    const play = (talk: boolean): string => {
      const t = setup({ talk });
      for (const k of ['4', '7', '2']) {
        t.input.emit(key(k));
        t.clock.advance(1500);
      }
      expect(t.last() === undefined).toBe(!talk);
      return JSON.stringify([t.session.state, t.session.frame]);
    };
    expect(play(true)).toBe(play(false));
  });

  it('ends with the session: a line half out leaves no timer', () => {
    const t = setup();
    t.clock.advance(60);
    t.session.stop();
    expect(t.clock.pending).toBe(0);
  });
});
