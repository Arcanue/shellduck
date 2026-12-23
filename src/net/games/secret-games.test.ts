/**
 * Games whose players keep something from each other, on two whole computers' screens over the
 * simulated network: matches to the end, what either computer holds of the other's secret, and what
 * a lying one can do.
 */

import { describe, expect, it } from 'vitest';

import type { GameModule } from '../../engine/contracts/index.js';
import hangman from '../../games/hangman/engine.js';
import { SECRETS, secretIndex } from '../../games/hangman/lexicon.js';
import { HM_NET } from '../../games/hangman/module-net.js';
import type { HmGame, HmInput } from '../../games/hangman/module-state.js';
import quackBluff from '../../games/quack-bluff/engine.js';
import { QB_NET } from '../../games/quack-bluff/module-net.js';
import type { QbGame, QbInput } from '../../games/quack-bluff/state.js';
import { NETSIM_PROFILES } from '../sim/conditions.js';
import type { MatchLink } from '../session/index.js';
import { seededRandom } from '../session/testkit.js';
import type { NetScreen } from './screen.js';
import { createSecretScreen, type NetSecretSpec } from './secret-screen.js';
import { screenMatch, testRng, type ScreenMatch, type ScreenMatchOptions } from './testkit.js';

interface Game<S = unknown, I = unknown> {
  readonly id: string;
  readonly module: GameModule<S, I>;
  readonly spec: NetSecretSpec<S, I>;
  /** Keys pressed without meaning a move. */
  readonly fidgets: readonly I[];
}
type Match<S, I> = ScreenMatch<NetScreen<S, I>>;
type AnyMatch = Match<unknown, unknown>;

const HANGMAN: Game<HmGame, HmInput> = { id: 'hangman', module: hangman, spec: HM_NET, fidgets: [{ kind: 'move', dir: 'down' }, { kind: 'shuffle' }, { kind: 'swap' }, { kind: 'point', x: 4, y: 4, w: 80, h: 24, press: false }, { kind: 'next' }] };
const BLUFF: Game<QbGame, QbInput> = { id: 'quack-bluff', module: quackBluff, spec: QB_NET, fidgets: [{ kind: 'adjust', dq: 1, df: 0 }, { kind: 'pick', face: 3 }, { kind: 'help' }, { kind: 'help' }, { kind: 'say', line: 1 }, { kind: 'next' }] };
const GAMES = [HANGMAN, BLUFF] as unknown as readonly Game[];

function open<S, I>(game: Game<S, I>, options: ScreenMatchOptions & { readonly specs?: readonly [NetSecretSpec<S, I>, NetSecretSpec<S, I>] } = {}): Match<S, I> {
  return screenMatch(
    game.module as never,
    (link: MatchLink, i: number) => createSecretScreen(game.module, options.specs?.[i] ?? game.spec, link, { random: seededRandom((options.seed ?? 1) * 10 + i) }) as never,
    options,
  ) as unknown as Match<S, I>;
}

const ended = (t: { readonly links: readonly MatchLink[] }): boolean => t.links.every((l) => l.ended !== undefined);

/** One move of `seat`, as its player would make it with what the screen shows. */
function act<S, I>(game: Game<S, I>, screen: NetScreen<S, I>, seat: number, rng: ReturnType<typeof testRng>): void {
  const options = game.module.candidates!(screen.state, seat);
  if (options.length > 0) screen.input(options[rng.chance(0.6) ? 0 : rng.int(options.length)]!.input);
}

function playOut<S, I>(t: Match<S, I>, game: Game<S, I>, label: string, until: () => boolean = () => ended(t) && t.screens.every((s) => s.over)): boolean {
  const rng = testRng(label);
  return t.runUntil(() => {
    t.screens.forEach((screen, seat) => {
      if (rng.chance(0.1)) screen.input(rng.pick(game.fidgets as I[]));
      if (rng.chance(0.15) && screen.waitingFor.includes(seat)) act(game, screen, seat, rng);
    });
    return until();
  }, 40_000);
}

