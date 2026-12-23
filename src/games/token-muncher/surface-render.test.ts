import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, RenderCtx, RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR, blue, green, red } from '../../engine/contracts/index.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { tokenMuncher } from './engine.js';
import { CARD_DELAY, drainTokenMuncher, initTokenMuncher, stepTokenMuncher, type TmGame } from './module-state.js';
import { tmLayout } from './surface-layout.js';

/** Hub play views ((W-3)×(H-1)) and picker preview slots, plus the smallest supported view. */
const SIZES = [
  [77, 23],
  [97, 33],
  [117, 39],
  [108, 37],
  [128, 47],
  [157, 47],
  [197, 59],
  [32, 11],
  [44, 22],
  [44, 24],
  [60, 28],
  [60, 36],
  [35, 19],
] as const;
const HARD: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: 'hard' }];
const EASY: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: 'easy' }];
/** A glyph no renderer draws, so leftovers show cells the frame did not cover. */
const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const s = createSurface({ size: { width, height }, caps: { glyphTier, pixelModes: glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'], colorDepth }, measure: defaultMeasure });
  s.fill({ x: 0, y: 0, width, height }, {}, SENTINEL);
  return s;
}

function ctx(over: Partial<RenderCtx> = {}): RenderCtx {
  return { alpha: 0, frame: 0, player: 0, mode: 'solo', timeMs: 0, theme: TEST_THEME, reducedMotion: false, quitKey: 'end', ...over };
}

/** Every phase worth drawing, from real play. */
function phases(): Record<string, TmGame> {
  const title = initTokenMuncher(3, { mode: 'solo', best: 1200 });
  for (let i = 0; i < 40; i++) stepTokenMuncher(title, []);
  drainTokenMuncher(title);
  const found: Record<string, TmGame> = { title };
  const grab = (name: string, s: TmGame, when: boolean): void => {
    if (when && found[name] === undefined) found[name] = structuredClone(s);
  };
  runSimulation({
    game: tokenMuncher,
    seed: 7,
    steps: 60 * 120,
    opts: { seats: HARD, best: 900 },
    onStep: (s) => {
      grab('ready', s, !s.waiting && s.core.phase === 'ready' && s.core.time > 600);
      grab('play', s, s.core.phase === 'play' && s.core.time > 9000 && s.core.frightT === 0);
      grab('fright', s, s.core.frightT > 3000 && s.core.bugs.some((b) => b.frightened));
      grab('thaw', s, s.core.frightT > 0 && s.core.frightT < 1500);
      grab('popup', s, s.core.popups.length > 0 && s.core.phase === 'play');
      grab('bonus', s, s.core.bonus !== null);
      grab('dying', s, s.core.phase === 'dying' && s.core.phaseT > 300);
      grab('clear', s, s.core.phase === 'clear' && s.core.phaseT > 800);
      grab('level2', s, s.core.level === 2 && s.core.phase === 'play');
    },
  });
  runSimulation({
    game: tokenMuncher,
    seed: 1,
    steps: 60 * 70,
    opts: { seats: EASY, best: 300 },
    onStep: (s) => grab('over', s, s.core.phase === 'over' && s.overFrames > CARD_DELAY + 10),
  });
  const paused = structuredClone(found['play']!);
  paused.paused = true;
  found['paused'] = paused;
  for (const name of ['ready', 'play', 'fright', 'thaw', 'popup', 'bonus', 'dying', 'clear', 'level2', 'over']) {
    if (found[name] === undefined) throw new Error(`the seeds should reach ${name}`);
  }
  return found;
}

const STATES = phases();

describe('render smoke tests', () => {
  for (const [w, h] of SIZES) {
    it(`draws every cell of a ${w}×${h} view in every phase, tier and colour depth`, () => {
      for (const [name, state] of Object.entries(STATES)) {
        for (const tier of [0, 1, 3] as const) {
          for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
            const s = surface(w, h, tier, depth);
            tokenMuncher.render(state, s, ctx());
            const where = `${name} tier ${tier} ${depth}`;
            expect(s.toText(), where).not.toContain(SENTINEL);
            expect(checkSurfaceInvariants(s.storage), where).toEqual([]);
          }
        }
      }
    });
  }

  it('does not change the state', () => {
    for (const state of Object.values(STATES)) {
      const before = canonicalHash(state);
      tokenMuncher.render(state, surface(77, 23), ctx());
      tokenMuncher.render(state, surface(157, 47), ctx({ reducedMotion: true, menuOpen: true }));
      tokenMuncher.render(state, surface(32, 11), ctx({ mode: 'attract' }));
      expect(canonicalHash(state)).toBe(before);
    }
  });

  it('draws the same frame for the same state (its clock is the game clock, not the wall clock)', () => {
    for (const name of ['play', 'fright', 'paused', 'over', 'title']) {
      const a = surface(117, 39);
      const b = surface(117, 39);
      tokenMuncher.render(STATES[name]!, a, ctx({ timeMs: 10 }));
      tokenMuncher.render(STATES[name]!, b, ctx({ timeMs: 99_999, frame: 77 }));
      for (let y = 0; y < 39; y++) for (let x = 0; x < 117; x++) expect(a.cellAt(x, y), name).toEqual(b.cellAt(x, y));
    }
  });

  it('survives views below the minimum size', () => {
    for (const [w, h] of [
      [1, 1],
      [10, 4],
      [33, 5],
      [400, 3],
      [5, 120],
      [131, 60],
      [210, 64],
    ] as const) {
      for (const state of Object.values(STATES)) {
        const s = surface(w, h);
        expect(() => tokenMuncher.render(state, s, ctx())).not.toThrow();
        expect(s.toText()).not.toContain(SENTINEL);
      }
    }
  });

  it('draws into a sub-view without touching the cells around it', () => {
    const root = surface(100, 30);
    tokenMuncher.render(STATES['play']!, root.view({ x: 10, y: 3, width: 80, height: 24 }), ctx());
    expect(root.rowText(0)).toBe(SENTINEL.repeat(100));
    expect(root.rowText(29)).toBe(SENTINEL.repeat(100));
    expect(root.rowText(10).slice(0, 10)).toBe(SENTINEL.repeat(10));
    expect(root.rowText(10).slice(90)).toBe(SENTINEL.repeat(10));
    expect(root.rowText(10).slice(10, 90)).not.toContain(SENTINEL);
  });
});

describe('what each screen shows', () => {
  const text = (state: TmGame, w: number, h: number, over: Partial<RenderCtx> = {}, tier: GlyphTier = 1): string => {
    const s = surface(w, h, tier);
    tokenMuncher.render(state, s, ctx(over));
    return s.toText();
  };

  it('the title screen: tagline, the bugs and their roles, the scores, the start prompt and the best', () => {
    const t = text(STATES['title']!, 157, 47);
    expect(t).toContain('munch every token');
    for (const bug of ['Segfault', 'Race Condition', 'Off-by-One', 'Heisenbug']) expect(t).toContain(bug);
    expect(t).toContain('chases you');
    expect(t).toContain('SPACE');
    expect(t).toContain('to start');
    expect(t).toContain('1,200');
    const attract = text(STATES['title']!, 157, 47, { mode: 'attract' });
    expect(attract).not.toContain('to start');
    expect(attract).not.toContain('1,200');
  });

  it('the top panel at 157×47: score, best, the level and its maze, the bonus, the roster', () => {
    const t = text(STATES['play']!, 157, 47);
    expect(t).toContain('SCORE');
    expect(t).toContain('BEST');
    expect(t).toContain('LEVEL 1');
    expect(t).toContain('Context Window');
    expect(t).toContain('Cache Hit');
    expect(t).toContain('Segfault');
    // Pausing is the host's to show (Esc): no chip of the game's own.
    expect(t).not.toMatch(/pause/i);
    expect(text(STATES['play']!, 157, 47, { mode: 'attract' })).not.toContain('BEST');
  });

  it('the side panel at 97×33: the score, tokens, lives, the bugs and the munch table', () => {
    const t = text(STATES['play']!, 97, 33);
    for (const s of ['SCORE', 'LEVEL 1', 'TOKENS', 'LIVES', 'THE BUGS', 'MUNCH', 'scared bug', '200-1600']) expect(t, s).toContain(s);
  });

  it('pixel art at 3×2 beside the hub sidebar: thick tubes and square tokens, no thin lines', () => {
    const lay = tmLayout(128, 47);
    expect(lay).toMatchObject({ mode: 'big', scale: 2 });
    expect(lay.board.width).toBe(99);
    const rows = text(STATES['play']!, 128, 47).split('\n');
    const maze = rows.slice(lay.board.y, lay.board.y + lay.board.height).map((r) => r.slice(lay.board.x, lay.board.x + lay.board.width)).join('\n');
    expect(maze).toContain('▐█▌');
    expect(maze).toContain('▄');
    expect(maze).not.toMatch(/[│─╭╮╰╯]/);
    for (const s of ['SCORE', 'Context Window', 'Segfault']) expect(rows.join('\n'), s).toContain(s);
  });

  it('a narrower side panel beside the small maze in the large preview slots', () => {
    const t = text(STATES['play']!, 60, 28);
    for (const s of ['SCORE', 'LV 1', 'Context Window', 'TOKENS', 'LIVES', 'THE BUGS', 'Heisenbug']) expect(t, s).toContain(s);
    // Every panel line stays inside the panel.
    const lay = tmLayout(60, 28);
    const rows = t.split('\n');
    for (let y = 0; y < 28; y++) expect(rows[y]!.slice(lay.side!.x + lay.side!.width).trim(), `row ${y}`).toBe('');
  });

  it('the short side panel holds all four bugs', () => {
    const lay = tmLayout(97, 23);
    expect(lay.mode).toBe('side');
    const rows = text(STATES['play']!, 97, 23).split('\n');
    const at = rows.findIndex((r) => r.includes('Heisenbug'));
    expect(at).toBeGreaterThanOrEqual(lay.side!.y);
    expect(at).toBeLessThan(lay.side!.y + lay.side!.height);
  });

  it('a one-row score line in the framed and small layouts', () => {
    expect(text(STATES['play']!, 77, 23)).toMatch(/LEVEL 1.*SCORE/);
    expect(text(STATES['play']!, 44, 22)).toContain('SCORE');
  });

  it('READY!, the Debugger meter, the clear banner and the second maze', () => {
    expect(text(STATES['ready']!, 157, 47)).toContain('READY!');
    expect(text(STATES['ready']!, 157, 47, { menuOpen: true })).not.toContain('READY!');
    expect(text(STATES['fright']!, 157, 47)).toContain('DEBUGGER');
    expect(text(STATES['clear']!, 157, 47)).toContain('CLEAR');
    expect(text(STATES['level2']!, 157, 47)).toContain('Stack Trace');
  });

  it('the pause card, its keys, and the quit key the host gives', () => {
    const t = text(STATES['paused']!, 157, 47);
    expect(t).toContain('the bugs will wait');
    expect(t).toContain('resume');
    expect(t).toContain('quit');
    expect(text(STATES['paused']!, 157, 47, { quitKey: 'menu' })).toContain('menu');
    // Under the hub's own menu, no card of ours.
    expect(text(STATES['paused']!, 157, 47, { menuOpen: true })).not.toContain('the bugs will wait');
    expect(text(STATES['play']!, 157, 47, { menuOpen: true })).not.toMatch(/pause/i);
  });

  it('the game-over card: the level reached, score, best, and the keys (none in attract)', () => {
    const t = text(STATES['over']!, 157, 47);
    expect(t).toContain('Reached level');
    expect(t).toContain('SCORE');
    expect(t).toContain('play again');
    const attract = text(STATES['over']!, 157, 47, { mode: 'attract' });
    expect(attract).not.toContain('play again');
    expect(attract).toContain('SCORE');
  });

  it('ASCII terminals get only ASCII, and the same layout', () => {
    for (const state of Object.values(STATES)) {
      for (const [w, h] of [
        [157, 47],
        [97, 33],
        [44, 22],
        [32, 11],
      ] as const) {
        const t = text(state, w, h, {}, 0);
        expect([...t].filter((ch) => ch.charCodeAt(0) > 126 && ch !== '\n'), `${w}×${h}`).toEqual([]);
      }
    }
    expect(text(STATES['paused']!, 157, 47, {}, 0)).toContain('the bugs will wait');
  });

  it('mono terminals get no colours, and still tell the bugs apart by letter', () => {
    for (const [w, h] of [
      [157, 47],
      [97, 33],
      [44, 22],
    ] as const) {
      const s = surface(w, h, 1, 'mono');
      tokenMuncher.render(STATES['play']!, s, ctx());
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const c = s.cellAt(x, y)!;
          expect([c.fg, c.bg]).toEqual([DEFAULT_COLOR, DEFAULT_COLOR]);
        }
      }
      const lay = tmLayout(w, h);
      const board = s.toText().split('\n').slice(lay.board.y, lay.board.y + lay.board.height).join('\n');
      expect(board).toMatch(/[SR1H]/);
    }
  });
});

