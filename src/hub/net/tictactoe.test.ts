import { afterEach, describe, expect, it } from 'vitest';

import { createRng } from '../../engine/contracts/index.js';
import type { LanSnapshot } from '../contracts/index.js';
import { ENGINE_GAMES } from '../../games/catalog.js';
import { lanGamesFromCatalog, tableGameOf } from './games.js';
import { STONES } from './testing/stones.js';
import { lanWorld, playingHubs, type LanWorld, type TestHub } from './testing/lan-world.js';
import { TICTACTOE, TICTACTOE_RULES, type TicTacToeState } from './tictactoe.js';

const R = TICTACTOE_RULES;
const start = (seed: number, round = 0): TicTacToeState => R.init({ seed, seats: 2, round, options: {} });
const put = (s: TicTacToeState, cell: number): void => R.apply(s, R.turn(s)!, Uint8Array.of(cell));

/** A whole game from a seed: every hash, the moves and the result. */
function replay(seed: number): { hashes: number[]; moves: number[]; result: number | 'draw' | undefined } {
  const rng = createRng(seed);
  const s = start(seed);
  const hashes = [R.hash(s)];
  const moves: number[] = [];
  while (R.turn(s) !== undefined) {
    const free = s.board.flatMap((c, i) => (c === -1 ? [i] : []));
    const cell = free[rng.int(free.length)]!;
    moves.push(cell);
    put(s, cell);
    hashes.push(R.hash(s));
    expect(R.snapshot(R.restore(R.snapshot(s)))).toEqual(R.snapshot(s));
  }
  return { hashes, moves, result: R.winner(s) };
}

describe('Tic-Tac-Toe LAN rules (the engine game, through the network seat)', () => {
  it('lets the host (seat 0, X) start the first match, and each rematch the other seat', () => {
    expect(R.turn(start(4))).toBe(0);
    expect(R.turn(start(5))).toBe(0);
    expect(R.turn(start(4, 1))).toBe(1);
    expect(R.turn(start(4, 2))).toBe(0);
  });

  it('takes a free cell on your turn only; three in a row wins; a full board is a draw', () => {
    const s = start(0);
    expect(R.legal(s, 0, Uint8Array.of(4))).toBe(true);
    expect(R.legal(s, 1, Uint8Array.of(4))).toBe(false);
    for (const bad of [Uint8Array.of(9), Uint8Array.of(255), Uint8Array.of(1, 2), new Uint8Array(0)]) expect(R.legal(s, 0, bad)).toBe(false);
    for (const c of [0, 3, 1, 4]) put(s, c);
    expect(R.legal(s, 0, Uint8Array.of(0))).toBe(false); // taken
    put(s, 2);
    expect(R.turn(s)).toBeUndefined();
    expect(R.winner(s)).toBe(0);
    expect(R.legal(s, 1, Uint8Array.of(8))).toBe(false); // over
    const d = start(0);
    for (const c of [0, 1, 2, 4, 3, 5, 7, 6, 8]) put(d, c);
    expect(R.winner(d)).toBe('draw');
  });

  it('replays the same from the same seed (golden)', () => {
    const a = replay(20260601);
    expect(replay(20260601)).toEqual(a);
    expect(new Set(a.hashes).size).toBe(a.hashes.length);
    expect({ moves: a.moves.join(''), result: a.result, last: a.hashes.at(-1) }).toMatchInlineSnapshot(`
      {
        "last": 3799411621,
        "moves": "25674",
        "result": 0,
      }
    `);
  });

  it('refuses bytes that are not a game, including a won game without a line', () => {
    const s = start(0);
    for (const c of [0, 3, 1]) put(s, c);
    const good = R.snapshot(s);
    expect(() => R.restore(good.slice(0, 25))).toThrow(RangeError);
    for (const [at, value] of [
      [4, 3], // a cell that is neither mark
      [13, 2], // a seat that is not at the table
      [13, 0], // X to move after X, O, X
      [18, 1], // over, with no line on the board
      [19, 254], // a draw while in play
    ] as const) {
      const bad = Uint8Array.from(good);
      bad[at] = value;
      expect(() => R.restore(bad), `byte ${at} = ${value}`).toThrow(RangeError);
    }
    const lopsided = Uint8Array.from(good);
    lopsided[4 + 6] = 1;
    lopsided[4 + 8] = 1;
    expect(() => R.restore(lopsided)).toThrow(RangeError);
  });

  it('describes itself to the table', async () => {
    expect(tableGameOf(TICTACTOE)).toMatchObject({ id: 'tic-tac-toe', simAbi: 'tic-tac-toe/1+ttt-net-1', seats: { min: 2, max: 2 } });
    expect((await lanGamesFromCatalog(ENGINE_GAMES)).map((g) => g.id)).toContain('tic-tac-toe');
  });
});

let world: LanWorld;
afterEach(async () => {
  await world?.dispose();
});
const table = (hub: TestHub): NonNullable<LanSnapshot['table']> => hub.service.snapshot().table!;

describe('Tic-Tac-Toe between two hubs', () => {
  it('a new table starts on the first game of the build when there are several, so Start works at once', async () => {
    world = lanWorld();
    const a = world.hub('Ada', { games: [TICTACTOE, STONES] });
    const b = world.hub('Bo', { games: [TICTACTOE, STONES] });
    await playingHubs(world, a, b);
    expect(table(a).game).toMatchObject({ id: 'tic-tac-toe' });
    expect(table(b).game).toMatchObject({ id: 'tic-tac-toe' });
    expect(table(a).games.map((g) => g.id)).toEqual(['tic-tac-toe', 'pond-stones']);
  });
});
