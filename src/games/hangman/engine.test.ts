import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { BotLevel, GameEvent, InputEvent, SeatInput } from '../../engine/contracts/index.js';
import { Mod, createRng, validateGame } from '../../engine/contracts/index.js';
import { baseXpFor } from '../../engine/game/events.js';
import { canonicalHash, checkDeterminism } from '../../engine/game/sim.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { ATTRACT_NEXT, SLIP, chooseLetter, chooseOffer, hmBot, thinkFrames } from './bot.js';
import { hangman } from './engine.js';
import { HM_GOLDEN, SCRIPTED_HAND, checkGolden } from './golden.js';
import { ALPHABET, FREQ_ORDER, MAX_WORD, MIN_WORD, SECRETS, categoryOf, fittingWords, letterOdds, secretIndex, toughness, toughnessRank } from './lexicon.js';
import { HM_META, HM_SAVE_VERSION } from './meta.js';
import { hmCandidates, hmPublicState } from './module-agent.js';
import { HM_KEYMAP, LETTER_ACTIONS, isHmInput, legend } from './module-keymap.js';
import { deserializeHm, serializeHm } from './module-save.js';
import {
  ACHIEVEMENT,
  CUE,
  HM_XP,
  MAX_BALLOONS,
  MAX_SHUFFLES,
  MAX_THINK,
  NEXT_DELAY,
  OFFER_COUNT,
  SINK_POINTS,
  SOLVE_BASE,
  SOLVE_PER_BALLOON,
  balloonsLeft,
  canSwap,
  drainHm,
  hintBlock,
  hmIdle,
  hmXp,
  initHm,
  isLive,
  redactHm,
  setterOf,
  slotAction,
  stepHm,
  type HmGame,
  type HmInput,
} from './module-state.js';
import { T_ACTION, T_NONE, T_OFFER, hmLayout } from './surface-layout.js';

const by = (player: number, input: HmInput): SeatInput<HmInput>[] => [{ player, input }];

/** One step with one input, returning the events it produced. */
function act(st: HmGame, player: number, input: HmInput): GameEvent[] {
  stepHm(st, by(player, input));
  return [...drainHm(st)];
}

/** A vs-ai match in which the setter (seat 1) has picked offer `index`. */
function picked(seed = 5, index = 0, opts: Parameters<typeof initHm>[1] = { mode: 'vs-ai' }): HmGame {
  const st = initHm(seed, opts);
  act(st, setterOf(st), { kind: 'pick', index });
  return st;
}

/** A round on a chosen secret (the offers are swapped so the word is a real pick). */
function roundOn(word: string, opts: Parameters<typeof initHm>[1] = { mode: 'vs-ai' }): HmGame {
  const st = initHm(3, opts);
  const index = secretIndex(word);
  expect(index, word).toBeGreaterThanOrEqual(0);
  if (!st.offers.includes(index)) st.offers[0] = index;
  act(st, setterOf(st), { kind: 'pick', index: st.offers.indexOf(index) });
  expect(st.secret).toBe(word);
  return st;
}

const guessAll = (st: HmGame, letters: string): GameEvent[] => [...letters].flatMap((letter) => act(st, st.guesser, { kind: 'guess', letter }));
const wrongLetters = (word: string, n: number): string =>
  ALPHABET.filter((l) => !word.includes(l))
    .slice(0, n)
    .join('');
const settle = (st: HmGame, steps: number): void => {
  for (let i = 0; i < steps; i++) stepHm(st, []);
  drainHm(st);
};

