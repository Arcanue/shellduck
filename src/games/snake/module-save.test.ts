import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../../engine/contracts/index.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { snake } from './engine.js';
import { deserializeSnake, serializeSnake } from './module-save.js';
import { drainSnake, initSnake, stepSnake, type SnakeGame } from './module-state.js';

function midRun(): SnakeGame {
  const r = runSimulation({ game: snake, seed: 12, steps: 900, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'hard' }] } });
  expect(r.state.phase).toBe('play');
  return r.state;
}

const roundTrip = (v: JsonValue | null): JsonValue => JSON.parse(JSON.stringify(v)) as JsonValue;

describe('snake saves', () => {
  it('has nothing worth saving on the ready screen or after a crash', () => {
    const st = initSnake(1, {});
    expect(serializeSnake(st)).toBeNull();
    stepSnake(st, [{ player: 0, input: { kind: 'go' } }]);
    stepSnake(st, [{ player: 0, input: { kind: 'turn', dir: 'up' } }]);
    while (st.phase === 'play') stepSnake(st, []);
    expect(serializeSnake(st)).toBeNull();
  });

  it('round-trips a run in play through JSON, resuming without its own pause card (the host holds it)', () => {
    const st = midRun();
    const saved = roundTrip(serializeSnake(st));
    const back = deserializeSnake(saved);
    // Not the game's own pause: the hub opens its pause menu over a continued run instead (GM-06).
    expect(back.paused).toBe(false);
    expect(back.rules).toEqual(st.rules);
    expect([...back.world]).toEqual([...st.world]);
    expect(back.acc).toBe(st.acc);
    // It plays on exactly like the original (juice aside, which the save drops).
    drainSnake(back);
    for (let i = 0; i < 300; i++) {
      stepSnake(st, []);
      stepSnake(back, []);
    }
    expect(canonicalHash(back.rules)).toBe(canonicalHash(st.rules));
  });

  it('rejects malformed saves instead of building a broken state', () => {
    const good = serializeSnake(midRun()) as { [k: string]: JsonValue };
    const rules = good['rules'] as { [k: string]: JsonValue };
    const bad: JsonValue[] = [
      null,
      42,
      { ...good, seed: -1 },
      { ...good, world: [1, 2, 3] },
      { ...good, awarded: ['made-up'] },
      { ...good, rules: { ...rules, dir: 'sideways' } },
      { ...good, rules: { ...rules, snake: [] } },
      { ...good, rules: { ...rules, snake: [[0, 0], [5, 5]] } },
      { ...good, rules: { ...rules, snake: [[0, 0], [1, 0], [0, 0]] } },
      { ...good, rules: { ...rules, apple: [99, 0] } },
      { ...good, rules: { ...rules, queue: ['up', 'down', 'left'] } },
      { ...good, rules: { ...rules, golden: { pos: [1, 1], ttl: 50, max: 10 } } },
      { ...good, acc: 1.5 },
    ];
    for (const b of bad) expect(() => deserializeSnake(b), JSON.stringify(b).slice(0, 80)).toThrow(/save/);
  });
});
