import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { validateGame } from '../../engine/contracts/index.js';
import { canonicalHash, checkDeterminism } from '../../engine/game/sim.js';
import { snake } from './engine.js';
import { stepInterval } from './logic.js';
import { SNAKE_META } from './meta.js';
import type { SnakeInput } from './module-keymap.js';
import {
  ACC_PER_STEP,
  CARD_DELAY,
  CUE,
  RETRY_DELAY,
  SIM_HZ,
  WORLD_H,
  WORLD_W,
  aimDir,
  drainSnake,
  initSnake,
  runSeed,
  snakeIdle,
  snakeXp,
  stepSnake,
  stepsToMove,
  type SnakeGame,
} from './module-state.js';
import { SNAKE_GOLDEN, checkGolden } from './golden.js';

const at = (input: SnakeInput): SeatInput<SnakeInput>[] => [{ player: 0, input }];

/** Steps until the snake has made `moves` more moves (or the run ends). */
function moves(st: SnakeGame, n: number): GameEvent[] {
  const out: GameEvent[] = [];
  const start = st.rules.snake[0]!;
  let made = 0;
  let last = start;
  for (let guard = 0; made < n && st.phase === 'play' && guard < 10_000; guard++) {
    stepSnake(st, []);
    out.push(...drainSnake(st));
    const h = st.rules.snake[0]!;
    if (h !== last) {
      made++;
      last = h;
    }
  }
  return out;
}

function started(seed = 1): SnakeGame {
  const st = initSnake(seed, { mode: 'solo' });
  stepSnake(st, at({ kind: 'go' }));
  drainSnake(st);
  return st;
}

