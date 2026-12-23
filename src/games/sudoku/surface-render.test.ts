import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, Rect, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { Attr, DEFAULT_COLOR, blue, green, red, resolveRgb } from '../../engine/contracts/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES, tokensFor } from '../../tui/themes/index.js';
import { sudoku } from './engine.js';
import { DIFFICULTIES } from './logic.js';
import { RETRY_DELAY, drainSudoku, initSudoku, stepSudoku, type SudokuGame, type SudokuInput } from './module-state.js';
import { PANEL_W, TITLE_H, buttonAt, cellAt, cellRect, menuEntryAt, menuLayout, padAt, sudokuLayout } from './surface-layout.js';
import { fmtTime, renderSudoku } from './surface-render.js';

const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

const ctx = (mode: RenderCtx['mode'] = 'solo', extra: Partial<RenderCtx> = {}): RenderCtx => ({ timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, ...extra });

function feed(st: SudokuGame, ...inputs: SudokuInput[]): SudokuGame {
  for (const input of inputs) stepSudoku(st, [{ player: 0, input }]);
  drainSudoku(st);
  return st;
}

function idle(st: SudokuGame, n: number): SudokuGame {
  for (let i = 0; i < n; i++) stepSudoku(st, []);
  drainSudoku(st);
  return st;
}

const puzzle = (diff = 'easy', seed = 3, extra: Record<string, string | number> = {}): SudokuGame => initSudoku(seed, { mode: 'solo', options: { difficulty: diff, ...extra }, viewport: { width: 80, height: 24 } });
const open = (st: SudokuGame): number[] => st.values.flatMap((v, i) => (v === 0 ? [i] : []));

function solved(): SudokuGame {
  const st = puzzle();
  for (const i of open(st)) feed(st, { kind: 'select', cell: i }, { kind: 'digit', d: st.solution[i]! });
  return idle(st, RETRY_DELAY + 5);
}

/** A puzzle with a right digit, a wrong one, marks and a hint, cursor on the right digit. */
function busy(diff = 'medium'): SudokuGame {
  const st = puzzle(diff, 3, { hints: 3 });
  const o = open(st);
  feed(st, { kind: 'select', cell: o[0]! }, { kind: 'digit', d: st.solution[o[0]!]! });
  feed(st, { kind: 'select', cell: o[1]! }, { kind: 'digit', d: (st.solution[o[1]!]! % 9) + 1 });
  feed(st, { kind: 'select', cell: o[2]! }, { kind: 'note', d: 2 }, { kind: 'note', d: 7 });
  feed(st, { kind: 'select', cell: o[3]! }, { kind: 'note', d: 4 });
  feed(st, { kind: 'select', cell: o[4]! }, { kind: 'hint' });
  return feed(st, { kind: 'select', cell: o[0]! });
}

function states(): [string, SudokuGame][] {
  const out: [string, SudokuGame][] = [['menu', initSudoku(1, { mode: 'solo' })]];
  for (const d of DIFFICULTIES) out.push([`${d.id} fresh`, puzzle(d.id)]);
  out.push(['busy', busy()]);
  out.push(['notes mode', feed(busy(), { kind: 'notes' })]);
  out.push(['hidden', feed(busy(), { kind: 'mistakes' })]);
  out.push(['paused', feed(puzzle(), { kind: 'pause' })]);
  out.push(['solved', solved()]);
  out.push(['mid-flash', idle(feed(puzzle(), { kind: 'hint' }), 4)]);
  return out;
}

/** The required sizes plus small, odd and preview-like ones. */
const SIZES: readonly (readonly [number, number])[] = [
  [80, 24],
  [120, 40],
  [200, 60],
  [40, 16],
  [44, 16],
  [60, 20],
  [77, 23],
  [117, 39],
  [197, 59],
  [32, 11],
  [12, 5],
  [3, 2],
];

