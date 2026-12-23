import { describe, expect, it } from 'vitest';

import { createRng, type Rng } from '../../engine/contracts/index.js';
import { FIXED_ONE } from '../../engine/fixed/index.js';
import { ARENAS, DX, DY, GRID_H, GRID_W, cellIndex } from './arena.js';
import { decide, wakeBot } from './bot.js';
import { DIR_BIT, IN_BOOST, IN_DIRS, type WakeInput } from './module-input.js';
import { hashWake } from './module-save.js';
import {
  BASE_SPEED,
  BOOST_SPEED,
  CAUSE_BANK,
  CAUSE_REEDS,
  PHASE_COUNTDOWN,
  PHASE_RACE,
  PHASE_ROUND_END,
  STEPS_PER_CELL,
  drainWake,
  initWake,
  reedStep,
  riderAt,
  wakeLeft,
  type WakeState,
} from './module-state.js';
import { stepWake } from './module-step.js';
import { raceOf, run, seatsOf, wakeOpts } from './testing.js';
import { TIME_SLACK } from '../../engine/testing/slack.js';

const LEVEL = ['easy', 'normal', 'hard'] as const;

/** A match with a bot in every seat at the given skills, past the setup card. */
function botMatch(levels: readonly number[], pond: string, seed: number): WakeState {
  const seats = levels.map((l, i) => ({ kind: 'bot' as const, name: `Bot ${i + 1}`, level: LEVEL[l]! }));
  return initWake(seed, wakeOpts(seats, { setup: false, riders: levels.length, pond, rounds: 5 }));
}

/** Steps a bot match once; `watch` sees every rider's input before it is applied. */
function botStep(s: WakeState, rngs: readonly Rng[], watch?: (rider: number, input: WakeInput) => void): void {
  const inputs = [];
  for (let i = 0; i < s.seats; i++) {
    const input = wakeBot(s, i, 'normal', rngs[i]!);
    watch?.(i, input);
    inputs.push({ player: i, input });
  }
  stepWake(s, inputs);
  drainWake(s);
}

/** Plays one round and returns the winner (-1: nobody). */
function playRound(levels: readonly number[], pond: string, seed: number, watch?: (s: WakeState, rider: number, input: WakeInput) => void): WakeState {
  const s = botMatch(levels, pond, seed);
  const rngs = levels.map((_, i) => createRng(seed * 31 + i));
  for (let guard = 0; guard < 20_000 && s.phase !== PHASE_ROUND_END; guard++) botStep(s, rngs, watch === undefined ? undefined : (i, input) => watch(s, i, input));
  expect(s.phase).toBe(PHASE_ROUND_END);
  return s;
}

/** True when rider `i` crosses into its next cell on the coming step. */
function crossing(s: WakeState, i: number): boolean {
  const r = s.r[i]!;
  return s.phase === PHASE_RACE && r.alive && r.progress + (r.boosting ? BOOST_SPEED : BASE_SPEED) >= FIXED_ONE;
}

/** True when rider `i` can ride into the cell `d` of its place and out of it again. */
function free(s: WakeState, i: number, d: number): boolean {
  const r = s.r[i]!;
  const x = r.x + DX[d]!;
  const y = r.y + DY[d]!;
  if (x < 0 || y < 0 || x >= GRID_W || y >= GRID_H) return false;
  const arena = ARENAS[s.arena]!;
  const c = cellIndex(x, y);
  return arena.rock[c] === 0 && wakeLeft(s, c) <= 1 && riderAt(s, x, y, -1) < 0 && reedStep(s, arena.edge[c]!) - s.roundStep > STEPS_PER_CELL + 1;
}

/** The heading an input asks for, given the rider's own. */
function wayOf(s: WakeState, i: number, input: WakeInput): number {
  for (let d = 0; d < 4; d++) if ((input & DIR_BIT[d]!) !== 0) return d;
  return s.r[i]!.dir;
}

