/**
 * What every opponent may say, across the games: the lines fit their bubble, say nothing twice, and
 * leave nothing unfilled; a hook changes nothing in the state and gives a moment one name.
 */

import { describe, expect, it } from 'vitest';
import type { GameModule, GameOpts, SeatInfo, TalkCue } from '../engine/contracts/index.js';
import { createRng, seedRng } from '../engine/contracts/index.js';
import { defaultMeasure } from '../engine/render/text-measure.js';
import { MIN_TEXT, fitTalk, wrapTalk } from '../engine/util/talk-bubble.js';
import * as shared from '../engine/util/talk-lines.js';
import { BRAWL_LINES } from './beak-brawl/talk.js';
import { LOB_LINES } from './bread-lobbers/talk.js';
import { CHESS_LINES, OPENINGS } from './chess/talk.js';
import { FIAR_LINES } from './four-in-a-row/talk.js';
import { HM_LINES } from './hangman/talk.js';
import { POND_LINES } from './pond-push/talk.js';
import { RPS_LINES } from './rps/talk.js';
import { SPLASH_LINES } from './splash-arena/talk.js';
import { SPLAT_LINES } from './splat-standoff/talk.js';
import { TTT_LINES } from './tic-tac-toe/talk.js';
import { WAKE_LINES } from './wake-riders/talk.js';

const GAMES = {
  chess: { lines: { ...CHESS_LINES, openings: Object.values(OPENINGS) }, load: () => import('./chess/engine.js') },
  'four-in-a-row': { lines: FIAR_LINES, load: () => import('./four-in-a-row/engine.js') },
  'tic-tac-toe': { lines: TTT_LINES, load: () => import('./tic-tac-toe/engine.js') },
  rps: { lines: RPS_LINES, load: () => import('./rps/engine.js') },
  hangman: { lines: HM_LINES, load: () => import('./hangman/engine.js') },
  'splat-standoff': { lines: SPLAT_LINES, load: () => import('./splat-standoff/engine.js') },
  'bread-lobbers': { lines: LOB_LINES, load: () => import('./bread-lobbers/engine.js') },
  'pond-push': { lines: POND_LINES, load: () => import('./pond-push/engine.js') },
  'beak-brawl': { lines: BRAWL_LINES, load: () => import('./beak-brawl/engine.js') },
  'splash-arena': { lines: SPLASH_LINES, load: () => import('./splash-arena/engine.js') },
  'wake-riders': { lines: WAKE_LINES, load: () => import('./wake-riders/engine.js') },
} as const;

/** The longest thing each word can stand for. */
const LONGEST: Readonly<Record<string, string>> = { piece: 'knight', n: '9', mine: '12', yours: '12', round: '12', lead: '14', L: 'W', length: '12', category: 'Technology', word: 'refrigerator', left: '7', ties: '12', throw: 'Scissors', many: 'Three' };
const filled = (l: string): string => l.replace(/\{(\w+)\}/g, (all, k: string) => LONGEST[k] ?? all);
/** What is left of a line in the narrowest bubble there is. */
const narrow = (l: string): string => fitTalk({ measure: defaultMeasure }, l, MIN_TEXT, 3).join(' ');
const fits = (l: string): boolean => wrapTalk({ measure: defaultMeasure }, l, 20, 3).join(' ') === l;

/** Games without a turn to think about: a few words between the rounds, none while they run. */
const ACTION: readonly string[] = ['beak-brawl', 'splash-arena', 'wake-riders'];
/** What starts a match without its setup card. */
const START: Readonly<Record<string, object>> = { chess: { side: 'white' }, 'splat-standoff': { howto: 'off' }, 'beak-brawl': { start: 'fight' }, 'splash-arena': { quickStart: true, rivals: 1 }, 'wake-riders': { setup: false, riders: 2 } };

const seats: readonly SeatInfo[] = [
  { kind: 'local', name: 'You' },
  { kind: 'bot', name: 'Bot', level: 'normal' },
];

/** Plays bots against each other and asks for the cue of `seat` after every step. */
async function cuesOf(id: keyof typeof GAMES, seed: number, seat: number, steps: number): Promise<TalkCue[]> {
  const game = (await GAMES[id].load()).default as unknown as GameModule<unknown, unknown>;
  const options = id === 'hangman' && seed % 2 === 1 ? { role: 'set' } : (START[id] ?? {});
  const state = game.init(seed, { mode: 'vs-ai', seats, options } as unknown as GameOpts);
  const rngs = seats.map((_, i) => createRng(seedRng(seed * 31 + i)));
  const out: TalkCue[] = [];
  // The cards before a match are for the player to press.
  const begin: unknown = id === 'bread-lobbers' ? { kind: 'fire' } : id === 'pond-push' ? { kind: 'lock' } : undefined;
  for (let i = 0; begin !== undefined && i < 60; i++) game.step(state, i === 30 ? [{ player: 0, input: begin }] : [], i);
  for (let frame = 0; frame < steps; frame++) {
    const inputs = seats.flatMap((_, player) => {
      const input = game.bot!(state, player, 'easy', rngs[player]!);
      return input === null || input === undefined ? [] : [{ player, input }];
    });
    // Between two sets the ducks wait for the player's Enter.
    if (id === 'splat-standoff' && frame % 40 === 0) inputs.push({ player: 0, input: { kind: 'next' } });
    game.step(state, inputs, frame);
    const was = frame % 50 === 0 ? JSON.stringify(state) : '';
    const cue = game.talk!(state, seat);
    if (was !== '') expect(JSON.stringify(state), `${id} leaves its state alone`).toBe(was);
    if (cue !== undefined && cue.id !== out.at(-1)?.id) out.push(cue);
  }
  return out;
}