const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe('sudoku layout', () => {
  it('keeps the grid, panel, pad and buttons inside the view and maps every cell back', () => {
    for (const [w, h] of SIZES) {
      const lay = sudokuLayout(w, h);
      if (w >= 40 && h >= 16) {
        expect(lay.frame.x + lay.frame.width, `${w}x${h}`).toBeLessThanOrEqual(w);
        expect(lay.frame.y + lay.frame.height, `${w}x${h}`).toBeLessThanOrEqual(lay.status ?? h);
        expect(lay.pad, `${w}x${h}`).toHaveLength(9);
      }
      if (lay.panel !== undefined) {
        expect(lay.panel.x).toBeGreaterThanOrEqual(lay.frame.x + lay.frame.width);
        expect(lay.panel.x + lay.panel.width).toBeLessThanOrEqual(w);
      }
      for (const k of lay.pad) {
        expect(k.rect.x + k.rect.width, `${w}x${h} pad`).toBeLessThanOrEqual(w);
        expect(padAt(lay, k.rect.x, k.rect.y)).toBe(k.digit);
        expect(cellAt(lay, k.rect.x, k.rect.y)).toBeUndefined();
      }
      for (const b of lay.buttons) {
        expect(b.rect.x + b.rect.width, `${w}x${h} ${b.id}`).toBeLessThanOrEqual(w);
        expect(buttonAt(lay, b.rect.x, b.rect.y)).toBe(b.id);
        expect(padAt(lay, b.rect.x, b.rect.y)).toBeUndefined();
        expect(cellAt(lay, b.rect.x, b.rect.y)).toBeUndefined();
      }
      if (w < 40 || h < 16) continue;
      // Nothing lies over anything else, and the messages have a row of their own under the grid.
      const parts: [string, Rect][] = [['grid', lay.frame], ...lay.pad.map((k): [string, Rect] => [`pad ${k.digit}`, k.rect]), ...lay.buttons.map((b): [string, Rect] => [b.id, b.rect])];
      if (lay.panel === undefined) parts.push(['messages', { x: 0, y: lay.status!, width: w, height: 1 }]);
      else parts.push(['messages', { ...lay.frame, y: lay.status!, height: 1 }]);
      for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) expect(overlap(parts[i]![1], parts[j]![1]), `${w}x${h} ${parts[i]![0]} over ${parts[j]![0]}`).toBe(false);
      expect(lay.status!).toBeGreaterThanOrEqual(lay.frame.y + lay.frame.height);
      expect(lay.status! - (lay.frame.y + lay.frame.height)).toBeLessThanOrEqual(2);
      // The grid stands in the middle wherever the panel fits beside it there.
      if (lay.frame.width + 2 * PANEL_W <= w) expect(Math.abs(w - lay.frame.width - 2 * lay.frame.x)).toBeLessThanOrEqual(1);
    }
    for (const [w, h] of SIZES) {
      const lay = sudokuLayout(w, h);
      if (w < 40 || h < 16) continue;
      for (let i = 0; i < 81; i++) {
        const r = cellRect(lay, i);
        expect(cellAt(lay, r.x, r.y)).toBe(i);
        expect(cellAt(lay, r.x + r.width - 1, r.y + r.height - 1)).toBe(i);
      }
    }
  });

  it('grows the cells and adds the panel when there is room', () => {
    expect(sudokuLayout(80, 24)).toMatchObject({ cw: 5, ch: 2 });
    expect(sudokuLayout(80, 24).panel).toBeDefined();
    expect(sudokuLayout(120, 40)).toMatchObject({ cw: 7, ch: 3 });
    expect(sudokuLayout(120, 40).panel).toBeDefined();
    expect(sudokuLayout(200, 60)).toMatchObject({ cw: 11, ch: 5 });
    expect(sudokuLayout(200, 60).panel?.width).toBe(PANEL_W - 3);
    const small = sudokuLayout(44, 16);
    expect(small).toMatchObject({ cw: 3, ch: 1, thin: true, panel: undefined, hud: 0 });
    expect(small.padRow).toBeDefined();
  });

  it('lays the menu out with a clickable row per difficulty', () => {
    for (const [w, h] of SIZES) {
      const m = menuLayout(w, h);
      expect(m.entries).toHaveLength(DIFFICULTIES.length);
      m.entries.forEach((e, i) => {
        if (e.y + e.height <= h && e.width > 0 && e.x < w) expect(menuEntryAt(m, e.x, e.y)).toBe(i);
      });
    }
    expect(menuLayout(160, 47).entryRows).toBe(3);
    expect(menuLayout(80, 24).titleRows).toBe(TITLE_H);
  });
});

