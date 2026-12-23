import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR, resolveRgb } from '../../engine/contracts/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES, tokensFor } from '../../tui/themes/index.js';
import { DIFFICULTIES } from './difficulty.js';
import { bugSweeper } from './engine.js';
import { REVEALED } from './logic.js';
import { LOSS_ANIM, RETRY_DELAY, drainSweep, initSweep, stepSweep, type SweepGame, type SweepInput } from './module-state.js';
import { PANEL_W, TITLE_H, clampCamera, menuEntryAt, menuLayout, sweepLayout, tileAt, tileRect } from './surface-layout.js';
import { fmtTime, renderSweep } from './surface-render.js';

const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

const ctx = (mode: RenderCtx['mode'] = 'solo', extra: Partial<RenderCtx> = {}): RenderCtx => ({ timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, ...extra });

function feed(st: SweepGame, ...inputs: SweepInput[]): SweepGame {
  for (const input of inputs) stepSweep(st, [{ player: 0, input }]);
  drainSweep(st);
  return st;
}

function idle(st: SweepGame, n: number): SweepGame {
  for (let i = 0; i < n; i++) stepSweep(st, []);
  drainSweep(st);
  return st;
}

const board = (diff: string, seed = 3, view = { width: 80, height: 24 }): SweepGame => initSweep(seed, { mode: 'solo', options: { difficulty: diff }, viewport: view });

function won(diff = 'beginner'): SweepGame {
  const st = feed(board(diff), { kind: 'reveal' });
  for (let i = 0; i < st.board.bug.length; i++) if (!st.board.bug[i]) feed(st, { kind: 'cell', op: 'reveal', cell: i });
  return idle(st, 10);
}

function lost(diff = 'beginner'): SweepGame {
  const st = feed(board(diff), { kind: 'reveal' });
  feed(st, { kind: 'cell', op: 'flag', cell: st.board.bug.findIndex((v, i) => !v && st.board.state[i] !== REVEALED) });
  feed(st, { kind: 'cell', op: 'reveal', cell: st.board.bug.indexOf(true) });
  return idle(st, LOSS_ANIM + RETRY_DELAY);
}

function states(): [string, SweepGame][] {
  const out: [string, SweepGame][] = [['menu', initSweep(1, { mode: 'solo' })]];
  for (const d of DIFFICULTIES) {
    out.push([`${d.id} ready`, board(d.id)]);
    out.push([`${d.id} playing`, feed(board(d.id), { kind: 'reveal' }, { kind: 'move', dir: 'left' }, { kind: 'flag' })]);
  }
  out.push(['paused', feed(board('expert'), { kind: 'reveal' }, { kind: 'pause' })]);
  out.push(['won', won()]);
  out.push(['lost', lost('intermediate')]);
  out.push(['mid-loss', idle(feed(board('expert'), { kind: 'reveal' }, { kind: 'cell', op: 'reveal', cell: 0 }), 0)]);
  return out;
}

/** The required sizes plus small, odd and preview-like ones. */
const SIZES: readonly (readonly [number, number])[] = [
  [80, 24],
  [120, 40],
  [200, 60],
  [24, 10],
  [40, 14],
  [77, 23],
  [117, 39],
  [197, 59],
  [12, 5],
  [3, 2],
];