describe('reduced motion', () => {
  /** The same state with its clock moved on by `ms`, nothing else changed. */
  const later = (state: TmGame, ms: number): TmGame => {
    const s = structuredClone(state);
    s.core.time += ms;
    return s;
  };
  const same = (a: TmGame, b: TmGame, reducedMotion: boolean): boolean => {
    const x = surface(157, 47);
    const y = surface(157, 47);
    tokenMuncher.render(a, x, ctx({ reducedMotion }));
    tokenMuncher.render(b, y, ctx({ reducedMotion }));
    for (let r = 0; r < 47; r++) for (let c = 0; c < 157; c++) if (JSON.stringify(x.cellAt(c, r)) !== JSON.stringify(y.cellAt(c, r))) return false;
    return true;
  };

  it('stops the token shimmer and the Debugger pulse: a still maze stays still', () => {
    const play = STATES['play']!;
    expect(same(play, later(play, 700), false)).toBe(false);
    expect(same(play, later(play, 700), true)).toBe(true);
  });

  it('keeps the Debuggers lit and bright: always in reduced motion, two thirds of each blink otherwise', () => {
    const play = STATES['play']!;
    expect(play.core.maze.tiles.some((row) => row.includes('o'))).toBe(true);
    // The lit blob carries a white glint: '▗▀█▖' at 4×2, '▘' (white on cyan) at 3×2, '●' smaller.
    const lit = (st: TmGame, w: number, h: number, over: Partial<RenderCtx>): boolean => {
      const v = surface(w, h);
      tokenMuncher.render(st, v, ctx(over));
      const lay = tmLayout(w, h);
      for (let r = lay.board.y; r < lay.board.y + lay.board.height; r++) {
        for (let c = lay.board.x; c < lay.board.x + lay.board.width; c++) {
          const cell = v.cellAt(c, r)!;
          const white = red(cell.fg) >= 240 && green(cell.fg) >= 240 && blue(cell.fg) >= 240;
          // On a bright cyan body (the lit colour runs from #5EE0F0 to #E9FBFF).
          const cyan = blue(cell.bg) >= 200 && green(cell.bg) >= 190 && red(cell.bg) >= 80;
          if (white && cyan && ((lay.scale === 3 && cell.glyph === '▀') || (lay.scale === 2 && cell.glyph === '▘'))) return true;
        }
      }
      return false;
    };
    for (const [w, h] of [
      [157, 47],
      [128, 47],
    ] as const) {
      let on = 0;
      for (let ms = 0; ms < 780; ms += 20) {
        const st = later(play, ms);
        expect(lit(st, w, h, { reducedMotion: true }), `${w}×${h} reduced motion at +${ms} ms`).toBe(true);
        expect(lit(st, w, h, { reducedMotion: true, mode: 'attract' }), `${w}×${h} attract, reduced motion`).toBe(true);
        if (lit(st, w, h, {})) on++;
      }
      // The original's blink: off for 260 ms of every 780 (a third), lit the rest.
      expect(on / 39, `${w}×${h}`).toBeGreaterThanOrEqual(0.6);
      expect(on / 39, `${w}×${h}`).toBeLessThan(0.75);
    }
  });

  it('drops the screen washes and the end-of-Debugger flicker', () => {
    // A floor cell far from the spark: the death wash tints it, the burst never reaches it.
    const dying = structuredClone(STATES['dying']!);
    dying.core.phaseT = 100;
    const after = structuredClone(dying);
    after.core.phaseT = 700;
    const lay = tmLayout(157, 47);
    const x = lay.board.x + (dying.core.player.x < 16 ? lay.board.width - 6 : 5);
    const y = lay.board.y + (dying.core.player.y < 8 ? lay.board.height - 3 : 2);
    const bgAt = (st: TmGame, reducedMotion: boolean): unknown => {
      const v = surface(157, 47);
      tokenMuncher.render(st, v, ctx({ reducedMotion }));
      return v.cellAt(x, y)!.bg;
    };
    expect(bgAt(dying, false)).not.toEqual(bgAt(after, false));
    expect(bgAt(dying, true)).toEqual(bgAt(after, true));
    const thaw = STATES['thaw']!;
    expect(same(thaw, later(thaw, 180), true)).toBe(true);
  });
});

describe('title card', () => {
  it('draws the title in the picker at every slot and tier, with no prompt', () => {
    for (const [w, h] of SIZES) {
      for (const tier of [0, 1] as const) {
        const s = surface(w, h, tier);
        tokenMuncher.titleCard!(s, { timeMs: 1234, theme: TEST_THEME, reducedMotion: false });
        expect(s.toText()).not.toContain(SENTINEL);
        expect(s.toText()).not.toContain('to start');
        expect(checkSurfaceInvariants(s.storage)).toEqual([]);
      }
    }
  });
});