describe('games with secrets with a friend', () => {
  for (const game of GAMES) {
    describe(game.id, () => {
      for (const [label, options] of [
        ['a clean link', { seed: 61 }],
        ['a clean link, the other one first', { seed: 62, round: 1 }],
        ['a hostile link', { seed: 63, conditions: NETSIM_PROFILES['hostile']! }],
      ] as const) {
        it(`plays a match to its end on both screens over ${label}`, () => {
          const t = open(game, options);
          expect(playOut(t, game, `${game.id}|${label}`)).toBe(true);
          expect(t.links[0]!.ended).toMatchObject({ reason: 'finished', winner: game.spec.winner(t.screens[0]!.state) });
          expect(t.links[1]!.ended).toEqual(t.links[0]!.ended);
          expect(t.screens.map((s) => s.stats.corrected)).toEqual([0, 0]);
          expect(t.screens[0]!.stats.played).toBeGreaterThan(2);
          expect(t.screens[1]!.stats.played).toBe(t.screens[0]!.stats.played);
          expect(game.spec.snapshot(t.screens[1]!.state)).toEqual(game.spec.snapshot(t.screens[0]!.state));
          expect(t.results[0]).toHaveLength(1);
          expect(t.results[1]).toEqual(t.results[0]);
          expect(t.screens.every((s) => s.idle)).toBe(true);
        }, 60_000);
      }

      it('goes on after a broken connection, with nothing lost', () => {
        const t = open(game, { seed: 64 });
        const rng = testRng('cut');
        t.runUntil(() => t.screens.some((s) => s.stats.played >= 2) || (t.screens.forEach((s, seat) => s.waitingFor.includes(seat) && act(game, s, seat, rng)), false), 2000);
        t.m.cut();
        t.run(300);
        expect(t.links[0]!.held).toBe(true);
        t.m.mend();
        expect(t.runUntil(() => t.links.every((l) => !l.held), 2000)).toBe(true);
        expect(playOut(t, game, 'after the cut')).toBe(true);
        expect(t.links[0]!.ended).toMatchObject({ reason: 'finished' });
        expect(t.screens.map((s) => s.stats.corrected)).toEqual([0, 0]);
      }, 60_000);

      it('ends the match on garbage, on a state that differs and on a move the rules do not allow', () => {
        const rng = testRng('garbage');
        for (let k = 0; k < 6; k++) {
          const t = open(game, { seed: 70 + k });
          t.run(20 * k);
          t.links[1]!.send(Uint8Array.from({ length: 1 + rng.int(60) }, (_, i) => (i === 0 ? k : rng.int(256))));
          expect(t.runUntil(() => ended(t), 600)).toBe(true);
          expect(t.links[0]!.ended).toMatchObject({ reason: 'misbehaved' });
        }
        const forked = { ...game.spec, snapshot: (state: unknown) => Uint8Array.of(1, ...game.spec.snapshot(state)) };
        const cheat = { ...game.spec, act: (input: unknown, state: unknown, seat: number) => (game.spec.act(input, state, seat) === undefined ? undefined : Uint8Array.of(200, 9)) };
        for (const [spec, reason] of [
          [forked, 'desync'],
          [cheat, 'misbehaved'],
        ] as const) {
          // The guest is the one to move in the second match of a table.
          const t = open(game, { seed: 81, round: 1, specs: [game.spec, spec] });
          playOut(t, game, 'forged', () => ended(t));
          expect(t.links.map((l) => l.ended?.reason)).toEqual([reason, reason]);
          expect(t.results).toEqual([[], []]);
        }
      });

      it('a pause keeps the time that was left, and pausing over and over does not hold the match open', () => {
        const t = open(game, { seed: 91 });
        t.run(30 * 40);
        const left = t.screens[0]!.timeLeftMs()!;
        t.m.guestTables[0]!.pause(true);
        t.run(30 * 60);
        t.m.guestTables[0]!.pause(false);
        t.run(5);
        expect(Math.abs(t.screens[0]!.timeLeftMs()! - left)).toBeLessThan(500);
        let played = 40;
        while (!ended(t) && played < 400) {
          const wait = Math.max(1, Math.floor((t.screens[0]!.timeLeftMs() ?? 1000) / 1000) - 1);
          t.run(30 * wait);
          played += wait;
          t.m.guestTables[0]!.pause(true);
          t.run(20);
          t.m.guestTables[0]!.pause(false);
          t.run(5);
        }
        expect(t.links[1]!.ended).toMatchObject({ reason: 'turn-timeout' });
        expect(played).toBeLessThan(120);
      });

      it('a host cannot say that it won, or that the time is up, while this computer knows better', () => {
        for (const lie of [{ reason: 'finished', winner: 0, seat: undefined }, { reason: 'turn-timeout', winner: 0, seat: 1 }] as const) {
          const t = open(game, { seed: 92 });
          t.run(60);
          t.m.guests[0]!.hostSession.send({ type: 'end', end: { matchId: t.links[1]!.matchId, ...lie } });
          t.run(10);
          expect(t.links[1]!.ended).toMatchObject({ reason: 'misbehaved', winner: undefined });
        }
      });

      it('a player who does nothing loses by time', () => {
        const t = open(game, { seed: 90 });
        expect(t.runUntil(() => ended(t), 30 * 200)).toBe(true);
        expect(t.links[1]!.ended).toMatchObject({ reason: 'turn-timeout' });
      });
    });
  }
});

