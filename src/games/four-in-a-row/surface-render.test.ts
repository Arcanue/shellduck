import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { DEMO_SEEDS, FIAR_DEMO, FiarDemoRun, OPENING_SCRIPT, SCRIPT_GAP } from './demo.js';
import { fourInARow } from './engine.js';
import { COLS, ROWS } from './logic.js';
import { NEXT_DELAY, drainFiar, initFiar, stepFiar, type FiarGame, fallFrames } from './module-state.js';
import { ART, ART_16, ART_256, artFor } from './palette.js';
import { cellRect, colAt, colX, fiarLayout } from './surface-layout.js';
import { seatNames } from './surface-render.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

const ctx = (mode: RenderCtx['mode'] = 'vs-ai', player = 0): RenderCtx => ({ timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player, mode });

function playCols(st: FiarGame, cols: readonly number[], settle = 0): FiarGame {
  for (const c of cols) stepFiar(st, [{ player: st.turn, input: { kind: 'drop', col: c } }]);
  for (let i = 0; i < settle; i++) stepFiar(st, []);
  drainFiar(st);
  return st;
}

const DRAW_GAME = [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 4, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6];

function states(): [string, FiarGame][] {
  return [
    ['empty', initFiar(1, {})],
    ['mid', playCols(initFiar(1, {}), [3, 3, 2, 4], 60)],
    ['falling', playCols(initFiar(1, {}), [3, 3, 2, 4, 5], 2)],
    ['won', playCols(initFiar(1, {}), [0, 0, 1, 1, 2, 2, 3], NEXT_DELAY * 2)],
    ['draw', playCols(initFiar(1, {}), DRAW_GAME, 30)],
  ];
}

/** The three sizes the brief names, plus hub, preview and odd ones. */
const SIZES: readonly (readonly [number, number])[] = [
  [80, 24],
  [120, 40],
  [200, 60],
  [30, 12],
  [44, 18],
  [60, 23],
  [77, 23],
  [91, 39],
  [157, 49],
  [16, 8],
  [10, 4],
  [3, 2],
];

describe('four-in-a-row layout', () => {
  it('keeps the board inside the view with round cells, and maps every column back from a click', () => {
    for (const [w, h] of SIZES) {
      const lay = fiarLayout(w, h);
      const b = lay.board;
      if (w >= 30 && h >= 12) {
        expect(b.x + b.width, `${w}x${h}`).toBeLessThanOrEqual(w);
        expect(b.y + b.height, `${w}x${h}`).toBeLessThanOrEqual(h);
        expect(lay.cw).toBe(2 * lay.ch);
        expect(lay.base).toBe(lay.grid.y + ROWS * lay.ch);
        if (lay.status !== undefined) expect(lay.status).toBeGreaterThan(lay.base);
        if (lay.header !== undefined) expect(lay.header).toBeLessThan(lay.board.y);
        expect(Math.abs(2 * b.x + b.width - w), `${w}x${h}`).toBeLessThanOrEqual(1);
        for (let c = 0; c < COLS; c++) {
          const mid = colX(lay, c) + Math.floor(lay.cw / 2);
          for (const y of [b.y, lay.grid.y, lay.base]) expect(colAt(lay, mid, y), `${w}x${h} col ${c} y ${y}`).toBe(c);
        }
        for (let i = 0; i < COLS * ROWS; i++) {
          const r = cellRect(lay, i);
          expect(colAt(lay, r.x, r.y)).toBe(i % COLS);
        }
      }
    }
  });

  it('uses the room it gets: bigger discs on bigger views, the score over the board', () => {
    const [small, mid, big] = [fiarLayout(80, 23), fiarLayout(120, 39), fiarLayout(200, 59)];
    expect(small.ch).toBeGreaterThanOrEqual(3);
    expect(mid.ch).toBeGreaterThan(small.ch);
    expect(big.ch).toBeGreaterThan(mid.ch);
    for (const lay of [small, mid, big, fiarLayout(44, 18), fiarLayout(57, 19)]) expect(lay.header).toBeDefined();
  });
});

