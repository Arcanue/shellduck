/**
 * Tic-Tac-Toe between two whole LAN services (the hub's, on the simulated network, encrypted link
 * and all), each with the game's own screen: a win, a draw, a rematch, a pause, a jump to an agent
 * session, a lost connection, a computer that sleeps, time running out, a friend who quits, both
 * books after every kind of end, and the results the duck reads.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TttGame } from '../../games/tic-tac-toe/module-state.js';
import type { LanMatchCard, LanSnapshot } from '../../hub/contracts/index.js';
import type { LanMatch } from '../../hub/net/match.js';
import { lanWorld, playingHubs, type LanWorld, type TestHub } from '../../hub/net/testing/lan-world.js';
import { lanOutcome, type LanMatchResult } from '../../hub/net/service.js';
import { TICTACTOE } from '../../hub/net/tictactoe.js';

let world: LanWorld | undefined;
afterEach(async () => {
  await world?.dispose();
  world = undefined;
});

const table = (h: TestHub): NonNullable<LanSnapshot['table']> => h.service.snapshot().table!;
const match = (h: TestHub): LanMatch => h.matches.at(-1)!;
const card = (h: TestHub): LanMatchCard | undefined => match(h).card();
const board = (h: TestHub): string => (match(h).screen.state as TttGame).board.map((c) => (c === -1 ? '.' : c === 0 ? 'X' : 'O')).join('');
const mine = (h: TestHub): boolean => match(h).screen.waitingFor.includes(match(h).screen.link.localSeat);

async function two(): Promise<{ a: TestHub; b: TestHub; ra: LanMatchResult[]; rb: LanMatchResult[] }> {
  world = lanWorld({ seed: 11 });
  const ra: LanMatchResult[] = [];
  const rb: LanMatchResult[] = [];
  const a = world.hub('Ada', { games: [TICTACTOE], onResult: (r) => ra.push(r) });
  const b = world.hub('Bo', { games: [TICTACTOE], onResult: (r) => rb.push(r) });
  await playingHubs(world, a, b);
  return { a, b, ra, rb };
}

/** Whoever is to move places on `cells`, one after the other, until both screens show each. */
async function play(a: TestHub, b: TestHub, cells: readonly number[]): Promise<void> {
  for (const cell of cells) {
    expect(await world!.until(() => mine(a) || mine(b), 10_000), `somebody to move before ${cell}`).toBe(true);
    match(mine(a) ? a : b).screen.input({ kind: 'place', cell });
    expect(await world!.until(() => [a, b].every((h) => board(h)[cell] !== '.'), 10_000), `cell ${cell} on both screens`).toBe(true);
  }
}
/** What both computers booked with the friend, once both have written it. */
async function records(a: TestHub, b: TestHub): Promise<readonly (string | undefined)[]> {
  await world!.run(1000);
  return [a, b].map((h) => {
    const r = h.service.snapshot().friends[0]?.record;
    return r === undefined ? undefined : `${r.wins}-${r.losses}-${r.draws}`;
  });
}
const finished = (...hubs: TestHub[]): Promise<boolean> => world!.until(() => hubs.every((h) => table(h).phase === 'finished' && match(h).screen.over), 15_000);

