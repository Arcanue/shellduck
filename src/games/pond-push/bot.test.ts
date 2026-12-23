// Pond Push's bots: three measurably different levels over a seeded tournament (each level beats the
// one below it, with seats swapped every other match), they lock in within the planning time, and
// they plan at a sensible cost.
import { describe, expect, it } from 'vitest';
import type { BotLevel } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { BOT_K, choosePlan, pondBot, publicView, thinkFrames } from './bot.js';
import { drainPond, initPond, stepPond } from './module-state.js';
import { TIME_SLACK } from '../../engine/testing/slack.js';

/** One bot-vs-bot match to its end; returns the winning seat (−1 draw). */
function match(seed: number, levels: readonly BotLevel[]): number {
  const st = initPond(seed, { mode: 'vs-ai', seats: levels.map((level) => ({ kind: 'bot' as const, name: level, level })), options: { planSeconds: 5 } });
  const rngs = levels.map((_, i) => createRng(seed * 31 + i));
  for (let steps = 0; st.phase !== 'over' && steps < 30_000; steps++) {
    const inputs = [];
    for (let p = 0; p < levels.length; p++) {
      const input = pondBot(st, p, levels[p]!, rngs[p]!);
      if (input !== null) inputs.push({ player: p, input });
    }
    stepPond(st, inputs);
    drainPond(st);
  }
  expect(st.phase).toBe('over');
  return st.winner;
}

/** Wins of `a` and `b` over `n` matches, seats swapped every other match. */
function tournament(a: BotLevel, b: BotLevel, n: number, base: number): { a: number; b: number; draws: number } {
  const out = { a: 0, b: 0, draws: 0 };
  for (let i = 0; i < n; i++) {
    const swap = i % 2 === 1;
    const w = match(base + i, swap ? [b, a] : [a, b]);
    if (w < 0) out.draws++;
    else if ((w === 0) !== swap) out.a++;
    else out.b++;
  }
  return out;
}

describe('pond push bots', () => {
  it('are measurably different: hard beats normal beats easy over a seeded tournament', () => {
    const en = tournament('easy', 'normal', 30, 1000);
    const nh = tournament('normal', 'hard', 30, 2000);
    const eh = tournament('easy', 'hard', 30, 3000);
    // Pinned results of these seeds (re-pin with the sim ABI), and the ordering they show.
    expect({ en, nh, eh }).toMatchInlineSnapshot(`
      {
        "eh": {
          "a": 4,
          "b": 25,
          "draws": 1,
        },
        "en": {
          "a": 7,
          "b": 20,
          "draws": 3,
        },
        "nh": {
          "a": 9,
          "b": 16,
          "draws": 5,
        },
      }
    `);
    expect(en.b).toBeGreaterThan(en.a * 1.5);
    expect(nh.b).toBeGreaterThan(nh.a * 1.3);
    expect(eh.b).toBeGreaterThan(eh.a * 2);
  }, 120_000);

  it('sample more plans the harder they play', () => {
    expect(BOT_K.easy).toBeLessThan(BOT_K.normal);
    expect(BOT_K.normal).toBeLessThan(BOT_K.hard);
  });

  it('lock in before the planning time runs out, and only once', () => {
    const st = initPond(3, { mode: 'vs-ai', seats: [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot', level: 'hard' }], options: { planSeconds: 5 } });
    const rng = createRng(1);
    const think = thinkFrames(st, 1, 'hard');
    expect(think).toBeLessThan(st.planLimit);
    let locked = -1;
    for (let f = 0; f < st.planLimit && locked < 0; f++) {
      const input = pondBot(st, 1, 'hard', rng);
      if (input !== null) {
        expect(input.kind).toBe('plan');
        stepPond(st, [{ player: 1, input }]);
        locked = f;
      } else stepPond(st, []);
    }
    expect(locked).toBeGreaterThanOrEqual(think - 1);
    expect(st.locked[1]).toBe(true);
    expect(pondBot(st, 1, 'hard', rng)).toBeNull();
  });

  it('plan within a few milliseconds even at hard with four seats', () => {
    const st = initPond(9, { mode: 'vs-ai', seats: Array.from({ length: 4 }, () => ({ kind: 'bot' as const, name: 'b' })) });
    const rng = createRng(2);
    choosePlan(publicView(st, 0), 'hard', rng);
    const t0 = performance.now();
    for (let i = 0; i < 5; i++) choosePlan(publicView(st, 0), 'hard', rng);
    // Once a round per bot; measured about 10 ms on an M-series Mac. Generous for a busy machine.
    expect((performance.now() - t0) / 5).toBeLessThan(60 * TIME_SLACK);
  });
});
