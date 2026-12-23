/**
 * Every turn-based game that can be played with a friend, on two whole computers' screens over the
 * simulated network: a match to its end with this player's own fidgeting in between, the pictures
 * always ending up at the confirmed state, and what a hostile computer can send.
 */

import { describe, expect, it } from 'vitest';

import type { AnyGameModule, GameModule } from '../../engine/contracts/index.js';
import { ENGINE_GAMES } from '../../games/catalog.js';
import { NETSIM_PROFILES } from '../sim/conditions.js';
import { sameBytes } from './screen.js';
import { abuseSnapshot, screenMatch, testRng, type ScreenMatch, type ScreenMatchOptions } from './testkit.js';
import { createTurnScreen, type TurnScreen } from './turn-screen.js';
import { openNetState, type NetTurnSpec } from './turn-seat.js';

type Input = { readonly kind: string };
type Spec = NetTurnSpec<unknown, Input>;
type Module = GameModule<unknown, Input>;

// Quack Bluff's turns are in secret-games.test.ts: it has dice to hide.
const turnGames = (
  await Promise.all(ENGINE_GAMES.filter((e) => e.meta.net === 'turn' && e.loadNet !== undefined).map(async (e) => ({ id: e.meta.id, module: (await e.load()) as AnyGameModule as Module, spec: (await e.loadNet!()) as Spec })))
).filter((g) => !('secret' in g.spec));

/** Things a player does that are no move, and must stay on that player's screen. */
const FIDGETS: Readonly<Record<string, readonly Input[]>> = {
  'tic-tac-toe': [{ kind: 'move', dir: 'left' }, { kind: 'move', dir: 'down' }, { kind: 'next' }] as Input[],
  'four-in-a-row': [{ kind: 'move', dir: 'left' }, { kind: 'aim', col: 5 }, { kind: 'next' }] as Input[],
  chess: [{ kind: 'move', dir: 'up' }, { kind: 'flip' }, { kind: 'type', text: 'N' }, { kind: 'erase' }, { kind: 'undo' }, { kind: 'cancel' }, { kind: 'pointer', press: 'down', cell: 52, opt: -1, btn: -1 }, { kind: 'pointer', press: 'drag', cell: 44, opt: -1, btn: -1 }, { kind: 'cancel' }] as Input[],
  'bread-lobbers': [{ kind: 'aim', da: 3, dp: -2 }, { kind: 'cycle', dir: 1 }, { kind: 'pull', phase: 'start', x: 50, y: 40 }, { kind: 'pull', phase: 'move', x: 70, y: 60 }, { kind: 'pull', phase: 'cancel', x: 0, y: 0 }, { kind: 'weapon', weapon: 0 }, { kind: 'help' }, { kind: 'pause' }] as Input[],
};

type Match = ScreenMatch<TurnScreen<unknown, Input>>;

function open(game: { module: Module; spec: Spec }, options: ScreenMatchOptions = {}): Match {
  return screenMatch(game.module as never, (link) => createTurnScreen(game.module, game.spec, link) as never, options) as unknown as Match;
}

/** Plays on until the match is over: whoever is to move picks one of the game's candidates, and both fidget. */
function playOut(t: Match, game: { id: string; module: Module; spec: Spec }, label: string, maxSteps: number, best = false): boolean {
  const rng = testRng(label);
  const fidgets = FIDGETS[game.id] ?? [];
  return t.runUntil(() => {
    t.screens.forEach((screen, seat) => {
      if (fidgets.length > 0 && rng.chance(0.2)) screen.input(fidgets[rng.int(fidgets.length)]!);
      if (!screen.waitingFor.includes(seat) || !screen.seat.myTurn) return;
      const options = game.module.candidates!(screen.seat.state, seat);
      const pick = options[best ? 0 : rng.int(options.length)];
      if (pick !== undefined && rng.chance(0.3)) screen.input(pick.input as Input);
    });
    return t.links.every((l) => l.ended !== undefined) && t.screens.every((s) => s.over);
  }, maxSteps);
}