describe('sudoku renderer', () => {
  for (const tier of [0, 1] as const) {
    for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
      it(`draws every state at every size (G${tier}, ${depth}) without gaps or broken cells`, () => {
        for (const [name, st] of states()) {
          for (const [w, h] of SIZES) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            sudoku.render(st, s, ctx());
            expect(s.toText().includes(SENTINEL), `${name} ${w}x${h}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage), `${name} ${w}x${h}`).toEqual([]);
            if (tier === 0) expect(/[^\x20-\x7e\n]/.test(s.toText()), `${name} ${w}x${h} is ASCII`).toBe(false);
          }
        }
      });
    }
  }

  it('draws every digit where the grid has it, at every size', () => {
    const st = busy();
    for (const [w, h] of [
      [80, 24],
      [44, 16],
    ] as const) {
      for (const tier of [0, 1] as const) {
        const s = surface(w, h, tier);
        renderSudoku(st, s, ctx());
        const lay = sudokuLayout(w, h);
        for (let i = 0; i < 81; i++) {
          if (st.values[i] === 0) continue;
          const r = cellRect(lay, i);
          expect(s.cellAt(r.x + Math.floor(r.width / 2), r.y + Math.floor((r.height - 1) / 2))!.glyph, `cell ${i} ${w}x${h} G${tier}`).toBe(String(st.values[i]));
        }
      }
    }
    // Roomy cells draw segment numerals (G1) or the plain digit (G0); marks sit on a keypad.
    const big = surface(200, 60, 1);
    renderSudoku(st, big, ctx());
    expect(big.toText()).toMatch(/[┏┓┗┛━┃╺╸╻╹]/);
    const plain = surface(200, 60, 0);
    renderSudoku(st, plain, ctx());
    const lay = sudokuLayout(200, 60);
    const marked = open(puzzle('medium'))[2]!;
    const r = cellRect(lay, marked);
    const text = plain.toText().split('\n');
    const inCell = (y: number) => text[y]!.slice(r.x, r.x + r.width);
    const shown = (inCell(r.y + 1) + inCell(r.y + 2) + inCell(r.y + 3)).replace(/\s/g, '');
    let want = '';
    for (let d = 1; d <= 9; d++) if (st.notes[marked]! & (1 << d)) want += String(d);
    expect(want.length).toBeGreaterThan(0);
    expect(shown).toBe(want);
  });

  it('shows the difficulty, the clock, the mistakes, the pad and the tools in the panel, and no list of keys', () => {
    const st = idle(busy(), 75);
    const s = surface(120, 40);
    renderSudoku(st, s, ctx('solo', { quitKey: 'menu' }));
    const text = s.toText();
    expect(text).toMatch(/Medium\s+0:0[23]/);
    expect(text).toMatch(/Mistakes\s+1/);
    for (const word of ['N Notes', 'X Erase', 'H Hint 2', 'U Undo', 'New', 'Levels']) expect(text, word).toContain(word);
    expect(text).not.toContain('Pause');
    expect(text).not.toMatch(/\[[A-Z]\]|Arrows|Click|Q\s+menu/);
    const lay = sudokuLayout(120, 40);
    for (const k of lay.pad) expect(s.rowText(k.rect.y + 1).slice(k.rect.x, k.rect.x + k.rect.width).trim()).toBe(String(k.digit));
    expect(fmtTime(75)).toBe('1:15');
  });

  it('names the keys to begin with on the menu, once, and not in a preview', () => {
    const st = initSudoku(1, { viewport: { width: 57, height: 19 } });
    for (const [w, h] of [[57, 19], [77, 23], [157, 47]] as const) {
      const text = (mode: RenderCtx['mode'], menuOpen = false) => {
        const s = surface(w, h);
        renderSudoku(st, s, ctx(mode, { menuOpen }));
        return s.toText();
      };
      expect(text('solo'), `${w}x${h}`).toMatch(/Enter start +←↑↓→ move +1-9 write/);
      expect(text('attract')).not.toContain('Enter');
      expect(text('solo', true)).not.toContain('Enter');
    }
  });

  it('ticks a digit off the pad once all nine are placed', () => {
    const st = puzzle();
    const d = 5;
    for (const i of open(st)) if (st.solution[i] === d) feed(st, { kind: 'select', cell: i }, { kind: 'digit', d });
    const s = surface(120, 40);
    renderSudoku(st, s, ctx());
    const r = sudokuLayout(120, 40).pad[d - 1]!.rect;
    expect(s.cellAt(r.x + 3, r.y + 1)!.glyph).toBe('✓');
  });

  it('counts the score up on a solved puzzle, but not with reduced motion', () => {
    const st = solved();
    const at = (overFrames: number, reducedMotion: boolean): string => {
      const s = surface(80, 24);
      renderSudoku({ ...st, overFrames }, s, ctx('solo', { reducedMotion }));
      const p = sudokuLayout(80, 24).panel!;
      return s.toText().split('\n').map((r) => r.slice(p.x)).join('\n');
    };
    expect(at(1, false)).not.toBe(at(500, false));
    expect(at(1, true)).toBe(at(500, true));
  });

  it('says a refusal right under the grid and shakes the cell, but not with reduced motion', () => {
    const st = puzzle();
    const cell = st.given.findIndex((v) => v > 0);
    feed(st, { kind: 'select', cell });
    idle(st, 10);
    const still = surface(160, 47);
    renderSudoku(st, still, ctx());
    feed(st, { kind: 'digit', d: 5 });
    const lay = sudokuLayout(160, 47);
    const inCell = (s: RootSurface): string => {
      const r = cellRect(lay, cell);
      return Array.from({ length: r.height }, (_, y) => s.toText().split('\n')[r.y + y]!.slice(r.x + 1, r.x + r.width - 1)).join('\n');
    };
    const moved = surface(160, 47);
    renderSudoku(st, moved, ctx());
    expect(moved.rowText(lay.status!)).toContain('That cell is a given');
    expect(inCell(moved)).not.toBe(inCell(still));
    const reduced = surface(160, 47);
    renderSudoku(st, reduced, ctx('solo', { reducedMotion: true }));
    expect(inCell(reduced)).toBe(inCell(still));
  });

  it('shows the HUD and the pad row where there is no panel (44x16), and says when mistakes are hidden', () => {
    const st = busy();
    const s = surface(44, 16);
    renderSudoku(st, s, ctx());
    expect(s.rowText(0)).toMatch(/0:00/);
    expect(s.rowText(0)).toContain('✗ 1');
    const lay = sudokuLayout(44, 16);
    expect(s.rowText(lay.padRow!)).toMatch(/1.*5.*9/);
    feed(st, { kind: 'mistakes' });
    const h = surface(44, 16);
    renderSudoku(st, h, ctx());
    expect(h.rowText(0)).toContain('x hidden');
  });

  it('marks a wrong digit only while mistakes are shown', () => {
    const st = busy();
    const wrong = open(puzzle('medium'))[1]!;
    const lay = sudokuLayout(80, 24);
    const r = cellRect(lay, wrong);
    const at = (s: RootSurface) => s.cellAt(r.x + Math.floor(r.width / 2), r.y)!;
    const shown = surface(80, 24, 0, 'mono');
    renderSudoku(st, shown, ctx());
    expect(at(shown).attrs & Attr.Bold).toBeTruthy();
    expect(shown.cellAt(r.x + r.width - 1, r.y)!.glyph).toBe('!');
    const colour = surface(80, 24);
    renderSudoku(st, colour, ctx());
    feed(st, { kind: 'mistakes' });
    const hidden = surface(80, 24, 0, 'mono');
    renderSudoku(st, hidden, ctx());
    expect(hidden.cellAt(r.x + r.width - 1, r.y)!.glyph).not.toBe('!');
    const colourHidden = surface(80, 24);
    renderSudoku(st, colourHidden, ctx());
    expect(at(colourHidden).bg).not.toEqual(at(colour).bg);
  });

  // Regression: on Terminal.app (256 colours) a 30% coral tint rounded to the same grey as the
  // neighbouring cells, so a wrong digit did not stand out. Below truecolor the tint leans further.
  it('tints a wrong cell clearly red on 256 and 16 colours too', () => {
    const st = busy();
    const wrong = open(puzzle('medium'))[1]!;
    const r = cellRect(sudokuLayout(80, 24), wrong);
    for (const depth of ['truecolor', '256', '16'] as const) {
      const s = surface(80, 24, 1, depth);
      renderSudoku(st, s, ctx());
      const bg = s.cellAt(r.x, r.y)!.bg;
      const lean = red(bg) - Math.max(green(bg), blue(bg));
      expect(lean, depth).toBeGreaterThan(depth === 'truecolor' ? 20 : 60);
    }
  });

  it('hides the grid while paused and says how to resume', () => {
    const st = busy();
    feed(st, { kind: 'pause' });
    const s = surface(80, 24);
    renderSudoku(st, s, ctx());
    const text = s.toText();
    expect(text).toContain('PAUSED');
    expect(text).toContain('P or click to resume');
    const f = sudokuLayout(80, 24).frame;
    const inside = text
      .split('\n')
      .slice(f.y + 1, f.y + f.height - 1)
      .map((l) => l.slice(f.x + 1, f.x + f.width - 1))
      .join('');
    expect(inside).not.toMatch(/[1-9]/);
    const m = surface(80, 24);
    renderSudoku(st, m, ctx('solo', { menuOpen: true }));
    expect(m.toText()).not.toContain('PAUSED');
  });

  it('tells how a puzzle ended and what to do next', () => {
    const w = solved();
    const s = surface(80, 24);
    renderSudoku(w, s, ctx());
    expect(s.toText()).toContain('SOLVED');
    expect(s.toText()).toContain('Enter or click: next puzzle');
    expect(s.toText()).toContain('Score');
    const small = surface(44, 16);
    renderSudoku(w, small, ctx());
    expect(small.rowText(0)).toContain(`${w.score} pts`);
    const a = surface(80, 24);
    renderSudoku(w, a, ctx('attract'));
    expect(a.toText()).not.toContain('Enter');
  });

  it('draws the menu with every difficulty', () => {
    const s = surface(80, 24);
    renderSudoku(initSudoku(1, { mode: 'solo' }), s, ctx());
    const text = s.toText();
    for (const d of DIFFICULTIES) expect(text).toContain(d.label);
    expect(text).toContain(DIFFICULTIES[0]!.blurb);
  });

  it('never changes the state it draws, and draws a title card everywhere', () => {
    for (const [name, st] of states()) {
      const before = canonicalHash(st);
      renderSudoku(st, surface(120, 40), ctx());
      renderSudoku(st, surface(30, 12), ctx('attract'));
      expect(canonicalHash(st), name).toBe(before);
    }
    for (const [w, h] of SIZES) {
      const s = surface(w, h);
      s.fill({ x: 0, y: 0, width: w, height: h }, {}, SENTINEL);
      sudoku.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
      expect(s.toText().includes(SENTINEL)).toBe(false);
      expect(checkSurfaceInvariants(s.storage)).toEqual([]);
    }
    const t = surface(60, 20);
    sudoku.titleCard!(t, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
    expect(t.toText()).toContain('SUDOKU');
  });
});

// In 16 colours the theme's text is the terminal's own colour, which a pixel cannot be: large numbers
// and letters drawn in it left nothing on the screen.
describe('sudoku in 16 colours', () => {
  it('has every letter of the title while the sheen passes over it', () => {
    const theme = tokensFor(BUILTIN_THEMES[0]!, '16');
    const shape = (tick: number): string => {
      const s = surface(80, 24, 1, '16');
      const st = initSudoku(1, { mode: 'solo' });
      st.tick = tick;
      renderSudoku(st, s, ctx('solo', { theme }));
      const m = menuLayout(80, 24);
      let out = '';
      for (let y = m.title! * 2; y < (m.title! + m.titleRows) * 2; y++) for (let x = 0; x < 80; x++) out += resolveRgb(s.pixelAt(x, y)) === undefined ? '.' : '#';
      return out;
    };
    expect(shape(200)).toContain('#');
    for (const tick of [5, 12, 20]) expect(shape(tick)).toBe(shape(200));
  });
});
