/**
 * Both sides of a match, across the games with an opponent: what each says is on the screen, the quick
 * chat has its place, and nothing else moves for it. (How each game places them is in its renderer.)
 */

import { describe, expect, it } from 'vitest';
import { resolveRgb, type ColorDepth, type GameModule, type GameOpts, type OwnTalkView, type Rect, type RenderCtx, type SeatInfo, type TalkView } from '../engine/contracts/index.js';
import { createRng, createSurface, seedRng } from '../engine/index.js';
import { DUCK_THEME } from '../engine/app/theme.js';
import { defaultMeasure } from '../engine/render/text-measure.js';
import { findEngineGame } from './catalog.js';

type Game = GameModule<unknown, unknown>;

interface Match {
  readonly game: Game;
  readonly state: unknown;
}

const seatsOf = (local: number, lan: boolean): readonly SeatInfo[] => [0, 1].map((i) => (i === local ? { kind: 'local', name: 'You' } : lan ? { kind: 'remote', name: 'Robin' } : { kind: 'bot', name: 'Bot', level: 'normal' }));

/** A match some moves in, played by two bots. `begin`: what leaves the card before it. */
async function played(load: () => Promise<{ readonly default: unknown }>, options: object = {}, begin?: unknown, steps = 80): Promise<Match> {
  const game = (await load()).default as Game;
  const seats = seatsOf(0, false);
  const state = game.init(3, { mode: 'vs-ai', seats, options } as unknown as GameOpts);
  for (let i = 0; begin !== undefined && i < 60; i++) game.step(state, i === 30 ? [{ player: 0, input: begin }] : [], i);
  const rngs = seats.map((_, i) => createRng(seedRng(77 + i)));
  for (let f = 0; f < steps; f++) {
    const inputs = seats.flatMap((_, player) => {
      const input = game.bot!(state, player, 'easy', rngs[player]!);
      return input === null || input === undefined ? [] : [{ player, input }];
    });
    game.step(state, inputs, f);
  }
  return { game, state };
}

const MATCHES: Readonly<Record<string, () => Promise<Match>>> = {
  chess: () => played(() => import('./chess/engine.js'), { side: 'white' }),
  'four-in-a-row': () => played(() => import('./four-in-a-row/engine.js')),
  'tic-tac-toe': () => played(() => import('./tic-tac-toe/engine.js')),
  rps: () => played(() => import('./rps/engine.js')),
  hangman: () => played(() => import('./hangman/engine.js')),
  'pond-push': () => played(() => import('./pond-push/engine.js'), {}, { kind: 'lock' }),
  'bread-lobbers': () => played(() => import('./bread-lobbers/engine.js'), {}, { kind: 'fire' }),
  'splat-standoff': () => played(() => import('./splat-standoff/engine.js'), { howto: 'off' }),
  'quack-bluff': () => played(() => import('./quack-bluff/engine.js'), {}, { kind: 'confirm' }),
  // (Past the first moments, when the keys stand on the floor.)
  'beak-brawl': () => played(() => import('./beak-brawl/engine.js'), { start: 'fight' }, undefined, 700),
  'splash-arena': async () => {
    const { startedMatch, playOn } = await import('./splash-arena/testing.js');
    const state = startedMatch({ ducks: 2 });
    playOn(state, 40);
    return { game: (await import('./splash-arena/engine.js')).default as unknown as Game, state };
  },
  'wake-riders': async () => ({ game: (await import('./wake-riders/engine.js')).default as unknown as Game, state: (await import('./wake-riders/testing.js')).raceOf(2, {}, 2) }),
};
const IDS = Object.keys(MATCHES);

interface Look {
  readonly cols: number;
  readonly rows: number;
  readonly seat?: number;
  readonly lan?: boolean;
  readonly depth?: ColorDepth;
  /** What the two say; undefined: `ctx.talk` and `ctx.me` are not there. */
  readonly said?: readonly [opponent: string, own: string];
}

interface Picture {
  readonly text: readonly string[];
  readonly cells: readonly string[];
  readonly placed: Rect | undefined;
}

function draw({ game, state }: Match, look: Look): Picture {
  const { cols, rows, seat = 0, lan = false, depth = 'truecolor', said } = look;
  const pixels = depth === 'truecolor' || depth === '256';
  const view = createSurface({ size: { width: cols, height: rows }, caps: { colorDepth: depth, glyphTier: depth === 'mono' ? 0 : 2, pixelModes: pixels || depth === '16' ? ['cell', 'half', 'quadrant'] : ['cell'] }, measure: defaultMeasure });
  const seats = seatsOf(seat, lan);
  let placed: Rect | undefined;
  const duck = { stage: 'grown', breed: 'mallard' } as const;
  const speech = (i: number, text: string): Omit<TalkView, 'who'> => ({ seat: i, name: seats[i]!.name, mood: 'calm', text, shown: text.length, thinking: false, ageMs: 9000 });
  const talk: TalkView = { ...speech(1 - seat, said?.[0] ?? ''), who: lan ? 'you' : 'local', ...(lan ? { duck } : {}) };
  const me: OwnTalkView = { ...speech(seat, said?.[1] ?? ''), who: 'you', duck: { stage: 'duckling' }, key: '/', placed: (r) => (placed = r) };
  const theme = depth === '16' ? DUCK_THEME.tokens16 ?? DUCK_THEME.tokens : DUCK_THEME.tokens;
  game.render(state, view, { timeMs: 5000, theme, reducedMotion: true, alpha: 0, frame: 5, player: seat, mode: lan ? 'lan' : 'vs-ai', seats, quitKey: 'q', menuOpen: false, ...(said !== undefined ? { talk, me } : {}) } as unknown as RenderCtx);
  const text: string[] = [];
  const cells: string[] = [];
  for (let y = 0; y < rows; y++) {
    let row = '';
    for (let x = 0; x < cols; x++) {
      const c = view.cellAt(x, y);
      row += c?.glyph === undefined || c.glyph === '' ? ' ' : c.glyph;
      cells.push(`${c?.glyph ?? ''}/${resolveRgb(c?.fg ?? 0) ?? ''}/${resolveRgb(c?.bg ?? 0) ?? ''}/${c?.attrs ?? 0}`);
    }
    text.push(row);
  }
  return { text, cells, placed };
}