describe('hangman module', () => {
  it('passes the contract checks and keeps its id', () => {
    expect(validateGame(hangman)).toEqual([]);
    expect(hangman.meta).toBe(HM_META);
    expect(hangman.meta.id).toBe('hangman');
    expect(hangman.meta.kind).toBe('word');
    expect(hangman.meta.pacing).toBe('turn-based');
    expect(hangman.meta.players).toEqual({ min: 2, max: 2 });
    expect(hangman.meta.needsReleaseEvents).toBe(false);
    expect(hangman.meta.saveVersion).toBe(HM_SAVE_VERSION);
    expect(hangman.meta.net).toBe('host-secret');
    for (const cue of hangman.events?.cues ?? []) expect(hangman.events?.cueFallbacks?.[cue], cue).toBeDefined();
    expect(hangman.events?.achievements?.map((a) => a.id)).toEqual(expect.arrayContaining(Object.values(ACHIEVEMENT)));
  });

  it('starts with seat 0 guessing and six distinct seeded offers for the setter', () => {
    const st = initHm(11, { mode: 'vs-ai' });
    expect(st.phase).toBe('pick');
    expect(st.guesser).toBe(0);
    expect(setterOf(st)).toBe(1);
    expect(st.offers.length).toBe(OFFER_COUNT);
    expect(new Set(st.offers).size).toBe(OFFER_COUNT);
    for (const i of st.offers) expect(SECRETS[i]).toBeDefined();
    expect(st.secret).toBe('');
    expect(st.pattern).toBe('');
    // Seeded: the same seed deals the same words, another seed others.
    expect(initHm(11, { mode: 'vs-ai' }).offers).toEqual(st.offers);
    expect(initHm(12, { mode: 'vs-ai' }).offers).not.toEqual(st.offers);
    expect(initHm(11, { mode: 'vs-ai', options: { role: 'set' } }).guesser).toBe(1);
  });

  it('lets only the setter pick, and only one of the offers', () => {
    const st = initHm(5, { mode: 'vs-ai' });
    act(st, 0, { kind: 'pick', index: 1 });
    act(st, 1, { kind: 'pick', index: 6 });
    act(st, 1, { kind: 'pick', index: -1 });
    act(st, 1, { kind: 'pick', index: 1.5 });
    act(st, 2, { kind: 'pick', index: 1 });
    expect(st.phase).toBe('pick');
    // Nobody guesses before there is a word.
    act(st, 0, { kind: 'guess', letter: 'e' });
    expect(st.guessed).toBe('');
    const word = SECRETS[st.offers[1]!]!;
    expect(act(st, 1, { kind: 'pick', index: 1 })).toContainEqual({ type: 'cue', cue: CUE.pick });
    expect(st.phase).toBe('guess');
    expect(st.secret).toBe(word.word);
    expect(st.category).toBe(word.category);
    expect(st.pattern).toBe('_'.repeat(word.word.length));
    // The word stands: a second pick changes nothing.
    act(st, 1, { kind: 'pick', index: 2 });
    expect(st.secret).toBe(word.word);
  });

  it('shows every place of a found letter, pops a balloon for a wrong one, and takes guesses only from the guesser', () => {
    const st = roundOn('pebble');
    expect(act(st, 1, { kind: 'guess', letter: 'e' })).toEqual([]);
    expect(st.guessed).toBe('');
    const hit = act(st, 0, { kind: 'guess', letter: 'e' });
    expect(st.pattern).toBe('_e___e');
    expect(st.lastCount).toBe(2);
    expect(st.lost).toBe(0);
    expect(hit).toContainEqual({ type: 'cue', cue: CUE.hit, pitch: 0 });
    const miss = act(st, 0, { kind: 'guess', letter: 'z' });
    expect(st.wrong).toBe('z');
    expect(st.lost).toBe(1);
    expect(balloonsLeft(st)).toBe(MAX_BALLOONS - 1);
    expect(miss).toContainEqual({ type: 'cue', cue: CUE.pop, pitch: -1 });
    // Not letters: ignored without a trace.
    for (const letter of ['', 'E', 'ab', '1', '_']) act(st, 0, { kind: 'guess', letter });
    act(st, 0, { kind: 'guess', letter: 7 as unknown as string });
    expect(st.guessed).toBe('ez');
  });

  it('says so when a letter was tried already, without taking a balloon', () => {
    const st = roundOn('pebble');
    guessAll(st, 'ez');
    const again = act(st, 0, { kind: 'guess', letter: 'z' });
    expect(again).toEqual([{ type: 'cue', cue: CUE.bump, volume: 0.6 }]);
    expect(st.note).toBe('repeat');
    expect(st.lost).toBe(1);
    expect(st.guessed).toBe('ez');
  });

  it('ends a solved round with one result for the guesser, paid by the balloons kept', () => {
    const st = roundOn('pebble');
    guessAll(st, 'zq');
    const ev = guessAll(st, 'pebl');
    expect(st.phase).toBe('over');
    expect(st.winner).toBe(0);
    expect(st.reveal).toBe('pebble');
    const points = SOLVE_BASE + SOLVE_PER_BALLOON * 5;
    expect(st.points).toEqual([points, 0]);
    expect(st.tally).toEqual([1, 0]);
    expect(ev.filter((e) => e.type === 'result')).toEqual([{ type: 'result', outcome: 'win', winner: 0, scores: [points, 0], stats: { round: 1, guesser: 0, guesses: 6, misses: 2, balloons: 5 } }]);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.solve });
    expect(ev).toContainEqual({ type: 'score', player: 0, score: points });
    expect(ev).toContainEqual({ type: 'stat', key: 'words', delta: 1 });
    expect(ev.some((e) => e.type === 'achievement')).toBe(false);
    // No guesses after the end.
    expect(act(st, 0, { kind: 'guess', letter: 'x' })).toEqual([]);
    expect(st.guessed).toBe('zqpebl');
  });

  it('ends a round with the last balloon: the setter wins it and the word is shown', () => {
    const st = roundOn('pebble');
    const ev = guessAll(st, wrongLetters('pebble', MAX_BALLOONS));
    expect(st.phase).toBe('over');
    expect(st.lost).toBe(MAX_BALLOONS);
    expect(st.winner).toBe(1);
    expect(st.reveal).toBe('pebble');
    expect(st.pattern).toBe('______');
    expect(st.points).toEqual([0, SINK_POINTS]);
    expect(ev.filter((e) => e.type === 'result')).toEqual([{ type: 'result', outcome: 'win', winner: 1, scores: [0, SINK_POINTS], stats: { round: 1, guesser: 0, guesses: 7, misses: 7, balloons: 0 } }]);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.splash });
    expect(ev.some((e) => e.type === 'stat' && e.key === 'words')).toBe(false);
  });

  it('marks a clean solve and a solve on the last balloon', () => {
    const clean = roundOn('pebble');
    expect(guessAll(clean, 'pebl')).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.fullFlight });
    const close = roundOn('pebble');
    guessAll(close, wrongLetters('pebble', MAX_BALLOONS - 1));
    const ev = guessAll(close, 'pebl');
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.lastBalloon });
    expect(close.points[0]).toBe(SOLVE_BASE + SOLVE_PER_BALLOON);
  });

  it('gives one hint a round for a balloon: a hidden letter, in all its places', () => {
    const st = roundOn('pebble');
    expect(act(st, 1, { kind: 'hint' })).toEqual([]);
    const ev = act(st, 0, { kind: 'hint' });
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.hint });
    expect(st.hinted).toMatch(/^[pebl]$/);
    expect(st.guessed).toBe(st.hinted);
    expect(st.pattern).toBe([...'pebble'].map((c) => (c === st.hinted ? c : '_')).join(''));
    expect(st.lost).toBe(1);
    expect(st.wrong).toBe('');
    // Once a round.
    expect(hintBlock(st)).toBe('hint-used');
    expect(act(st, 0, { kind: 'hint' })).toEqual([{ type: 'cue', cue: CUE.bump, volume: 0.6 }]);
    expect(st.note).toBe('hint-used');
    expect(st.lost).toBe(1);
    // The same seed gives the same letter.
    const twin = roundOn('pebble');
    act(twin, 0, { kind: 'hint' });
    expect(twin.hinted).toBe(st.hinted);
  });

  it('refuses the hint on the last balloon and for the last hidden place, and the button agrees', () => {
    const last = roundOn('pebble');
    guessAll(last, wrongLetters('pebble', MAX_BALLOONS - 1));
    expect(hintBlock(last)).toBe('hint-last');
    expect(slotAction(last, 0, 0)).toBeUndefined();
    act(last, 0, { kind: 'hint' });
    expect(last.note).toBe('hint-last');
    expect(last.phase).toBe('guess');
    expect(last.hinted).toBe('');

    const solo = roundOn('donut');
    guessAll(solo, 'donu');
    expect(solo.pattern).toBe('donu_');
    expect(hintBlock(solo)).toBe('hint-solo');
    expect(slotAction(solo, 0, 0)).toBeUndefined();
    act(solo, 0, { kind: 'hint' });
    expect(solo.note).toBe('hint-solo');
    expect(solo.pattern).toBe('donu_');

    // The rule reads public facts only: the redacted state answers the same.
    const open = roundOn('pebble');
    expect(hintBlock(open)).toBe('');
    expect(slotAction(open, 0, 0)).toBe('hint');
    expect(slotAction(redactHm(open, 0), 0, 0)).toBe('hint');
    expect(slotAction(open, 1, 0)).toBeUndefined();
  });

  it('lets a hint that completes the word end the round as solved', () => {
    const st = roundOn('pebble');
    guessAll(st, 'pel');
    expect(st.pattern).toBe('pe__le');
    const ev = act(st, 0, { kind: 'hint' });
    expect(st.hinted).toBe('b');
    expect(st.phase).toBe('over');
    expect(st.winner).toBe(0);
    expect(st.points[0]).toBe(SOLVE_BASE + SOLVE_PER_BALLOON * (MAX_BALLOONS - 1));
    expect(ev.filter((e) => e.type === 'result').length).toBe(1);
  });

  it('redraws the offers up to three times a round, never repeating a word', () => {
    const st = initHm(5, { mode: 'vs-ai' });
    const seen = new Set(st.offers);
    act(st, 0, { kind: 'shuffle' });
    expect(st.shuffles).toBe(0);
    for (let i = 1; i <= MAX_SHUFFLES; i++) {
      expect(slotAction(st, 1, 0)).toBe('shuffle');
      act(st, 1, { kind: 'shuffle' });
      expect(st.shuffles).toBe(i);
      for (const o of st.offers) {
        expect(seen.has(o)).toBe(false);
        seen.add(o);
      }
    }
    expect(slotAction(st, 1, 0)).toBeUndefined();
    const before = [...st.offers];
    expect(act(st, 1, { kind: 'shuffle' })).toEqual([{ type: 'cue', cue: CUE.bump, volume: 0.6 }]);
    expect(st.note).toBe('no-shuffle');
    expect(st.offers).toEqual(before);
  });

  it('moves the setter cursor over the two columns with wraparound and picks at it on confirm', () => {
    const st = initHm(5, { mode: 'vs-ai', options: { role: 'set' } });
    expect(setterOf(st)).toBe(0);
    act(st, 0, { kind: 'move', dir: 'down' });
    expect(st.cursor[0]).toBe(2);
    act(st, 0, { kind: 'move', dir: 'right' });
    expect(st.cursor[0]).toBe(3);
    act(st, 0, { kind: 'move', dir: 'right' });
    expect(st.cursor[0]).toBe(2);
    act(st, 0, { kind: 'move', dir: 'up' });
    act(st, 0, { kind: 'move', dir: 'up' });
    expect(st.cursor[0]).toBe(4);
    act(st, 0, { kind: 'move', dir: 'down' });
    expect(st.cursor[0]).toBe(0);
    act(st, 0, { kind: 'move', dir: 'left' });
    expect(st.cursor[0]).toBe(1);
    // The guesser has no cursor to move.
    act(st, 1, { kind: 'move', dir: 'down' });
    expect(st.cursor[1]).toBe(0);
    act(st, 0, { kind: 'confirm' });
    expect(st.phase).toBe('guess');
    expect(st.secret).toBe(SECRETS[st.offers[1]!]!.word);
  });

  it('swaps the roles before the first guess or between rounds, never mid-round', () => {
    const st = initHm(5, { mode: 'vs-ai' });
    expect(canSwap(st)).toBe(true);
    expect(slotAction(st, 0, 1)).toBe('swap');
    const offers = [...st.offers];
    act(st, 0, { kind: 'swap' });
    expect(st.guesser).toBe(1);
    expect(st.round).toBe(0);
    expect(st.phase).toBe('pick');
    expect(st.offers).not.toEqual(offers);
    // After the pick, still before a guess: either seat may swap back.
    act(st, 0, { kind: 'pick', index: 0 });
    act(st, 1, { kind: 'swap' });
    expect(st.guesser).toBe(0);
    expect(st.phase).toBe('pick');
    expect(st.secret).toBe('');
    // Mid-round: refused, with a note.
    act(st, 1, { kind: 'pick', index: 0 });
    act(st, 0, { kind: 'guess', letter: 'e' });
    expect(canSwap(st)).toBe(false);
    expect(slotAction(st, 0, 1)).toBeUndefined();
    expect(act(st, 0, { kind: 'swap' })).toEqual([{ type: 'cue', cue: CUE.bump, volume: 0.6 }]);
    expect(st.note).toBe('no-swap');
    expect(st.guesser).toBe(0);
    // Between rounds: a swap starts the next round with the roles turned.
    guessAll(st, wrongLetters(st.secret + 'e', MAX_BALLOONS));
    expect(st.phase).toBe('over');
    act(st, 0, { kind: 'swap' });
    expect(st.phase).toBe('over');
    settle(st, NEXT_DELAY);
    act(st, 0, { kind: 'swap' });
    expect(st.phase).toBe('pick');
    expect(st.round).toBe(1);
    expect(st.guesser).toBe(1);
  });

  it('starts the next round after a short pause: the same roles against the bot, alternating over LAN', () => {
    const st = roundOn('pebble');
    guessAll(st, 'pebl');
    act(st, 0, { kind: 'next' });
    expect(st.phase).toBe('over');
    settle(st, NEXT_DELAY);
    expect(slotAction(st, 0, 0)).toBe('next');
    const used = st.used.length;
    act(st, 1, { kind: 'confirm' });
    expect(st.phase).toBe('pick');
    expect(st.round).toBe(1);
    expect(st.guesser).toBe(0);
    expect(st.points[0]).toBeGreaterThan(0);
    expect(st.tally).toEqual([1, 0]);
    expect(st.guessed).toBe('');
    expect(st.lost).toBe(0);
    expect(st.reveal).toBe('');
    expect(st.used.length).toBe(used + OFFER_COUNT);

    const lan = roundOn('pebble', { mode: 'lan' });
    expect(canSwap(lan)).toBe(false);
    act(lan, 0, { kind: 'swap' });
    expect(lan.guesser).toBe(0);
    guessAll(lan, 'pebl');
    settle(lan, NEXT_DELAY);
    expect(slotAction(lan, 0, 1)).toBeUndefined();
    act(lan, 0, { kind: 'next' });
    expect(lan.guesser).toBe(1);
    expect(lan.round).toBe(1);
  });

  it('never runs out of words: the used list starts over when the list runs low', () => {
    const st = initHm(8, { mode: 'vs-ai' });
    let rounds = 0;
    while (rounds < 130) {
      act(st, 1, { kind: 'pick', index: 0 });
      guessAll(st, [...new Set(st.secret)].join(''));
      settle(st, NEXT_DELAY);
      act(st, 0, { kind: 'next' });
      rounds++;
    }
    expect(st.round).toBe(130);
    expect(st.used.length).toBeLessThanOrEqual(SECRETS.length);
    expect(new Set(st.used).size).toBe(st.used.length);
  });

  it('resolves clicks through the layout: a key guesses, an offer picks, a button acts, by role and phase', () => {
    const view = { w: 77, h: 23 };
    const lay = hmLayout(view.w, view.h);
    const mid = (r: { x: number; y: number; width: number; height: number }) => ({ x: r.x + Math.floor(r.width / 2), y: r.y + Math.floor(r.height / 2) });
    const click = (st: HmGame, seat: number, at: { x: number; y: number }, press = true) => act(st, seat, { kind: 'point', ...at, ...view, press });

    const st = initHm(5, { mode: 'vs-ai', options: { role: 'set' } });
    // The guesser's clicks on the offers mean nothing; the setter's pick.
    click(st, 1, mid(lay.offers[3]!));
    expect(st.phase).toBe('pick');
    click(st, 0, mid(lay.offers[3]!), false);
    expect(st.hover[0]).toBe(T_OFFER + 3);
    click(st, 0, mid(lay.actions[0]!));
    expect(st.shuffles).toBe(1);
    const word = SECRETS[st.offers[3]!]!.word;
    click(st, 0, mid(lay.offers[3]!));
    expect(st.secret).toBe(word);
    // Now the same cells are keys, and only the guesser's clicks count.
    const letter = word[0]!;
    const keyAt = mid(lay.keys[letter.charCodeAt(0) - 97]!);
    click(st, 0, keyAt);
    expect(st.guessed).toBe('');
    click(st, 1, keyAt, false);
    expect(st.hover[1]).toBe(letter.charCodeAt(0) - 97);
    click(st, 1, keyAt);
    expect(st.guessed).toBe(letter);
    // A tried key is no longer live, and the picture is no target at all.
    click(st, 1, keyAt, false);
    expect(st.hover[1]).toBe(T_NONE);
    expect(isLive(st, 1, letter.charCodeAt(0) - 97)).toBe(false);
    expect(click(st, 1, { x: lay.scene.x + 1, y: lay.scene.y + 1 })).toEqual([]);
    // The hint button.
    click(st, 1, mid(lay.actions[0]!), false);
    expect(st.hover[1]).toBe(T_ACTION);
    click(st, 1, mid(lay.actions[0]!));
    expect(st.hinted).not.toBe('');
    // Malformed points and unknown inputs are dropped.
    const facts = (): string => JSON.stringify([st.guessed, st.wrong, st.lost, st.hinted, st.phase, st.hover, st.cursor, st.note]);
    const before = facts();
    for (const bad of [{ x: 1.5, y: 2 }, { x: -7, y: 2 }, { x: 5000, y: 2 }, { x: Number.NaN, y: 2 }]) expect(click(st, 1, bad)).toEqual([]);
    expect(act(st, 1, { kind: 'point', x: 3, y: 3, w: 0, h: 23, press: true })).toEqual([]);
    expect(act(st, 1, { kind: 'wat' } as unknown as HmInput)).toEqual([]);
    expect(facts()).toBe(before);
    expect(st.guessed.length).toBe(2);
  });

  it('reports a new personal best once, for seat 0, outside LAN only', () => {
    const st = roundOn('pebble', { mode: 'vs-ai', best: 50 });
    const ev = guessAll(st, 'pebl');
    expect(ev).toContainEqual({ type: 'best', player: 0, score: st.points[0], previous: 50 });
    settle(st, NEXT_DELAY);
    act(st, 0, { kind: 'next' });
    act(st, 1, { kind: 'pick', index: 0 });
    expect(guessAll(st, [...new Set(st.secret)].join('')).some((e) => e.type === 'best')).toBe(false);
    const lan = roundOn('pebble', { mode: 'lan', best: 0 });
    expect(guessAll(lan, 'pebl').some((e) => e.type === 'best')).toBe(false);
    const none = roundOn('pebble', { mode: 'vs-ai' });
    expect(guessAll(none, 'pebl').some((e) => e.type === 'best')).toBe(false);
    // The setter's points are seat 1's here: no best for a sunk guesser.
    const sunk = roundOn('pebble', { mode: 'vs-ai', best: 0 });
    expect(guessAll(sunk, wrongLetters('pebble', MAX_BALLOONS)).some((e) => e.type === 'best')).toBe(false);
  });

  it('gives base XP by role and outcome for the local seat, and none for an abandoned round', () => {
    const solved = { type: 'result', outcome: 'win', winner: 0, stats: { round: 1, guesser: 0, guesses: 6, misses: 1, balloons: 6 } } as const;
    const sunk = { type: 'result', outcome: 'win', winner: 1, stats: { round: 1, guesser: 0, guesses: 7, misses: 7, balloons: 0 } } as const;
    expect(hangman.events?.xpFor).toBe(hmXp);
    expect(baseXpFor(hangman, solved, 0)).toBe(HM_XP.solved);
    expect(baseXpFor(hangman, sunk, 0)).toBe(HM_XP.sunk);
    expect(baseXpFor(hangman, sunk, 1)).toBe(HM_XP.setWin);
    expect(baseXpFor(hangman, solved, 1)).toBe(HM_XP.setLoss);
    expect(baseXpFor(hangman, { type: 'result', outcome: 'abandoned', stats: { round: 1, guesser: 0 } }, 0)).toBe(0);
    expect(HM_XP.solved).toBeGreaterThan(HM_XP.setWin);
    expect(HM_XP.setWin).toBeGreaterThan(HM_XP.sunk);
  });

  it("idles on a person's turn once the pictures have settled, never in attract mode", () => {
    const st = picked();
    expect(hmIdle(st)).toBe(false);
    for (let i = 0; i <= MAX_THINK + 2; i++) stepHm(st, []);
    expect(hmIdle(st)).toBe(true);
    act(st, 0, { kind: 'guess', letter: 'z' });
    expect(hmIdle(st)).toBe(false);
    for (let i = 0; i < 80; i++) stepHm(st, []);
    expect(hmIdle(st)).toBe(true);
    const over = roundOn('pebble');
    guessAll(over, 'pebl');
    expect(hmIdle(over)).toBe(false);
    for (let i = 0; i < 80; i++) stepHm(over, []);
    expect(hmIdle(over)).toBe(true);
    const attract = initHm(1, { mode: 'attract' });
    for (let i = 0; i < 200; i++) stepHm(attract, []);
    expect(hmIdle(attract)).toBe(false);
  });

  it('starts the calm music on the first step, once', () => {
    const st = initHm(1, { mode: 'vs-ai' });
    stepHm(st, []);
    expect(drainHm(st)).toEqual([{ type: 'music', track: 'bgm.calm' }]);
    stepHm(st, []);
    expect(drainHm(st)).toEqual([]);
  });

  it('is deterministic over many bot rounds and under a scripted hand', () => {
    const seats = [
      { kind: 'bot' as const, name: 'A', level: 'normal' as const },
      { kind: 'bot' as const, name: 'B', level: 'easy' as const },
    ];
    expect(checkDeterminism({ game: hangman, seed: 5, steps: 90 * 30, opts: { seats, mode: 'attract' } })).toEqual({ ok: true });
    expect(checkDeterminism({ game: hangman, seed: 6, steps: 40 * 30, opts: { seats: [{ kind: 'local', name: 'P' }, seats[0]!], mode: 'vs-ai' }, inputs: SCRIPTED_HAND })).toEqual({ ok: true });
  });

  it('replays the golden matches to their pinned hashes', () => {
    for (const run of HM_GOLDEN) expect(run.hashes.length).toBe(run.steps / 300);
    expect(checkGolden()).toEqual([]);
    // The scripted hand uses every kind of input, clicks and hovers included.
    const kinds = new Set<string>(SCRIPTED_HAND.map((i) => (i.input.kind === 'point' ? (i.input.press ? 'click' : 'hover') : i.input.kind)));
    for (const kind of ['guess', 'hint', 'click', 'hover', 'confirm', 'shuffle', 'move', 'next', 'swap']) expect(kinds.has(kind), kind).toBe(true);
    for (const i of SCRIPTED_HAND) expect(isHmInput(i.input)).toBe(true);
  });
});