describe('turn-based games with a friend', () => {
  it('are the ones the catalog says', () => {
    expect(turnGames.map((g) => g.id).sort()).toEqual(['bread-lobbers', 'chess', 'four-in-a-row', 'tic-tac-toe']);
  });

  for (const game of turnGames) {
    describe(game.id, () => {
      if (game.id === 'bread-lobbers')
        it('a match put on hold lets go of the slingshot, and what is left of the drag throws nothing', () => {
          const t = open(game, { seed: 5 });
          const host = t.screens[0]!;
          const drawn = (): { pull: unknown } => host.state as { pull: unknown };
          t.run(5);
          host.input({ kind: 'pull', phase: 'start', x: 50, y: 40 } as Input);
          host.input({ kind: 'pull', phase: 'move', x: 30, y: 60 } as Input);
          t.run(3);
          expect(drawn().pull).not.toBeNull();
          t.m.guestTables[0]!.pause(true);
          expect(t.runUntil(() => t.links[0]!.held, 200)).toBe(true);
          t.run(3);
          expect(drawn().pull).toBeNull();
          t.m.guestTables[0]!.pause(false);
          expect(t.runUntil(() => t.links.every((l) => !l.held), 2000)).toBe(true);
          host.input({ kind: 'pull', phase: 'move', x: 20, y: 70 } as Input);
          host.input({ kind: 'pull', phase: 'end', x: 20, y: 70 } as Input);
          t.run(20);
          expect(drawn().pull).toBeNull();
          expect(host.seat.stats.moves).toBe(0);
        });

      for (const [label, options] of [
        ['a clean link', { seed: 21, round: 0 }],
        ['a hostile link, the other one starting', { seed: 22, conditions: NETSIM_PROFILES['hostile']!, round: 1 }],
      ] as const) {
        it(`plays a match to its end on both screens over ${label}`, () => {
          const t = open(game, options);
          const first = t.screens[0]!.waitingFor;
          expect(first).toEqual([options.round]);
          expect(playOut(t, game, `${game.id}|${label}`, 60_000, game.id === 'chess')).toBe(true);
          const [a, b] = t.links;
          expect(a!.ended).toMatchObject({ reason: 'finished' });
          expect(b!.ended).toEqual(a!.ended);
          const [host, guest] = t.screens as [TurnScreen<unknown, Input>, TurnScreen<unknown, Input>];
          expect(sameBytes(game.spec.snapshot(host.seat.state), game.spec.snapshot(guest.seat.state))).toBe(true);
          for (const s of t.screens) {
            expect(s.stats.corrected, 'pictures replaced').toBe(0);
            expect(s.stats.played).toBe(host.seat.turn);
            expect(s.seat.stats).toMatchObject({ mismatches: 0, resyncs: 0, rejected: 0 });
            expect(s.idle).toBe(true);
          }
          // One result each, the same neutral one.
          expect(t.results[0]).toHaveLength(1);
          expect(t.results[1]).toEqual(t.results[0]);
        }, 60_000);
      }

      it('opens on the board, past any setup, the same on both computers', () => {
        const setup = { seed: 77, seats: 2, round: 0, options: {} };
        const state = openNetState(game.module, game.spec, setup);
        expect(game.spec.toMove(state)).toBe(0);
        expect(game.spec.toMove(openNetState(game.module, game.spec, { ...setup, round: 1 }))).toBe(1);
        expect(sameBytes(game.spec.snapshot(state), game.spec.snapshot(openNetState(game.module, game.spec, setup)))).toBe(true);
        // Nothing that only moves the picture gets into the bytes.
        const before = game.spec.snapshot(state);
        for (let i = 0; i < 40; i++) {
          game.spec.before?.(state, undefined);
          game.module.step(state, [], i);
        }
        expect(sameBytes(game.spec.snapshot(state), before)).toBe(true);
        expect(before.length).toBeLessThan(65_536);
      });

      it('takes no move that is out of turn, malformed or not allowed, whatever the other computer sends', () => {
        const t = open(game, { seed: 5 });
        const [host] = t.screens as [TurnScreen<unknown, Input>];
        const before = game.spec.snapshot(host.seat.state);
        const rng = testRng(`forge|${game.id}`);
        const forge = (turn: number, move: Uint8Array): void => {
          const bytes = new Uint8Array(5 + move.length);
          bytes[0] = 1; // MOVE
          new DataView(bytes.buffer).setUint32(1, turn, true);
          bytes.set(move, 5);
          t.links[1]!.send(bytes);
        };
        // The host is to move: a good move by the guest is still nobody's.
        const good = game.module.candidates!(host.seat.state, 0).map((c) => game.spec.move(c.input as Input, host.seat.state, 0)!);
        forge(0, good[0]!);
        for (let i = 0; i < 40; i++) forge(rng.int(3), Uint8Array.from({ length: rng.int(game.spec.maxMoveBytes + 3) }, () => rng.int(256)));
        t.run(60);
        expect(sameBytes(game.spec.snapshot(host.seat.state), before)).toBe(true);
        expect(host.seat.stats.moves).toBe(0);
        // The rules themselves say no to anything that is not a move now.
        for (let i = 0; i < 500; i++) {
          const input = game.spec.input(Uint8Array.from({ length: rng.int(game.spec.maxMoveBytes + 2) }, () => rng.int(rng.chance(0.5) ? 8 : 256)));
          if (input === undefined) continue;
          expect(typeof game.spec.legal?.(input, host.seat.state, 0)).not.toBe('object');
        }
      });

      it('refuses a snapshot no match can reach', () => {
        const t = open(game, { seed: 9 });
        const rng = testRng(`some|${game.id}`);
        // A few moves in, then the bytes of that state.
        for (let i = 0; i < 6 && t.links.every((l) => l.ended === undefined); i++) {
          t.runUntil(() => t.screens.some((s, seat) => s.seat.myTurn && s.waitingFor.includes(seat)), 4000);
          const seat = t.screens.findIndex((s) => s.seat.myTurn);
          if (seat < 0) break;
          const options = game.module.candidates!(t.screens[seat]!.seat.state, seat);
          t.screens[seat]!.input(options[rng.int(options.length)]!.input as Input);
        }
        const good = game.spec.snapshot(t.screens[0]!.seat.state);
        expect(sameBytes(game.spec.snapshot(game.spec.restore(good)), good)).toBe(true);
        const { refused } = abuseSnapshot(game.module as AnyGameModule, game.spec, good, 400, `abuse|${game.id}`);
        expect(refused).toBeGreaterThan(100);
      });

      it('a computer that answers with made-up hashes ends the match for both, with no result', () => {
        const t = open(game, { seed: 13 });
        t.screens[0]!.input(game.module.candidates!(t.screens[0]!.seat.state, 0)[0]!.input as Input);
        t.run(10);
        for (let i = 0; i < 4; i++) {
          const bytes = new Uint8Array(9);
          bytes[0] = i < 3 ? 4 : 6; // HASH, then SYNCED
          new DataView(bytes.buffer).setUint32(1, 1, true);
          new DataView(bytes.buffer).setUint32(5, 0xdeadbeef, true);
          t.links[1]!.send(bytes);
          t.run(6);
        }
        expect(t.runUntil(() => t.links.every((l) => l.ended !== undefined), 600)).toBe(true);
        expect(t.links.map((l) => l.ended!.reason)).toEqual(['desync', 'desync']);
        expect(t.results).toEqual([[], []]);
      });
    });
  }
});