describe('four-in-a-row renderer', () => {
  for (const [name, st] of states()) {
    for (const tier of [0, 1] as const) {
      for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
        it(`draws ${name} at every size (G${tier}, ${depth}) without gaps or broken cells`, () => {
          for (const [w, h] of SIZES) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            fourInARow.render(st, s, ctx());
            expect(s.toText().includes(SENTINEL), `${name} ${w}x${h}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage)).toEqual([]);
            if (tier === 0) expect(s.toText()).toMatch(/^[\x20-\x7e\n]*$/);
          }
        });
      }
    }
  }

  it('draws only cube or ANSI colours below truecolor (nothing for the quantizer to smear)', () => {
    expect(artFor('truecolor')).toBe(ART);
    expect(artFor('256')).toBe(ART_256);
    expect(artFor('16')).toBe(ART_16);
    const st = states()[3]![1];
    const s = surface(80, 23, 1, '256');
    fourInARow.render(st, s, ctx());
    const allowed = new Set<number>(Object.values(ART_256).filter((v): v is number => typeof v === 'number'));
    const lay = fiarLayout(80, 23);
    for (let y = lay.grid.y; y < lay.base; y++) {
      for (let x = lay.board.x; x < lay.board.x + lay.board.width; x++) {
        // Pixels: a space shows only its background, a full block only its foreground.
        const cell = s.cellAt(x, y)!;
        if (cell.glyph !== ' ') expect(allowed.has(cell.fg), `fg at ${x},${y}`).toBe(true);
        if (cell.glyph !== '█') expect(allowed.has(cell.bg), `bg at ${x},${y}`).toBe(true);
      }
    }
  });

  // CR-13: in the flat art (256 and 16 colours) the win glow painted the whole winning disc mint,
  // so the winner's colour vanished. The glow is a ring now; the disc keeps its colour inside.
  it('keeps the winning discs cream inside their glow in the flat art', () => {
    const won = states().find(([name]) => name === 'won')![1];
    for (const depth of ['256', '16'] as const) {
      const art = artFor(depth);
      for (const t of [0, 250, 500, 900]) {
        const s = surface(120, 39, 1, depth);
        fourInARow.render(won, s, { ...ctx(), timeMs: t });
        const lay = fiarLayout(120, 39);
        let cream = 0;
        let mint = 0;
        for (let y = lay.grid.y; y < lay.base; y++) {
          for (let x = lay.board.x; x < lay.board.x + lay.board.width; x++) {
            const c = s.cellAt(x, y)!;
            for (const v of [c.fg, c.bg]) {
              if (v === art.cream) cream++;
              if (v === art.mint) mint++;
            }
          }
        }
        expect(mint, `${depth} at ${t} ms: the line glows`).toBeGreaterThan(0);
        expect(cream, `${depth} at ${t} ms: the winning discs keep their colour`).toBeGreaterThan(8);
      }
    }
  });

  it('names the seats from the local player, the match seats and the mode', () => {
    expect(seatNames('vs-ai', 0)).toEqual(['You', 'Bot']);
    expect(seatNames('vs-ai', 1)).toEqual(['Bot', 'You']);
    expect(seatNames('lan', 0)).toEqual(['You', 'Rival']);
    expect(seatNames('attract', 0)).toEqual(['', '']);
    expect(seatNames('vs-ai', 0, [{ kind: 'local', name: 'You' }, { kind: 'provider', name: 'Claude', provider: 'claude' }])).toEqual(['You', 'Claude']);
    const mid = states()[1]![1];
    const s = surface(80, 23);
    fourInARow.render(mid, s, { ...ctx(), seats: [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Ada', level: 'hard' }] });
    expect(s.toText()).toMatch(/0 {2}Ada {2}●/);
  });

  it('says how to drop until the first disc is in, and lists no keys after that', () => {
    const text = (st: FiarGame, w: number, h: number) => {
      const s = surface(w, h);
      fourInARow.render(st, s, ctx());
      return s.toText();
    };
    for (const [w, h] of [[57, 19], [77, 23], [117, 39], [157, 47]] as const) {
      expect(text(initFiar(1, {}), w, h), `${w}x${h}`).toContain('Your move · 1-7, or ←→ and Enter');
      const played = text(playCols(initFiar(1, {}), [3, 3]), w, h);
      expect(played, `${w}x${h}`).toContain('Your move');
      expect(played, `${w}x${h}`).not.toMatch(/Enter|Click|1-7|menu|quit/);
    }
  });

  it('bounces a landed disc once, and never with reduced motion', () => {
    const st = playCols(initFiar(1, {}), [3]);
    const at = (steps: number, reducedMotion: boolean) => {
      const copy = structuredClone(st);
      copy.lastFrames = steps;
      const s = surface(157, 47);
      fourInARow.render(copy, s, { ...ctx(), reducedMotion });
      return Array.from(s.storage.cells).join(',');
    };
    const land = fallFrames(ROWS - 1);
    expect(at(land + 3, false)).not.toBe(at(200, false));
    expect(at(land + 6, false)).toBe(at(200, false));
    expect(at(1, true)).toBe(at(200, true));
  });

  it('shows whose move it is, the tally, the column numbers and the end of a round', () => {
    const [empty, mid, , won, draw] = states().map(([, s]) => s);
    const text = (st: FiarGame, c = ctx(), w = 80, h = 23) => {
      const s = surface(w, h);
      fourInARow.render(st, s, c);
      return s.toText();
    };
    expect(text(empty!)).toContain('Your move');
    expect(text(empty!)).toMatch(/1 +2 +3 +4 +5 +6 +7/);
    expect(text(mid!)).toContain('Your move');
    expect(text(playCols(initFiar(1, {}), [3]))).toContain('Bot is thinking');
    expect(text(won!)).toContain('You win!');
    expect(text(won!)).toContain('Enter: next round');
    expect(text(won!, ctx('vs-ai', 1))).toContain('Bot wins');
    expect(text(draw!)).toContain('Draw: the board is full');
    for (const [w, h] of [[80, 23], [44, 18]] as const) expect(text(won!, ctx(), w, h), `${w}x${h}`).toMatch(/● {2}You {2}1 +0 {2}Bot {2}●/);
    expect(text(won!, { ...ctx(), menuOpen: true })).not.toContain('Enter');
    expect(text(won!, ctx('attract'))).not.toContain('Enter');
    expect(text(won!, ctx('attract'))).toContain('Cream wins');
  });

  it('says which letter is whose wherever the board shows letters', () => {
    const [, mid, , won] = states().map(([, s]) => s);
    const text = (st: FiarGame, tier: GlyphTier, depth: ColorDepth, w = 80, h = 23) => {
      const s = surface(w, h, tier, depth);
      fourInARow.render(st, s, ctx());
      return s.toText();
    };
    for (const [tier, depth] of [[0, 'mono'], [1, 'mono'], [0, '16']] as const) {
      const t = text(mid!, tier, depth);
      expect(t).toMatch(/X {2}You {2}0 +0 {2}Bot {2}O/);
      expect(t).not.toMatch(/cream|plum/);
      expect(text(won!, tier, depth, 44, 18)).toMatch(/X {2}You {2}1 .* 0 {2}Bot {2}O/);
    }
  });

  it('keeps a band of face between every two holes on compact (2-row) cells, so stacked discs stay apart', () => {
    const full = states()[4]![1];
    for (const [w, h] of [[57, 19], [44, 18]] as const) {
      const lay = fiarLayout(w, h);
      expect(lay.ch, `${w}x${h}`).toBe(2);
      const s = surface(w, h);
      fourInARow.render(full, s, ctx());
      const gx = lay.grid.x;
      const gy = lay.grid.y * 2;
      for (let i = 0; i < COLS * ROWS; i++) {
        const x0 = gx + (i % COLS) * 4;
        const y0 = gy + Math.floor(i / COLS) * 4;
        // Each cell's top row and left column are face: the cell's corner pixel is face everywhere.
        const faceAt = (y: number) => s.pixelAt(x0, y);
        expect(s.pixelAt(x0 + 2, y0), `top band of cell ${i} at ${w}x${h}`).toBe(faceAt(y0));
        expect(s.pixelAt(x0, y0 + 2), `left band of cell ${i} at ${w}x${h}`).toBe(faceAt(y0 + 2));
        // And the disc itself fills the 3 × 3 square's centre and middles.
        const disc = s.pixelAt(x0 + 2, y0 + 2);
        expect(disc, `disc ${i}`).not.toBe(faceAt(y0 + 2));
        for (const [dx, dy] of [[2, 1], [2, 3], [1, 2], [3, 2]] as const) expect(s.pixelAt(x0 + dx, y0 + dy), `disc ${i} +${dx},${dy}`).not.toBe(faceAt(y0 + dy));
      }
    }
  });

  it('draws discs as letters on plain terminals and marks the winning line', () => {
    const won = states()[3]![1];
    const t = (() => {
      const s = surface(80, 23, 0, 'mono');
      fourInARow.render(won, s, ctx());
      return s.toText();
    })();
    expect(t).toContain('[X]');
    expect(t).toContain('(O)');
    expect(t).toMatch(/\+-+\+/);
  });

  it('never changes the state it draws, and draws a title card everywhere', () => {
    for (const [, st] of states()) {
      const before = canonicalHash(st);
      fourInARow.render(st, surface(120, 39), ctx());
      fourInARow.render(st, surface(80, 23, 0, 'mono'), ctx());
      expect(canonicalHash(st)).toBe(before);
    }
    for (const [w, h] of SIZES) {
      for (const tier of [0, 1] as const) {
        const s = surface(w, h, tier);
        s.fill({ x: 0, y: 0, width: w, height: h }, {}, SENTINEL);
        fourInARow.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
        expect(s.toText().includes(SENTINEL)).toBe(false);
        expect(checkSurfaceInvariants(s.storage)).toEqual([]);
      }
    }
    const s = surface(44, 18);
    fourInARow.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
    expect(s.toText()).toContain('FOUR IN A ROW');
  });

  it('draws a falling disc only while it falls, and not at all with reduced motion', () => {
    const st = playCols(initFiar(1, {}), [3]);
    const at = (frames: number, reducedMotion: boolean) => {
      const copy = structuredClone(st);
      copy.lastFrames = frames;
      const s = surface(120, 39);
      fourInARow.render(copy, s, { ...ctx(), reducedMotion });
      return s.toText();
    };
    expect(at(0, false)).not.toBe(at(200, false));
    expect(at(0, true)).toBe(at(200, true));
  });
});

describe('four-in-a-row attract demo', () => {
  it('is a custom demo at a valid rate with 3–5 seeds', () => {
    expect(FIAR_DEMO.kind).toBe('custom');
    expect(demoFps(FIAR_DEMO)).toBe(10);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_SEEDS.length).toBeLessThanOrEqual(5);
  });

  it('opens with the scripted diagonal, won by cream inside three seconds', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new FiarDemoRun({ width: 44, height: 18 }, seed);
      const frames = Math.ceil((OPENING_SCRIPT.length * SCRIPT_GAP) / 3) + 1;
      for (let i = 0; i < frames; i++) run.step();
      expect(frames / 10).toBeLessThan(3);
      expect(run.state.winner).toBe(0);
      expect([...run.state.line!].sort((a, b) => a - b)).toEqual([20, 26, 32, 38]);
    }
  });

  it('plays sensible further rounds with bots: legal, finished, both colours win sometimes', () => {
    const wins = [0, 0];
    for (const seed of DEMO_SEEDS) {
      const run = new FiarDemoRun({ width: 44, height: 18 }, seed);
      for (let i = 0; i < 240; i++) run.step();
      expect(run.state.round).toBeGreaterThanOrEqual(2);
      wins[0]! += run.state.tally[0];
      wins[1]! += run.state.tally[1];
    }
    expect(wins[0]).toBeGreaterThan(0);
    expect(wins[1]).toBeGreaterThan(0);
  });

  for (const [w, h] of [
    [30, 12],
    [44, 18],
    [60, 28],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      runDemoHeadless(fourInARow, view, { theme: TEST_THEME, frames: 40 });
      const report = runDemoHeadless(fourInARow, view, { theme: TEST_THEME, index: 1 });
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    });
  }
});