describe('words', () => {
  it('keeps a local list of unique secrets, 4 to 12 letters, each with a category', () => {
    expect(SECRETS.length).toBeGreaterThan(500);
    expect(new Set(SECRETS.map((s) => s.word)).size).toBe(SECRETS.length);
    for (const s of SECRETS) {
      expect(s.word, s.word).toMatch(/^[a-z]+$/);
      expect(s.word.length).toBeGreaterThanOrEqual(MIN_WORD);
      expect(s.word.length).toBeLessThanOrEqual(MAX_WORD);
      expect(s.category.length).toBeGreaterThan(2);
      expect(categoryOf(s.word)).toBe(s.category);
    }
    expect(secretIndex('not-a-word')).toBe(-1);
    expect([...FREQ_ORDER].sort()).toEqual([...ALPHABET]);
  });

  it('finds the words that fit a pattern and its wrong letters, and ranks the untried letters by them', () => {
    const fits = fittingWords('_e___e', 'z');
    expect(fits).toContain('pebble');
    for (const w of fits) {
      expect(w.length).toBe(6);
      expect(w[1]).toBe('e');
      expect(w[5]).toBe('e');
      expect(w.includes('z')).toBe(false);
      // A hidden place cannot hold a letter that already shows.
      expect([0, 2, 3, 4].every((i) => w[i] !== 'e')).toBe(true);
    }
    const odds = letterOdds('_e___e', 'ez', 'z');
    expect(odds.length).toBe(24);
    expect(odds.some((o) => o.letter === 'e' || o.letter === 'z')).toBe(false);
    for (let i = 1; i < odds.length; i++) expect(odds[i - 1]!.count).toBeGreaterThanOrEqual(odds[i]!.count);
    expect(odds[0]!.share).toBeGreaterThan(0);
    expect(odds[0]!.share).toBeLessThanOrEqual(1);
    // No listed word fits: plain English frequency.
    const tried = 'etaoinsrhldcumfpgwybvkxj';
    expect(fittingWords('____________', tried)).toEqual([]);
    expect(letterOdds('____________', tried, tried)).toEqual([
      { letter: 'q', count: 0, share: 0 },
      { letter: 'z', count: 0, share: 0 },
    ]);
  });

  it('measures how tough a word is for a plain-frequency guesser', () => {
    expect(toughness('tea')).toBe(0);
    expect(toughness('jazz')).toBeGreaterThan(toughness('tones'));
    const ranks = [0, 0, 0, 0, 0, 0];
    for (const s of SECRETS) ranks[toughnessRank(s.word)]!++;
    // Every rank is in use, none holds most of the list.
    for (let r = 1; r <= 5; r++) {
      expect(ranks[r]!).toBeGreaterThan(SECRETS.length * 0.08);
      expect(ranks[r]!).toBeLessThan(SECRETS.length * 0.4);
    }
  });
});