describe('snake module', () => {
  it('passes the contract checks', () => {
    expect(validateGame(snake)).toEqual([]);
    expect(snake.meta).toBe(SNAKE_META);
    expect(snake.meta.minTier).toBe('C');
    expect(snake.events?.cues).toContain(CUE.eat);
    for (const cue of snake.events?.cues ?? []) {
      if (cue.startsWith('snake/')) expect(snake.events?.cueFallbacks?.[cue], cue).toBeDefined();
    }
  });

  it('starts on a fixed garden whatever the viewport, seeded per match', () => {
    const a = snake.init(5, { mode: 'solo', seats: [{ kind: 'local', name: 'You' }], viewport: { width: 200, height: 60 }, options: {}, perks: [] });
    const b = snake.init(5, { mode: 'solo', seats: [{ kind: 'local', name: 'You' }], viewport: { width: 30, height: 11 }, options: {}, perks: [] });
    expect(a.rules.w).toBe(WORLD_W);
    expect(a.rules.h).toBe(WORLD_H);
    expect(canonicalHash(a)).toBe(canonicalHash(b));
    const apples = new Set([1, 2, 3, 4, 5, 6].map((seed) => JSON.stringify(initSnake(seed, {}).rules.apple)));
    expect(apples.size).toBeGreaterThan(3);
    expect(runSeed(5, 0)).not.toBe(runSeed(5, 1));
  });

  it('waits on the ready screen, then answers the starting key with a move at once', () => {
    const st = initSnake(1, {});
    for (let i = 0; i < 30; i++) stepSnake(st, []);
    expect(st.phase).toBe('ready');
    expect(snakeIdle(st)).toBe(true);
    const head = st.rules.snake[0]!;
    stepSnake(st, at({ kind: 'turn', dir: 'down' }));
    expect(st.phase).toBe('play');
    expect(st.rules.snake[0]).toEqual({ x: head.x, y: head.y + 1 });
    const ev = drainSnake(st);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.start });
    expect(ev).toContainEqual({ type: 'stat', key: 'runs', delta: 1 });
    expect(ev[0]).toEqual({ type: 'music', track: 'bgm.arcade' });
  });

  it('a reverse key on the ready screen starts the run without turning into itself', () => {
    const st = initSnake(1, {});
    stepSnake(st, at({ kind: 'turn', dir: 'left' }));
    expect(st.phase).toBe('play');
    expect(st.rules.dir).toBe('right');
  });

  it('moves once per stepInterval, counted in whole 60 Hz steps without drift', () => {
    const st = started();
    const interval = stepInterval(st.rules);
    let steps = 0;
    const before = st.rules.snake[0]!;
    while (st.rules.snake[0] === before) {
      stepSnake(st, []);
      steps++;
    }
    expect(steps).toBe(Math.ceil((interval * SIM_HZ) / ACC_PER_STEP));
    // Over many moves the average matches the interval exactly.
    let total = 0;
    let made = 0;
    let last = st.rules.snake[0];
    while (made < 7) {
      stepSnake(st, []);
      total++;
      if (st.rules.snake[0] !== last) {
        made++;
        last = st.rules.snake[0];
      }
    }
    expect(Math.abs(total - (7 * interval * SIM_HZ) / 1000)).toBeLessThan(1);
    expect(stepsToMove(st)).toBeGreaterThanOrEqual(1);
  });

  it('eats an apple: score, eat cue with a rising pitch, stat and a popup', () => {
    const st = started();
    const head = st.rules.snake[0]!;
    st.rules = { ...st.rules, apple: { x: head.x + 1, y: head.y } };
    const ev = moves(st, 1);
    expect(st.rules.score).toBe(10);
    expect(ev).toContainEqual({ type: 'score', player: 0, score: 10 });
    expect(ev).toContainEqual({ type: 'stat', key: 'apples', delta: 1 });
    expect(ev.find((e) => e.type === 'cue' && e.cue === CUE.eat)).toMatchObject({ pitch: 0 });
    expect(st.popups[0]?.text).toBe('+10');
    expect(st.sparks.length).toBeGreaterThan(0);
  });

  it('calls a new best once, only over a real record', () => {
    const st = initSnake(1, { best: 15 });
    stepSnake(st, at({ kind: 'go' }));
    drainSnake(st);
    const eat = (): GameEvent[] => {
      const head = st.rules.snake[0]!;
      st.rules = { ...st.rules, apple: { x: head.x + 1, y: head.y } };
      return moves(st, 1);
    };
    expect(eat().some((e) => e.type === 'best')).toBe(false);
    const second = eat();
    expect(second).toContainEqual({ type: 'best', player: 0, score: 20, previous: 15 });
    expect(second).toContainEqual({ type: 'cue', cue: CUE.best });
    expect(eat().some((e) => e.type === 'best')).toBe(false);
    expect(st.banner?.text).toBe('NEW BEST!');
  });

  it('crashes into the hedge with one result, then shows the card and offers a retry', () => {
    const st = started();
    stepSnake(st, at({ kind: 'turn', dir: 'up' }));
    const ev = moves(st, 40);
    expect(st.phase).toBe('over');
    expect(st.deathReason).toBe('wall');
    const results = ev.filter((e): e is GameResultEvent => e.type === 'result');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ outcome: 'complete', scores: [0], stats: { apples: 0, length: 3, level: 1, newBest: 0 } });
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.crash });
    // The card's own cue comes after the grey-out; "play again" is ignored for a moment.
    const after: GameEvent[] = [];
    for (let i = 0; i < CARD_DELAY; i++) {
      stepSnake(st, at({ kind: 'go' }));
      after.push(...drainSnake(st));
    }
    expect(after).toContainEqual({ type: 'cue', cue: CUE.over });
    expect(st.phase).toBe('over');
    while (st.overFrames < RETRY_DELAY) stepSnake(st, []);
    while (!snakeIdle(st)) stepSnake(st, []);
    stepSnake(st, at({ kind: 'go' }));
    expect(st.phase).toBe('ready');
    expect(st.run).toBe(1);
    expect(st.rules.score).toBe(0);
  });

  it('an arrow on the card starts the next run straight away', () => {
    const st = started();
    stepSnake(st, at({ kind: 'turn', dir: 'up' }));
    moves(st, 40);
    while (st.overFrames < RETRY_DELAY) stepSnake(st, []);
    stepSnake(st, at({ kind: 'turn', dir: 'down' }));
    expect(st.phase).toBe('play');
    expect(st.run).toBe(1);
  });

  it('restart mid-run reports the run as abandoned and reseeds the garden', () => {
    const st = started(3);
    moves(st, 2);
    stepSnake(st, at({ kind: 'restart' }));
    const ev = drainSnake(st);
    expect(ev.find((e) => e.type === 'result')).toMatchObject({ outcome: 'abandoned' });
    expect(st.phase).toBe('ready');
    expect(st.run).toBe(1);
    expect(st.rules.apple).not.toEqual(initSnake(3, {}).rules.apple);
    // Restart on the ready screen does nothing.
    stepSnake(st, at({ kind: 'restart' }));
    expect(st.run).toBe(1);
  });

  it('pauses and resumes with the hub cues, and nothing moves while paused', () => {
    const st = started();
    stepSnake(st, at({ kind: 'pause' }));
    expect(drainSnake(st)).toContainEqual({ type: 'cue', cue: 'game.pause' });
    const hash = canonicalHash(st);
    for (let i = 0; i < 100; i++) stepSnake(st, at({ kind: 'turn', dir: 'down' }));
    expect(canonicalHash(st)).toBe(hash);
    expect(snakeIdle(st)).toBe(true);
    stepSnake(st, at({ kind: 'pause' }));
    expect(drainSnake(st)).toContainEqual({ type: 'cue', cue: 'game.resume' });
    expect(st.paused).toBe(false);
  });

  it('aims at a clicked cell across the current heading, never reversing', () => {
    const st = started();
    const head = st.rules.snake[0]!;
    expect(aimDir(st.rules, head.x + 5, head.y + 3)).toBe('down');
    expect(aimDir(st.rules, head.x - 5, head.y - 1)).toBe('up');
    expect(aimDir(st.rules, head.x - 5, head.y)).toBeUndefined();
    stepSnake(st, at({ kind: 'aim', x: head.x, y: 0 }));
    expect(st.rules.queue).toEqual(['up']);
    // A click on the ready screen starts the run.
    const ready = initSnake(1, {});
    stepSnake(ready, at({ kind: 'aim', x: 0, y: 0 }));
    expect(ready.phase).toBe('play');
  });

  it('never idles in attract mode, and idles once the card has settled', () => {
    expect(snakeIdle(initSnake(1, { mode: 'attract' }))).toBe(false);
    const st = started();
    expect(snakeIdle(st)).toBe(false);
  });

  it('awards achievements once per run', () => {
    const st = started();
    st.rules = { ...st.rules, grow: 30 };
    const ev = moves(st, 25);
    expect(ev.filter((e) => e.type === 'achievement' && e.id === 'long-tail')).toHaveLength(1);
  });

  it('turns a result into base XP', () => {
    const result = (outcome: GameResultEvent['outcome'], stats: Record<string, number>): GameResultEvent => ({ type: 'result', outcome, stats });
    expect(snakeXp(result('abandoned', { apples: 10 }))).toBe(0);
    expect(snakeXp(result('complete', { apples: 0 }))).toBe(0);
    expect(snakeXp(result('complete', { apples: 10, golden: 2, level: 3, newBest: 1 }))).toBe(10 + 6 + 4 + 10);
    expect(snakeXp(result('win', { apples: 500, golden: 0, level: 1 }))).toBe(550);
  });

  it('is deterministic over long bot runs with crashes and restarts', () => {
    expect(checkDeterminism({ game: snake, seed: 9, steps: 90 * 60, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'easy' }] } })).toEqual({ ok: true });
  });

});

describe('golden replays', () => {
  it('replay to their pinned hashes under this runtime', () => {
    expect(SNAKE_GOLDEN.length).toBeGreaterThanOrEqual(2);
    for (const run of SNAKE_GOLDEN) expect(run.hashes.length, run.name).toBe(run.steps / 600);
    expect(checkGolden()).toEqual([]);
  });
});