describe('Tic-Tac-Toe with a friend, between two hubs', () => {
  it("reads an outcome from the local seat's side", () => {
    const win0 = { type: 'result', outcome: 'win', winner: 0 } as const;
    expect(lanOutcome(win0, 0)).toBe('win');
    expect(lanOutcome(win0, 1)).toBe('loss');
    expect(lanOutcome({ type: 'result', outcome: 'draw' }, 1)).toBe('draw');
  });

  it('a win, then a rematch the other one starts that is a draw: the same board, cards and results, and the record', async () => {
    const { a, b, ra, rb } = await two();
    expect(match(a).screen.seats).toEqual([{ kind: 'local', name: 'Ada' }, { kind: 'remote', name: 'Bo' }]);
    expect(match(b).screen.seats).toEqual([{ kind: 'remote', name: 'Ada' }, { kind: 'local', name: 'Bo' }]);
    // Nothing is drawn at the table: the game has a screen of its own.
    expect(table(a).play).toBeUndefined();
    expect([mine(a), mine(b)]).toEqual([true, false]);
    await play(a, b, [0, 3, 1, 4, 2]);
    expect(await finished(a, b)).toBe(true);
    expect([board(a), board(b)]).toEqual(['XXXOO....', 'XXXOO....']);
    expect(card(a)).toEqual({ kind: 'end', title: 'You won', outcome: 'win' });
    expect(card(b)).toEqual({ kind: 'end', title: 'Ada won', outcome: 'loss' });
    expect(table(b).end).toEqual(card(b));
    // One neutral result on both ends, read with each end's own seat and the game's own rating.
    const result = { type: 'result', outcome: 'win', winner: 0, stats: { round: 1, moves: 5 } };
    expect(ra).toEqual([{ gameId: 'tic-tac-toe', title: 'Tic-Tac-Toe', result, localSeat: 0, outcome: 'win', rating: 12 }]);
    expect(rb).toEqual([{ gameId: 'tic-tac-toe', title: 'Tic-Tac-Toe', result, localSeat: 1, outcome: 'loss', rating: 2 }]);

    a.service.rematch(true);
    b.service.rematch(true);
    expect(await world!.until(() => a.matches.length === 2 && b.matches.length === 2, 10_000)).toBe(true);
    expect([mine(a), mine(b)]).toEqual([false, true]);
    await play(a, b, [0, 1, 2, 4, 3, 5, 7, 6, 8]);
    expect(await finished(a, b)).toBe(true);
    expect(board(a)).toBe(board(b));
    expect([card(a), card(b)]).toEqual([{ kind: 'end', title: 'A draw', outcome: 'draw' }, { kind: 'end', title: 'A draw', outcome: 'draw' }]);
    expect([ra, rb].map((r) => r.map((x) => x.outcome))).toEqual([['win', 'draw'], ['loss', 'draw']]);
    // Each friend row keeps the record against that friend, and the friends file keeps it.
    expect(await world!.until(() => [a, b].every((h) => h.service.snapshot().friends[0]?.record?.draws === 1), 5000)).toBe(true);
    expect(a.service.snapshot().friends[0]!.record).toEqual({ wins: 1, losses: 0, draws: 1 });
    expect(b.service.snapshot().friends[0]!.record).toEqual({ wins: 0, losses: 1, draws: 1 });
    // The file is written off the main turn: wait for it. (Not by reading it without a pause: Windows
    // refuses to replace a file while it is open.)
    const fileRecord = (): unknown => (JSON.parse(readFileSync(join(a.home, 'friends.json'), 'utf8')) as { friends: { record?: unknown }[] }).friends[0]!.record;
    const want = { wins: 1, losses: 0, draws: 1 };
    await vi.waitFor(() => expect(fileRecord()).toEqual(want), { timeout: 4000, interval: 50 });
  });

  it('a pause, and a jump to a session, hold the match: the other screen says who, and no move is made', async () => {
    const { a, b } = await two();
    b.service.pause(true);
    await world!.run(100);
    expect(card(a)).toMatchObject({ kind: 'held', title: 'Bo paused' });
    expect(card(a)!.leftMs).toBeGreaterThan(80_000);
    // The one who paused has the pause menu for it.
    expect(card(b)).toBeUndefined();
    match(a).screen.input({ kind: 'place', cell: 4 });
    await world!.run(500);
    expect([board(a), board(b)]).toEqual(['.........', '.........']);
    b.service.pause(false);
    await world!.until(() => !table(a).held && !table(b).held, 5000);
    expect(card(a)).toBeUndefined();

    a.service.noteJump();
    await world!.run(100);
    expect(card(b)).toMatchObject({ kind: 'held', title: 'Ada stepped away' });
    a.service.pause(false);
    await world!.until(() => !table(a).held && !table(b).held, 5000);
    await play(a, b, [4]);
    expect(board(b)).toBe('....X....');
  });

  it('a player who neither moves nor pauses loses on time, and the friend is never left waiting for ever', async () => {
    const { a, b, ra, rb } = await two();
    expect(match(b).screen.timeLeftMs()).toBeGreaterThan(85_000);
    await world!.run(30_000);
    for (const h of [a, b]) expect(Math.round(match(h).screen.timeLeftMs()! / 1000)).toBe(60);
    // Ada plays something else: her pauses run out, then the clock of the turn.
    a.service.noteLocalGame('Block Drop');
    await world!.run(100);
    expect(card(b)).toMatchObject({ kind: 'held', title: 'Ada stepped away' });
    // Minutes of game clock: checked every 50 ms of it (timers still fire on time).
    expect(await world!.until(() => table(b).phase === 'finished', 400_000, 50)).toBe(true);
    await world!.run(100);
    expect(card(b)).toEqual({ kind: 'end', title: 'You won', outcome: 'win', line: 'Ada ran out of time.' });
    expect(card(a)).toEqual({ kind: 'end', title: 'Bo won', outcome: 'loss', line: 'You ran out of time.' });
    expect(await world!.until(() => b.service.snapshot().friends[0]?.record !== undefined, 5000)).toBe(true);
    expect(b.service.snapshot().friends[0]!.record).toEqual({ wins: 1, losses: 0, draws: 0 });
    // The game itself did not end: nothing for the duck.
    expect([ra, rb]).toEqual([[], []]);
  });

  it('a lost connection holds the match and it goes on afterwards; giving up and quitting end it in words', async () => {
    const { a, b, ra } = await two();
    await play(a, b, [4]);
    world!.cut(a, b);
    await world!.run(6000);
    expect(card(a)).toMatchObject({ kind: 'held', title: 'Waiting for Bo' });
    expect(card(b)?.kind).toBe('held');
    world!.mend(a, b);
    expect(await world!.until(() => !table(a).held && !table(b).held, 20_000)).toBe(true);
    await play(a, b, [0]);
    expect(board(a)).toBe(board(b));
    a.service.forfeit();
    expect(await world!.until(() => table(b).phase === 'finished' && table(a).phase === 'finished', 5000)).toBe(true);
    expect(card(a)).toEqual({ kind: 'end', title: 'Bo won', outcome: 'loss', line: 'You gave up.' });
    expect(card(b)).toEqual({ kind: 'end', title: 'You won', outcome: 'win', line: 'Ada gave up.' });

    a.service.rematch(true);
    b.service.rematch(true);
    expect(await world!.until(() => a.matches.length === 2 && b.matches.length === 2, 10_000)).toBe(true);
    // Bo quits Shellduck.
    await b.service.close();
    expect(await world!.until(() => table(a).phase !== 'playing', 20_000)).toBe(true);
    expect(card(a)).toMatchObject({ kind: 'end', line: 'Bo left.' });
    expect(ra).toEqual([]);
  });

  it('closing Shellduck in a match gives it up, for the host and for the guest alike, and both books say so', async () => {
    for (const leaves of ['Ada', 'Bo'] as const) {
      const { a, b } = await two();
      const [goes, stays] = leaves === 'Ada' ? [a, b] : [b, a];
      const closing = goes.service.close();
      await world!.until(() => match(stays).screen.link.ended !== undefined, 5000);
      await closing;
      expect(match(goes).screen.link.ended).toMatchObject({ reason: 'peer-left', winner: stays === a ? 0 : 1 });
      expect(match(stays).screen.link.ended).toEqual(match(goes).screen.link.ended);
      expect(card(stays)).toEqual({ kind: 'end', title: 'You won', outcome: 'win', line: `${leaves} left.` });
      expect(card(goes)).toEqual({ kind: 'end', title: `${stays.name} won`, outcome: 'loss', line: 'You left.' });
      const booked = (h: TestHub): unknown => (JSON.parse(readFileSync(join(h.home, 'friends.json'), 'utf8')) as { friends: { record?: unknown }[] }).friends[0]!.record;
      expect(await world!.until(() => booked(goes) !== undefined && booked(stays) !== undefined, 5000)).toBe(true);
      expect([booked(goes), booked(stays)]).toEqual([{ wins: 0, losses: 1, draws: 0 }, { wins: 1, losses: 0, draws: 0 }]);
      await world!.dispose();
      world = undefined;
    }
  });

  it('a guest that gives up reads "Giving up" until the host has answered, and both read the same end', async () => {
    const { a, b } = await two();
    b.service.forfeit();
    expect(card(b)).toEqual({ kind: 'held', title: 'Giving up' });
    expect(await world!.until(() => [a, b].every((h) => match(h).screen.link.ended !== undefined), 1000)).toBe(true);
    expect(match(b).screen.link.ended).toEqual(match(a).screen.link.ended);
    expect([card(a), card(b)]).toEqual([
      { kind: 'end', title: 'You won', outcome: 'win', line: 'Bo gave up.' },
      { kind: 'end', title: 'Ada won', outcome: 'loss', line: 'You gave up.' },
    ]);
    expect(await records(a, b)).toEqual(['1-0-0', '0-1-0']);
  });

  it('both giving up at once, and giving up while the winning move is on its way, end the same on both', async () => {
    const { a, b, ra, rb } = await two();
    a.service.forfeit();
    b.service.forfeit();
    await world!.run(4000);
    expect(match(b).screen.link.ended).toEqual(match(a).screen.link.ended);
    expect(await records(a, b)).toEqual(['0-1-0', '1-0-0']);

    a.service.rematch(true);
    b.service.rematch(true);
    expect(await world!.until(() => a.matches.length === 2 && b.matches.length === 2, 10_000)).toBe(true);
    // Bo starts this one; Ada is about to win.
    await play(a, b, [8, 0, 3, 1, 5]);
    expect(await world!.until(() => mine(a), 5000)).toBe(true);
    // Ada blocks at 4 first, then Bo elsewhere, and Ada completes the top row as Bo gives up.
    await play(a, b, [4, 6]);
    expect(await world!.until(() => mine(a), 5000)).toBe(true);
    match(a).screen.input({ kind: 'place', cell: 2 });
    b.service.forfeit();
    expect(await finished(a, b)).toBe(true);
    expect(match(a).screen.link.ended).toMatchObject({ reason: 'finished', winner: 0 });
    expect(match(b).screen.link.ended).toEqual(match(a).screen.link.ended);
    await world!.run(16_000);
    expect([ra, rb].map((r) => r.map((x) => x.outcome))).toEqual([['win'], ['loss']]);
    expect(await records(a, b)).toEqual(['1-1-0', '1-1-0']);
  });

  it('match after match at one table leaves no timer behind and is booked once each', async () => {
    const { a, b, ra, rb } = await two();
    const timers: number[] = [];
    for (let n = 1; n <= 9; n++) {
      if (n % 3 === 0) (n % 2 === 0 ? a : b).service.forfeit();
      else await play(a, b, [0, 3, 1, 4, 2]);
      expect(await world!.until(() => [a, b].every((h) => match(h).screen.link.ended !== undefined), 10_000)).toBe(true);
      expect(match(b).screen.link.ended).toEqual(match(a).screen.link.ended);
      await world!.run(4000);
      timers.push(world!.clock.pending);
      a.service.rematch(true);
      b.service.rematch(true);
      expect(await world!.until(() => a.matches.length === n + 1 && b.matches.length === n + 1, 10_000)).toBe(true);
    }
    expect(Math.max(...timers.slice(5)) - Math.max(...timers.slice(0, 5))).toBeLessThanOrEqual(1);
    expect([ra.length, rb.length]).toEqual([6, 6]);
    const [mineBook, theirs] = (await records(a, b)).map((r) => r!.split('-').map(Number));
    expect(mineBook![0]! + mineBook![1]!).toBe(9);
    expect([mineBook![1], mineBook![0], mineBook![2]]).toEqual(theirs);
  });

  it('nobody wins by closing the lid: a host that sleeps in the friend\'s turn books nothing, and neither does the friend', async () => {
    for (const seconds of [20, 35, 45, 100, 400]) {
      const { a, b } = await two();
      await play(a, b, [4]);
      expect(await world!.until(() => mine(b), 5000)).toBe(true);
      // Bo has thought for a while: less is left than the host will sleep.
      await world!.until(() => false, 75_000, 50);
      a.sleep(true);
      await world!.until(() => false, seconds * 1000, 100);
      a.sleep(false);
      await world!.until(() => false, 3000, 50);
      if (seconds === 20) {
        // Short enough: they go on, and Bo still has the time that was left.
        expect(await world!.until(() => !table(a).held && !table(b).held, 10_000, 50)).toBe(true);
        expect(match(a).screen.link.ended).toBeUndefined();
        await play(a, b, [0]);
      } else {
        await world!.until(() => [a, b].every((h) => match(h).screen.link.ended !== undefined), 60_000, 50);
        for (const h of [a, b]) expect(match(h).screen.link.ended, `${h.name}, asleep for ${seconds} s`).toMatchObject({ reason: 'peer-timeout', winner: undefined });
        for (const h of [a, b]) expect(card(h)).toEqual({ kind: 'end', title: 'Match over', outcome: 'none', line: 'The connection was lost.' });
        expect(await records(a, b)).toEqual([undefined, undefined]);
      }
      await world!.dispose();
      world = undefined;
    }
  }, 60_000);
});