describe('bug-sweeper layout', () => {
  it('keeps the board, panel and buttons inside the view and maps every tile back', () => {
    for (const [w, h] of SIZES) {
      for (const d of DIFFICULTIES) {
        const lay = sweepLayout(w, h, d.w, d.h);
        expect(lay.frame.x + lay.frame.width, `${d.id} ${w}x${h}`).toBeLessThanOrEqual(w);
        expect(lay.frame.y + lay.frame.height).toBeLessThanOrEqual(h);
        expect(lay.visCols).toBeGreaterThanOrEqual(1);
        expect(lay.visRows).toBeGreaterThanOrEqual(1);
        expect(lay.scroll).toBe(lay.visCols < d.w || lay.visRows < d.h);
        if (lay.panel !== undefined) {
          expect(lay.panel.x).toBeGreaterThanOrEqual(lay.frame.x + lay.frame.width);
          expect(lay.panel.x + lay.panel.width).toBeLessThanOrEqual(w);
        }
        if (lay.status !== undefined) expect(lay.frame.y + lay.frame.height).toBeLessThanOrEqual(lay.status);
        for (const b of lay.buttons) {
          expect(b.rect.x + b.rect.width).toBeLessThanOrEqual(w);
          expect(b.rect.x >= lay.frame.x + lay.frame.width || b.rect.y < lay.frame.y).toBe(true);
        }
        const cam = clampCamera(lay, d.w, d.h, d.w, d.h);
        for (let vy = 0; vy < lay.visRows; vy++) {
          for (let vx = 0; vx < lay.visCols; vx++) {
            const r = tileRect(lay, cam, cam.x + vx, cam.y + vy)!;
            expect(r.x + r.width).toBeLessThanOrEqual(w);
            expect(tileAt(lay, cam, r.x + r.width - 1, r.y + r.height - 1)).toEqual([cam.x + vx, cam.y + vy]);
          }
        }
      }
    }
  });

  it('shows every board whole at 120x40 and 200x60 but Monorepo, which scrolls at 80x24', () => {
    for (const d of DIFFICULTIES) {
      expect(sweepLayout(80, 24, d.w, d.h).scroll, d.id).toBe(d.id === 'monorepo');
      expect(sweepLayout(120, 40, d.w, d.h).scroll, d.id).toBe(false);
      expect(sweepLayout(200, 60, d.w, d.h).scroll, d.id).toBe(false);
    }
  });

  it('stands the board in the middle, with nothing over anything else and the message right under it', () => {
    for (const [w, h] of [...SIZES, [157, 47] as const, [57, 19] as const]) {
      if (w < 40) continue;
      for (const d of DIFFICULTIES) {
        const lay = sweepLayout(w, h, d.w, d.h);
        const at = `${d.id} ${w}x${h}`;
        if (lay.frame.width + 2 * PANEL_W <= w) expect(Math.abs(w - lay.frame.width - 2 * lay.frame.x), at).toBeLessThanOrEqual(1);
        const under = lay.status! - (lay.frame.y + lay.frame.height);
        expect(under, at).toBeGreaterThanOrEqual(0);
        expect(under, at).toBeLessThanOrEqual(1);
        // Over the board: the facts end before the buttons begin.
        if (lay.hud !== undefined) {
          expect(lay.hud, at).toBeLessThan(lay.frame.y);
          for (const b of lay.buttons) expect(b.rect.x, `${at} ${b.id}`).toBeGreaterThan(lay.hudSpan.x + lay.hudSpan.width);
        }
      }
    }
  });

  it('scales tiles up and adds the side panel when there is room', () => {
    expect(sweepLayout(80, 24, 9, 9)).toMatchObject({ s: 2, border: true });
    expect(sweepLayout(80, 24, 9, 9).panel).toBeDefined();
    expect(sweepLayout(120, 40, 9, 9).s).toBe(4);
    expect(sweepLayout(157, 47, 9, 9)).toMatchObject({ s: 4, border: true });
    expect(sweepLayout(200, 60, 9, 9)).toMatchObject({ s: 5, border: true });
    expect(sweepLayout(80, 24, 30, 16)).toMatchObject({ s: 1, panel: undefined, hud: 2 });
    expect(sweepLayout(120, 40, 30, 16).panel).toBeDefined();
    expect(sweepLayout(200, 60, 30, 16)).toMatchObject({ s: 2 });
    expect(sweepLayout(200, 60, 30, 16).panel?.width).toBe(PANEL_W - 3);
    expect(sweepLayout(200, 60, 48, 30).s).toBe(1);
  });

  it('lays the menu out with a clickable row per board', () => {
    for (const [w, h] of SIZES) {
      const m = menuLayout(w, h);
      expect(m.entries).toHaveLength(DIFFICULTIES.length);
      m.entries.forEach((e, i) => {
        if (e.y + e.height <= h && e.width > 0 && e.x < w) expect(menuEntryAt(m, e.x, e.y)).toBe(i);
      });
    }
    expect(menuLayout(157, 47)).toMatchObject({ entryRows: 3, titleRows: TITLE_H });
    expect(menuLayout(80, 24)).toMatchObject({ entryRows: 3, titleRows: 3 });
    expect(menuLayout(57, 19)).toMatchObject({ entryRows: 1, titleRows: 3 });
  });
});