describe('bot', () => {
  const playOut = (word: string, level: BotLevel, seed: number): boolean => {
    const rng = createRng(seed);
    let pattern = '_'.repeat(word.length);
    let guessed = '';
    let wrong = '';
    while (pattern.includes('_') && wrong.length < MAX_BALLOONS) {
      const letter = chooseLetter({ pattern, guessed, wrong }, level, rng)!;
      expect(guessed.includes(letter)).toBe(false);
      guessed += letter;
      if (word.includes(letter)) pattern = [...word].map((c) => (guessed.includes(c) ? c : '_')).join('');
      else wrong += letter;
    }
    return !pattern.includes('_');
  };

  it('guesses by letter frequency among the words that fit: the hard bot solves every secret', () => {
    for (const s of SECRETS) expect(playOut(s.word, 'hard', 1), s.word).toBe(true);
    // The first guess of a round is the most common letter among the words of that length.
    const first = chooseLetter({ pattern: '______', guessed: '', wrong: '' }, 'hard', createRng(1));
    expect(first).toBe(letterOdds('______', '', '')[0]!.letter);
  });

  it('plays worse at lower levels: easy is sunk often, normal now and then', () => {
    const rate = (level: BotLevel): number => SECRETS.filter((s, i) => playOut(s.word, level, i)).length / SECRETS.length;
    const easy = rate('easy');
    const normal = rate('normal');
    expect(SLIP.hard).toBe(0);
    expect(easy).toBeGreaterThan(0.45);
    expect(easy).toBeLessThan(0.8);
    expect(normal).toBeGreaterThan(0.82);
    expect(normal).toBeLessThan(0.98);
    expect(normal).toBeGreaterThan(easy + 0.1);
  });

  it('never looks at the secret: the same move from the full state and from the guesser’s redacted copy', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const st = picked(seed, seed % OFFER_COUNT);
      for (let k = 0; k < 6 && st.phase === 'guess'; k++) {
        settle(st, MAX_THINK);
        const full = hmBot(st, 0, 'normal', createRng(seed * 31 + k));
        const blind = hmBot(redactHm(st, 0), 0, 'normal', createRng(seed * 31 + k));
        expect(full).not.toBeNull();
        expect(blind).toEqual(full);
        act(st, 0, full!);
      }
    }
  });

  it('waits its think time, draws nothing from its rng while it waits, and moves only in its own role', () => {
    const st = initHm(2, { mode: 'vs-ai' });
    const rng = createRng(3);
    const copy = createRng(3);
    expect(hmBot(st, 1, 'easy', rng)).toBeNull();
    expect(hmBot(st, 0, 'easy', rng)).toBeNull();
    expect(rng.next()).toBe(copy.next());
    for (const level of ['easy', 'normal', 'hard'] as const) expect(thinkFrames(st, level)).toBeLessThanOrEqual(MAX_THINK);
    settle(st, MAX_THINK);
    // The guesser has nothing to do while the word is chosen.
    expect(hmBot(st, 0, 'hard', rng)).toBeNull();
    const pick = hmBot(st, 1, 'hard', rng);
    expect(pick?.kind).toBe('pick');
    act(st, 1, pick!);
    expect(hmBot(st, 1, 'hard', rng)).toBeNull();
    settle(st, MAX_THINK);
    expect(hmBot(st, 1, 'hard', rng)).toBeNull();
    expect(hmBot(st, 0, 'hard', rng)?.kind).toBe('guess');
  });

  it('picks gentle words on easy and tough ones on hard', () => {
    const st = initHm(4, { mode: 'vs-ai' });
    const ranked = st.offers.map((w, i) => ({ i, t: toughness(SECRETS[w]!.word) })).sort((a, b) => a.t - b.t || a.i - b.i);
    for (let seed = 0; seed < 20; seed++) {
      expect(ranked.slice(0, 2).map((r) => r.i)).toContain(chooseOffer(st.offers, 'easy', createRng(seed)));
      expect(ranked.slice(-2).map((r) => r.i)).toContain(chooseOffer(st.offers, 'hard', createRng(seed)));
      expect(chooseOffer(st.offers, 'normal', createRng(seed))).toBeLessThan(OFFER_COUNT);
    }
  });

  it('starts the next round itself only in attract matches', () => {
    const st = roundOn('pebble');
    guessAll(st, 'pebl');
    settle(st, ATTRACT_NEXT + 5);
    expect(hmBot(st, 0, 'normal', createRng(1))).toBeNull();
    expect(hmBot(st, 1, 'normal', createRng(1))).toBeNull();
    const attract = roundOn('pebble', { mode: 'attract' });
    guessAll(attract, 'pebl');
    settle(attract, NEXT_DELAY);
    expect(hmBot(attract, 0, 'normal', createRng(1))).toBeNull();
    settle(attract, ATTRACT_NEXT);
    expect(hmBot(attract, 0, 'normal', createRng(1))).toEqual({ kind: 'next' });
    expect(hmBot(attract, 1, 'normal', createRng(1))).toBeNull();
  });
});

