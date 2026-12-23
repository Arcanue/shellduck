/**
 * Every game of simultaneous choices that can be played with a friend, on two whole computers'
 * screens over the simulated network: matches to the end, what the other computer can know before
 * both have chosen, and what a hostile one can send.
 */

import { describe, expect, it } from 'vitest';

import type { AnyGameModule, GameModule } from '../../engine/contracts/index.js';
import { ENGINE_GAMES } from '../../games/catalog.js';
import { NETSIM_PROFILES } from '../sim/conditions.js';
import type { MatchLink } from '../session/index.js';
import { seededRandom } from '../session/testkit.js';
import { createChoiceScreen, type NetChoiceSpec } from './choice-screen.js';
import type { NetScreen } from './screen.js';
import { screenMatch, testRng, type ScreenMatch, type ScreenMatchOptions } from './testkit.js';

type Input = { readonly kind: string };
type Spec = NetChoiceSpec<unknown, Input>;
type Module = GameModule<unknown, Input>;
type Screen = NetScreen<unknown, Input>;
type Match = ScreenMatch<Screen>;
interface Game {
  readonly id: string;
  readonly module: Module;
  readonly spec: Spec;
}

const games: readonly Game[] = await Promise.all(
  ENGINE_GAMES.filter((e) => e.meta.net === 'commit-reveal' && e.loadNet !== undefined).map(async (e) => ({ id: e.meta.id, module: (await e.load()) as AnyGameModule as Module, spec: (await e.loadNet!()) as Spec })),
);

/** What a player does before locking in, on top of a random choice. */
const FIDGETS: Readonly<Record<string, readonly Input[]>> = {
  rps: [{ kind: 'move', dir: 1 }, { kind: 'next' }] as Input[],
  'splat-standoff': [{ kind: 'cursor', dir: 1 }, { kind: 'focus', bank: 'toggle' }, { kind: 'action', action: 'reload' }, { kind: 'help', cmd: 'toggle' }, { kind: 'help', cmd: 'toggle' }, { kind: 'next' }] as Input[],
  'pond-push': [{ kind: 'cycle', delta: 1 }, { kind: 'rotate', delta: 1 }, { kind: 'power', delta: 1 }, { kind: 'drag', stage: 'start', x: 0, y: 0 }, { kind: 'pause' }] as Input[],
};

/** Keys a player hammers on, on a result and into the next round. */
const HAMMER: Readonly<Record<string, readonly Input[]>> = {
  rps: [{ kind: 'confirm' }, { kind: 'throw', move: 1 }, { kind: 'next' }] as Input[],
  'splat-standoff': [{ kind: 'lock' }, { kind: 'primary' }, { kind: 'next' }, { kind: 'tap', zone: 'lock', index: 0 }] as Input[],
  'pond-push': [{ kind: 'lock' }, { kind: 'next' }, { kind: 'drag', stage: 'start', x: 0, y: 0 }] as Input[],
};

/** The picture shows that `seat` has chosen in the round that is open now. */
function shownAsChosen(game: Game, state: unknown, seat: number): boolean {
  const s = state as { locked?: boolean[]; commits?: unknown[] };
  return game.spec.choosing(state) && (s.commits !== undefined ? s.commits[seat] !== null : s.locked![seat]!);
}

/** Makes some choice of `seat` as keys would. */
function pick(game: Game, screen: Screen, seat: number, rng: ReturnType<typeof testRng>): void {
  const state = screen.state as { drafts?: { spot: number; action: string; target: number; far: boolean }[]; ducksPer?: number };
  if (game.id === 'rps') return screen.input({ kind: 'throw', move: rng.int(3) } as Input);
  if (game.id === 'splat-standoff') {
    // Lets the game's own plans fill the draft, then locks it in.
    const options = game.module.candidates!(screen.state, seat);
    if (options.length === 0 || options[0]!.id === 'next') return;
    const { plan } = options[rng.int(Math.min(6, options.length))]!.input as unknown as { plan: { spot: number; action: string; target: number } };
    Object.assign(state.drafts![seat]!, { spot: plan.spot, ...(plan.action === 'dive' || plan.action === 'place' ? {} : { action: plan.action }), ...(plan.target >= 0 ? { target: plan.target } : {}) });
    return screen.input({ kind: 'lock' });
  }
  for (let duck = 0; duck < state.ducksPer!; duck++) screen.input({ kind: 'aim', duck, dir: rng.int(16), power: rng.int(5) } as Input);
  screen.input({ kind: 'lock' });
}

