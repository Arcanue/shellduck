/**
 * Helpers for Wake Riders' tests: matches set up in one line, riders put where a test needs them,
 * and steps run with scripted inputs. Nothing here is used by the game.
 */

import type { GameEvent, GameOpts, OptionValue, SeatInfo, SeatInput } from '../../engine/contracts/index.js';
import { FIXED_ONE } from '../../engine/fixed/index.js';
import { RIGHT, cellIndex } from './arena.js';
import type { WakeInput } from './module-input.js';
import { PHASE_RACE, drainWake, initWake, type WakeState } from './module-state.js';
import { stepWake } from './module-step.js';

/** `people` seats played by persons, then `bots` bot seats at `level`. */
export function seatsOf(people: number, bots = 0, level: 'easy' | 'normal' | 'hard' = 'normal'): SeatInfo[] {
  const seats: SeatInfo[] = [];
  for (let i = 0; i < people; i++) seats.push({ kind: i === 0 ? 'local' : 'remote', name: i === 0 ? 'You' : `Guest ${i}` });
  for (let i = 0; i < bots; i++) seats.push({ kind: 'bot', name: `Bot ${i + 1}`, level });
  return seats;
}

/** Match options for `initWake` and the engine helpers. */
export function wakeOpts(seats: readonly SeatInfo[], options: Readonly<Record<string, OptionValue>> = {}, mode: GameOpts['mode'] = 'vs-ai'): GameOpts {
  return { mode, seats, viewport: { width: 80, height: 24 }, options, perks: [] };
}

/** Every event the steps of a `run` produced, in order. */
export type Seen = GameEvent[];

/** Steps `s` `steps` times; `input(seat, step)` gives each seat's input (default: nothing pressed). */
export function run(s: WakeState, steps: number, input?: (seat: number, step: number) => WakeInput, seen?: Seen): void {
  for (let k = 0; k < steps; k++) {
    const inputs: SeatInput<WakeInput>[] = [];
    for (let seat = 0; seat < s.seats; seat++) inputs.push({ player: seat, input: input?.(seat, k) ?? 0 });
    stepWake(s, inputs);
    const events = drainWake(s);
    if (seen !== undefined) seen.push(...events);
  }
}

/** One step with the given inputs per seat (missing seats press nothing). */
export function tick(s: WakeState, inputs: readonly WakeInput[] = [], seen?: Seen): void {
  run(s, 1, (seat) => inputs[seat] ?? 0, seen);
}

/** A key press of seat 0: one step with `input`, one with nothing (a press counts on the step it starts). */
export function tap(s: WakeState, input: WakeInput, seen?: Seen): void {
  tick(s, [input], seen);
  tick(s, [], seen);
}

/**
 * A match of `people` persons (no bots, no computer riders unless `options.riders` asks for more)
 * in the open pond, past its countdown: the race starts with the next step.
 */
export function raceOf(people: number, options: Readonly<Record<string, OptionValue>> = {}, seed = 1): WakeState {
  const s = initWake(seed, wakeOpts(seatsOf(people), { setup: false, riders: people, pond: 'open', ...options }));
  let guard = 0;
  while (s.phase !== PHASE_RACE && guard++ < 1000) run(s, 1);
  return s;
}

/** Puts rider `i` in cell (x, y) heading `dir`, about to cross into the next cell on the next race step. */
export function place(s: WakeState, i: number, x: number, y: number, dir: number): void {
  const r = s.r[i]!;
  r.x = r.px = x;
  r.y = r.py = y;
  r.dir = dir;
  r.progress = FIXED_ONE;
  r.qn = 0;
}

/** The cues among events, by id. */
export function cuesOf(events: readonly GameEvent[]): string[] {
  return events.flatMap((e) => (e.type === 'cue' ? [e.cue] : []));
}

/**
 * Leaves rider `i` no way out: it sits at (x, y) with its own fresh wake ahead and to both sides, so
 * it is thrown on the next race step whoever steers it (and nobody is credited with a cut).
 */
export function sink(s: WakeState, i: number, x = 30, y = 16): void {
  place(s, i, x, y, RIGHT);
  for (const [dx, dy] of [
    [1, 0],
    [0, -1],
    [0, 1],
  ] as const) {
    const c = cellIndex(x + dx, y + dy);
    s.owner[c] = i + 1;
    s.laid[c] = s.roundStep;
  }
}

/** Lays a fresh wake of rider `owner` in cell (x, y). */
export function wall(s: WakeState, x: number, y: number, owner: number): void {
  const c = cellIndex(x, y);
  s.owner[c] = owner + 1;
  s.laid[c] = s.roundStep;
}