describe('agent seats', () => {
  it('offers the setter its six words, toughest first, and the guesser nothing yet', () => {
    const st = initHm(5, { mode: 'vs-ai' });
    expect(hangman.candidates!(st, 0)).toEqual([]);
    expect(hangman.candidates!(st, 2)).toEqual([]);
    const words = hangman.candidates!(st, 1);
    expect(words.length).toBe(OFFER_COUNT);
    expect(words.map((c) => c.id).sort()).toEqual(st.offers.map((i) => SECRETS[i]!.word).sort());
    for (let i = 1; i < words.length; i++) expect(words[i - 1]!.score).toBeGreaterThanOrEqual(words[i]!.score);
    for (const c of words) {
      expect(isHmInput(c.input)).toBe(true);
      expect(c.score).toBeGreaterThanOrEqual(0);
      expect(c.score).toBeLessThanOrEqual(1);
      expect(c.label).toContain(categoryOf(c.id));
    }
    // Picking a candidate sets exactly that word.
    const choice = words[2]!;
    act(st, 1, choice.input);
    expect(st.secret).toBe(choice.id);
  });

  it('offers the guesser the untried letters, likeliest first, and the setter nothing', () => {
    const st = roundOn('pebble');
    guessAll(st, 'ez');
    expect(hangman.candidates!(st, 1)).toEqual([]);
    const letters = hangman.candidates!(st, 0);
    expect(letters.length).toBe(24);
    expect(letters.some((c) => c.id === 'e' || c.id === 'z')).toBe(false);
    for (let i = 1; i < letters.length; i++) expect(letters[i - 1]!.score).toBeGreaterThanOrEqual(letters[i]!.score);
    for (const c of letters) {
      expect(isHmInput(c.input)).toBe(true);
      expect(c.input).toEqual({ kind: 'guess', letter: c.id });
      expect(Math.abs(c.score)).toBeLessThanOrEqual(1);
    }
    expect(hangman.candidates!(st, 0)).toEqual(letters);
    // Guessing a candidate is a legal move.
    act(st, 0, letters[0]!.input);
    expect(st.guessed).toBe(`ez${letters[0]!.id}`);
  });

  it('offers the next round once a round has ended', () => {
    const st = roundOn('pebble');
    guessAll(st, 'pebl');
    expect(hangman.candidates!(st, 0)).toEqual([]);
    settle(st, NEXT_DELAY);
    expect(hangman.candidates!(st, 1)).toEqual([{ id: 'next', label: 'Start the next round', score: 0, input: { kind: 'next' } }]);
  });

  it('describes the round in text for both roles', () => {
    const st = roundOn('pebble');
    guessAll(st, 'ezq');
    const mine = hangman.publicState!(st, 0);
    expect(mine).toContain('You guess the word');
    expect(mine).toContain('Word: _ e _ _ _ e (6 letters, category: Nature)');
    expect(mine).toContain('Letters found: E.');
    expect(mine).toContain('Wrong letters: Z, Q.');
    expect(mine).toContain('Balloons left: 5 of 7');
    expect(mine).toContain('It is your turn: guess one letter.');
    const theirs = hangman.publicState!(st, 1);
    expect(theirs).toContain('You set the word');
    expect(theirs).toContain('The other seat is guessing.');
    const choosing = initHm(5, { mode: 'vs-ai' });
    expect(hangman.publicState!(choosing, 1)).toContain('Choose the secret word from the offered words.');
    expect(hangman.publicState!(choosing, 0)).toContain('The other seat is choosing the secret word.');
  });
});

