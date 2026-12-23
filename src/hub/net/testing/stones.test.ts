import { describe, expect, it } from 'vitest';

import { createRng } from '../../../engine/contracts/index.js';
import { STONES, STONES_RULES, stonesPicture, type StonesState } from './stones.js';
import { tableGameOf } from '../games.js';

const start = (seed: number, pile = 'medium', round = 0): StonesState => STONES_RULES.init({ seed, seats: 2, round, options: { pile } });
const take = (s: StonesState, n: number): void => STONES_RULES.apply(s, s.toMove, Uint8Array.of(n));

/** A whole game from a seed: every hash on the way, and who won. */
function replay(seed: number, pile: string): { readonly hashes: number[]; readonly moves: number[]; readonly winner: number | 'draw' | undefined } {
  const rng = createRng(seed);
  const s = start(seed, pile);
  const hashes = [STONES_RULES.hash(s)];
  const moves: number[] = [];
  while (STONES_RULES.turn(s) !== undefined) {
    const n = Math.min(s.pile, 1 + rng.int(3));
    moves.push(n);
    take(s, n);
    hashes.push(STONES_RULES.hash(s));
    // What goes over the wire comes back as the same game.
    expect(STONES_RULES.snapshot(STONES_RULES.restore(STONES_RULES.snapshot(s)))).toEqual(STONES_RULES.snapshot(s));
  }
  return { hashes, moves, winner: STONES_RULES.winner(s) };
}

describe('Pond Stones rules', () => {
  it('starts with the chosen pile; the seed picks who begins and a rematch swaps it', () => {
    expect(start(4, 'small')).toMatchObject({ pile: 12, start: 12, toMove: 0, seats: 2 });
    expect(start(5, 'large')).toMatchObject({ pile: 30, toMove: 1 });
    expect(start(4, 'no-such-size').pile).toBe(21);
    expect(start(4, 'medium', 1).toMove).toBe(1);
  });

  it('takes one to three stones in turn; whoever takes the last one wins', () => {
    const s = start(0, 'small');
    expect(STONES_RULES.legal(s, 0, Uint8Array.of(3))).toBe(true);
    for (const bad of [Uint8Array.of(0), Uint8Array.of(4), Uint8Array.of(1, 1), new Uint8Array(0)]) expect(STONES_RULES.legal(s, 0, bad)).toBe(false);
    expect(STONES_RULES.legal(s, 1, Uint8Array.of(1))).toBe(false); // not their turn
    for (const n of [3, 3, 3, 2]) take(s, n);
    expect(s).toMatchObject({ pile: 1, toMove: 0 });
    expect(STONES_RULES.legal(s, 0, Uint8Array.of(2))).toBe(false); // more than there are
    take(s, 1);
    expect(STONES_RULES.turn(s)).toBeUndefined();
    expect(STONES_RULES.winner(s)).toBe(0);
    expect(STONES_RULES.legal(s, 1, Uint8Array.of(1))).toBe(false);
  });

  it('replays the same from the same seed (golden)', () => {
    const a = replay(20260601, 'medium');
    const b = replay(20260601, 'medium');
    expect(b).toEqual(a);
    expect(a.moves.reduce((sum, n) => sum + n, 0)).toBe(21);
    expect(new Set(a.hashes).size).toBe(a.hashes.length);
    // The golden game: a change to the rules, the snapshot or the hash shows up here.
    expect({ moves: a.moves.join(''), winner: a.winner, last: a.hashes.at(-1) }).toMatchInlineSnapshot(`
      {
        "last": 4089751595,
        "moves": "3332113131",
        "winner": 0,
      }
    `);
    expect(replay(7, 'large').moves.reduce((sum, n) => sum + n, 0)).toBe(30);
  });

  it('refuses bytes that are not a game', () => {
    const good = STONES_RULES.snapshot(start(0));
    expect(() => STONES_RULES.restore(good.slice(0, 6))).toThrow(RangeError);
    for (const [at, value] of [
      [0, 31], // more stones than the pile began with
      [1, 0], // an empty pile to begin with
      [2, 2], // a seat that is not at the table
      [3, 1], // one seat
      [4, 0], // a winner with stones left
      [6, 2], // a move by nobody
    ] as const) {
      const bad = Uint8Array.from(good);
      bad[at] = value;
      expect(() => STONES_RULES.restore(bad), `byte ${at} = ${value}`).toThrow(RangeError);
    }
  });

  it('draws the pile, and describes itself to the table', () => {
    expect(stonesPicture(3, 5)).toBe('o o o . .');
    expect(stonesPicture(0, 2)).toBe('. .');
    expect(stonesPicture(30, 30).length).toBeLessThanOrEqual(76);
    expect(tableGameOf(STONES)).toMatchObject({ id: 'pond-stones', simAbi: 'stones-1', seats: { min: 2, max: 2 }, options: [{ key: 'pile', values: ['small', 'medium', 'large'], default: 'medium' }] });
    expect((STONES.options ?? []).map((o) => [o.key, o.values.map((v) => v.label)])).toEqual([['pile', ['12', '21', '30']]]);
  });
});
