import { describe, expect, it } from 'vitest';
import type { BotLevel, SeatInfo } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { BOT_READY_STEPS, BOT_RETRY_STEPS, chooseDir, snakeBot } from './bot.js';
import { snake } from './engine.js';
import type { SnakeState } from './logic.js';
import { drainSnake, initSnake, stepSnake, stepsToMove, WORLD_H, WORLD_W } from './module-state.js';

const seat = (level: BotLevel): readonly SeatInfo[] => [{ kind: 'bot', name: 'Bot', level }];
const rng = createRng(1);

function results(level: BotLevel, seed: number, seconds: number) {
  const r = runSimulation({ game: snake, seed, steps: seconds * 60, opts: { seats: seat(level) } });
  return { state: r.state, results: r.events.filter((e) => e.event.type === 'result').map((e) => e.event) };
}

/** A rules state with the given body (head first) and apple. */
function rulesWith(body: { x: number; y: number }[], dir: SnakeState['dir'], apple: { x: number; y: number }): SnakeState {
  const st = initSnake(1, {});
  return { ...st.rules, snake: body, dir, apple, golden: null, obstacles: [] };
}

describe('snake bot', () => {
  it('waits a moment on the ready screen and on the card before pressing a key', () => {
    const st = initSnake(1, {});
    expect(snakeBot(st, 0, 'normal', rng)).toBeNull();
    while (st.frames < BOT_READY_STEPS) stepSnake(st, []);
    expect(snakeBot(st, 0, 'normal', rng)).toEqual({ kind: 'go' });
    stepSnake(st, [{ player: 0, input: { kind: 'go' } }]);
    stepSnake(st, [{ player: 0, input: { kind: 'turn', dir: 'up' } }]);
    while (st.phase === 'play') stepSnake(st, []);
    expect(snakeBot(st, 0, 'normal', rng)).toBeNull();
    while (st.overFrames < BOT_RETRY_STEPS) stepSnake(st, []);
    expect(snakeBot(st, 0, 'normal', rng)).toEqual({ kind: 'go' });
    st.paused = true;
    expect(snakeBot(st, 0, 'normal', rng)).toBeNull();
  });

  it('only thinks on the step a move is due, with nothing queued', () => {
    const st = initSnake(1, {});
    stepSnake(st, [{ player: 0, input: { kind: 'go' } }]);
    drainSnake(st);
    let asked = 0;
    for (let i = 0; i < 120; i++) {
      if (stepsToMove(st) !== 1) expect(snakeBot(st, 0, 'hard', rng)).toBeNull();
      else asked++;
      stepSnake(st, []);
    }
    expect(asked).toBeGreaterThan(5);
  });

  it('does not change the state it looks at', () => {
    const st = runSimulation({ game: snake, seed: 4, steps: 1200, opts: { seats: seat('hard') } }).state;
    const before = canonicalHash(st);
    for (const level of ['easy', 'normal', 'hard'] as const) for (let i = 0; i < 20; i++) snakeBot(st, 0, level, createRng(i));
    expect(canonicalHash(st)).toBe(before);
  });

  it('never turns into a wall or its own body when another way is open', () => {
    // Heading right along the top edge with the apple below-left: up is the wall, left reverses.
    const rules = rulesWith([{ x: 5, y: 0 }, { x: 4, y: 0 }, { x: 3, y: 0 }], 'right', { x: 0, y: 10 });
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const d = chooseDir(rules, level, createRng(3));
      expect(['down', 'right']).toContain(d);
    }
    // In a corner facing the wall, the only way out is down.
    const corner = rulesWith([{ x: WORLD_W - 1, y: 0 }, { x: WORLD_W - 2, y: 0 }, { x: WORLD_W - 3, y: 0 }], 'right', { x: 0, y: WORLD_H - 1 });
    for (const level of ['easy', 'normal', 'hard'] as const) expect(chooseDir(corner, level, createRng(3))).toBe('down');
  });

  it('takes the shortest way to the apple at normal and hard', () => {
    const rules = rulesWith([{ x: 10, y: 9 }, { x: 9, y: 9 }, { x: 8, y: 9 }], 'right', { x: 10, y: 4 });
    expect(chooseDir(rules, 'normal', rng)).toBe('up');
    expect(chooseDir(rules, 'hard', rng)).toBe('up');
  });

  // Twelve minutes of play at 60 Hz with a path search every move: about 4 s alone, more than the
  // default 5 s timeout on a busy machine.
  it("survives three minutes at 'hard' on several seeds", { timeout: 60_000 }, () => {
    for (const seed of [1, 2, 3, 0xbeef]) {
      const r = results('hard', seed, 180);
      expect(r.results, `seed ${seed}`).toEqual([]);
      expect(r.state.rules.applesEaten, `seed ${seed}`).toBeGreaterThanOrEqual(30);
    }
  });

  it("plays a decent game at 'normal' and a short one at 'easy'", { timeout: 60_000 }, () => {
    const apples = (level: BotLevel) =>
      [1, 2, 3, 4].map((seed) => {
        const first = results(level, seed, 150).results[0];
        return first?.type === 'result' ? (first.stats?.['apples'] ?? 0) : Number.POSITIVE_INFINITY;
      });
    const normal = apples('normal');
    const easy = apples('easy');
    for (const n of normal) expect(n).toBeGreaterThanOrEqual(10);
    for (const n of easy) expect(n).toBeGreaterThanOrEqual(3);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + Math.min(b, 200), 0) / xs.length;
    expect(mean(normal)).toBeGreaterThan(mean(easy));
  });
});
