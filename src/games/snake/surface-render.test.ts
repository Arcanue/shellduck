import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR, resolveRgb } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES, tokensFor } from '../../tui/themes/index.js';
import { DEMO_LOOP_MS, DEMO_SEEDS, DEMO_STEPS_PER_FRAME, SNAKE_DEMO, SnakeDemoRun, giveUpApples } from './demo.js';
import { snake } from './engine.js';
import { fontHas, fontWidth } from './font.js';
import { initSnake, stepSnake, WORLD_H, WORLD_W, type SnakeGame } from './module-state.js';
import { cameraFor, cellOf, snakeLayout, worldAt } from './surface-layout.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

function ctx(mode: RenderCtx['mode'] = 'solo'): RenderCtx {
  return { timeMs: 1234, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode };
}

/** States worth drawing: ready, mid-run with juice, paused, crashed with the card up. */
function states(): [string, SnakeGame][] {
  const ready = initSnake(1, { best: 50 });
  const mid = runSimulation({ game: snake, seed: 2, steps: 2400, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'hard' }] } }).state;
  const paused = runSimulation({ game: snake, seed: 3, steps: 600, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'hard' }] } }).state;
  paused.paused = true;
  const over = initSnake(4, {});
  stepSnake(over, [{ player: 0, input: { kind: 'go' } }]);
  stepSnake(over, [{ player: 0, input: { kind: 'turn', dir: 'up' } }]);
  for (let i = 0; i < 400; i++) stepSnake(over, []);
  return [
    ['ready', ready],
    ['mid', mid],
    ['paused', paused],
    ['over', over],
  ];
}

const SIZES: readonly (readonly [number, number])[] = [
  [30, 11],
  [32, 11],
  [44, 18],
  [57, 19],
  [60, 23],
  [60, 28],
  [77, 23],
  [91, 39],
  [117, 39],
  [157, 49],
  [12, 5],
  [1, 1],
];

