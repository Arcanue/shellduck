/** The table: the player's own duck, what they say with the quick chat, and a friend who does the same. */

import { describe, expect, it } from 'vitest';
import type { DuckFace, GameModule, OwnTalkView, TalkCue, TalkMood, TalkView } from '../contracts/index.js';
import { rect } from '../contracts/index.js';
import { startGameSession } from '../game/index.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, fakeTracker, key, mouse } from '../game/testing/fakes.js';
import { createTextSurface } from '../game/testing/text-surface.js';
import { turnGame, type TurnState } from '../game/testing/toy-games.js';
import { manualClock } from '../loop/index.js';
import { QUICK_SAYS } from '../util/quick-says.js';
import { createQuickChat } from './quick-chat.js';
import { ANSWER_MS, SAID_MS, tableFor, type TableOptions } from './talk.js';

const you = { kind: 'local', name: 'You' } as const;
const bot = { kind: 'bot', name: 'Bot', level: 'normal' } as const;
const sam = { kind: 'remote', name: 'Sam' } as const;
const mallard: DuckFace = { stage: 'grown', breed: 'mallard' };
const quiet = (mood: TalkMood = 'calm', id = 'a'): TalkCue => ({ id, mood, lines: [] });
const versusBot = (more: TableOptions = {}) => tableFor({ mode: 'vs-ai', seats: [you, bot] }, { random: () => 0.9, duck: () => mallard, key: '/', ...more })!;

describe('who sits at the table', () => {
  it('is the player with a bot or a friend, and nobody alone, in a demo or two at one keyboard', () => {
    const friend = { duck: () => undefined, send: () => undefined };
    expect(versusBot()).toMatchObject({ seat: 1, own: { seat: 0, key: '/' } });
    expect(tableFor({ mode: 'lan', seats: [sam, you] }, { friend })).toMatchObject({ seat: 0, own: { seat: 1 } });
    expect(tableFor({ mode: 'solo', seats: [you] })).toBeUndefined();
    expect(tableFor({ mode: 'attract', seats: [bot, bot] })).toBeUndefined();
    expect(tableFor({ mode: 'versus', seats: [you, you] } as never)).toBeUndefined();
    // A friend whose Shellduck knows no quick chat.
    expect(tableFor({ mode: 'lan', seats: [you, sam] })).toBeUndefined();
  });

  it('shows the player as their duck, who takes the match from its own side', () => {
    const t = versusBot();
    expect(t.own!.view(quiet(), 0, false)).toMatchObject({ seat: 0, name: 'You', duck: mallard, mood: 'calm', text: '' });
    // The bot's win is the duck's loss.
    expect(t.own!.view(quiet('win', 'b'), 10, false).mood).toBe('loss');
    expect(t.own!.view(quiet('took', 'c'), 20, false).mood).toBe('lost');
  });
});

describe('the quick chat with a bot', () => {
  it('shows what was said for a while, and the bot answers a moment later', () => {
    const t = versusBot();
    t.view(quiet(), 0, false);
    expect(t.own!.say(0, 1000)).toBe(true);
    expect(t.own!.view(quiet(), 1000, false).text).toBe('Good luck!');
    expect(t.view(quiet(), 1000 + ANSWER_MS - 50, false)!.text).toBe('');
    const answer = t.view(quiet(), 1000 + ANSWER_MS, false)!.text;
    expect(QUICK_SAYS[0]!.answers).toContain(answer);
    expect(t.own!.view(quiet(), 1000 + SAID_MS, false).text).toBe('');
  });

  it('asks for the frames it needs and then for none', () => {
    const t = versusBot();
    t.view(quiet(), 0, false);
    t.own!.view(quiet(), 0, false);
    expect(t.nextAt(0)).toBeUndefined();
    t.own!.say(3, 0);
    let now = 0;
    for (let i = 0; i < 2000; i++) {
      t.view(quiet(), now, false);
      t.own!.view(quiet(), now, false);
      const next = t.nextAt(now);
      if (next === undefined) break;
      expect(next).toBeGreaterThan(now);
      now = next;
    }
    expect(t.nextAt(now)).toBeUndefined();
    expect(now).toBeLessThan(12_000);
  });

  it('lets through a few things in a row, then no more', () => {
    const t = versusBot();
    expect(t.own!.say(0, 0)).toBe(true);
    expect(t.own!.say(1, 100)).toBe(false);
    const said = [1000, 2000, 3000, 4000, 5000, 6000].map((at) => t.own!.say(1, at));
    expect(said).toEqual([true, true, true, true, false, false]);
    expect(t.own!.say(1, 30_000)).toBe(true);
    expect(t.own!.say(99, 60_000)).toBe(false);
  });

  it('a bot told to be silent does not answer', () => {
    const t = versusBot({ on: () => false });
    t.own!.say(0, 0);
    expect(t.view(quiet(), ANSWER_MS * 3, false)).toMatchObject({ text: '' });
  });
});