describe('the computer riders', () => {
  it('only read the state: asking changes nothing, and the same question gets the same answer', () => {
    const s = botMatch([0, 1, 2, 2], 'isles', 5);
    const rngs = [0, 1, 2, 3].map((i) => createRng(100 + i));
    for (let k = 0; k < 900; k++) {
      if (k % 7 === 0) {
        const before = hashWake(s);
        for (let i = 0; i < 4; i++) {
          const a = decide(s, i, s.r[i]!.level, createRng(k * 4 + i));
          const b = decide(s, i, s.r[i]!.level, createRng(k * 4 + i));
          expect(b).toBe(a);
          for (const level of LEVEL) wakeBot(s, i, level, createRng(k));
        }
        expect(hashWake(s)).toBe(before);
      }
      botStep(s, rngs);
    }
  });

  it('have nothing to say outside a race, for riders that are out, and for riders that do not exist', () => {
    const rng = createRng(1);
    const setup = initWake(1, wakeOpts(seatsOf(1, 1)));
    expect(wakeBot(setup, 1, 'hard', rng)).toBe(0);
    const count = initWake(1, wakeOpts(seatsOf(1, 1), { setup: false }));
    expect(wakeBot(count, 1, 'hard', rng)).toBe(0);
    const s = raceOf(1, { riders: 3 });
    expect(wakeBot(s, 7, 'hard', rng)).toBe(0);
    expect(wakeBot(s, 3, 'hard', rng)).toBe(0);
    expect(wakeBot(s, -1, 'hard', rng)).toBe(0);
    s.r[1]!.alive = false;
    expect(wakeBot(s, 1, 'hard', rng)).toBe(0);
    s.paused = true;
    expect(wakeBot(s, 2, 'hard', rng)).toBe(0);
  });

  it('ride at the skill the state gives their rider, whatever the host passes', () => {
    const s = botMatch([2, 0], 'open', 3);
    run(s, 0);
    const rngs = [createRng(1), createRng(2)];
    for (let k = 0; k < 400; k++) {
      for (let i = 0; i < 2; i++) {
        const seed = k * 2 + i;
        expect(wakeBot(s, i, 'normal', createRng(seed))).toBe(decide(s, i, i === 0 ? 2 : 0, createRng(seed)));
      }
      botStep(s, rngs);
    }
  });

  it.each(ARENAS.map((a) => a.id))('%s: no bot at any skill leaves open water for the bank, a wake or the reeds while a way is free', (pond) => {
    for (let level = 0; level < 3; level++) {
      for (let seed = 1; seed <= 6; seed++) {
        let decisions = 0;
        const wrong: string[] = [];
        const s = playRound([level, level, level, level], pond, seed * 13 + level, (state, i, input) => {
          if (!crossing(state, i)) {
            // Bots speak only on the step that carries them into the next cell.
            if (input !== 0) wrong.push(`step ${state.roundStep} rider ${i}: spoke between cells`);
            return;
          }
          const dir = state.r[i]!.dir;
          if (!free(state, i, dir) && !free(state, i, (dir + 3) & 3) && !free(state, i, (dir + 1) & 3)) return;
          decisions++;
          const way = wayOf(state, i, input);
          if (way === ((dir + 2) & 3)) wrong.push(`step ${state.roundStep} rider ${i}: a turn straight back`);
          else if (!free(state, i, way)) wrong.push(`step ${state.roundStep} rider ${i}: rides into a blocked cell`);
        });
        expect(wrong, `${pond} L${level} seed ${seed}`).toEqual([]);
        expect(decisions).toBeGreaterThan(100);
        // Whoever was thrown by the bank had no other way left (checked above), and had time to play.
        for (let i = 0; i < 4; i++) {
          const r = s.r[i]!;
          if (!r.alive && r.cause === CAUSE_BANK) expect(r.outAt, `${pond} L${level} seed ${seed} rider ${i}`).toBeGreaterThan(60);
        }
      }
    }
  }, 60_000);

  it('take their first turn away from the bank', () => {
    // Every pond, every starting place, every skill: ride until the first turn, then on for a second.
    for (const arena of ARENAS) {
      for (let level = 0; level < 3; level++) {
        for (let seed = 1; seed <= 4; seed++) {
          const s = botMatch([level, level, level, level], arena.id, seed);
          const rngs = [0, 1, 2, 3].map((i) => createRng(seed * 7 + i));
          const turned = [false, false, false, false];
          const start = s.r.map((r) => r.dir);
          let after = 0;
          for (let guard = 0; guard < 3000 && after < 60; guard++) {
            botStep(s, rngs);
            for (let i = 0; i < 4; i++) if (s.r[i]!.dir !== start[i]) turned[i] = true;
            if (turned.every((t, i) => t || !s.r[i]!.alive)) after++;
            for (let i = 0; i < 4; i++) {
              const r = s.r[i]!;
              if (!r.alive) expect(r.cause, `${arena.id} L${level} seed ${seed} rider ${i} at step ${r.outAt}`).not.toBe(CAUSE_BANK);
            }
            if (s.phase !== PHASE_RACE && s.phase !== PHASE_COUNTDOWN) break;
          }
        }
      }
    }
  }, 60_000);

  it('are three different riders: hard beats normal, normal beats easy, and hard beats easy soundly', () => {
    const duel = (a: number, b: number, rounds: number): number => {
      let wins = 0;
      for (let k = 0; k < rounds; k++) {
        // Swap sides every round, so a starting place favours nobody.
        const swap = k % 2 === 1;
        const s = playRound(swap ? [b, a] : [a, b], k % 4 < 2 ? 'open' : 'stones', 500 + k);
        if (s.roundWinner === (swap ? 1 : 0)) wins++;
      }
      return wins;
    };
    const rounds = 16;
    const wins = [duel(2, 0, rounds), duel(2, 1, rounds), duel(1, 0, rounds)];
    // Measured over 200 rounds a pairing: about 95%, 90% and 78%.
    expect(wins[0]).toBeGreaterThanOrEqual(12);
    expect(wins[1]).toBeGreaterThanOrEqual(11);
    expect(wins[2]).toBeGreaterThanOrEqual(10);
  }, 60_000);

  it('behave differently: easy never boosts, the others do, and on the same water they choose differently', () => {
    const boosts = [0, 0, 0];
    for (let level = 0; level < 3; level++) {
      for (let seed = 1; seed <= 4; seed++) {
        playRound([level, level, level], 'open', seed * 3 + level, (_s, _i, input) => {
          if ((input & IN_BOOST) !== 0) boosts[level]!++;
        });
      }
    }
    expect(boosts[0]).toBe(0);
    expect(boosts[1]).toBeGreaterThan(0);
    expect(boosts[2]).toBeGreaterThan(boosts[1]!);

    // One match, and at every choice the other skills are asked what they would have done.
    const differ = [0, 0, 0];
    let asked = 0;
    playRound([1, 1, 1], 'isles', 77, (s, i) => {
      if (!crossing(s, i)) return;
      asked++;
      const answers = [0, 1, 2].map((level) => decide(s, i, level, createRng(asked)) & IN_DIRS);
      if (answers[0] !== answers[1]) differ[0]!++;
      if (answers[1] !== answers[2]) differ[1]!++;
      if (answers[0] !== answers[2]) differ[2]!++;
    });
    expect(asked).toBeGreaterThan(300);
    for (const n of differ) expect(n).toBeGreaterThan(asked / 50);
  }, 60_000);

  it('ride out of a closing ring of reeds when they can see it coming (normal and hard)', () => {
    for (const level of [1, 2]) {
      let caught = 0;
      for (let seed = 1; seed <= 10; seed++) {
        const s = playRound([level, level], 'open', 900 + seed);
        for (let i = 0; i < 2; i++) if (!s.r[i]!.alive && s.r[i]!.cause === CAUSE_REEDS && s.rings <= 2) caught++;
      }
      // The first rings leave most of the pond: being caught there means the bot never looked.
      expect(caught, `level ${level}`).toBeLessThanOrEqual(1);
    }
  }, 60_000);

  it('cost far less than a step may: four hard riders, a whole round', () => {
    const s = botMatch([2, 2, 2, 2], 'stones', 4);
    const rngs = [0, 1, 2, 3].map((i) => createRng(i));
    let steps = 0;
    const t0 = performance.now();
    for (let guard = 0; guard < 20_000 && s.phase !== PHASE_ROUND_END; guard++) {
      botStep(s, rngs);
      steps++;
    }
    const perStep = (performance.now() - t0) / steps;
    expect(steps).toBeGreaterThan(300);
    // engine.md §8: 1 ms of simulation per frame, which is two steps. Measured: about 0.025 ms a step
    // (0.1 ms under the test runner, which slows module-level constants down).
    expect(perStep).toBeLessThan(0.5 * TIME_SLACK);
  });
});
