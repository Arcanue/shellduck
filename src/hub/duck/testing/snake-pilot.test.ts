/**
 * The Snake pilot of the pty scenarios, against the real game and its real renderer: it reads the
 * garden off a screen without colour and reaches an apple by keys alone on every seed tried, with
 * keys that land late (as on a busy machine) as well as at once. The pty run itself is in
 * duck.harness.test.ts.
 */

import { describe, expect, it } from 'vitest';
import type { GameEvent, RenderCtx, RootSurface } from '../../../engine/contracts/index.js';
import { TEST_THEME } from '../../../engine/game/testing/fakes.js';
import { createSurface } from '../../../engine/render/surface.js';
import { defaultMeasure } from '../../../engine/render/text-measure.js';
import { snake } from '../../../games/snake/engine.js';
import { drainSnake, initSnake, stepSnake, WORLD_H, WORLD_W, type SnakeGame } from '../../../games/snake/module-state.js';
import { createPilot, GARDEN_H, GARDEN_W, PILOT_PATIENCE_MS, planTurns, readGarden, type Dir, type Garden } from './snake-pilot.js';

/** A screen without colour, the size of the hub's game view at 120 × 40. */
function monoSurface(width = 91, height = 39): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'mono' }, measure: defaultMeasure });
}

const CTX: RenderCtx = { timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'solo' };

function screenOf(state: SnakeGame, width?: number, height?: number): string[] {
  const s = monoSurface(width, height);
  snake.render(state, s, CTX);
  return s.toText().split('\n');
}

/** A small deterministic stream (mulberry32) for key delays. */
function stream(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Flight {
  readonly score: number;
  readonly outcome: string | undefined;
  /** Steps the run took, from the key that started it to its result. */
  readonly steps: number;
  /** Turn keys sent. */
  readonly keys: number;
}

/**
 * One run of the real game, steered by the pilot from what the real renderer draws. The pilot looks
 * every `look()` steps (a step is 1/60 s) and each of its commands lands `lag()` steps later, the
 * second key up to `gap()` steps after the first.
 */
function fly(seed: number, look: () => number, lag: () => number, gap: () => number): Flight {
  const state = initSnake(seed, {});
  const pilot = createPilot();
  const due: { at: number; dir: Dir }[] = [];
  const events: GameEvent[] = [];
  let keys = 0;
  let nextLook = 0;
  stepSnake(state, [{ player: 0, input: { kind: 'turn', dir: 'right' } }]);
  events.push(...drainSnake(state));
  for (let step = 1; step < 60 * 120; step++) {
    if (step >= nextLook) {
      nextLook = step + look();
      const g = readGarden(screenOf(state));
      if (g !== undefined) {
        // The pilot's clock is the wall clock of the pty run: 1/60 s a step here.
        const turns = pilot.decide(g, (step * 1000) / 60);
        let at = step + lag();
        for (const dir of turns) {
          due.push({ at, dir });
          at += gap();
          keys++;
        }
      }
    }
    const now = due.filter((d) => d.at <= step);
    for (const d of now) due.splice(due.indexOf(d), 1);
    stepSnake(state, now.map((d) => ({ player: 0, input: { kind: 'turn' as const, dir: d.dir } })));
    events.push(...drainSnake(state));
    const result = events.find((e) => e.type === 'result');
    if (result !== undefined && result.type === 'result') return { score: state.rules.score, outcome: result.outcome, steps: step, keys };
  }
  return { score: state.rules.score, outcome: undefined, steps: -1, keys };
}

describe('reading the garden off a screen without colour', () => {
  it('has the same size as the game', () => {
    expect([GARDEN_W, GARDEN_H]).toEqual([WORLD_W, WORLD_H]);
  });

  it('finds nothing on a screen without Snake, and a card on the ready screen', () => {
    expect(readGarden(['', ' DUCKY GAMES', ''])).toBeUndefined();
    const ready = readGarden(screenOf(initSnake(7, {})));
    expect(ready).toEqual({ score: 0, card: true, head: undefined, dir: undefined, apple: undefined });
  });

  it('reads the head, the heading, the apple and the score the game has, at the sizes the hub gives a game', () => {
    for (const [w, h] of [
      [91, 39],
      [60, 23],
      [120, 40],
    ] as const) {
      for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
        const state = initSnake(seed, {});
        stepSnake(state, [{ player: 0, input: { kind: 'turn', dir: 'right' } }]);
        // A few moves, a turn up or down, a few more: every heading but the one it cannot take at once.
        const turn: Dir = seed % 2 === 0 ? 'up' : 'down';
        for (let i = 0; i < 70; i++) {
          stepSnake(state, i === 30 ? [{ player: 0, input: { kind: 'turn', dir: turn } }] : i === 50 ? [{ player: 0, input: { kind: 'turn', dir: 'left' } }] : []);
          if (state.phase !== 'play') break;
          const g = readGarden(screenOf(state, w, h));
          const what = `seed ${seed} at ${w}×${h}, step ${i}`;
          expect(g, what).toBeDefined();
          expect(g!.card, what).toBe(false);
          expect(g!.score, what).toBe(state.rules.score);
          expect(g!.head, what).toEqual(state.rules.snake[0]);
          expect(g!.dir, what).toBe(state.rules.dir);
          expect(g!.apple, what).toEqual(state.rules.apple);
        }
      }
    }
  });

  it('sees the game-over card', () => {
    const state = initSnake(3, {});
    stepSnake(state, [{ player: 0, input: { kind: 'turn', dir: 'right' } }]);
    for (let i = 0; i < 600; i++) stepSnake(state, []);
    expect(state.phase).toBe('over');
    const lines = screenOf(state);
    expect(lines.some((l) => l.includes('GAME OVER'))).toBe(true);
    expect(readGarden(lines)).toMatchObject({ score: 0, card: true });
  });
});

