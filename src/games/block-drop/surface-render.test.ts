import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { nearestXterm256 } from '../../engine/render/color-quantize.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { BLOCK_DROP_DEMO, BlockDropDemoRun, DEMO_LOOP_MS, DEMO_SEEDS, giveUpPieces } from './demo.js';
import { blockDrop } from './engine.js';
import { INPUT } from './module-keymap.js';
import { CARD_DELAY, WAKE_FRAMES, drainBlockDrop, initBlockDrop, stepBlockDrop, type BlockDropGame } from './module-state.js';
import { KIND_COLORS, KIND_MARKS, blockDropPalette } from './palette.js';
import { CLEAR_FRAMES, POND_H, POND_W } from './rules.js';
import { cellRect, pondAt, pondLayout } from './surface-layout.js';
import { OVER_TITLE, OVER_TITLE_SHORT } from './surface-render.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

function ctx(mode: RenderCtx['mode'] = 'solo'): RenderCtx {
  return { timeMs: 1234, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode };
}

/** A state mid-evaporation (bubbles, foam, popups). */
function clearing(): BlockDropGame {
  const st = initBlockDrop(2, {});
  stepBlockDrop(st, [{ player: 0, input: INPUT.go }]);
  const r = st.rules;
  for (let y = POND_H - 3; y < POND_H; y++) for (let x = 0; x < POND_W; x++) r.board[y * POND_W + x] = x === 4 ? 0 : 1 + ((x + y) % 7);
  r.piece = { kind: 0, rot: 1, x: 2, y: 2 };
  stepBlockDrop(st, [{ player: 0, input: INPUT.drop }]);
  for (let i = 0; i < CLEAR_FRAMES / 2; i++) stepBlockDrop(st, []);
  drainBlockDrop(st);
  return st;
}

/** States worth drawing: ready, mid-run, mid-clear, paused, the freeze, the card. */
function states(): [string, BlockDropGame][] {
  const ready = initBlockDrop(1, { best: 50 });
  const mid = runSimulation({ game: blockDrop, seed: 2, steps: 2400, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'normal' }] } }).state;
  const paused = runSimulation({ game: blockDrop, seed: 3, steps: 900, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'hard' }] } }).state;
  paused.paused = true;
  const freezing = initBlockDrop(4, {});
  stepBlockDrop(freezing, [{ player: 0, input: INPUT.go }]);
  for (let i = 0; i < 2000 && freezing.phase === 'play'; i++) stepBlockDrop(freezing, [{ player: 0, input: INPUT.drop }]);
  for (let i = 0; i < CARD_DELAY / 2; i++) stepBlockDrop(freezing, []);
  const over = structuredClone(freezing);
  for (let i = 0; i < 400; i++) stepBlockDrop(over, []);
  return [
    ['ready', ready],
    ['mid', mid],
    ['clearing', clearing()],
    ['paused', paused],
    ['freezing', freezing],
    ['over', over],
  ];
}

const SIZES: readonly (readonly [number, number])[] = [
  [30, 11],
  [32, 11],
  [44, 18],
  [60, 23],
  [80, 23],
  [80, 24],
  [100, 34],
  [117, 39],
  [120, 40],
  [157, 49],
  [200, 60],
  [12, 5],
  [1, 1],
];

