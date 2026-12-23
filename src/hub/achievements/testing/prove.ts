/**
 * Proof that a game's rules can fire: its own bot plays the real module headless, and the events that
 * play emitted go through the real achievements service. The game's 'achievement' events are left out,
 * so what unlocks here unlocked by its rule. Used by every `src/games/<id>/achievements.test.ts`.
 */

import type { AchievementSpec, BotLevel, GameEvent, GameModule, Rng } from '../../../engine/contracts/index.js';
import { createRng } from '../../../engine/contracts/index.js';
import { createMatch } from '../../../engine/game/match.js';
import { simulationOpts } from '../../../engine/game/sim.js';
import { createDuckProgress, memoryDuckStore } from '../../duck/index.js';
import { localId, memoryAchievementsStore } from '../model.js';
import { createAchievements, type HubAchievements } from '../service.js';

/** The events of one run, and the bot level the hub gave the other seat (if it seats a bot at all). */
export interface Tape {
  readonly events: readonly GameEvent[];
  readonly level?: BotLevel;
}

export interface PlayPlan<S, I> {
  readonly game: GameModule<S, I>;
  readonly seed?: number;
  /** Match options that start play without the game's setup screens. */
  readonly options?: Readonly<Record<string, unknown>>;
  /** The level of the bot in the other seat, for a game that has one (default normal). */
  readonly foe?: BotLevel;
  /** How well seat 0 plays (default hard). */
  readonly level?: BotLevel;
  /** Seat 0's input; default: the game's own bot. Undefined: no input this step. */
  readonly input?: (state: S, frame: number, rng: Rng, bot: () => I | undefined) => NoInfer<I> | undefined;
  /** Changes the state before the first step (a position it would take long to reach). */
  readonly prepare?: (state: S) => void;
  /** Steps at most (default 60,000); a run also ends at its result. */
  readonly frames?: number;
  /** Stops earlier, once this holds of the events so far. */
  readonly until?: (events: readonly GameEvent[]) => boolean;
}

/** Plays one run and records what it emits. */
export function playTape<S, I>(plan: PlayPlan<S, I>): Tape {
  const { game, seed = 1, level = 'hard', frames = 60_000 } = plan;
  const base = simulationOpts(game as GameModule<unknown, unknown>);
  const foe = plan.foe ?? 'normal';
  const seats = base.seats.map((s) => (s.kind === 'bot' ? { ...s, level: foe } : s));
  const match = createMatch({ game, seed, opts: { ...base, seats, options: { ...base.options, ...plan.options } } as typeof base });
  plan.prepare?.(match.state as S);
  const rng = createRng(seed ^ 0x5eed);
  const events: GameEvent[] = [];
  while (match.frame < frames) {
    const state = match.state as S;
    const bot = (): I | undefined => game.bot?.(state, 0, level, rng) ?? undefined;
    const input = plan.input === undefined ? bot() : plan.input(state, match.frame, rng, bot);
    const step = match.step(input === undefined ? undefined : { scripted: [{ player: 0, input }] });
    for (const e of step) if (e.type !== 'cue' && e.type !== 'music') events.push(e);
    if (step.some((e) => e.type === 'result') || plan.until?.(events) === true) break;
  }
  return { events, ...(seats[1]?.kind === 'bot' ? { level: foe } : {}) };
}

/** A real service over empty stores in memory, for one game. */
export function serviceFor(gameId: string, specs: readonly AchievementSpec[], day: () => number = () => 0): HubAchievements {
  const now = (): number => 1_797_000_000_000 + day() * 86_400_000;
  return createAchievements({
    store: memoryAchievementsStore(),
    games: () => [{ id: gameId, title: gameId }],
    sets: { [gameId]: specs },
    duck: createDuckProgress({ store: memoryDuckStore(), now }),
    library: { stats: () => undefined, subscribe: () => () => undefined },
    onUnlock: () => undefined,
    now,
    day: (ms) => new Date(ms).toISOString().slice(0, 10),
  });
}

/**
 * The ids whose rule did not fire although every tape was played up to `rounds` times over, each round
 * a day of its own: the tapes one after another, then each on its own `rounds` times (streaks).
 */
export function silentRules(gameId: string, specs: readonly AchievementSpec[], tapes: readonly Tape[], rounds = 100): string[] {
  let day = 0;
  const service = serviceFor(gameId, specs, () => day);
  const ruled = specs.filter((s) => s.rule !== undefined).map((s) => localId(gameId, s.id));
  const left = (): string[] => {
    const locked = new Set(service.list(gameId).filter((v) => v.unlockedAt === undefined).map((v) => v.id));
    return ruled.filter((id) => locked.has(id));
  };
  let seed = 0;
  const play = (tape: Tape): void => {
    const run = service.start({ gameId, seed: ++seed, continued: false, ...(tape.level !== undefined ? { level: tape.level } : {}) });
    for (const event of tape.events) if (event.type !== 'achievement') run.event(event);
    day++;
  };
  for (const tape of tapes) for (let i = 0; i < rounds && left().length > 0; i++) play(tape);
  return left();
}