/** Everything `seat` was sent, as one text of hex bytes per message. */
function listen(t: AnyMatch, seat: number): Uint8Array[] {
  const heard: Uint8Array[] = [];
  t.links[seat]!.onMessage((_from, payload) => heard.push(payload.slice()));
  return heard;
}

describe('Hangman: the word', () => {
  /** Host guesses, guest (seat 1) sets `word` with its own words on offer. */
  function set(options: Parameters<typeof open<HmGame, HmInput>>[1] = {}): { t: Match<HmGame, HmInput>; word: string; heard: Uint8Array[] } {
    const t = open(HANGMAN, { seed: 101, ...options });
    const heard = listen(t as AnyMatch, 0);
    expect(t.screens[0]!.waitingFor).toEqual([1]);
    t.run(3);
    t.screens[1]!.input({ kind: 'pick', index: 2 });
    expect(t.runUntil(() => t.screens.every((s) => s.state.phase === 'guess'), 100)).toBe(true);
    return { t, word: t.screens[1]!.state.secret, heard };
  }

  it('is known to the guesser by its length and category only, letter by letter after that', () => {
    const { t, word, heard } = set();
    const [guesser, setter] = [t.screens[0]!, t.screens[1]!];
    expect(word).toMatch(/^[a-z]{4,12}$/);
    expect(guesser.state).toMatchObject({ secret: '?'.repeat(word.length), pattern: '_'.repeat(word.length), category: SECRETS[secretIndex(word)]!.category, offers: [], reveal: '' });
    // The seal, its 32 bytes, length and category; then the salt. Never the word's number.
    expect(heard.map((m) => [m[0], m.length])).toEqual([[1, 39], [2, 21]]);
    // Nothing in the guesser's state differs from what it would be for another word of that shape.
    expect(JSON.stringify(guesser.state)).not.toContain(word);
    const hit = word[0]!;
    guesser.input({ kind: 'guess', letter: hit });
    t.run(20);
    expect(guesser.state.pattern).toBe([...word].map((c) => (c === hit ? c : '_')).join(''));
    expect(guesser.state.secret).toBe([...word].map((c) => (c === hit ? c : '?')).join(''));
    expect(setter.state.pattern).toBe(guesser.state.pattern);
    // Its own words on offer were never the shared seed's.
    const other = open(HANGMAN, { seed: 101 });
    expect(other.screens[0]!.state.offers).toEqual([]);
  });

  it('the hint gives a letter that is there, on both screens the same', () => {
    const { t, word } = set();
    t.screens[0]!.input({ kind: 'hint' });
    t.run(20);
    const { hinted } = t.screens[0]!.state;
    expect(word).toContain(hinted);
    expect(t.screens[1]!.state.hinted).toBe(hinted);
    expect(t.screens[0]!.state.lost).toBe(1);
    expect(t.screens[0]!.state.secret).toContain('?');
  });

  it('shows to the guesser when the round is lost, and the setter wins', () => {
    const { t, word } = set();
    const wrong = [...'abcdefghijklmnopqrstuvwxyz'].filter((l) => !word.includes(l)).slice(0, 7);
    for (const letter of wrong) {
      t.screens[0]!.input({ kind: 'guess', letter });
      t.run(20);
    }
    expect(t.screens[0]!.state).toMatchObject({ phase: 'over', winner: 1, reveal: word });
    expect(t.links[0]!.ended).toMatchObject({ reason: 'finished', winner: 1 });
    expect(t.screens[0]!.ending!()).toBe(`The word was ${word.toUpperCase()}.`);
  });

  it('a setter who says a letter is not there is found out when the word is opened', () => {
    // Says no to everything. Its own screen knows better, but it goes along with the lost round.
    const liar: NetSecretSpec<HmGame, HmInput> = { ...HM_NET, answer: (asked) => Uint8Array.of(asked[0]!, 0, 0) };
    const { t, word } = set({ specs: [HM_NET, liar] });
    const wrong = [...'abcdefghijklmnopqrstuvwxyz'].filter((l) => !word.includes(l)).slice(0, 6);
    for (const letter of [...wrong, word[0]!]) {
      expect(ended(t)).toBe(false);
      t.screens[0]!.input({ kind: 'guess', letter });
      t.run(20);
    }
    expect(t.links[0]!.ended).toMatchObject({ reason: 'misbehaved' });
    expect(t.results[0]).toEqual([]);
  });

  it('every answer is held against the opened word, not only the last one', () => {
    const { t, word } = set();
    const secret = Uint8Array.of(secretIndex(word) & 255, secretIndex(word) >> 8);
    const opened = { secrets: [Uint8Array.of(0), secret] };
    const letters = [...new Set(word)];
    const at = (letter: string): number => [...word].reduce((m, c, i) => (c === letter ? m | (1 << i) : m), 0);
    const last = { answer: Uint8Array.of(letters.at(-1)!.charCodeAt(0), at(letters.at(-1)!) & 255, at(letters.at(-1)!) >> 8) };
    const truth: HmGame = { ...structuredClone(t.screens[0]!.state), guessed: letters.slice(0, -1).join(''), pattern: [...word].map((c) => (c === letters.at(-1) ? '_' : c)).join('') };
    expect(HM_NET.honest(opened, 1, last, truth)).toBe(true);
    const hidden = letters[0]!;
    // It hid the first letter, or put it on another one's place, or the word is of another kind.
    expect(HM_NET.honest(opened, 1, last, { ...truth, pattern: truth.pattern.replaceAll(hidden, '_') })).toBe(false);
    expect(HM_NET.honest(opened, 1, last, { ...truth, pattern: truth.pattern.replace(letters[1]!, hidden) })).toBe(false);
    expect(HM_NET.honest(opened, 1, last, { ...truth, category: 'nothing' })).toBe(false);
    expect(HM_NET.honest({ secrets: [Uint8Array.of(0), Uint8Array.of(255, 255)] }, 1, last, truth)).toBe(false);
  });

  it('a setter cannot open another word than the one it sealed', () => {
    const { t, word } = set();
    const send = t.links[1]!.send.bind(t.links[1]);
    // The open message is kind 5, deal, 16 bytes nonce, the word's number.
    (t.links[1] as { send: MatchLink['send'] }).send = (payload, ...rest) => send(payload[0] === 5 ? Uint8Array.from(payload, (b, i) => (i === 21 ? b ^ 1 : b)) : payload, ...rest);
    for (const letter of new Set(word)) {
      t.screens[0]!.input({ kind: 'guess', letter });
      t.run(20);
    }
    expect(t.links[0]!.ended).toMatchObject({ reason: 'misbehaved' });
  });
});