function open(game: Game, options: ScreenMatchOptions & { readonly specs?: readonly [Spec, Spec] } = {}): Match {
  return screenMatch(
    game.module as never,
    (link: MatchLink, i: number) => createChoiceScreen(game.module, options.specs?.[i] ?? game.spec, link, { random: seededRandom(900 + i) }) as never,
    options,
  ) as unknown as Match;
}

const ended = (t: Match): boolean => t.links.every((l) => l.ended !== undefined);

function playOut(t: Match, game: Game, label: string, maxSteps = 40_000): boolean {
  const rng = testRng(label);
  const fidgets = FIDGETS[game.id]!;
  return t.runUntil(() => {
    t.screens.forEach((screen, seat) => {
      if (rng.chance(0.15)) screen.input(fidgets[rng.int(fidgets.length)]!);
      if (rng.chance(0.08) && (screen.waitingFor.includes(seat) || rng.chance(0.2))) pick(game, screen, seat, rng);
    });
    return ended(t) && t.screens.every((s) => s.over);
  }, maxSteps);
}

describe('games of simultaneous choices with a friend', () => {
  it('are the ones the catalog says', () => {
    expect(games.map((g) => g.id).sort()).toEqual(['pond-push', 'rps', 'splat-standoff']);
  });

  for (const game of games) {
    describe(game.id, () => {
      for (const [label, options] of [
        ['a clean link', { seed: 31 }],
        ['a hostile link', { seed: 32, conditions: NETSIM_PROFILES['hostile']!, round: 1 }],
      ] as const) {
        it(`plays a match to its end on both screens over ${label}`, () => {
          const t = open(game, options);
          expect(t.screens.every((s) => s.waitingFor.length === 2)).toBe(true);
          expect(playOut(t, game, `${game.id}|${label}`)).toBe(true);
          expect(t.links[0]!.ended).toMatchObject({ reason: 'finished', winner: game.spec.winner(t.screens[0]!.state) });
          expect(t.links[1]!.ended).toEqual(t.links[0]!.ended);
          expect(t.screens.map((s) => s.stats.corrected)).toEqual([0, 0]);
          expect(t.screens[0]!.stats.played).toBeGreaterThan(1);
          expect(t.screens[1]!.stats.played).toBe(t.screens[0]!.stats.played);
          expect(game.spec.snapshot(t.screens[1]!.state)).toEqual(game.spec.snapshot(t.screens[0]!.state));
          expect(t.results[0]).toHaveLength(1);
          expect(t.results[1]).toEqual(t.results[0]);
          expect(t.screens.every((s) => s.idle)).toBe(true);
        }, 60_000);
      }

      it('tells the other computer that a choice was made, and nothing else, until both have chosen', () => {
        const t = open(game, { seed: 41 });
        const heard: Uint8Array[] = [];
        t.links[1]!.onMessage((_from, payload) => heard.push(payload.slice()));
        const before = JSON.stringify(t.screens[1]!.state);
        pick(game, t.screens[0]!, 0, testRng('secret'));
        t.run(30);
        expect(t.screens[1]!.waitingFor).toEqual([1]);
        // One message: kind, round, seat and 32 bytes of hash.
        expect(heard.map((m) => [m[0], m.length])).toEqual([[1, 38]]);
        // What the guest's own state shows of it is what the game's lamp shows.
        const after = structuredClone(t.screens[1]!.state) as Record<string, unknown>;
        if (game.id === 'rps') expect(after).toMatchObject({ locked: [true, false], hidden: [-1, -1], shown: [-1, -1] });
        if (game.id === 'splat-standoff') expect(after).toMatchObject({ sealed: [true, false], commits: [null, null] });
        if (game.id === 'pond-push') {
          expect(after).toMatchObject({ locked: [true, false], revealed: [] });
          expect(JSON.stringify((after['plans'] as unknown[])[0])).toBe(JSON.stringify((JSON.parse(before) as { plans: unknown[] }).plans[0]));
        }
        // The same choice in another match looks like nothing the first one sent.
        const again = open(game, { seed: 42 });
        const other: Uint8Array[] = [];
        again.links[1]!.onMessage((_from, payload) => other.push(payload.slice()));
        pick(game, again.screens[0]!, 0, testRng('secret'));
        again.run(30);
        expect(other[0]!.slice(6)).not.toEqual(heard[0]!.slice(6));
      });

      it('a choice cannot be changed once it is made', () => {
        const t = open(game, { seed: 43 });
        const rng = testRng('twice');
        const sent: number[] = [];
        t.links[1]!.onMessage((_from, payload) => sent.push(payload[0]!));
        pick(game, t.screens[0]!, 0, rng);
        t.run(10);
        for (let i = 0; i < 6; i++) pick(game, t.screens[0]!, 0, rng);
        t.run(30);
        expect(sent).toEqual([1]);
      });

      it('a player is never shown as having chosen before the other computer can know it, whatever keys come at once', () => {
        let rounds = 0;
        for (let seed = 0; seed < 4; seed++) {
          const t = open(game, { seed: 200 + seed });
          const rng = testRng(`hammer|${game.id}|${seed}`);
          const keys = HAMMER[game.id]!;
          for (let i = 0; i < 30 * 90 && !ended(t); i++) {
            t.screens.forEach((screen, seat) => {
              // Bursts on whatever is on screen, now and then: a held key, a double click.
              if (rng.chance(0.05)) for (let k = rng.range(1, 4); k > 0; k--) screen.input(keys[rng.int(keys.length)]!);
              if (rng.chance(0.05) && screen.waitingFor.includes(seat)) pick(game, screen, seat, rng);
            });
            t.run(1);
            t.screens.forEach((screen, seat) => {
              if (shownAsChosen(game, screen.state, seat)) expect(screen.waitingFor, `${game.id} seed ${seed} step ${i}`).not.toContain(seat);
            });
          }
          rounds += t.screens[0]!.stats.played;
          expect(t.screens.map((s) => s.stats.corrected)).toEqual([0, 0]);
        }
        expect(rounds).toBeGreaterThan(8);
      }, 60_000);

      it('the next round has a clock while the host looks at something else, so the match ends by itself', () => {
        const t = open(game, { seed: 47 });
        const rng = testRng('gone');
        const friend = t.screens[1]!;
        for (const [seat, screen] of t.screens.entries()) pick(game, screen, seat, rng);
        expect(t.runUntil(() => friend.stats.played === 1, 900)).toBe(true);
        // From here on nobody draws the host's screen; the friend goes on choosing.
        for (let i = 0; i < 30 * 60 * 4 && !ended(t); i++) {
          friend.step();
          if (i % 30 === 0 && friend.waitingFor.includes(1)) pick(game, friend, 1, rng);
          t.m.run(33);
        }
        expect(t.links[1]!.ended).toMatchObject({ reason: 'turn-timeout', winner: 1, seat: 0 });
        expect(t.links[0]!.ended).toEqual(t.links[1]!.ended);
      }, 60_000);

      it('a match that is stopped while its last round plays has no result, only its end', () => {
        const t = open(game, { seed: 48, specs: [{ ...game.spec, winner: () => undefined }, game.spec] });
        // The host's build says nothing about the end of the game: the guest reaches it alone.
        const rng = testRng('alone');
        t.runUntil(() => {
          t.screens.forEach((s, seat) => s.waitingFor.includes(seat) && pick(game, s, seat, rng));
          return t.screens[1]!.over;
        }, 20_000);
        t.run(30 * 16);
        expect(t.results[1]).toEqual([]);
        t.links[0]!.abort('desync', 1);
        t.run(30);
        expect(t.links[1]!.ended).toMatchObject({ reason: 'desync', winner: undefined });
        expect(t.results[1]).toEqual([]);
      }, 60_000);

      it('ends the match on a choice the rules do not allow, on a state that differs, and on garbage', () => {
        const cheat: Spec = { ...game.spec, choice: (input, state, seat) => (game.spec.choice(input, state, seat) === undefined ? undefined : Uint8Array.of(...new Array<number>(game.spec.maxChoiceBytes).fill(255))) };
        const forked: Spec = { ...game.spec, snapshot: (state) => Uint8Array.of(1, ...game.spec.snapshot(state)) };
        for (const [spec, reason] of [
          [cheat, 'misbehaved'],
          [forked, 'desync'],
        ] as const) {
          const t = open(game, { seed: 44, specs: [game.spec, spec] });
          const rng = testRng('cheat');
          t.runUntil(() => {
            t.screens.forEach((s, seat) => s.waitingFor.includes(seat) && pick(game, s, seat, rng));
            return ended(t);
          }, 2000);
          expect(t.links[0]!.ended).toMatchObject({ reason });
          expect(t.links[1]!.ended).toMatchObject({ reason });
          expect(t.results).toEqual([[], []]);
        }
        const t = open(game, { seed: 45 });
        const rng = testRng('garbage');
        for (let i = 0; i < 20; i++) t.links[1]!.send(Uint8Array.from({ length: 1 + rng.int(60) }, () => rng.int(256)));
        expect(t.runUntil(() => ended(t), 600)).toBe(true);
        expect(t.links[0]!.ended).toMatchObject({ reason: 'misbehaved' });
      });

      it('goes on after a pause and a broken connection, with nothing lost', () => {
        const t = open(game, { seed: 46 });
        const rng = testRng('cut');
        pick(game, t.screens[0]!, 0, rng);
        t.run(5);
        t.m.cut();
        t.run(300);
        expect(t.links[0]!.held).toBe(true);
        // Nothing is chosen while the match is held.
        t.screens[1]!.input({ kind: 'throw', move: 1 } as Input);
        t.m.mend();
        expect(t.runUntil(() => t.links.every((l) => !l.held), 2000)).toBe(true);
        expect(playOut(t, game, 'after the cut')).toBe(true);
        expect(t.links[0]!.ended).toMatchObject({ reason: 'finished' });
        expect(t.screens.map((s) => s.stats.corrected)).toEqual([0, 0]);
      }, 60_000);
    });
  }

  it('Rock Paper Scissors: a friend who never throws loses by time, and the time shows', () => {
    const game = games.find((g) => g.id === 'rps')!;
    const t = open(game, { seed: 51 });
    t.screens[0]!.input({ kind: 'throw', move: 0 } as Input);
    t.run(30 * 45);
    expect(t.screens[0]!.waitingFor).toEqual([1]);
    expect(t.screens[1]!.timeLeftMs()).toBeGreaterThan(10_000);
    expect(t.screens[1]!.timeLeftMs()).toBeLessThan(16_000);
    expect(t.runUntil(() => ended(t), 30 * 20)).toBe(true);
    expect(t.links[1]!.ended).toMatchObject({ reason: 'turn-timeout', winner: 0 });
  });

  it('Rock Paper Scissors: two Enters on a result go on once, and do not throw', () => {
    const game = games.find((g) => g.id === 'rps')!;
    const t = open(game, { seed: 5 });
    const [a, b] = t.screens as [Screen, Screen];
    const rps = (s: Screen): { phase: string; phaseFrames: number; locked: boolean[] } => s.state as never;
    a.input({ kind: 'throw', move: 0 } as Input);
    b.input({ kind: 'throw', move: 1 } as Input);
    expect(t.runUntil(() => rps(a).phase === 'reveal' && rps(a).phaseFrames >= 60, 900)).toBe(true);
    a.input({ kind: 'confirm' });
    a.input({ kind: 'confirm' });
    t.run(2);
    expect(rps(a)).toMatchObject({ phase: 'choose', locked: [false, false] });
    // The host can throw, and does.
    a.input({ kind: 'throw', move: 2 } as Input);
    b.input({ kind: 'throw', move: 2 } as Input);
    t.run(3);
    b.input({ kind: 'throw', move: 2 } as Input);
    expect(t.runUntil(() => t.screens.every((s) => s.stats.played === 2), 900)).toBe(true);
  });

  it('Rock Paper Scissors: pausing just before the time is up, again and again, does not hold the match open', () => {
    const game = games.find((g) => g.id === 'rps')!;
    const t = open(game, { seed: 53 });
    t.screens[0]!.input({ kind: 'throw', move: 0 } as Input);
    let played = 0;
    while (!ended(t) && played < 300) {
      const wait = Math.max(1, Math.floor((t.screens[1]!.timeLeftMs() ?? 1000) / 1000) - 1);
      t.run(30 * wait);
      played += wait;
      t.m.guestTables[0]!.pause(true);
      t.run(20);
      t.m.guestTables[0]!.pause(false);
      t.run(5);
    }
    expect(t.links[1]!.ended).toMatchObject({ reason: 'turn-timeout', winner: 0, seat: 1 });
    expect(t.links[0]!.ended).toEqual(t.links[1]!.ended);
    expect(played).toBeLessThan(90);
  });

  it('Splat Standoff and Pond Push: the planning clock locks a plan in by itself', () => {
    for (const id of ['splat-standoff', 'pond-push']) {
      const game = games.find((g) => g.id === id)!;
      const t = open(game, { seed: 52 });
      expect(t.screens[0]!.timeLeftMs()).toBeUndefined();
      expect(t.runUntil(() => t.screens.every((s) => s.stats.played >= 3), 30 * 200)).toBe(true);
      expect(t.screens.map((s) => s.stats.corrected)).toEqual([0, 0]);
    }
  });
});
