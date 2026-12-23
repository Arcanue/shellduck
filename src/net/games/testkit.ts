/** Test doubles for matches on a game's own screen (screen.ts). Not for production. */

import type { AnyGameModule, GameModule, GameResultEvent } from '../../engine/contracts/index.js';
import { createRng, hash32 } from '../../engine/contracts/index.js';
import type { LinkConditions } from '../sim/conditions.js';
import type { MatchLink, TableGame } from '../session/index.js';
import { seededRandom, simMatch, type SimMatch } from '../session/testkit.js';
import { createChoiceScreen, type NetChoiceSpec } from './choice-screen.js';
import { createSecretScreen, type NetSecretSpec } from './secret-screen.js';
import type { NetScreen } from './screen.js';
import { createTurnScreen, type TurnScreen } from './turn-screen.js';
import type { NetTurnSpec } from './turn-seat.js';

export interface ScreenMatchOptions {
  readonly seed?: number;
  readonly conditions?: LinkConditions;
  /** Rematches played by nobody before this match (who starts depends on it). */
  readonly round?: number;
}

export interface ScreenMatch<T> {
  readonly m: SimMatch;
  readonly screens: readonly T[];
  readonly links: readonly MatchLink[];
  /** Results each end reported. */
  readonly results: readonly GameResultEvent[][];
  /** Both screens and the network for `steps` ticks of the game. */
  run(steps: number): void;
  runUntil(done: () => boolean, maxSteps?: number): boolean;
}

/** Two computers with a screen each, made by `open`, at the start of a match. */
export function screenMatch<T extends NetScreen<never, never>>(module: Pick<GameModule<never, never>, 'meta'>, open: (link: MatchLink, i: number) => T, options: ScreenMatchOptions = {}): ScreenMatch<T> {
  const game: TableGame = { id: module.meta.id, simAbi: 'test-1', seats: { min: 2, max: 2 } };
  const m = simMatch({ hostGames: [game], guestGames: [game], ...(options.seed !== undefined ? { seed: options.seed } : {}), ...(options.conditions !== undefined ? { conditions: options.conditions } : {}) });
  let links: readonly MatchLink[] = m.links;
  for (let round = 1; round <= (options.round ?? 0); round++) {
    links[0]!.forfeit();
    if (!m.runUntil(() => links.every((l) => l.ended !== undefined), 60_000)) throw new Error('screenMatch: the match before did not end');
    m.hostTable.rematch(true);
    m.guestTables[0]!.rematch(true);
    if (!m.runUntil(() => m.hostTable.match?.round === round && m.guestTables[0]!.match?.round === round, 60_000)) throw new Error('screenMatch: no rematch');
    links = [m.hostTable.match!, m.guestTables[0]!.match!];
  }
  const results: GameResultEvent[][] = [[], []];
  const screens = links.map((link, i) => {
    const screen = open(link, i);
    screen.onResult((result) => results[i]!.push(result));
    return screen;
  });
  const tick = 1000 / (module.meta.simHz ?? 30);
  let due = 0;
  const run = (steps: number): void => {
    for (let i = 0; i < steps; i++) {
      for (const screen of screens) screen.step();
      due += tick;
      m.run(Math.floor(due));
      due -= Math.floor(due);
    }
  };
  return {
    m,
    screens,
    links,
    results,
    run,
    runUntil(done, maxSteps = 20_000) {
      for (let i = 0; i < maxSteps && !done(); i++) run(1);
      return done();
    },
  };
}

/** `screenMatch` of a turn-based game. */
export const turnMatch = <S, I>(module: GameModule<S, I>, spec: NetTurnSpec<S, I>, options: ScreenMatchOptions = {}): ScreenMatch<TurnScreen<S, I>> => screenMatch(module as never, (link) => createTurnScreen(module, spec, link) as never, options) as unknown as ScreenMatch<TurnScreen<S, I>>;

/** `screenMatch` of a game in which everybody chooses at once. */
export const choiceMatch = <S, I>(module: GameModule<S, I>, spec: NetChoiceSpec<S, I>, options: ScreenMatchOptions = {}): ScreenMatch<NetScreen<S, I>> =>
  screenMatch(module as never, (link, i) => createChoiceScreen(module, spec, link, { random: seededRandom(900 + i) }) as never, options) as unknown as ScreenMatch<NetScreen<S, I>>;

/** `screenMatch` of a game whose players keep something from each other. */
export const secretMatch = <S, I>(module: GameModule<S, I>, spec: NetSecretSpec<S, I>, options: ScreenMatchOptions = {}): ScreenMatch<NetScreen<S, I>> =>
  screenMatch(module as never, (link, i) => createSecretScreen(module, spec, link, { random: seededRandom(900 + i) }) as never, options) as unknown as ScreenMatch<NetScreen<S, I>>;

/** Numbers for a test's players: the same every run. */
export const testRng = (label: string): ReturnType<typeof createRng> => createRng(hash32(label));

/**
 * What a hostile computer can do with a snapshot's bytes: cut it, stretch it, change any of it. Each
 * must be refused, or be a state the game can go on from and that packs into the same bytes again.
 */
export function abuseSnapshot<S>(module: AnyGameModule, spec: { snapshot(state: S): Uint8Array; restore(bytes: Uint8Array): S }, good: Uint8Array, tries: number, label: string): { refused: number; taken: number } {
  const rng = testRng(label);
  let refused = 0;
  let taken = 0;
  const attempt = (bytes: Uint8Array): void => {
    let state: S;
    try {
      state = spec.restore(bytes);
    } catch {
      refused++;
      return;
    }
    taken++;
    const again = spec.snapshot(state);
    if (again.length !== bytes.length || again.some((b, i) => b !== bytes[i])) throw new Error(`${label}: a taken snapshot does not pack into itself`);
    for (let i = 0; i < 5; i++) module.step(state, [], i);
  };
  for (const length of [0, 1, good.length - 1, good.length + 1]) {
    const bytes = new Uint8Array(Math.max(0, length));
    bytes.set(good.subarray(0, bytes.length));
    attempt(bytes);
  }
  for (let i = 0; i < tries; i++) {
    const bytes = good.slice();
    // The head holds what the rules check; the rest is mostly bulk.
    const reach = rng.chance(0.7) ? Math.min(64, bytes.length) : bytes.length;
    for (let k = rng.range(1, 3); k > 0; k--) bytes[rng.int(reach)] = rng.int(256);
    attempt(bytes);
  }
  return { refused, taken };
}