describe('the secret stays on the setter’s side', () => {
  /** Two rounds with the same public facts and different secrets. */
  function twins(): [HmGame, HmGame] {
    const a = roundOn('burger');
    const b = roundOn('butter');
    for (const st of [a, b]) guessAll(st, 'ezq');
    expect(a.pattern).toBe(b.pattern);
    expect(a.category).toBe(b.category);
    return [a, b];
  }

  it('publicState never holds the secret while a round is played, for either seat', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const st = picked(seed, seed % OFFER_COUNT);
      const offered = st.offers.map((i) => SECRETS[i]!.word);
      // Nothing of the offers either while they are chosen from.
      const choosing = initHm(seed, { mode: 'vs-ai' });
      const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^a-z]+/);
      for (const seat of [0, 1]) for (const w of offered) expect(wordsOf(hangman.publicState!(choosing, seat)).includes(w), `${seed} ${w}`).toBe(false);
      for (let k = 0; k < 4 && st.phase === 'guess'; k++) {
        for (const seat of [0, 1]) expect(wordsOf(hangman.publicState!(st, seat)).includes(st.secret), `seed ${seed}: ${st.secret}`).toBe(false);
        act(st, 0, { kind: 'guess', letter: FREQ_ORDER[20 + k]! });
      }
    }
  });

  it('gives the same text and the same letter candidates whatever the secret behind the same public facts', () => {
    const [a, b] = twins();
    for (const seat of [0, 1]) expect(hmPublicState(a, seat)).toBe(hmPublicState(b, seat));
    expect(hmCandidates(a, 0)).toEqual(hmCandidates(b, 0));
    expect(hmBot(a, 0, 'hard', createRng(1))).toEqual(hmBot(b, 0, 'hard', createRng(1)));
  });

  it('names the word once the round is over', () => {
    const st = roundOn('pebble');
    guessAll(st, wrongLetters('pebble', MAX_BALLOONS));
    expect(hangman.publicState!(st, 0)).toContain('the word was "pebble"');
    expect(hangman.publicState!(st, 0)).toContain('You ran out of balloons.');
    expect(hangman.publicState!(st, 1)).toContain('The guesser ran out of balloons.');
  });

  it('redacts the guesser’s copy: no secret, no offers, no random stream; the setter keeps its own', () => {
    const st = roundOn('pebble');
    guessAll(st, 'ez');
    const blind = redactHm(st, 0);
    expect(blind.secret).toBe('');
    expect(blind.offers).toEqual([]);
    expect(blind.used).toEqual([]);
    expect([...blind.rng].every((w) => w === 0)).toBe(true);
    expect(JSON.stringify({ ...blind, rng: [...blind.rng] })).not.toContain('pebble');
    for (const key of ['pattern', 'guessed', 'wrong', 'lost', 'category', 'phase', 'points', 'tally', 'round', 'guesser'] as const) expect(blind[key]).toEqual(st[key]);
    // The original is untouched, and the setter's copy is complete.
    expect(st.secret).toBe('pebble');
    const own = redactHm(st, 1);
    expect(own.secret).toBe('pebble');
    expect(own.offers).toEqual(st.offers);
    expect(canonicalHash(own)).toBe(canonicalHash(st));
    // While the word is chosen, the guesser's copy does not say where the setter's cursor is.
    const choosing = initHm(5, { mode: 'vs-ai' });
    act(choosing, 1, { kind: 'move', dir: 'down' });
    expect(redactHm(choosing, 0).cursor[1]).toBe(0);
    expect(redactHm(choosing, 0).offers).toEqual([]);
  });
});