/** Words on the screen, whole and on one row. */
const says = (p: Picture, words: string): boolean => p.text.some((row) => row.includes(words));

/** The rows and columns of the cells that differ. */
function changed(a: Picture, b: Picture, cols: number): Rect | undefined {
  const at = a.cells.flatMap((c, i) => (c === b.cells[i] ? [] : [i]));
  if (at.length === 0) return undefined;
  const xs = at.map((i) => i % cols);
  const ys = at.map((i) => Math.floor(i / cols));
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x + 1, height: Math.max(...ys) - y + 1 };
}

const THEIRS = 'Same to you!';
/** The longest thing the quick chat can say. */
const OURS = 'Let me think…';
const SILENT = ['', ''] as const;

/** At its least size a game may give the row to the board: there `/` is the game's own. */
const NO_ROOM: Readonly<Record<string, true>> = { 'chess 36x12': true, 'splash-arena 30x13': true };
/** One row for both beside the riders: the last who spoke has it. */
const ONE_PLACE = (id: string, cols: number): boolean => id === 'wake-riders' && cols < 100;
/** Where the opponent's words find no room: their duck is in the middle of a small sky, or the name is long. */
const NO_WORDS: Readonly<Record<string, true>> = { 'splat-standoff 40x14 0': true, 'pond-push 56x18 1': true, 'wake-riders 56x18 1': true };

const sizesOf = (id: string): readonly (readonly [number, number])[] => {
  const { minCols, minRows } = findEngineGame(id)!.meta;
  return [[157, 47], [97, 29], [77, 23], [minCols, minRows]];
};
const apart = (a: Rect, b: Rect): boolean => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
/** Two at one keyboard is the only other way to play it. */
const HAS_LAN = (id: string): boolean => id !== 'beak-brawl';

describe.each(IDS)('%s', (id) => {
  it.each([0, 1])('shows what both say, with the player at seat %i', async (seat) => {
    const lan = seat === 1;
    if (lan && !HAS_LAN(id)) return;
    const m = await MATCHES[id]!();
    for (const [cols, rows] of sizesOf(id)) {
      const at = `${id} ${cols}x${rows}`;
      const look = { cols, rows, seat, lan };
      const quiet = draw(m, { ...look, said: SILENT });
      if (NO_ROOM[at]) {
        expect(quiet.placed, at).toBeUndefined();
        expect(says(quiet, 'Chat'), at).toBe(false);
        continue;
      }
      // The key of the quick chat, and the place it opens from.
      expect(says(quiet, 'Chat'), at).toBe(true);
      const spot = quiet.placed!;
      expect(spot.x >= 0 && spot.y >= 0 && spot.x + spot.width <= cols && spot.y + spot.height <= rows, at).toBe(true);
      const ours = draw(m, { ...look, said: ['', OURS] });
      const theirs = draw(m, { ...look, said: [THEIRS, ''] });
      expect(says(ours, OURS), at).toBe(true);
      const own = changed(quiet, ours, cols)!;
      if (NO_WORDS[`${at} ${seat}`]) continue;
      expect(says(theirs, THEIRS), at).toBe(true);
      // Words change their own corner and nothing else: the board and the two ducks stay where they are.
      const other = changed(quiet, theirs, cols)!;
      for (const r of [own, other]) expect(r.width <= 36 && r.height <= 11, `${at}: ${JSON.stringify(r)}`).toBe(true);
      if (ONE_PLACE(id, cols)) continue;
      expect(apart(own, other), `${at}: ${JSON.stringify([own, other])}`).toBe(true);
      const both = draw(m, { ...look, said: [THEIRS, OURS] });
      expect([says(both, THEIRS), says(both, OURS)], at).toEqual([true, true]);
    }
  });

  it('keeps every word without colour, and says nothing in a preview', async () => {
    const m = await MATCHES[id]!();
    for (const depth of ['256', '16', 'mono'] as const) {
      const shows = (said: readonly [string, string], words: string): boolean => says(draw(m, { cols: 157, rows: 47, depth, said }), words);
      // (A plain terminal has no sign for the three dots; a tight place leaves them out.)
      expect([shows([THEIRS, ''], THEIRS), shows(['', OURS], 'Let me think')], `${id} ${depth}`).toEqual([true, true]);
    }
    for (const [cols, rows] of sizesOf(id)) {
      const p = draw(m, { cols, rows });
      expect(says(p, 'Chat') || p.placed !== undefined, `${id} ${cols}x${rows}`).toBe(false);
    }
  });
});

it('chess has a picture of both in every window of 120×36 and more: the score sheet gives way for it', async () => {
  const m = await MATCHES.chess!();
  for (const [cols, rows] of [[116, 35], [118, 35], [118, 47], [157, 47]] as const) {
    const p = draw(m, { cols, rows, said: ['Hm.', ''] });
    // Head and shoulders or the face: at least 14 × 5, and not the key of the quick chat alone.
    expect(p.placed!.width >= 14 && p.placed!.height >= 5, `${cols}x${rows}: ${JSON.stringify(p.placed)}`).toBe(true);
    // The last moves are still there.
    expect(p.text.some((row) => /\d+\. [KQRBNa-hO]/.test(row)), `${cols}x${rows}`).toBe(true);
  }
});