describe('bug-sweeper renderer', () => {
  for (const tier of [0, 1] as const) {
    for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
      it(`draws every state at every size (G${tier}, ${depth}) without gaps or broken cells`, () => {
        for (const [name, st] of states()) {
          for (const [w, h] of SIZES) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            bugSweeper.render(st, s, ctx());
            expect(s.toText().includes(SENTINEL), `${name} ${w}x${h}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage), `${name} ${w}x${h}`).toEqual([]);
            if (tier === 0) expect(/[^\x20-\x7e\n]/.test(s.toText()), `${name} ${w}x${h} is ASCII`).toBe(false);
          }
        }
      });
    }
  }

  it('shows the board, the clock, the bugs left and the buttons in the panel, and no list of keys', () => {
    const st = feed(board('beginner', 3, { width: 120, height: 40 }), { kind: 'reveal' });
    idle(st, 75);
    for (const tier of [0, 1] as const) {
      const s = surface(120, 40, tier);
      renderSweep(st, s, ctx('solo', { quitKey: 'menu' }));
      const text = s.toText();
      expect(text).toMatch(new RegExp(`Beginner\\s+${fmtTime(2)}`));
      expect(text).toContain('bugs left');
      expect(text).toMatch(/New   Boards(?!   Pause)/);
      expect(text.match(/F flag/g)).toHaveLength(1);
      expect(text).not.toMatch(/\[[A-Z]\]|Click|Wheel|Arrows|Q\s+menu/);
    }
    // Without pixels the count is a word like the rest.
    const plain = surface(120, 40, 0);
    renderSweep(st, plain, ctx());
    expect(plain.toText()).toContain('* 10 bugs left');
  });

  it('names the keys to begin with on the menu, once, and not in a preview', () => {
    const st = initSweep(1, { viewport: { width: 57, height: 19 } });
    for (const [w, h] of [[57, 19], [77, 23], [157, 47]] as const) {
      const text = (mode: RenderCtx['mode']) => {
        const s = surface(w, h);
        renderSweep(st, s, ctx(mode));
        return s.toText();
      };
      expect(text('solo'), `${w}x${h}`).toMatch(/Enter start +←↑↓→ move +Space open +F flag/);
      expect(text('attract')).not.toContain('Enter');
    }
  });

  it('shows the facts over the board with the buttons where there is no panel (expert at 80x24)', () => {
    const st = feed(board('expert'), { kind: 'reveal' });
    const s = surface(80, 24);
    renderSweep(st, s, ctx());
    const top = s.rowText(sweepLayout(80, 24, 30, 16).hud!);
    expect(top).toContain('Expert');
    expect(top).toContain('99');
    expect(top).toContain('F flag');
    expect(top).toMatch(/New   Boards(?!   Pause)/);
  });

  it('draws large numbers and flags in pixels on roomy tiles', () => {
    const st = idle(feed(board('beginner', 3, { width: 157, height: 47 }), { kind: 'reveal' }), 30);
    feed(st, { kind: 'cell', op: 'flag', cell: st.board.bug.indexOf(true) });
    idle(st, 10);
    const s = surface(157, 47);
    renderSweep(st, s, ctx());
    const lay = sweepLayout(157, 47, 9, 9);
    for (let i = 0; i < 81; i++) {
      const drawn = st.board.state[i] === REVEALED ? st.board.adj[i]! > 0 : st.board.state[i] !== 0;
      const r = tileRect(lay, { x: 0, y: 0 }, i % 9, Math.floor(i / 9))!;
      const seen = new Set<number>();
      for (let y = r.y * 2 + 1; y < (r.y + r.height) * 2 - 1; y++) for (let x = r.x + 1; x < r.x + r.width - 1; x++) seen.add(s.pixelAt(x, y));
      expect(seen.size > 1, `tile ${i}`).toBe(drawn);
    }
  });

  it('shakes the board when a bug is hit, but not with reduced motion', () => {
    const st = feed(board('beginner'), { kind: 'reveal' });
    feed(st, { kind: 'cell', op: 'reveal', cell: st.board.bug.indexOf(true) });
    const left = (extra: Partial<RenderCtx>): number => {
      const s = surface(80, 24);
      renderSweep(st, s, ctx('solo', extra));
      return s.toText().split('\n').find((l) => l.includes('BUG HIT'))!.search(/\S/);
    };
    const x = sweepLayout(80, 24, 9, 9).frame.x;
    expect(left({})).toBe(x + 1);
    expect(left({ reducedMotion: true })).toBe(x);
    idle(st, 20);
    expect(left({})).toBe(x);
  });

  it('draws numbers where the board has them, flags and bugs with their own glyphs', () => {
    const st = feed(board('beginner'), { kind: 'reveal' });
    const lay = sweepLayout(80, 24, 9, 9);
    const cam = clampCamera(lay, 9, 9, 0, 0);
    const bug = st.board.bug.indexOf(true);
    feed(st, { kind: 'cell', op: 'flag', cell: bug });
    for (const tier of [0, 1] as const) {
      const s = surface(80, 24, tier);
      renderSweep(st, s, ctx());
      for (let i = 0; i < 81; i++) {
        const r = tileRect(lay, cam, i % 9, Math.floor(i / 9))!;
        const mid = s.cellAt(r.x + Math.floor(r.width / 2), r.y + Math.floor((r.height - 1) / 2))!.glyph;
        if (i === bug) expect(mid).toBe(tier === 0 ? 'F' : '⚑');
        else if (st.board.state[i] === REVEALED && st.board.adj[i]! > 0) expect(mid).toBe(String(st.board.adj[i]));
      }
    }
    const l = lost();
    const s = surface(80, 24, 0, 'mono');
    renderSweep(l, s, ctx());
    expect(s.toText()).toContain('@');
    expect(s.toText()).toContain('*');
    expect(s.toText()).toContain('x');
    expect(s.toText()).toContain('BUG HIT');
  });

  it('hides the board while paused and says how to resume', () => {
    const st = feed(board('beginner'), { kind: 'reveal' }, { kind: 'pause' });
    const s = surface(80, 24);
    renderSweep(st, s, ctx());
    const text = s.toText();
    expect(text).toContain('PAUSED');
    expect(text).toContain('P or click to resume');
    const a = sweepLayout(80, 24, 9, 9).area;
    for (let y = a.y; y < a.y + a.height; y++) for (let x = a.x; x < a.x + a.width; x++) expect(s.cellAt(x, y)!.glyph).not.toMatch(/[1-8]/);
    // Under the host's menu the game draws neither its cover nor its prompts.
    const m = surface(80, 24);
    renderSweep(st, m, ctx('solo', { menuOpen: true }));
    expect(m.toText()).not.toContain('PAUSED');
  });

  it('tells how a board ended and what to do next', () => {
    const w = won();
    const s = surface(80, 24);
    renderSweep(w, s, ctx());
    expect(s.toText()).toContain('ALL CLEAR');
    expect(s.toText()).toContain('Enter or click: new board');
    const a = surface(80, 24);
    renderSweep(w, a, ctx('attract'));
    expect(a.toText()).not.toContain('Enter');
  });

  it('draws the scroll arrows on the sides that have more board', () => {
    const st = board('monorepo');
    for (let i = 0; i < 30; i++) feed(st, { kind: 'move', dir: 'down' });
    const s = surface(80, 24);
    renderSweep(st, s, ctx());
    const lay = sweepLayout(80, 24, 48, 30);
    const f = lay.frame;
    expect(s.cellAt(f.x + Math.floor(f.width / 2), f.y)!.glyph).toBe('▲');
    expect(s.cellAt(f.x + Math.floor(f.width / 2), f.y + f.height - 1)!.glyph).not.toBe('▼');
    expect(s.cellAt(f.x + f.width - 1, f.y + Math.floor(f.height / 2))!.glyph).toBe('▶');
  });

  it('never changes the state it draws, and draws a title card everywhere', () => {
    for (const [name, st] of states()) {
      const before = canonicalHash(st);
      renderSweep(st, surface(120, 40), ctx());
      renderSweep(st, surface(30, 12), ctx('attract'));
      expect(canonicalHash(st), name).toBe(before);
    }
    for (const [w, h] of SIZES) {
      const s = surface(w, h);
      s.fill({ x: 0, y: 0, width: w, height: h }, {}, SENTINEL);
      bugSweeper.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
      expect(s.toText().includes(SENTINEL)).toBe(false);
      expect(checkSurfaceInvariants(s.storage)).toEqual([]);
    }
    const t = surface(60, 20);
    bugSweeper.titleCard!(t, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
    expect(t.toText()).toContain('BUG SWEEPER');
    expect(t.toText()).toContain('⚑');
  });
});

// In 16 colours the theme's text is the terminal's own colour, which a pixel cannot be: large numbers
// and letters drawn in it left nothing on the screen.
describe('bug sweeper in 16 colours', () => {
  const draw = (st: SweepGame): RootSurface => {
    const s = surface(80, 24, 1, '16');
    renderSweep(st, s, ctx('solo', { theme: tokensFor(BUILTIN_THEMES[0]!, '16') }));
    return s;
  };

  it('shows the number of bugs left', () => {
    const p = sweepLayout(80, 24, 9, 9).panel!;
    const s = draw(board('beginner'));
    let ink = 0;
    for (let y = (p.y + 2) * 2; y < (p.y + 5) * 2; y++) for (let x = p.x + 8; x < p.x + 17; x++) if (resolveRgb(s.pixelAt(x, y)) !== undefined) ink++;
    expect(ink).toBeGreaterThan(10);
  });

  it('keeps every covered tile apart from an open one', () => {
    const st = feed(board('beginner'), { kind: 'reveal' });
    const s = draw(st);
    const q = createQuantizer('16');
    const lay = sweepLayout(80, 24, 9, 9);
    const covers = new Set<number>();
    const opens = new Set<number>();
    for (let i = 0; i < 81; i++) {
      if (i === st.cursor) continue;
      const r = tileRect(lay, { x: 0, y: 0 }, i % 9, Math.floor(i / 9))!;
      const c = q.quantize(s.pixelAt(r.x + 1, r.y * 2 + 2));
      (st.board.state[i] === REVEALED ? opens : covers).add(c);
    }
    for (const c of covers) expect(opens.has(c)).toBe(false);
  });
});