describe('the quick chat with a friend', () => {
  const lan = (more: TableOptions = {}) => {
    const sent: number[] = [];
    let duck: DuckFace | undefined;
    const t = tableFor({ mode: 'lan', seats: [you, sam] }, { friend: { duck: () => duck, send: (id) => sent.push(id) }, ...more })!;
    return { t, sent, meet: (d: DuckFace) => void (duck = d) };
  };

  it('sends a number, and shows the friend as their own duck with their words', () => {
    const { t, sent, meet } = lan();
    expect(t.view(undefined, 0, false)).toMatchObject({ seat: 1, name: 'Sam', duck: { stage: 'duckling' }, text: '' });
    meet(mallard);
    t.own!.say(2, 0);
    expect(sent).toEqual([2]);
    t.hear(8, 100);
    expect(t.view(undefined, 100, false)).toMatchObject({ duck: mallard, text: 'Love it!', emote: 'heart' });
  });

  it('lets pass what it does not know, a flood, and everything while talk is off', () => {
    const { t } = lan();
    for (const id of [-1, 1.5, 200, Number.NaN]) expect(t.hear(id, 0)).toBe(false);
    expect(t.view(undefined, 0, false)!.text).toBe('');
    // Two that come in one packet are both taken; nobody's fifty in half a minute are.
    expect([t.hear(0, 0), t.hear(1, 0)]).toEqual([true, true]);
    let taken = 0;
    for (let i = 0; i < 50; i++) if (t.hear(i % 2, i * 700)) taken++;
    expect(taken).toBeGreaterThan(3);
    expect(taken).toBeLessThanOrEqual(18);
    const { t: off } = lan({ on: () => false });
    off.hear(0, 0);
    expect(off.view(undefined, 0, false)).toMatchObject({ name: 'Sam', text: '' });
  });
});