describe('block-drop layout', () => {
  it('picks the largest scale that fits, with the panel beside the pond and the pond in the middle', () => {
    expect(pondLayout(80, 24, true)).toMatchObject({ cw: 2, chHalf: 2, crop: false });
    expect(pondLayout(80, 23, true).pond).toMatchObject({ width: 24, height: 18 });
    expect(pondLayout(120, 40, true)).toMatchObject({ cw: 4, chHalf: 4 });
    expect(pondLayout(120, 40, true).pond.height).toBe(36);
    expect(pondLayout(200, 60, true)).toMatchObject({ cw: 6, chHalf: 6 });
    expect(pondLayout(200, 60, true).pond).toMatchObject({ width: 72, height: 54 });
    expect(pondLayout(30, 11, true)).toMatchObject({ cw: 1, chHalf: 1, crop: false });
    expect(pondLayout(30, 11, false).crop).toBe(true);
    for (const [w, h] of [
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      const a = pondLayout(w, h, true);
      const b = pondLayout(w, h, false);
      expect(b.pond, `${w}x${h}`).toEqual(a.pond);
      expect(a.panel?.stats, `${w}x${h}`).toBeDefined();
    }
    // 160×48 less the hub's edges: the pond fills the height. 60×20: the larger pond, its bank open at the top.
    expect(pondLayout(157, 47, true)).toMatchObject({ cw: 5, chHalf: 5, pond: { y: 1, height: 45 } });
    expect(pondLayout(57, 19, true)).toMatchObject({ cw: 2, pond: { y: 0, height: 18 }, frame: { y: -1 } });
    for (const [w, h] of [[57, 19], [77, 23], [117, 39], [157, 47], [197, 59]] as const) {
      const lay = pondLayout(w, h, true);
      expect(Math.abs(2 * lay.pond.x + lay.pond.width - w), `${w}x${h}`).toBeLessThanOrEqual(1);
      expect(lay.panel?.stats, `${w}x${h}`).toBeDefined();
    }
  });

  it('keeps the pond, frame and panel inside the view and apart, and maps clicks back to cells', () => {
    for (const [w, h] of SIZES) {
      for (const half of [true, false]) {
        const lay = pondLayout(w, h, half);
        const p = lay.pond;
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeGreaterThanOrEqual(0);
        if (lay.crop) continue;
        expect(p.x + p.width, `${w}x${h}`).toBeLessThanOrEqual(w);
        expect(p.y + p.height, `${w}x${h}`).toBeLessThanOrEqual(h);
        if (lay.panel !== undefined) {
          const right = (lay.frame ?? p).x + (lay.frame ?? p).width;
          expect(lay.panel.rect.x, `${w}x${h}`).toBeGreaterThanOrEqual(right);
          expect(lay.panel.rect.x + lay.panel.rect.width, `${w}x${h}`).toBeLessThanOrEqual(w);
          expect(lay.panel.rect.y + lay.panel.rect.height).toBeLessThanOrEqual(h);
        }
        for (const [x, y] of [
          [0, 0],
          [POND_W - 1, POND_H - 1],
          [6, 9],
        ] as const) {
          const c = cellRect(lay, x, y);
          const got = pondAt(lay, c.x, c.y)!;
          expect(got.x).toBe(x);
          expect(Math.abs(got.y - y), `${w}x${h} ${half}`).toBeLessThanOrEqual(lay.chHalf === 1 ? 1 : 0);
        }
      }
    }
  });
});

describe('block-drop renderer', () => {
  const all = states();
  for (const [name, st] of all) {
    for (const tier of [0, 1, 2] as const) {
      for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
        if (tier > 0 && depth === '16') continue;
        it(`draws ${name} at every size (G${tier}, ${depth}) without leaving gaps or breaking the surface`, () => {
          for (const [w, h] of SIZES) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            blockDrop.render(st, s, ctx());
            expect(s.toText().includes(SENTINEL), `${name} ${w}x${h}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage)).toEqual([]);
          }
        });
      }
    }
  }

  // CR-07: on 256-colour terminals (Terminal.app) the muted water and sediment quantized to the grey
  // ramp, so the pond lost its look. Every pond colour must land on a coloured xterm entry there.
  it('keeps the pond teal and the sediment sand-coloured at 256 colours, on every theme', () => {
    const grey = (c: number): boolean => {
      const i = nearestXterm256(c & 0xffffff);
      if (i >= 232) return true;
      const k = i - 16;
      return Math.floor(k / 36) === Math.floor(k / 6) % 6 && Math.floor(k / 6) % 6 === k % 6;
    };
    for (const theme of BUILTIN_THEMES) {
      for (const dim of [0, 0.45]) {
        const pal = blockDropPalette(theme.tokens, dim, '256');
        const pondColors = [...pal.water, pal.ripple, pal.frozen, ...pal.silt.flat()];
        expect(pondColors.filter(grey), `${theme.id} dim ${dim}`).toEqual([]);
      }
    }
    // And in a drawn frame: the pond's dark cells (water, sediment) are coloured, not grey. Light
    // ones (foam, ice, text on the pond) may be grey-white; specks mixed in while drawing may too.
    const st = all.find(([name]) => name === 'mid')![1];
    const s = surface(120, 40, 1, '256');
    blockDrop.render(st, s, ctx());
    const p = pondLayout(120, 40, true).pond;
    let cells = 0;
    let greys = 0;
    for (let y = p.y; y < p.y + p.height; y++) {
      for (let x = p.x; x < p.x + p.width; x++) {
        const c = s.cellAt(x, y);
        if (c === undefined) continue;
        const v = c.bg & 0xffffff;
        if (Math.max(v >>> 16, (v >>> 8) & 0xff, v & 0xff) >= 0x90) continue;
        cells++;
        if (grey(c.bg)) greys++;
      }
    }
    expect(cells).toBeGreaterThan(100);
    expect(greys / cells).toBeLessThan(0.05);
  });

  it('never changes the state it draws', () => {
    for (const [, st] of all) {
      const before = canonicalHash(st);
      blockDrop.render(st, surface(120, 40), ctx());
      blockDrop.render(st, surface(32, 11, 0, 'mono'), ctx());
      expect(canonicalHash(st)).toBe(before);
    }
  });

  it('lays out the panel and the right card per phase at 80×24, 120×40 and 200×60', () => {
    const [ready, mid, , paused, , over] = all.map(([, s]) => s);
    for (const [w, h] of [
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      const draw = (st: BlockDropGame, mode: RenderCtx['mode'] = 'solo') => {
        const s = surface(w, h);
        blockDrop.render(st, s, ctx(mode));
        return s.toText();
      };
      const r = draw(ready!);
      expect(r).toContain('READY?');
      expect(r).toContain('BLOCK DROP');
      for (const word of ['Next', 'C  Pocket', 'Score', 'Lines', 'Depth', 'Best']) expect(r.split(word), `${w}x${h} ${word}`).toHaveLength(2);
      // In play: the pocket's key and nothing the hub's own bar has; the name was on the way in.
      expect(draw(mid!)).not.toMatch(/BLOCK DROP|Turn|Pause|Quit|Space/);
      expect(draw(ready!, 'attract')).not.toContain('READY?');
      expect(draw(mid!)).toMatch(new RegExp(`Score\\s+${mid!.rules.score}`));
      expect(draw(paused!)).toContain('PAUSED');
      expect(draw(paused!)).toContain('P resume');
      const card = draw(over!);
      expect(card).toContain(w >= 120 ? OVER_TITLE : OVER_TITLE_SHORT);
      expect(card).toContain('Enter: play again');
      expect(draw(over!, 'attract')).not.toMatch(/Enter/);
    }
  });

  it('the ready card names the keys the keymap binds', () => {
    const s = surface(80, 23);
    blockDrop.render(initBlockDrop(1, {}), s, ctx());
    const text = s.toText();
    for (const words of ['←→ steer', '↑ turn', 'Space drops', 'Enter to start']) expect(text).toContain(words);
    const chords = (id: string): string[] => (blockDrop.keymap!.bindings.find((b) => b.action === id)?.chords ?? []).map((c) => JSON.stringify(c));
    expect(chords('block-drop.left').join()).toContain('left');
    expect(chords('block-drop.right').join()).toContain('right');
    expect(chords('block-drop.turn').join()).toContain('up');
    expect(chords('block-drop.drop').join()).toContain('space');
    expect(chords('block-drop.pocket').join()).toContain('"c"');
    expect(chords('block-drop.go').join()).toContain('enter');
  });

  it('keeps cards inside the pond at 80×24 (they never cover the panel)', () => {
    const [ready, , , , , over] = all.map(([, s]) => s);
    const lay = pondLayout(80, 23, true);
    for (const st of [ready!, over!]) {
      const s = surface(80, 23);
      blockDrop.render(st, s, ctx());
      const panelText = Array.from({ length: lay.panel!.rect.height }, (_, i) => s.rowText(lay.panel!.rect.y + i).slice(lay.panel!.rect.x)).join('\n');
      for (const word of ['Next', 'Score']) expect(panelText).toContain(word);
    }
  });

  // The look is our own (synthesis §6.1, risk R9): pinned so a later change has to be deliberate.
  it('draws its own look: no classic well size, no per-shape guideline colours, settled pieces sink into sediment', () => {
    expect([POND_W, POND_H]).not.toEqual([10, 20]);
    const guideline = ['#00FFFF', '#FFFF00', '#800080', '#00FF00', '#FF0000', '#0000FF', '#FFA500'].map((h) => Number.parseInt(h.slice(1), 16));
    const rgb = (c: number): number => c & 0xffffff;
    for (const c of KIND_COLORS) for (const g of guideline) expect(rgb(c)).not.toBe(g);
    // The falling piece is bright; the same kind settled is drawn in a different, muted colour.
    const st = initBlockDrop(1, {});
    st.rules.board[(POND_H - 1) * POND_W + 0] = st.rules.piece!.kind + 1;
    const s = surface(80, 23);
    blockDrop.render(st, s, ctx('attract'));
    const lay = pondLayout(80, 23, true);
    const settled = cellRect(lay, 0, POND_H - 1);
    const falling = st.rules.piece!;
    const cell = cellRect(lay, falling.x + 1, falling.y + 1);
    const settledPx = s.pixelAt(settled.x, settled.y * 2);
    const fallingPx = [0, 1].map((dy) => s.pixelAt(cell.x, cell.y * 2 + dy));
    expect(fallingPx).not.toContain(settledPx);
    // No ASCII "[]" bricks anywhere.
    for (const m of KIND_MARKS) expect(m).not.toBe('[]');
    const g0 = surface(80, 23, 0, 'mono');
    blockDrop.render(runSimulation({ game: blockDrop, seed: 2, steps: 1200, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'normal' }] } }).state, g0, ctx());
    expect(g0.toText()).not.toContain('[]');
  });

  it('marks only the underside of the landing spot (not a copy of the piece)', () => {
    const st = initBlockDrop(1, {});
    stepBlockDrop(st, [{ player: 0, input: INPUT.go }]);
    const s = surface(80, 23, 0, 'mono');
    blockDrop.render(st, s, ctx());
    const text = s.toText();
    const marks = (text.match(/_/g) ?? []).length;
    expect(marks).toBeGreaterThan(0);
    // Two columns per cell, and at most as many cells as the piece is wide (never all four cells).
    expect(marks).toBeLessThanOrEqual(2 * 3 + 2);
  });

  it('draws in plain ASCII on monochrome G0 terminals', () => {
    const st = runSimulation({ game: blockDrop, seed: 2, steps: 1200, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'normal' }] } }).state;
    const s = surface(80, 23, 0, 'mono');
    blockDrop.render(st, s, ctx());
    const text = s.toText();
    expect(text).toMatch(/^[\x20-\x7e\n]*$/);
    expect(text).toContain(':');
  });

  it('draws no cards or banners while the host menu is open', () => {
    for (const [name, st] of all) {
      for (const [w, h] of [
        [60, 23],
        [157, 49],
      ] as const) {
        const s = surface(w, h);
        blockDrop.render(st, s, { ...ctx(), menuOpen: true });
        const text = s.toText();
        for (const word of ['READY?', 'PAUSED', OVER_TITLE, OVER_TITLE_SHORT, 'Enter: play again']) expect(text, `${name} ${w}x${h}`).not.toContain(word);
      }
    }
  });

  it('counts the score up on the end card, and keeps the wake and the bubbles out under reduced motion', () => {
    const over = all[5]![1];
    const draw = (st: BlockDropGame, reducedMotion: boolean) => {
      const s = surface(120, 40);
      blockDrop.render(st, s, { ...ctx(), reducedMotion });
      return s;
    };
    const early: BlockDropGame = { ...structuredClone(over), overFrames: CARD_DELAY };
    expect(draw(early, false).toText()).toContain('Score 0 ');
    expect(draw(early, true).toText()).toContain(`Score ${over.rules.score} `);
    expect(draw(over, false).toText()).toBe(draw(over, true).toText());
    const mid = structuredClone(all[1]![1]);
    mid.wake = null;
    mid.bubbles = [];
    mid.popups = [];
    const still: BlockDropGame = { ...structuredClone(mid), wake: { cols: [2, 3], fromY: 2, toY: 9, kind: 1, life: WAKE_FRAMES } };
    const p = pondLayout(120, 40, true).pond;
    const px = (s: ReturnType<typeof surface>): string => {
      const out: number[] = [];
      for (let y = p.y * 2; y < (p.y + p.height) * 2; y++) for (let x = p.x; x < p.x + p.width; x++) out.push(s.pixelAt(x, y));
      return out.join();
    };
    expect(px(draw(still, true))).toBe(px(draw(mid, true)));
    expect(px(draw(still, false))).not.toBe(px(draw(mid, false)));
  });

  it('never shows a best score in attract mode (a bot has no record)', () => {
    for (const [name, st] of all) {
      const copy = structuredClone(st);
      copy.best = 98;
      for (const [w, h] of [
        [60, 23],
        [120, 40],
      ] as const) {
        const s = surface(w, h);
        blockDrop.render(copy, s, ctx('attract'));
        expect(s.toText(), `${name} ${w}x${h}`).not.toMatch(/best|Best|BEST/);
      }
    }
  });

  it('draws a title card at every size and tier', () => {
    for (const [w, h] of SIZES) {
      for (const tier of [0, 1] as const) {
        const s = surface(w, h, tier);
        s.fill({ x: 0, y: 0, width: w, height: h }, {}, SENTINEL);
        blockDrop.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
        expect(s.toText().includes(SENTINEL)).toBe(false);
        expect(checkSurfaceInvariants(s.storage)).toEqual([]);
      }
    }
    const big = surface(120, 40);
    blockDrop.titleCard!(big, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
    expect(big.toText()).toContain('B L O C K  D R O P');
  });
});

describe('block-drop attract demo', () => {
  it('is a custom demo at a valid rate with 3–5 seeds', () => {
    expect(BLOCK_DROP_DEMO.kind).toBe('custom');
    expect(demoFps(BLOCK_DROP_DEMO)).toBe(12);
    if (BLOCK_DROP_DEMO.kind !== 'custom') throw new Error('unreachable');
    expect(BLOCK_DROP_DEMO.seeds.length).toBeGreaterThanOrEqual(3);
    expect(BLOCK_DROP_DEMO.seeds.length).toBeLessThanOrEqual(5);
    for (let seed = 0; seed < 50; seed++) expect(giveUpPieces(seed)).toBeGreaterThanOrEqual(18);
  });

  it('opens with a four-row clear inside three seconds, on every seed', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new BlockDropDemoRun({ width: 44, height: 18 }, seed);
      for (let i = 0; i < 36 && run.state.rules.lines === 0; i++) run.step();
      expect(run.state.rules.lines, seed.toString(16)).toBe(4);
      expect(run.state.tidals).toBe(1);
    }
  });

  it('plays sensibly (clears more rows), then fills the pond and shows the card, well inside the loop', () => {
    const loopFrames = (DEMO_LOOP_MS / 1000) * 12;
    for (const seed of DEMO_SEEDS) {
      const run = new BlockDropDemoRun({ width: 60, height: 28 }, seed);
      let frames = 0;
      while (!run.finished && frames < loopFrames) {
        run.step();
        frames++;
      }
      expect(run.finished, seed.toString(16)).toBe(true);
      expect(frames).toBeLessThan(loopFrames - 24);
      expect(run.state.rules.lines, seed.toString(16)).toBeGreaterThanOrEqual(6);
      expect(run.state.phase).toBe('over');
    }
  });

  for (const [w, h] of [
    [32, 11],
    [44, 18],
    [60, 28],
    [120, 40],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      runDemoHeadless(blockDrop, view, { theme: TEST_THEME, frames: 60 });
      const report = runDemoHeadless(blockDrop, view, { theme: TEST_THEME, index: 1 });
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.finished).toBe(true);
      expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    });
  }

  it('draws the demo the same way twice', () => {
    const a = surface(44, 18);
    const b = surface(44, 18);
    runDemoHeadless(blockDrop, a, { theme: TEST_THEME, frames: 120, index: 2 });
    runDemoHeadless(blockDrop, b, { theme: TEST_THEME, frames: 120, index: 2 });
    for (let y = 0; y < 18; y++) for (let x = 0; x < 44; x++) expect(a.cellAt(x, y)).toEqual(b.cellAt(x, y));
  });
});
