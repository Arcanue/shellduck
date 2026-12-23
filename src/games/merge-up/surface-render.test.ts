import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, Rect, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR, resolveRgb } from '../../engine/contracts/index.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES, tokensFor } from '../../tui/themes/index.js';
import { mergeUp } from './engine.js';
import { MERGE_UP_META } from './meta.js';
import { ANIM_STEPS, CARD_DELAY, CARD_IN, drainMerge, initMerge, stepMerge, type MergeGame } from './module-state.js';
import { inputFromClick } from './module-keymap.js';
import { buttonState } from './surface-render.js';
import { bigScale, tileLabel } from './surface-render-tiles.js';
import { PANEL_MIN_ROWS, mergeLayout, pointAt, tileRect, type MergeLayout } from './surface-layout.js';

const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

function ctx(mode: RenderCtx['mode'] = 'solo', extra: Partial<RenderCtx> = {}): RenderCtx {
  return { timeMs: 1234, theme: TEST_THEME, reducedMotion: false, alpha: 0.5, frame: 0, player: 0, mode, quitKey: 'menu', ...extra };
}

function withBoard(rows: number[][], seed = 1): MergeGame {
  const st = initMerge(seed, { best: 300 });
  st.board = rows;
  drainMerge(st);
  return st;
}

/** States worth drawing: fresh, mid-run, mid-slide, paused, the goal card, the end card, attract. */
function renderStates(): [string, MergeGame, RenderCtx['mode']][] {
  const fresh = initMerge(1, { best: 50 });
  const mid = runSimulation({ game: mergeUp, seed: 2, steps: 1800, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'hard' }] } }).state;
  const sliding = structuredClone(mid);
  stepMerge(sliding, [{ player: 0, input: { kind: 'slide', dir: 'left' } }, { player: 0, input: { kind: 'slide', dir: 'down' } }]);
  drainMerge(sliding);
  const paused = structuredClone(mid);
  paused.paused = true;
  const won = withBoard([
    [1024, 1024, 4, 2],
    [8, 16, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  stepMerge(won, [{ player: 0, input: { kind: 'slide', dir: 'left' } }]);
  const over = withBoard([
    [2, 4, 8, 16],
    [32, 64, 128, 256],
    [512, 1024, 2, 4],
    [8, 16, 32, 0],
  ]);
  stepMerge(over, [{ player: 0, input: { kind: 'slide', dir: 'right' } }]);
  for (let i = 0; i < CARD_DELAY + 40; i++) stepMerge(over, []);
  const big = withBoard([
    [131072, 65536, 16384, 8192],
    [4096, 2048, 1024, 512],
    [2, 4, 8, 16],
    [0, 0, 0, 0],
  ]);
  big.anim.age = ANIM_STEPS;
  return [
    ['fresh', fresh, 'solo'],
    ['mid', mid, 'solo'],
    ['sliding', sliding, 'solo'],
    ['paused', paused, 'solo'],
    ['won', won, 'solo'],
    ['over', over, 'solo'],
    ['big tiles', big, 'solo'],
    ['attract', mid, 'attract'],
  ];
}

const SIZES: readonly (readonly [number, number])[] = [
  [30, 13],
  [36, 15],
  [44, 18],
  [60, 20],
  [80, 24],
  [100, 30],
  [120, 40],
  [160, 48],
  [200, 60],
  [24, 9],
  [12, 5],
  [1, 1],
];

const within = (r: Rect, w: number, h: number): boolean => r.x >= 0 && r.y >= 0 && r.x + r.width <= w && r.y + r.height <= h;
const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe('merge-up layout', () => {
  it('fits the whole board, the score and the buttons from the minimum size up', () => {
    for (const [w, h] of SIZES) {
      if (w < MERGE_UP_META.minCols || h < MERGE_UP_META.minRows) continue;
      const lay = mergeLayout(w, h);
      expect(within(lay.board, w, h), `${w}x${h} board`).toBe(true);
      expect(lay.buttons.map((b) => b.id).sort(), `${w}x${h} buttons`).toEqual(['new', 'undo']);
      for (const b of lay.buttons) {
        expect(within(b.rect, w, h), `${w}x${h} ${b.id}`).toBe(true);
        expect(overlap(b.rect, lay.board), `${w}x${h} ${b.id} over the board`).toBe(false);
      }
      if (lay.panel !== undefined) {
        expect(within(lay.panel, w, h)).toBe(true);
        expect(overlap(lay.panel, lay.board)).toBe(false);
        expect(lay.panel.y).toBe(lay.board.y);
        for (const b of lay.buttons) expect(b.rect.y, `${w}x${h} ${b.id} under the score`).toBeGreaterThan(lay.panelRows!.best);
      } else {
        expect(lay.header, `${w}x${h} header`).toBeDefined();
        expect(lay.footer).toBeDefined();
      }
      if (lay.status !== undefined) {
        expect(lay.status).toBeGreaterThanOrEqual(lay.board.y + lay.board.height);
        expect(lay.status).toBeLessThan(lay.footer ?? h);
      }
      expect(within(lay.card.rect, w, h)).toBe(true);
      for (let i = 0; i < 16; i++) expect(within(tileRect(lay, i), lay.board.x + lay.board.width, lay.board.y + lay.board.height)).toBe(true);
    }
  });

  it('lays out 80×24, 120×40 and 200×60 with the panel and square-ish tiles that grow with the view', () => {
    const a = mergeLayout(80, 24);
    const b = mergeLayout(120, 40);
    const c = mergeLayout(200, 60);
    for (const lay of [a, b, c]) {
      expect(lay.panel).toBeDefined();
      expect(lay.cw).toBe(2 * lay.ch + 2);
    }
    expect(a.ch).toBe(4);
    expect(b.ch).toBeGreaterThan(a.ch);
    expect(c.ch).toBeGreaterThan(b.ch);
    // The board keeps the middle of the view where the panel fits beside it; else both are centred.
    for (const [w, h] of [[157, 47], [200, 60]] as const) {
      const r = mergeLayout(w, h).board;
      expect(Math.abs(2 * r.x + r.width - w), `${w}x${h}`).toBeLessThanOrEqual(1);
    }
    expect(Math.abs(a.board.x - (80 - a.panel!.x - a.panel!.width))).toBeLessThanOrEqual(1);
    expect(mergeLayout(44, 18).panel).toBeUndefined();
    expect(mergeLayout(100, PANEL_MIN_ROWS - 1).panel).toBeUndefined();
  });

  it('maps a click to the button drawn there, and a board click to the nearest edge', () => {
    for (const [w, h] of [
      [30, 13],
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      const lay = mergeLayout(w, h);
      for (const b of lay.buttons) expect(pointAt(lay, b.rect.x + 1, b.rect.y), `${w}x${h} ${b.id}`).toEqual({ kind: 'button', id: b.id });
      const r = lay.board;
      const cx = r.x + Math.floor(r.width / 2);
      const cy = r.y + Math.floor(r.height / 2);
      expect(pointAt(lay, cx, r.y)).toMatchObject({ kind: 'board', dir: 'up' });
      expect(pointAt(lay, cx, r.y + r.height - 1)).toMatchObject({ kind: 'board', dir: 'down' });
      expect(pointAt(lay, r.x, cy)).toMatchObject({ kind: 'board', dir: 'left' });
      expect(pointAt(lay, r.x + r.width - 1, cy)).toMatchObject({ kind: 'board', dir: 'right' });
      // The first and last tiles of the top row lean towards their side.
      expect(pointAt(lay, tileRect(lay, 0).x, tileRect(lay, 0).y + Math.floor(lay.ch / 2))).toMatchObject({ dir: 'left' });
      expect(pointAt(lay, r.x - 1, cy) === undefined || r.x === 0).toBe(true);
      // The card's halves are named for when a card covers the board.
      expect(pointAt(lay, lay.card.go.x, lay.card.go.y)).toMatchObject({ kind: 'board', card: 'go' });
      expect(pointAt(lay, lay.card.new.x + lay.card.new.width - 1, lay.card.new.y)).toMatchObject({ kind: 'board', card: 'new' });
      expect(inputFromClick(cx, r.y, w, h)).toEqual({ kind: 'tap', dir: 'up' });
    }
  });
});

describe('merge-up renderer', () => {
  const all = renderStates();
  for (const [name, st, mode] of all) {
    for (const tier of [0, 1] as const) {
      for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
        it(`draws ${name} at every size (G${tier}, ${depth}) without gaps or broken cells`, () => {
          for (const [w, h] of SIZES) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            mergeUp.render(st, s, ctx(mode));
            expect(s.toText().includes(SENTINEL), `${name} ${w}x${h}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage)).toEqual([]);
          }
        });
      }
    }
  }

  it('never changes the state it draws', () => {
    for (const [, st, mode] of all) {
      const before = canonicalHash(st);
      mergeUp.render(st, surface(120, 40), ctx(mode));
      mergeUp.render(st, surface(30, 13, 0, 'mono'), ctx(mode));
      expect(canonicalHash(st)).toBe(before);
    }
  });

  const draw = (st: MergeGame, w: number, h: number, mode: RenderCtx['mode'] = 'solo', extra: Partial<RenderCtx> = {}, tier: GlyphTier = 1, depth: ColorDepth = 'truecolor'): string => {
    const s = surface(w, h, tier, depth);
    mergeUp.render(st, s, ctx(mode, extra));
    return s.toText();
  };
  const byName = (n: string): MergeGame => all.find(([k]) => k === n)![1];

  it('shows the panel at 80×24, 120×40 and 200×60, and the score line and buttons at the minimum', () => {
    const mid = byName('mid');
    for (const [w, h] of [
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      const t = draw(mid, w, h);
      expect(t).toContain('Score');
      expect(draw(mid, w, h, 'solo', {}, 0)).toContain(String(mid.score));
      // The two verbs once each, with their key; nothing the hub's own bar has.
      expect(t.match(/U\s+Undo/g)).toHaveLength(1);
      expect(t.match(/R\s+New game/g)).toHaveLength(1);
      expect(t).not.toMatch(/Pause|Quit|Q menu|Arrows/);
    }
    const small = draw(mid, 30, 13);
    expect(small).toContain(String(mid.score));
    expect(small).toMatch(/U\s+Undo/);
    expect(small).toMatch(/R\s+New/);
  });

  it('draws each button where a click presses it', () => {
    const mid = byName('mid');
    for (const [w, h] of [
      [30, 13],
      [80, 24],
      [200, 60],
    ] as const) {
      const s = surface(w, h);
      mergeUp.render(mid, s, ctx());
      const lay: MergeLayout = mergeLayout(w, h);
      const lines = s.toText().split('\n');
      for (const b of lay.buttons) {
        const text = lines[b.rect.y]!.slice(b.rect.x, b.rect.x + b.rect.width);
        expect(text, `${w}x${h} ${b.id}`).toMatch(b.id === 'undo' ? /Undo/ : /New/);
      }
    }
  });

  it('shows the right card per phase, with the prompts left out in attract mode and under the host menu', () => {
    expect(draw(byName('paused'), 80, 24)).toMatch(/PAUSED[^]*P\s+Resume/);
    // The winning merge is seen first, then the card.
    expect(draw(byName('won'), 80, 24)).not.toContain('Keep going');
    const wonState = structuredClone(byName('won'));
    for (let i = 0; i < CARD_DELAY + 5; i++) stepMerge(wonState, []);
    const won = draw(wonState, 80, 24);
    expect(won).toContain('2048!');
    expect(won).toMatch(/(Enter|C)\s+Keep going/);
    expect(won).toMatch(/R\s+New game/);
    const over = byName('over');
    const card = draw(over, 80, 24);
    expect(card).toContain('NO MOVES LEFT');
    expect(card).toMatch(/Enter\s+New game/);
    expect(card).not.toMatch(/U\s+Undo/); // nothing to undo after the end
    expect(draw(over, 80, 24, 'solo', { menuOpen: true })).not.toContain('NO MOVES LEFT');
    expect(draw(over, 80, 24, 'attract')).not.toContain('Enter');
    expect(draw(byName('mid'), 80, 24, 'attract')).not.toContain('Undo');
    // How to begin, until the first move, and never in a preview.
    for (const [w, h] of [[30, 13], [57, 19], [77, 23], [157, 47]] as const) {
      expect(draw(byName('fresh'), w, h), `${w}x${h}`).toContain('Arrows slide');
      expect(draw(byName('fresh'), w, h, 'attract'), `${w}x${h}`).not.toContain('Arrows');
      expect(draw(byName('mid'), w, h), `${w}x${h}`).not.toContain('Arrows');
    }
  });

  it('names a new best on the end card only over a real record', () => {
    const st = initMerge(1, { best: 4 });
    st.board = [
      [2, 4, 8, 16],
      [32, 64, 128, 256],
      [512, 1024, 2, 4],
      [8, 16, 32, 32],
    ];
    stepMerge(st, [{ player: 0, input: { kind: 'slide', dir: 'right' } }]);
    for (let i = 0; i < CARD_DELAY + 5; i++) stepMerge(st, []);
    expect(st.phase).toBe('over');
    expect(st.bestCalled).toBe(true);
    expect(draw(st, 80, 24)).toContain('NEW BEST!');
    expect(draw(st, 80, 24, 'solo', { reducedMotion: true })).toContain(`${st.score} · was 4`);
    // The card opens and counts the score up, then rests; reduced motion shows it at once.
    expect(mergeUp.idle!(st)).toBe(false);
    for (let i = 0; i < CARD_IN + 60; i++) stepMerge(st, []);
    expect(mergeUp.idle!(st)).toBe(true);
    expect(draw(st, 80, 24)).toBe(draw(st, 80, 24, 'solo', { reducedMotion: true }));
    const first = structuredClone(st);
    first.best = 0;
    first.bestCalled = false;
    expect(draw(first, 80, 24)).toContain('NO MOVES LEFT');
  });

  it('quiets the buttons that would do nothing right now', () => {
    const fresh = initMerge(1, {});
    expect(buttonState(fresh, 'undo')).toBe('hidden');
    expect(buttonState(fresh, 'new')).toBe('hidden');
    expect(buttonState(byName('mid'), 'undo')).toBe('on');
    const undone = structuredClone(byName('mid'));
    undone.undo = null;
    expect(buttonState(undone, 'undo')).toBe('off');
    // The end card has the way on.
    expect(buttonState(byName('over'), 'new')).toBe('hidden');
  });

  it('draws every tile number: big pixel digits on big tiles, text or "16k" on small ones', () => {
    expect(tileLabel(2048, 4)).toBe('2048');
    expect(tileLabel(16384, 4)).toBe('16k');
    expect(tileLabel(131072, 4)).toBe('128k');
    expect(bigScale('2', { x: 0, y: 0, width: 10, height: 4 })).toBe(1);
    expect(bigScale('2048', { x: 0, y: 0, width: 10, height: 4 })).toBe(0);
    expect(bigScale('8', { x: 0, y: 0, width: 26, height: 12 })).toBe(3);
    const big = byName('big tiles');
    const mono = draw(big, 30, 13, 'solo', {}, 0, 'mono');
    for (const label of ['128k', '64k', '16k', '8192', '4096', '2048', '1024', '512']) expect(mono, label).toContain(label);
    const text = draw(big, 44, 18, 'solo', {}, 0, '256');
    expect(text).toContain('2048');
  });

  it('draws a finished move under reduced motion, mid-slide otherwise', () => {
    const st = byName('sliding');
    const moving = draw(st, 80, 24);
    const still = draw(st, 80, 24, 'solo', { reducedMotion: true });
    const settled = structuredClone(st);
    settled.anim.age = ANIM_STEPS;
    expect(still).toBe(draw(settled, 80, 24, 'solo', { reducedMotion: true }));
    expect(moving).not.toBe(still);
  });

  it('draws a title card at any size', () => {
    for (const [w, h] of SIZES) {
      const s = surface(w, h);
      s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
      mergeUp.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
      expect(s.toText().includes(SENTINEL), `${w}x${h}`).toBe(false);
      if (w >= 30 && h >= 13) expect(s.toText()).toContain('MERGE UP');
    }
  });
});

// In 16 colours the theme's text is the terminal's own colour, which a pixel cannot be: large numbers
// and letters drawn in it left nothing on the screen.
describe('merge up in 16 colours', () => {
  it('shows the score', () => {
    const s = surface(80, 24, 1, '16');
    const st = withBoard([[2, 4, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
    st.score = 888;
    mergeUp.render(st, s, ctx('solo', { theme: tokensFor(BUILTIN_THEMES[0]!, '16'), reducedMotion: true }));
    const lay = mergeLayout(80, 24);
    const x0 = lay.panel!.x;
    const y0 = lay.panelRows!.score * 2;
    let ink = 0;
    for (let y = y0; y < y0 + 7; y++) for (let x = x0; x < x0 + 11; x++) if (resolveRgb(s.pixelAt(x, y)) !== undefined) ink++;
    expect(ink).toBeGreaterThan(25);
  });
});