describe('in a session', () => {
  function play(options: { readonly place?: boolean | (() => boolean); readonly heard?: (action: string) => void; readonly stepped?: (alpha?: number) => void } = {}) {
    const seen: { talk?: TalkView; me?: OwnTalkView }[] = [];
    const pressed: number[] = [];
    const game: GameModule<TurnState, number> = {
      ...turnGame,
      bot: () => null,
      // With `stepped` it is a game that runs by itself.
      ...(options.stepped === undefined ? {} : { idle: () => false }),
      step(state, inputs, ctx) {
        options.stepped?.();
        return turnGame.step(state, inputs, ctx);
      },
      render(state, view, ctx) {
        options.stepped?.(ctx.alpha);
        seen.push({ ...(ctx.talk !== undefined ? { talk: ctx.talk } : {}), ...(ctx.me !== undefined ? { me: ctx.me } : {}) });
        const place = options.place ?? true;
        if (typeof place === 'function' ? place() : place) ctx.me?.placed?.(rect(60, 20, 14, 5));
        turnGame.render(state, view, ctx);
      },
      input(event, ctx) {
        if (event.type === 'mouse') options.heard?.(event.action);
        const v = turnGame.input(event, ctx);
        if (v !== null) pressed.push(v);
        return v;
      },
      talk: (state) => quiet('calm', String(state.moves.length)),
    };
    const clock = manualClock();
    const input = fakeInput();
    const surface = createTextSurface(80, 30);
    const session = startGameSession<TurnState, number>({
      game,
      seed: 1,
      opts: { mode: 'vs-ai', seats: [you, bot], viewport: { width: 80, height: 30 }, options: {}, perks: [] },
      clock,
      display: fakeDisplay(surface),
      input,
      tracker: fakeTracker([]),
      inputCaps: TIER_A_INPUT,
      viewport: rect(0, 0, 80, 30),
      theme: TEST_THEME,
      talk: versusBot(),
      chat: createQuickChat(),
    });
    clock.advance(200);
    return { seen, pressed, clock, input, session, surface, last: () => seen.at(-1)! };
  }

  it('opens on its key, takes the keys while it is open, and says what was picked', () => {
    const t = play();
    t.input.emit(key('/'));
    t.clock.advance(100);
    t.input.emit(key('2'));
    t.clock.advance(100);
    // The digit was the card's, not the game's.
    expect(t.pressed).toEqual([]);
    expect(t.last().me!.text).toBe('Nice move!');
    t.input.emit(key('2'));
    t.clock.advance(100);
    expect(t.pressed).toEqual([2]);
  });

  it('against a bot the game stands still while the player picks, and goes on after', () => {
    let steps = 0;
    const alphas = new Set<number>();
    const t = play({
      stepped: (alpha) => {
        if (alpha === undefined) steps++;
        else alphas.add(alpha);
      },
    });
    t.clock.advance(1000);
    expect(steps).toBeGreaterThan(5);
    t.input.emit(key('/'));
    t.clock.advance(50);
    const before = steps;
    alphas.clear();
    t.clock.advance(2000);
    expect(steps).toBe(before);
    // Nothing trembles between two steps either.
    expect([...alphas]).toEqual([1]);
    t.input.emit(key('2'));
    t.clock.advance(1000);
    expect(steps).toBeGreaterThan(before + 5);
  });

  it('opens on a click on the duck; Escape closes it and not the game', () => {
    const t = play();
    t.input.emit(mouse('click', 62, 22));
    t.clock.advance(100);
    t.input.emit(key('escape'));
    t.clock.advance(100);
    expect(t.session.menuOpen).toBe(false);
    t.input.emit(key('5'));
    t.clock.advance(100);
    expect(t.pressed).toEqual([5]);
    t.input.emit(key('escape'));
    t.clock.advance(100);
    expect(t.session.menuOpen).toBe(true);
  });

  it('a click belongs to the chat or to the game from its press on, never to both', () => {
    let placed = false;
    const mice: string[] = [];
    const t = play({ place: () => placed, heard: (action) => mice.push(action) });
    const click = (move?: () => void): void => {
      t.input.emit(mouse('down', 62, 22));
      move?.();
      t.clock.advance(100);
      t.input.emit(mouse('up', 62, 22));
      t.input.emit(mouse('click', 62, 22));
      t.clock.advance(100);
    };
    // The picture appears under a button that is down: the game has the whole click, and its keys.
    click(() => (placed = true));
    expect(mice).toEqual(['down', 'up', 'click']);
    t.input.emit(key('5'));
    t.clock.advance(100);
    expect(t.pressed).toEqual([5]);
    // Pressed on the picture: the game hears nothing of it, and the chat has the keys.
    click();
    t.input.emit(key('6'));
    t.clock.advance(100);
    expect(mice).toHaveLength(3);
    expect(t.pressed).toEqual([5]);
  });

  it('goes when the game has no place for the duck any more', () => {
    let placed = true;
    const t = play({ place: () => placed });
    placed = false;
    t.input.emit(key('4'));
    t.clock.advance(100);
    t.input.emit(key('/'));
    t.clock.advance(100);
    t.input.emit(key('3'));
    t.clock.advance(100);
    expect(t.pressed).toEqual([4, 3]);
  });

  it('is not there in a game that has no place for the duck', () => {
    const t = play({ place: false });
    t.input.emit(key('/'));
    t.clock.advance(100);
    t.input.emit(key('3'));
    t.clock.advance(100);
    expect(t.pressed).toEqual([3]);
  });

  it('goes quiet under the pause menu and with a new match', () => {
    const t = play();
    t.input.emit(key('/'));
    t.input.emit(key('enter'));
    t.clock.advance(100);
    expect(t.last().me!.text).not.toBe('');
    t.session.openMenu();
    t.clock.advance(100);
    expect(t.last().me!.text).toBe('');
    t.session.restart();
    t.clock.advance(100);
    expect(t.last().me!.text).toBe('');
  });
});