describe('the plan', () => {
  const at = (x: number, y: number) => ({ x, y });

  it('sends nothing when the apple is straight ahead', () => {
    expect(planTurns(at(9, 9), 'right', at(20, 9))).toEqual([]);
    expect(planTurns(at(20, 4), 'left', at(2, 4))).toEqual([]);
  });

  it('is always none, one levelling turn, or up/down and then left/right', () => {
    for (let hy = 0; hy < GARDEN_H; hy++) {
      for (let hx = 0; hx < GARDEN_W; hx++) {
        for (let ay = 0; ay < GARDEN_H; ay++) {
          for (let ax = 0; ax < GARDEN_W; ax += 3) {
            if (ax === hx && ay === hy) continue;
            for (const dir of ['left', 'right'] as const) {
              const t = planTurns(at(hx, hy), dir, at(ax, ay));
              const what = `head ${hx},${hy} ${dir}, apple ${ax},${ay}: ${t.join(' ')}`;
              expect([0, 2], what).toContain(t.length);
              if (t.length === 0) continue;
              expect(['up', 'down'], what).toContain(t[0]);
              expect(['left', 'right'], what).toContain(t[1]);
              // Never off the top or the bottom of the garden.
              expect(hy + (t[0] === 'up' ? -1 : 1), what).toBeGreaterThanOrEqual(0);
              expect(hy + (t[0] === 'up' ? -1 : 1), what).toBeLessThan(GARDEN_H);
            }
            for (const dir of ['up', 'down'] as const) {
              const t = planTurns(at(hx, hy), dir, at(ax, ay));
              expect(t, `head ${hx},${hy} ${dir}`).toEqual([hx >= GARDEN_W / 2 ? 'left' : 'right']);
            }
          }
        }
      }
    }
  }, 60_000); // an exhaustive enumeration (about 5 s on an idle machine): no timing claim

  it('holds its next command until the last one is through the snake', () => {
    const pilot = createPilot();
    const g = (x: number, y: number, dir: Dir): Garden => ({ score: 0, card: false, head: at(x, y), dir, apple: at(14, 17) });
    expect(pilot.decide(g(9, 9, 'right'), 0)).toEqual(['down', 'right']);
    // Still on the old row, then on the way down: nothing more.
    expect(pilot.decide(g(10, 9, 'right'), 50)).toEqual([]);
    expect(pilot.decide(g(10, 10, 'down'), 200)).toEqual([]);
    // Along the new row: the next command.
    expect(pilot.decide(g(11, 10, 'right'), 350)).toEqual(['down', 'right']);
    // A command that never shows (a lost key) is given up after a while, and planned again.
    expect(pilot.decide(g(13, 10, 'right'), 600)).toEqual([]);
    expect(pilot.decide(g(13, 10, 'right'), 350 + PILOT_PATIENCE_MS)).toEqual(['down', 'right']);
    // Under a card, or once it has scored: nothing.
    expect(createPilot().decide({ score: 0, card: true, head: undefined, dir: undefined, apple: undefined }, 0)).toEqual([]);
    expect(createPilot().decide({ ...g(9, 9, 'right'), score: 10 }, 0)).toEqual([]);
  });
});

describe('the pilot against the real game', () => {
  const SEEDS = 200;

  it('reaches an apple on every seed when its keys land at once, and the run then ends by itself with a score', { timeout: 60_000 }, () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const f = fly(
        seed,
        // It looks every 3 steps (50 ms).
        () => 3,
        () => 0,
        () => 0,
      );
      expect(f.outcome, `seed ${seed}`).toBe('complete');
      expect(f.score, `seed ${seed}`).toBeGreaterThanOrEqual(10);
    }
  });

  it('reaches an apple on every seed when it looks late and its keys land up to a third of a second late', { timeout: 60_000 }, () => {
    let longest = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rnd = stream(seed * 7919);
      const f = fly(
        seed,
        // It looks every 1 to 6 steps (17 to 100 ms): a pty snapshot on a busy machine.
        () => 1 + Math.floor(rnd() * 6),
        // The keys land 0 to 20 steps later (up to 333 ms: more than two moves of the snake).
        () => Math.floor(rnd() * 21),
        // The second key up to 3 steps after the first.
        () => Math.floor(rnd() * 4),
      );
      expect(f.outcome, `seed ${seed}`).toBe('complete');
      expect(f.score, `seed ${seed}`).toBeGreaterThanOrEqual(10);
      longest = Math.max(longest, f.steps);
    }
    // No run wanders: the longest is well inside the pty scenario's patience.
    expect(longest).toBeLessThan(60 * 40);
  });
});