describe('input', () => {
  const feed = (ev: InputEvent, view = { width: 77, height: 23 }) => hangman.input(ev, { actions: fakeTracker([HM_KEYMAP]).feed(ev), view } as never);

  it('maps every letter (with or without Shift) to a guess: there is no letter command, not even Q', () => {
    for (const letter of ALPHABET) {
      expect(feed(key(letter))).toEqual({ kind: 'guess', letter });
      expect(feed(key(letter, { mods: Mod.Shift }))).toEqual({ kind: 'guess', letter });
    }
    expect(HM_KEYMAP.bindings.some((b) => b.action === 'game.quit' || b.action === 'game.pause')).toBe(false);
    expect(feed(key('a', { mods: Mod.Ctrl }))).toBeNull();
  });

  it('maps the hint, the offers, the redraw, the cursor, confirm and swap', () => {
    expect(feed(key('?'))).toEqual({ kind: 'hint' });
    expect(feed(key('/', { mods: Mod.Shift }))).toBeNull();
    expect(feed({ ...key('/', { mods: Mod.Shift }), shifted: '?' } as InputEvent)).toEqual({ kind: 'hint' });
    // `/` is the host's: the quick chat.
    expect(feed(key('/'))).toBeNull();
    expect(feed(key('1'))).toEqual({ kind: 'pick', index: 0 });
    expect(feed(key('6'))).toEqual({ kind: 'pick', index: 5 });
    expect(feed(key('kp3'))).toEqual({ kind: 'pick', index: 2 });
    expect(feed(key('7'))).toBeNull();
    expect(feed(key('0'))).toEqual({ kind: 'shuffle' });
    expect(feed(key('up'))).toEqual({ kind: 'move', dir: 'up' });
    expect(feed(key('down'))).toEqual({ kind: 'move', dir: 'down' });
    expect(feed(key('left'))).toEqual({ kind: 'move', dir: 'left' });
    expect(feed(key('right'))).toEqual({ kind: 'move', dir: 'right' });
    expect(feed(key('enter'))).toEqual({ kind: 'confirm' });
    expect(feed(key('space'))).toEqual({ kind: 'confirm' });
    expect(feed(key('tab'))).toEqual({ kind: 'swap' });
    expect(feed(key('escape'))).toBeNull();
  });

  it('sends a click and the pointer’s moves as points in the view, clamped', () => {
    expect(feed(mouse('down', 12, 7))).toEqual({ kind: 'point', x: 12, y: 7, w: 77, h: 23, press: true });
    expect(feed(mouse('move', 30, 9))).toEqual({ kind: 'point', x: 30, y: 9, w: 77, h: 23, press: false });
    expect(feed(mouse('drag', 30, 9))).toEqual({ kind: 'point', x: 30, y: 9, w: 77, h: 23, press: false });
    expect(feed(mouse('up', 30, 9))).toBeNull();
    expect(feed(mouse('down', 30, 9, { button: 'right' }))).toBeNull();
    expect(feed(mouse('down', -40, 99999))).toEqual({ kind: 'point', x: -1, y: 4096, w: 77, h: 23, press: true });
    for (const ev of [mouse('down', 12, 7), mouse('move', -3, 2), mouse('down', -40, 99999)]) expect(isHmInput(feed(ev))).toBe(true);
  });

  it('validates untrusted inputs', () => {
    expect(isHmInput({ kind: 'guess', letter: 'q' })).toBe(true);
    expect(isHmInput({ kind: 'guess', letter: 'Q' })).toBe(false);
    expect(isHmInput({ kind: 'guess', letter: 'qq' })).toBe(false);
    expect(isHmInput({ kind: 'pick', index: 5 })).toBe(true);
    expect(isHmInput({ kind: 'pick', index: 6 })).toBe(false);
    expect(isHmInput({ kind: 'move', dir: 'up' })).toBe(true);
    expect(isHmInput({ kind: 'move', dir: 'in' })).toBe(false);
    expect(isHmInput({ kind: 'point', x: 1, y: 2, w: 80, h: 24, press: true })).toBe(true);
    expect(isHmInput({ kind: 'point', x: 1.5, y: 2, w: 80, h: 24, press: true })).toBe(false);
    expect(isHmInput({ kind: 'point', x: 1, y: 2, w: 0, h: 24, press: true })).toBe(false);
    expect(isHmInput({ kind: 'point', x: 1, y: 2, w: 80, h: 24 })).toBe(false);
    for (const kind of ['hint', 'shuffle', 'confirm', 'next', 'swap']) expect(isHmInput({ kind })).toBe(true);
    expect(isHmInput({ kind: 'wat' })).toBe(false);
    expect(isHmInput(null)).toBe(false);
  });

  it('has a help text entry for every action, binds only presses, and shows one chip for the 26 letters', () => {
    const ids = new Set(HM_KEYMAP.actions.map((a) => a.id));
    expect(ids.size).toBe(HM_KEYMAP.actions.length);
    for (const b of HM_KEYMAP.bindings) {
      expect(ids.has(b.action), b.action).toBe(true);
      expect(b.chords.length).toBeGreaterThan(0);
      for (const chord of b.chords) if (chord.kind === 'mouse') expect(chord.action).toBe('down');
    }
    for (const a of HM_KEYMAP.actions) {
      expect(a.description?.length ?? 0, a.id).toBeGreaterThan(5);
      expect(HM_KEYMAP.bindings.some((b) => b.action === a.id), a.id).toBe(true);
    }
    expect(LETTER_ACTIONS.length).toBe(26);
    const shown = HM_KEYMAP.actions.filter((a) => LETTER_ACTIONS.includes(a.id) && a.hint !== false);
    expect(shown.map((a) => a.chip)).toEqual(['A-Z']);
    // The key names the prompts show come from the bindings.
    expect(legend('hangman.confirm')).toBe('Enter');
    expect(legend('hangman.swap')).toBe('Tab');
    expect(legend('hangman.hint')).toBe('?');
    expect(legend('hangman.shuffle')).toBe('0');
    expect(legend('hangman.offer1')).toBe('1');
    expect(legend('hangman.offer6')).toBe('6');
  });
});