describe('snake layout', () => {
  it('picks the largest square-ish scale that fits, per view', () => {
    expect(snakeLayout(117, 39, true).cw).toBe(4);
    expect(snakeLayout(91, 39, true).cw).toBe(3);
    expect(snakeLayout(77, 23, true).cw).toBe(2);
    expect(snakeLayout(60, 23, true).cw).toBe(2);
    expect(snakeLayout(44, 18, true).cw).toBe(1);
    // A 60×20 window, one column and one row short of the hedge at this scale: only its top edge stays.
    expect(snakeLayout(57, 19, true)).toMatchObject({ cw: 2, low: true, crop: false, board: { x: 0, y: 1, width: 56, height: 18 } });
    expect(snakeLayout(57, 19, false)).toMatchObject({ cw: 2, chHalf: 2, low: true, crop: false });
    expect(snakeLayout(30, 11, true)).toMatchObject({ cw: 1, crop: false });
    expect(snakeLayout(20, 8, true).crop).toBe(true);
    expect(snakeLayout(77, 23, false)).toMatchObject({ cw: 2, chHalf: 2, crop: false });
    expect(snakeLayout(44, 18, false)).toMatchObject({ cw: 1, crop: false });
    expect(snakeLayout(32, 11, false).crop).toBe(true);
  });

  it('keeps the board inside the view and maps clicks back to the cells it drew', () => {
    for (const [w, h] of SIZES) {
      for (const half of [true, false]) {
        const lay = snakeLayout(w, h, half);
        const b = lay.board;
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.y).toBeGreaterThanOrEqual(0);
        if (!lay.crop) {
          expect(b.x + b.width).toBeLessThanOrEqual(w);
          expect(b.y + b.height).toBeLessThanOrEqual(h);
          for (const [x, y] of [
            [0, 0],
            [WORLD_W - 1, WORLD_H - 1],
            [13, 7],
          ] as const) {
            const c = cellOf(lay, { x: 0, y: 0 }, x, y);
            const got = worldAt(lay, c.x, c.y);
            // At one half-row per cell a text row holds two world rows: a click hits one of them.
            if (lay.chHalf < 2) expect(Math.abs(got!.y - y), `${w}x${h}`).toBeLessThanOrEqual(1);
            else expect(got, `${w}x${h} ${half} (${x},${y})`).toEqual({ x, y });
          }
        }
      }
    }
  });

  it('follows the head when cropped, clamped to the garden', () => {
    const lay = snakeLayout(20, 8, true);
    expect(cameraFor(lay, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    const far = cameraFor(lay, { x: WORLD_W - 1, y: WORLD_H - 1 });
    expect(far.x + lay.visW).toBe(WORLD_W);
    expect(far.y + lay.visH).toBe(WORLD_H);
  });
});

describe('snake renderer', () => {
  for (const [name, st] of states()) {
    for (const tier of [0, 1, 2] as const) {
      for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
        if (tier > 0 && depth === '16') continue;
        it(`draws ${name} at every size (G${tier}, ${depth}) without leaving gaps or breaking the surface`, () => {
          for (const [w, h] of SIZES) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            snake.render(st, s, ctx());
            expect(s.toText().includes(SENTINEL), `${name} ${w}x${h}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage)).toEqual([]);
          }
        });
      }
    }
  }

  it('never changes the state it draws', () => {
    for (const [, st] of states()) {
      const before = canonicalHash(st);
      snake.render(st, surface(117, 39), ctx());
      snake.render(st, surface(32, 11, 0, 'mono'), ctx());
      expect(canonicalHash(st)).toBe(before);
    }
  });

  it('shows the HUD in the hedge and the right card per phase', () => {
    const [ready, mid, paused, over] = states().map(([, s]) => s);
    const draw = (st: SnakeGame, mode: RenderCtx['mode'] = 'solo') => {
      const s = surface(117, 39);
      snake.render(st, s, ctx(mode));
      return s.toText();
    };
    expect(draw(ready!)).toContain('READY?');
    expect(draw(ready!)).toMatch(/←↑↓→ steer/);
    expect(draw(ready!)).toContain('Enter to start');
    expect(draw(ready!)).toContain('Best 50');
    expect(draw(ready!, 'attract')).not.toContain('READY?');
    expect(draw(mid!)).toMatch(/ Level \d+ ─+ \d+ ─/);
    expect(draw(paused!)).toContain('PAUSED');
    const card = draw(over!);
    expect(card).toContain('GAME OVER');
    expect(card).toContain('Ran into the hedge');
    expect(card).toContain('Enter: play again');
    expect(card).not.toMatch(/Q (menu|quit)/);
    expect(draw(over!, 'attract')).not.toContain('play again');
  });

  // GM-03: the picker preview showed the bot's score as a record ('best 98').
  it('never shows a best score in attract mode (a bot has no record)', () => {
    const withBest = states().map(([name, st]) => {
      const copy = structuredClone(st);
      copy.best = 98;
      return [name, copy] as const;
    });
    for (const [name, st] of withBest) {
      for (const [w, h] of [
        [60, 23],
        [117, 39],
        [157, 49],
      ] as const) {
        const s = surface(w, h);
        snake.render(st, s, ctx('attract'));
        expect(s.toText(), `${name} ${w}x${h}`).not.toMatch(/best|Best|BEST/);
      }
    }
    // The player's own record still shows.
    const s = surface(117, 39);
    snake.render(withBest[1]![1], s, ctx());
    expect(s.toText()).toMatch(/Best \d+/);
  });

  // GM-07: the READY card and banners peeked out from under the hub's pause menu.
  it('draws no cards or banners while the host menu is open', () => {
    for (const [name, st] of states()) {
      for (const [w, h] of [
        [60, 23],
        [157, 49],
      ] as const) {
        const s = surface(w, h);
        snake.render(st, s, { ...ctx(), menuOpen: true });
        const text = s.toText();
        for (const word of ['READY?', 'PAUSED', 'GAME OVER', 'play again', 'P resume']) expect(text, `${name} ${w}x${h}`).not.toContain(word);
      }
    }
  });

  it('draws the snake in plain ASCII marks on monochrome terminals', () => {
    const st = initSnake(1, {});
    const s = surface(77, 23, 0, 'mono');
    snake.render(st, s, ctx('attract'));
    const text = s.toText();
    expect(text).toContain('@');
    expect(text).toContain('o');
    expect(text).toContain('*');
    expect(text).toMatch(/^[\x20-\x7e\n]*$/);
  });

  it('draws a title card at every size and tier, logo included where it fits', () => {
    expect(fontHas('SNAKE')).toBe(true);
    expect(fontWidth('SNAKE', 1)).toBeGreaterThan(10);
    for (const [w, h] of SIZES) {
      for (const tier of [0, 1] as const) {
        const s = surface(w, h, tier);
        s.fill({ x: 0, y: 0, width: w, height: h }, {}, SENTINEL);
        snake.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
        expect(s.toText().includes(SENTINEL)).toBe(false);
        expect(checkSurfaceInvariants(s.storage)).toEqual([]);
      }
    }
    const g0 = surface(44, 18, 0);
    snake.titleCard!(g0, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
    expect(g0.toText()).toContain('S N A K E');
  });
});

describe('snake between two moves', () => {
  const draw = (st: SnakeGame, reducedMotion = false, w = 157, h = 47): RootSurface => {
    const s = surface(w, h);
    snake.render(st, s, { ...ctx(), reducedMotion });
    return s;
  };
  const same = (a: RootSurface, b: RootSurface): boolean => {
    for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) if (JSON.stringify(a.cellAt(x, y)) !== JSON.stringify(b.cellAt(x, y))) return false;
    return true;
  };
  /** A run at rest between fruits: nothing but the snake moves. */
  function running(): SnakeGame {
    const st = initSnake(1, {});
    stepSnake(st, [{ player: 0, input: { kind: 'go' } }]);
    for (let i = 0; i < 9; i++) stepSnake(st, []);
    expect(st.phase).toBe('play');
    return st;
  }

  it('glides: the head and the tail move with the time to the next move', () => {
    const st = running();
    const early = { ...st, acc: 1000 };
    const late = { ...st, acc: 8000 };
    expect(same(draw(early), draw(late))).toBe(false);
    // The head never shows past the cell the rules have it in.
    const lay = snakeLayout(157, 47, true);
    const head = st.rules.snake[0]!;
    const right = lay.board.x + (head.x + 1) * lay.cw;
    const y = lay.board.y * 2 + head.y * lay.chHalf + 2;
    expect(draw(late).pixelAt(right, y)).toBe(draw({ ...st, rules: { ...st.rules, snake: st.rules.snake.map((p) => ({ ...p, y: p.y + 5 })) } }).pixelAt(right, y));
  });

  it('draws whole cells with reduced motion, whatever the time to the next move', () => {
    const st = running();
    expect(same(draw({ ...st, acc: 1000 }, true), draw({ ...st, acc: 8000 }, true))).toBe(true);
  });

  it('walks the snake in on the ready screen, and stands still at once with reduced motion', () => {
    const first = initSnake(1, {});
    const later = { ...first, frames: 200 };
    expect(same(draw(first), draw(later))).toBe(false);
    expect(same(draw(first, true), draw(later, true))).toBe(true);
    expect(snake.idle!(first)).toBe(false);
    expect(snake.idle!(later)).toBe(true);
  });

  it('shows the golden apple’s time as a ring that runs out', () => {
    const st = running();
    const gold = (ttl: number): SnakeGame => ({ ...st, rules: { ...st.rules, golden: { pos: { x: 20, y: 3 }, ttl, max: 40 } } });
    const lay = snakeLayout(157, 47, true);
    const ringPixels = (ttl: number): number => {
      const s = draw(gold(ttl));
      const none = draw(st);
      let n = 0;
      for (let v = -1; v <= lay.cw; v++) {
        for (let u = -1; u <= lay.cw; u++) {
          if (u >= 0 && v >= 0 && u < lay.cw && v < lay.cw) continue;
          const x = lay.board.x + 20 * lay.cw + u;
          const y = lay.board.y * 2 + 3 * lay.chHalf + v;
          if (s.pixelAt(x, y) !== none.pixelAt(x, y)) n++;
        }
      }
      return n;
    };
    expect(ringPixels(40)).toBe(4 * (lay.cw + 1));
    expect(ringPixels(20)).toBe(2 * (lay.cw + 1));
    expect(ringPixels(14)).toBeLessThan(ringPixels(20));
    // In whole cells there is no room for a ring: a number in the hedge says it.
    const g0 = surface(77, 23, 0, 'mono');
    snake.render(gold(20), g0, ctx());
    expect(g0.toText()).toContain('golden 10');
  });
});

describe('snake attract demo', () => {
  it('is a custom demo at a valid rate with 3–5 seeds', () => {
    expect(SNAKE_DEMO.kind).toBe('custom');
    expect(demoFps(SNAKE_DEMO)).toBe(12);
    if (SNAKE_DEMO.kind !== 'custom') throw new Error('unreachable');
    expect(SNAKE_DEMO.seeds.length).toBeGreaterThanOrEqual(3);
    expect(SNAKE_DEMO.seeds.length).toBeLessThanOrEqual(5);
    for (let seed = 0; seed < 50; seed++) expect(giveUpApples(seed)).toBeGreaterThanOrEqual(5);
  });

  it('opens with an apple and a golden apple eaten inside three seconds, on every seed', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new SnakeDemoRun({ width: 44, height: 18 }, seed);
      for (let i = 0; i < 36; i++) run.step();
      expect(run.state.rules.applesEaten, seed.toString(16)).toBeGreaterThanOrEqual(1);
      expect(run.state.goldenEaten, seed.toString(16)).toBe(1);
    }
  });

  it('ends every seed in a crash and the card, well inside the loop', () => {
    const loopFrames = (DEMO_LOOP_MS / 1000) * 12;
    for (const seed of DEMO_SEEDS) {
      const run = new SnakeDemoRun({ width: 60, height: 28 }, seed);
      let frames = 0;
      while (!run.finished && frames < loopFrames) {
        run.step();
        frames++;
      }
      expect(run.finished, seed.toString(16)).toBe(true);
      expect(frames).toBeLessThan(loopFrames - 24);
      expect(run.state.deathReason).not.toBeNull();
    }
    expect(DEMO_STEPS_PER_FRAME).toBe(5);
  });

  for (const [w, h] of [
    [32, 11],
    [44, 18],
    [60, 28],
    [117, 39],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      runDemoHeadless(snake, view, { theme: TEST_THEME, frames: 60 });
      const report = runDemoHeadless(snake, view, { theme: TEST_THEME, index: 1 });
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.finished).toBe(true);
      expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    });
  }

  it('draws the demo the same way twice', () => {
    const a = surface(44, 18);
    const b = surface(44, 18);
    runDemoHeadless(snake, a, { theme: TEST_THEME, frames: 120, index: 2 });
    runDemoHeadless(snake, b, { theme: TEST_THEME, frames: 120, index: 2 });
    for (let y = 0; y < 18; y++) for (let x = 0; x < 44; x++) expect(a.cellAt(x, y)).toEqual(b.cellAt(x, y));
  });
});

// In 16 colours the theme's text is the terminal's own colour, which a pixel cannot be: large numbers
// and letters drawn in it left nothing on the screen.
describe('snake in 16 colours', () => {
  it('shows the score on the game-over card', () => {
    const s = surface(157, 47, 1, '16');
    const over = structuredClone(states()[3]![1]);
    over.rules = { ...over.rules, score: 88 };
    snake.render(over, s, { ...ctx(), theme: tokensFor(BUILTIN_THEMES[0]!, '16') });
    const rows = s.toText().split('\n');
    const top = rows.findIndex((r) => r.includes('Ran into the hedge')) + 1;
    const x0 = rows[top - 1]!.indexOf('Ran into the hedge');
    let ink = 0;
    for (let y = top * 2; y < (top + 6) * 2; y++) for (let x = x0; x < x0 + 18; x++) if (resolveRgb(s.pixelAt(x, y)) !== undefined) ink++;
    expect(ink).toBeGreaterThan(60);
  });
});
