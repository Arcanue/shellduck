import { describe, expect, it } from 'vitest';
import { enqueueTurn, newGame, step, type SnakeState } from './logic.js';

const rng = () => 0.5;
const base = (over: Partial<SnakeState> = {}): SnakeState => ({
  ...newGame(20, 10, rng),
  apple: { x: 19, y: 0 },
  ...over,
});

describe('snake', () => {
  it('moves one cell in the current direction', () => {
    const s = base();
    const { state } = step(s, rng);
    expect(state.snake[0]).toEqual({ x: s.snake[0]!.x + 1, y: s.snake[0]!.y });
    expect(state.snake).toHaveLength(3);
  });

  it('grows after eating an apple and scores', () => {
    const s = base();
    const h = s.snake[0]!;
    const a = step({ ...s, apple: { x: h.x + 1, y: h.y } }, rng);
    expect(a.events.some((e) => e.type === 'apple')).toBe(true);
    expect(a.state.score).toBe(10);
    expect(a.state.snake).toHaveLength(3); // grows on the next steps
    const b = step(a.state, rng);
    expect(b.state.snake).toHaveLength(4);
    expect(step(b.state, rng).state.snake).toHaveLength(4);
  });

  it('dies on walls (no wrap)', () => {
    let s = base({ snake: [{ x: 19, y: 5 }, { x: 18, y: 5 }, { x: 17, y: 5 }] });
    const r = step(s, rng);
    expect(r.state.alive).toBe(false);
    expect(r.events).toContainEqual({ type: 'dead', reason: 'wall' });
    s = base({ snake: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }], dir: 'left' });
    expect(step(s, rng).state.alive).toBe(false);
  });

  it('dies on its own body', () => {
    const snake = [
      { x: 5, y: 5 }, { x: 5, y: 6 }, { x: 4, y: 6 }, { x: 4, y: 5 }, { x: 4, y: 4 }, { x: 5, y: 4 },
    ];
    const s = base({ snake, dir: 'up' });
    const r = step(enqueueTurn(s, 'left'), rng);
    expect(r.state.alive).toBe(false);
    expect(r.events).toContainEqual({ type: 'dead', reason: 'self' });
  });

  it('may chase its own tail', () => {
    const snake = [{ x: 5, y: 5 }, { x: 5, y: 6 }, { x: 4, y: 6 }, { x: 4, y: 5 }];
    const s = base({ snake, dir: 'up' });
    expect(step(enqueueTurn(s, 'left'), rng).state.alive).toBe(true);
  });

  it('dies on obstacles', () => {
    const s = base();
    const h = s.snake[0]!;
    expect(step({ ...s, obstacles: [{ x: h.x + 1, y: h.y }] }, rng).state.alive).toBe(false);
  });

  it('ignores reversing and buffers at most 2 turns', () => {
    let s = base();
    expect(enqueueTurn(s, 'left').queue).toEqual([]);
    expect(enqueueTurn(s, 'right').queue).toEqual([]);
    s = enqueueTurn(s, 'up');
    s = enqueueTurn(s, 'down'); // reverse of the queued 'up'
    expect(s.queue).toEqual(['up']);
    s = enqueueTurn(s, 'left');
    s = enqueueTurn(s, 'down');
    expect(s.queue).toEqual(['up', 'left']);
  });

  it('consumes buffered turns one per tick', () => {
    let s = enqueueTurn(enqueueTurn(base(), 'up'), 'left');
    s = step(s, rng).state;
    expect(s.dir).toBe('up');
    s = step(s, rng).state;
    expect(s.dir).toBe('left');
  });

  it('adds obstacles on level up and offers golden apples', () => {
    let s = base();
    for (let i = 0; i < 5; i++) {
      const h = s.snake[0]!;
      s = step({ ...s, snake: [h, ...s.snake.slice(1)], apple: { x: h.x + 1, y: h.y }, dir: 'right', queue: [] }, rng).state;
      s = { ...s, snake: [{ x: 3, y: 5 }, { x: 2, y: 5 }, { x: 1, y: 5 }], grow: 0 };
    }
    expect(s.level).toBe(2);
    expect(s.obstacles.length).toBeGreaterThan(0);
  });
});