describe('the lines', () => {
  it('fit three rows of a bubble 20 columns wide, with the longest words in them', () => {
    const pools = [shared.GREET, shared.AGAIN, shared.YOUR_TURN, shared.GOOD_MOVE, shared.BAD_MOVE, shared.WON, shared.LOST, shared.DREW, shared.YOU_BLOCK, shared.I_BLOCK, shared.DOOR_OPEN, shared.ONE_OF_TWO, shared.YOU_THREATEN, shared.YOU_FORK, shared.I_THREATEN, shared.I_FORK, ...Object.values(GAMES).flatMap((g) => Object.values(g.lines))];
    const all = [...new Set(pools.flat())].map(filled);
    expect(all.length).toBeGreaterThan(300);
    expect(all.filter((l) => l.includes('{'))).toEqual([]);
    expect(all.filter((l) => !fits(l))).toEqual([]);
    // No emoji, nothing a plain terminal has no sign for.
    expect(all.filter((l) => !/^[\x20-\x7e…éà]+$/.test(l))).toEqual([]);
  });

  it('are never cut in the middle of a sentence beside a board in a window of 80 columns', () => {
    const own = [shared.GREET, shared.AGAIN, shared.YOUR_TURN, shared.GOOD_MOVE, shared.BAD_MOVE, shared.WON, shared.LOST, shared.DREW, shared.YOU_BLOCK, shared.I_BLOCK, shared.DOOR_OPEN, shared.ONE_OF_TWO, shared.YOU_THREATEN, shared.YOU_FORK, shared.I_THREATEN, shared.I_FORK, ...Object.values(FIAR_LINES), ...Object.values(TTT_LINES)];
    const all = [...new Set(own.flat())].map((l) => filled(l.replace('{n}', '999,999')));
    expect(all.filter((l) => !l.startsWith(narrow(l)))).toEqual([]);
  });

  it('are not said by one game in two different situations', () => {
    for (const [id, g] of Object.entries(GAMES)) {
      const lines = Object.entries(g.lines).flatMap(([k, v]) => (k === 'tradeBack' || k === 'hitOne' ? [] : v));
      const twice = lines.filter((l, i) => lines.indexOf(l) !== i);
      expect(twice, id).toEqual([]);
    }
  });
});

describe('a whole match', () => {
  it.each(Object.keys(GAMES) as (keyof typeof GAMES)[])('%s: a name for every moment, words for every line, and an end', async (id) => {
    const steps = id === 'splat-standoff' || id === 'beak-brawl' ? 12_000 : 6000;
    const cues = [...(await cuesOf(id, 1, 1, steps)), ...(await cuesOf(id, 2, 1, steps))];
    expect(cues.length).toBeGreaterThan(10);
    // In play time only moves on: an id that comes back would be taken for a move taken back.
    const ids = (await cuesOf(id, 1, 1, steps)).map((c) => c.id);
    expect(new Set(ids).size, ids.join(' ')).toBe(ids.length);
    for (const cue of cues) {
      for (const line of [...cue.lines, ...(cue.again ?? [])]) {
        const said = line.replace(/\{(\w+)\}/g, (all, k: string) => cue.words?.[k] ?? all);
        expect(said, `${id} ${cue.id}`).not.toMatch(/[{}]|undefined|NaN/);
      }
      for (const line of cue.thinking?.lines ?? []) {
        expect(fits(line.replace('{n}', '999,999,999')), line).toBe(true);
        expect(line.replace('{n}', '')).not.toMatch(/[{}]/);
      }
      if (cue.thinking !== undefined) expect(cue.thinking.pace).toBeGreaterThan(0);
    }
    expect(cues.some((c) => c.thinking !== undefined)).toBe(!ACTION.includes(id));
    if (ACTION.includes(id)) expect(cues.some((c) => c.lines.length === 0)).toBe(true);
    expect(cues.some((c) => c.mood === 'greet' && c.big === true)).toBe(true);
    if (id !== 'chess') expect(cues.some((c) => ['win', 'loss', 'draw'].includes(c.mood))).toBe(true);
    // Nobody talks for a seat that is not there.
    const game = (await GAMES[id].load()).default as unknown as GameModule<unknown, unknown>;
    expect(game.talk!(game.init(1, { mode: 'vs-ai', seats, options: {} } as unknown as GameOpts), 7)).toBeUndefined();
  });
});
