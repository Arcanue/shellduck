/**
 * Toy simulations for the rollback tests: "bumpers", a small arena where every input matters (a
 * shot draws from the shared RNG, so one wrong guess changes everything after it), and broken
 * variants of it, each with one of the bugs the sync-test exists to catch.
 */

import { createRng, hash32, seedRng, type InputCodec } from '../../contracts/index.js';
import type { RollbackSim } from '../types.js';

/** Bit mask: 1 left, 2 right, 4 up, 8 down, 16 fire. */
export type BumperInput = number;

export const BUMPER_FIRE = 16;

/** One byte per input; anything above the five bits is refused. */
export const bumperCodec: InputCodec<BumperInput> = {
  size: 1,
  neutral: 0,
  encode(input, out, offset) {
    out.setUint8(offset, input & 31);
    return 1;
  },
  decode(src, offset) {
    const value = src.getUint8(offset);
    if (value > 31) throw new RangeError(`bad bumper input ${value}`);
    return { input: value, size: 1 };
  },
};

/** What a bumpers step reports. */
export type BumperEvent =
  /** `player` fired, or `player` hit `target`. One of each per player and frame at most. */
  | { readonly type: 'cue'; readonly cue: 'shot' | 'hit'; readonly player: number; readonly target?: number }
  | { readonly type: 'score'; readonly player: number; readonly score: number }
  | { readonly type: 'result'; readonly winner: number };

/** Names an event for the effect policy and for comparisons. */
export function bumperEventKey(event: BumperEvent): string {
  if (event.type === 'cue') return `cue:${event.cue}:${event.player}${event.target === undefined ? '' : `>${event.target}`}`;
  if (event.type === 'score') return `score:${event.player}:${event.score}`;
  return `result:${event.winner}`;
}

/** What is wrong with a bumpers variant ('none': nothing). */
export type BumperBug =
  | 'none'
  /** A counter outside the saved state leaks into the positions. */
  | 'hidden-counter'
  /** `Math.random` in the step. */
  | 'math-random'
  /** `save` forgets the cooldowns. */
  | 'unsaved-field'
  /** A counter outside the saved state decides whether a cue is emitted. */
  | 'flaky-event';

const WORDS_PER_PLAYER = 6; // x, y, vx, vy, score, cooldown
const ARENA = 4096;
const REACH = 900;
const COOLDOWN = 9;
export const BUMPER_WIN_SCORE = 40;

/** A bumpers simulation with direct access to its state for assertions. */
export interface BumperSim extends RollbackSim<BumperInput, BumperEvent, Int32Array> {
  readonly players: number;
  /** Steps taken by this instance, re-simulations included. */
  readonly stepsRun: number;
  score(player: number): number;
  /** True once somebody reached BUMPER_WIN_SCORE (the result is reported once; play goes on). */
  readonly over: boolean;
}

/** A fresh bumpers match. Equal `(players, seed)` give equal states on every peer. */
export function createBumpers(players: number, seed: number, bug: BumperBug = 'none'): BumperSim {
  // [over, then per player x, y, vx, vy, score, cooldown, then the four RNG words]
  const state = new Int32Array(1 + players * WORDS_PER_PLAYER + 4);
  const rngWords = new Uint32Array(state.buffer, (1 + players * WORDS_PER_PLAYER) * 4, 4);
  rngWords.set(seedRng(seed));
  const rng = createRng(rngWords);
  for (let p = 0; p < players; p++) {
    state[1 + p * WORDS_PER_PLAYER] = Math.floor(((p + 0.5) * ARENA) / players);
    state[2 + p * WORDS_PER_PLAYER] = ARENA / 2;
  }
  let hidden = 0;
  let stepsRun = 0;
  const bytes = new Uint8Array(state.buffer);

  const wrap = (v: number): number => ((v % ARENA) + ARENA) % ARENA;

  return {
    players,
    get stepsRun() {
      return stepsRun;
    },
    score: (player) => state[5 + player * WORDS_PER_PLAYER]!,
    get over() {
      return state[0] === 1;
    },
    step(inputs) {
      stepsRun++;
      hidden++;
      const events: BumperEvent[] = [];
      for (let p = 0; p < players; p++) {
        const base = 1 + p * WORDS_PER_PLAYER;
        const input = inputs[p]!;
        let vx = state[base + 2]! + ((input & 2 ? 1 : 0) - (input & 1 ? 1 : 0)) * 12;
        let vy = state[base + 3]! + ((input & 8 ? 1 : 0) - (input & 4 ? 1 : 0)) * 12;
        vx -= vx >> 3;
        vy -= vy >> 3;
        if (bug === 'hidden-counter' && hidden % 7 === 0) vx += 1;
        if (bug === 'math-random' && Math.random() < 0.2) vy += 1;
        state[base + 2] = vx;
        state[base + 3] = vy;
        state[base] = wrap(state[base]! + vx);
        state[base + 1] = wrap(state[base + 1]! + vy);
        if (state[base + 5]! > 0) state[base + 5]!--;
        if ((input & BUMPER_FIRE) === 0 || state[base + 5]! > 0) continue;
        state[base + 5] = COOLDOWN;
        if (bug !== 'flaky-event' || hidden % 5 !== 0) events.push({ type: 'cue', cue: 'shot', player: p });
        const target = rng.int(players);
        if (target === p) continue;
        const other = 1 + target * WORDS_PER_PLAYER;
        const dx = Math.abs(state[base]! - state[other]!);
        if (Math.min(dx, ARENA - dx) > REACH) continue;
        state[other] = wrap(state[other]! + rng.range(-200, 200));
        state[other + 2] = state[other + 2]! + rng.range(-30, 30);
        state[base + 4]!++;
        events.push({ type: 'cue', cue: 'hit', player: p, target });
        events.push({ type: 'score', player: p, score: state[base + 4]! });
        if (state[base + 4]! >= BUMPER_WIN_SCORE && state[0] === 0) {
          state[0] = 1;
          events.push({ type: 'result', winner: p });
        }
      }
      return events;
    },
    save() {
      const copy = state.slice();
      if (bug === 'unsaved-field') for (let p = 0; p < players; p++) copy[6 + p * WORDS_PER_PLAYER] = 0;
      return copy;
    },
    load(snapshot) {
      state.set(snapshot);
    },
    hash: () => hash32(bytes),
  };
}