describe('saves', () => {
  /** Everything but the music flag (restarts on Continue), pending events and the pointer. */
  const strip = (st: HmGame) => ({ ...st, musicOn: false, events: [], hover: [T_NONE, T_NONE] });
  const roundTrip = (st: HmGame): HmGame => deserializeHm(JSON.parse(JSON.stringify(serializeHm(st))));

  it('saves nothing before the first guess or in attract matches, then restores the identical match', () => {
    const st = initHm(9, { mode: 'vs-ai', best: 120 });
    expect(serializeHm(st)).toBeNull();
    act(st, 1, { kind: 'pick', index: 4 });
    expect(serializeHm(st)).toBeNull();
    expect(serializeHm(picked(9, 0, { mode: 'attract' }))).toBeNull();
    act(st, 0, { kind: 'guess', letter: 'e' });
    act(st, 0, { kind: 'guess', letter: 'z' });
    act(st, 0, { kind: 'hint' });
    act(st, 0, { kind: 'point', x: 40, y: 12, w: 77, h: 23, press: false });
    settle(st, 7);
    const save = JSON.parse(JSON.stringify(serializeHm(st)));
    expect(save.v).toBe(HM_SAVE_VERSION);
    // The file names the word by its place in the list, not in letters.
    expect(JSON.stringify(save)).not.toContain(st.secret);
    const back = deserializeHm(save);
    expect(canonicalHash(strip(back))).toBe(canonicalHash(strip(st)));
    expect(back.best).toBe(120);
    // And they play on identically, through the end of the round and into the next one's offers.
    const rest = [...new Set(st.secret)].filter((l) => !st.guessed.includes(l));
    for (const s of [st, back]) {
      for (const letter of rest) act(s, 0, { kind: 'guess', letter });
      expect(s.phase).toBe('over');
      settle(s, NEXT_DELAY);
      act(s, 0, { kind: 'next' });
      act(s, 1, { kind: 'shuffle' });
    }
    expect(back.offers).toEqual(st.offers);
    expect(canonicalHash(strip(back))).toBe(canonicalHash(strip(st)));
  });

  it('restores a finished round, a later round still being chosen, swapped roles and LAN matches', () => {
    const over = roundOn('pebble');
    guessAll(over, wrongLetters('pebble', MAX_BALLOONS));
    settle(over, 12);
    const o = roundTrip(over);
    expect(canonicalHash(strip(o))).toBe(canonicalHash(strip(over)));
    expect(o.phase).toBe('over');
    expect(o.winner).toBe(1);
    expect(o.reveal).toBe('pebble');

    settle(over, NEXT_DELAY);
    act(over, 0, { kind: 'swap' });
    act(over, 0, { kind: 'shuffle' });
    act(over, 0, { kind: 'move', dir: 'down' });
    const choosing = roundTrip(over);
    expect(choosing.phase).toBe('pick');
    expect(choosing.guesser).toBe(1);
    expect(choosing.shuffles).toBe(1);
    expect(canonicalHash(strip(choosing))).toBe(canonicalHash(strip(over)));

    const lan = roundOn('pebble', { mode: 'lan' });
    guessAll(lan, 'pe');
    expect(roundTrip(lan).alternate).toBe(true);
    expect(canonicalHash(strip(roundTrip(lan)))).toBe(canonicalHash(strip(lan)));
  });

  it('rejects impossible, malformed or other-version saves', () => {
    const st = roundOn('pebble');
    guessAll(st, 'ez');
    act(st, 0, { kind: 'hint' });
    const good = serializeHm(st) as Record<string, unknown>;
    expect(() => deserializeHm(good as never)).not.toThrow();
    const hinted = good['hinted'] as string;
    const bad = [
      null,
      [],
      'save',
      { ...good, v: HM_SAVE_VERSION + 1 },
      { ...good, phase: 'pick' },
      { ...good, phase: 'over' },
      { ...good, phase: 'play' },
      { ...good, secret: -1 },
      { ...good, secret: SECRETS.length },
      { ...good, guessed: 'eze' },
      { ...good, guessed: 'eZ' },
      { ...good, guessed: `ez${hinted}${wrongLetters('pebble', 12).replace('z', '')}` },
      { ...good, hinted: 'x' },
      { ...good, hinted: 'xy' },
      { ...good, guesser: 2 },
      { ...good, rng: [1, 2] },
      { ...good, offers: [1, 1, 2, 3, 4, 5] },
      { ...good, offers: [1, 2, 3] },
      { ...good, points: [1] },
      { ...good, cursor: [0, 6] },
      { ...good, shuffles: MAX_SHUFFLES + 1 },
      { ...good, note: 'boo' },
      { ...good, alternate: 'yes' },
      { ...good, used: [0, 0] },
      { ...good, turnFrames: -1 },
    ];
    for (const b of bad) expect(() => deserializeHm(b as never), JSON.stringify(b)?.slice(0, 80)).toThrow(/save/);
    // A hint that the rules could not have given: on the last balloon.
    const late = roundOn('pebble');
    guessAll(late, wrongLetters('pebble', MAX_BALLOONS - 1));
    const lateSave = serializeHm(late) as Record<string, unknown>;
    expect(() => deserializeHm({ ...lateSave, guessed: `${lateSave['guessed'] as string}p`, hinted: 'p' } as never)).toThrow(/save/);
  });
});

describe('originality and determinism hygiene', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const engineFiles = readdirSync(here).filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f) && !['logic.ts', 'robot.ts', 'words.ts'].includes(f));

  it('draws no gallows: the picture and the words about it are the balloon ride', () => {
    // Built from parts so this file does not match itself.
    const banned = new RegExp(['gal', 'lows|no', 'ose|sca', 'ffold|stick\\s*fig', 'ure|\\bhang', 'ed\\b'].join(''), 'i');
    for (const file of engineFiles) {
      const src = readFileSync(join(here, file), 'utf8')
        .split('\n')
        // Comments may say what the picture is not.
        .filter((line) => !/no gallows|No gallows/.test(line))
        .join('\n');
      expect(banned.test(src), file).toBe(false);
    }
    const words = [HM_META.tagline, ...HM_KEYMAP.actions.map((a) => `${a.label} ${a.description}`)].join(' ');
    expect(banned.test(words)).toBe(false);
    expect(HM_META.tagline.toLowerCase()).toContain('balloon');
  });

  it('keeps clocks and Math.random out of the simulation, the words, the bot and the renderer', () => {
    for (const file of engineFiles) {
      if (file === 'dev-play.ts') continue;
      const src = readFileSync(join(here, file), 'utf8');
      expect(/Date\.now|Math\.random|performance\.now|setTimeout|setInterval|new Date|process\.hrtime/.test(src), file).toBe(false);
    }
  });

  it('builds on the word lists only: nothing of the classic Ink game or the network is imported', () => {
    for (const file of engineFiles) {
      const src = readFileSync(join(here, file), 'utf8');
      const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]!);
      for (const spec of imports) {
        expect(/(^|\/)(logic|robot)\.js$|^\.\/index\.js$|^ink$|^react$|^node:(http|https|net|dgram|child_process)$/.test(spec), `${file}: ${spec}`).toBe(false);
        // Games import the engine's contracts and utilities only (the dev entry and the replay runner aside).
        if (spec.startsWith('../../engine/') && file !== 'dev-play.ts' && file !== 'golden.ts') expect(/^\.\.\/\.\.\/engine\/(contracts|util)\//.test(spec), `${file}: ${spec}`).toBe(true);
      }
    }
  });

  it('a step costs next to nothing: a bot move is one pass over the words of one length', () => {
    // Counted, not timed: the largest list a move scans.
    const longest = Math.max(...Array.from({ length: MAX_WORD + 1 }, (_, n) => fittingWords('_'.repeat(n), '').length));
    expect(longest).toBeLessThan(1000);
  });
});