describe('Quack Bluff: the dice', () => {
  const dealt = (t: Match<QbGame, QbInput>): boolean => t.runUntil(() => t.screens.every((s) => s.state.phase === 'bid'), 300);

  it('stay under the cup until the call, and are the same on both screens then', () => {
    const t = open(BLUFF, { seed: 111 });
    const heard = listen(t as AnyMatch, 1);
    expect(dealt(t)).toBe(true);
    const [a, b] = [t.screens[0]!, t.screens[1]!];
    expect(a.state.dice.map((d) => d.length)).toEqual([5, 0]);
    expect(b.state.dice.map((d) => d.length)).toEqual([0, 5]);
    expect(heard.map((m) => [m[0], m.length])).toEqual([[1, 37], [2, 21]]);
    a.input({ kind: 'bid', qty: 4, face: 6 });
    t.run(10);
    expect(b.state.bid).toMatchObject({ qty: 4, face: 6, by: 0 });
    // A bid tells what was bid: hash, quantity, face.
    expect(heard.slice(2).map((m) => [m[0], m.length])).toEqual([[3, 11]]);
    expect(b.state.dice[0]).toEqual([]);
    const mine = [[...a.state.dice[0]!], [...b.state.dice[1]!]];
    b.input({ kind: 'call' });
    expect(t.runUntil(() => t.screens.every((s) => s.state.phase === 'reveal'), 100)).toBe(true);
    expect(a.state.call!.hands).toEqual(mine);
    expect(b.state.call).toEqual(a.state.call);
    // The next round is dealt by itself, blind again.
    expect(t.runUntil(() => t.screens.every((s) => s.state.phase === 'bid' && s.state.round === 2), 600)).toBe(true);
    expect(a.state.dice[1]).toEqual([]);
    expect(b.state.dice[0]).toEqual([]);
    expect(t.screens.map((s) => s.stats.corrected)).toEqual([0, 0]);
  });

  it('are nobody\'s choice: the same secret gives other dice with another salt', () => {
    const fixed: NetSecretSpec<QbGame, QbInput> = { ...QB_NET, secret: () => ({ secret: new Uint8Array(16) }) };
    const hands = [1, 2, 3, 4].map((seed) => {
      const t = open(BLUFF, { seed: 120 + seed, specs: [fixed, QB_NET] });
      expect(dealt(t)).toBe(true);
      return t.screens[0]!.state.dice[0]!.join('');
    });
    expect(new Set(hands).size).toBeGreaterThan(1);
  });

  it('a player who opens other dice than it was dealt is found out', () => {
    const t = open(BLUFF, { seed: 130 });
    expect(dealt(t)).toBe(true);
    const send = t.links[0]!.send.bind(t.links[0]);
    (t.links[0] as { send: MatchLink['send'] }).send = (payload, ...rest) => send(payload[0] === 5 ? Uint8Array.from(payload, (b, i) => (i === 21 ? b ^ 1 : b)) : payload, ...rest);
    t.screens[0]!.input({ kind: 'bid', qty: 2, face: 2 });
    t.run(10);
    t.screens[1]!.input({ kind: 'call' });
    expect(t.runUntil(() => ended(t), 300)).toBe(true);
    expect(t.links[1]!.ended).toMatchObject({ reason: 'misbehaved' });
  });
});
