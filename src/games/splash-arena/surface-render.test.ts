// The renderer at every size and tier: nothing outside the view, nothing left undrawn, the state
// untouched; the cards' rows are where a click looks for them; and the game reads without colour
// (fuses, bursts, ducks and every power-up told apart by shape or mark).
import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { Attr, DEFAULT_COLOR } from '../../engine/contracts/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { splashArena } from './engine.js';
import { CARD_ROWS, POWERS, cardBox, lineAt, matchRowLine, setupLabel, setupValue } from './menu.js';
import { SPLASH_META } from './meta.js';
import {
  CMD_PAUSE,
  FUSE_TICKS,
  GRID_W,
  IN_RIGHT,
  Item,
  MATCH_ROWS,
  PAUSE_ROWS,
  PICK_ELSEWHERE,
  Phase,
  ROW_HOWTO,
  ROW_START,
  Tile,
  type SplashState,
} from './rules.js';
import { hashSplash } from './snapshot.js';
import { duckFor, itemSprite, SEEDS } from './sprites.js';
import { PANEL_MIN, POND_H, POND_W, cardPanel, splashLayout } from './surface-layout.js';
import { ITEM_MARK2, ITEM_MARK3, duckMark, itemMark, seedMark } from './surface-render-glyphs.js';
import { clockText, duckNames } from './surface-render-hud.js';
import { cellOrigin, moveProgress } from './surface-render-pond.js';
import { canPaintPixels } from './surface-render.js';
import { chainScene, openPond, place, plant, playOn, scenes, setTile, showcase, tick, tideScene } from './testing.js';

const SENTINEL = '¤';

/** Where a three-column mark starts in glyph cell (gx, gy): marks are centred in their cell. */
function markAt(lay: ReturnType<typeof splashLayout>, gx: number, gy: number): { x: number; y: number } {
  const at = cellOrigin(lay, gx, gy);
  return { x: at.x + ((lay.cw - 3) >> 1), y: at.y + ((lay.ch - 1) >> 1) };
}

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

function ctx(mode: RenderCtx['mode'] = 'vs-ai', extra: Partial<RenderCtx> = {}): RenderCtx {
  return { timeMs: 1234, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, ...extra };
}

function draw(state: SplashState, w: number, h: number, tier: GlyphTier = 1, depth: ColorDepth = 'truecolor', mode: RenderCtx['mode'] = 'vs-ai', extra: Partial<RenderCtx> = {}): RootSurface {
  const s = surface(w, h, tier, depth);
  splashArena.render(state, s, ctx(mode, extra));
  return s;
}

/** Views a game gets: the minimum, hub panes with and without the sidebar, full windows, previews, and scraps. */
const SIZES: readonly (readonly [number, number])[] = [
  [30, 13],
  [44, 18],
  [44, 24],
  [60, 20],
  [60, 28],
  [60, 36],
  [77, 23],
  [80, 24],
  [100, 30],
  [117, 39],
  [120, 40],
  [160, 48],
  [197, 59],
  [200, 60],
  [240, 70],
  [26, 11],
  [12, 5],
  [1, 1],
];

const ALL = scenes();

describe('splash arena layout', () => {
  it('pixels: the largest cell that fits, with a panel where there is room', () => {
    expect(splashLayout(80, 24, true)).toMatchObject({ pixels: true, s: 4 });
    expect(splashLayout(80, 24, true).panel).toBeDefined();
    expect(splashLayout(77, 23, true)).toMatchObject({ pixels: true, s: 4 });
    expect(splashLayout(120, 40, true)).toMatchObject({ pixels: true, s: 7 });
    expect(splashLayout(200, 60, true)).toMatchObject({ pixels: true, s: 10 });
    expect(splashLayout(200, 60, true).panel).toBeDefined();
    expect(splashLayout(44, 18, true)).toMatchObject({ pixels: true, s: 3 });
    // The minimum size still gets the picture, with the HUD in rows.
    const min = splashLayout(SPLASH_META.minCols!, SPLASH_META.minRows!, true);
    expect(min.pixels || min.cw >= 2).toBe(true);
  });

  it('glyph cells: three columns a cell or more wherever a terminal is 80 wide, so every mark has room', () => {
    // Square cells (a text cell is twice as tall as wide) and a panel beside them.
    const std = splashLayout(80, 24, false);
    expect(std).toMatchObject({ pixels: false, cw: 4, ch: 2, inFrame: false });
    expect(std.panel).toBeDefined();
    expect(splashLayout(77, 23, false)).toMatchObject({ cw: 3, ch: 1 });
    expect(splashLayout(120, 40, false)).toMatchObject({ cw: 7, ch: 3 });
    expect(splashLayout(200, 60, false)).toMatchObject({ cw: 9, ch: 4 });
    const min = splashLayout(30, 13, false);
    expect(min).toMatchObject({ pixels: false, cw: 2, ch: 1, inFrame: true });
  });

  it('a smaller cell with room for the HUD is preferred to a larger one without', () => {
    // 80×24 without colour: 5×2 cells would fill the window and leave the HUD only the frame's edges.
    expect(splashLayout(80, 24, false).cw).toBe(4);
    // 44×18 in pixels: no cell size leaves two rows, so the pond gives up its bank for one.
    const tight = splashLayout(44, 18, true);
    expect(tight).toMatchObject({ pixels: true, s: 3, bank: 0, bottom: -1 });
    expect(tight.top).toBe(tight.pond.y - 1);
    // Every size from the minimum up has somewhere for the clock.
    for (let w = 30; w <= 210; w += 3) {
      for (let h = 13; h <= 62; h++) {
        for (const pixels of [true, false]) {
          const lay = splashLayout(w, h, pixels);
          expect(lay.panel !== undefined || lay.top >= 0, `${w}×${h} pixels=${pixels}`).toBe(true);
        }
      }
    }
  });

  it('the pond, the panel and the HUD rows are inside the view, and never on top of each other', () => {
    for (const [w, h] of SIZES) {
      if (w < 30 || h < 13) continue;
      for (const pixels of [true, false]) {
        for (const hud of [true, false]) {
          const lay = splashLayout(w, h, pixels, hud);
          const p = lay.pond;
          const where = `${w}×${h} pixels=${pixels} hud=${hud}`;
          expect(p.x, where).toBeGreaterThanOrEqual(0);
          expect(p.y, where).toBeGreaterThanOrEqual(0);
          expect(p.x + p.width, where).toBeLessThanOrEqual(w);
          expect(p.y + p.height, where).toBeLessThanOrEqual(h);
          // The whole pond is shown: 13 × 11 cells.
          if (lay.pixels) expect(p.width, where).toBe(POND_W * lay.s + 2 * lay.bank);
          else expect(p.width, where).toBe(POND_W * lay.cw + 2 * lay.frame);
          if (!lay.pixels) expect(p.height, where).toBe(POND_H * lay.ch + 2 * lay.frame);
          if (lay.panel !== undefined) {
            expect(lay.panel.x, where).toBeGreaterThanOrEqual(p.x + p.width + 1);
            expect(lay.panel.x + lay.panel.width, where).toBeLessThanOrEqual(w);
            expect(lay.panel.y + lay.panel.height, where).toBeLessThanOrEqual(h);
            expect(lay.panel.width, where).toBeGreaterThanOrEqual(PANEL_MIN);
            expect(hud, where).toBe(true);
          }
          if (lay.top >= 0 && !lay.inFrame) expect(lay.top, where).toBeLessThan(p.y);
          if (lay.bottom >= 0 && !lay.inFrame) expect(lay.bottom, where).toBe(p.y + p.height);
          if (lay.bottom >= 0) expect(lay.bottom, where).toBeLessThan(h);
          if (!hud) expect(lay.top, where).toBe(-1);
        }
      }
    }
  });

  it('a view wide enough for a card in the panel has it in one place for pixels and for glyph cells', () => {
    for (const [w, h] of SIZES) {
      const panel = cardPanel(w, h);
      expect(cardBox(w, h).beside, `${w}×${h}`).toBe(panel !== undefined);
      if (panel === undefined) continue;
      for (const pixels of [true, false]) {
        const lay = splashLayout(w, h, pixels);
        expect(lay.panel, `${w}×${h} pixels=${pixels}`).toEqual(panel);
        // The pond is not under the card.
        expect(lay.pond.x + lay.pond.width, `${w}×${h}`).toBeLessThan(panel.x);
      }
    }
    // The hub's view in a 160×48 window has one, an 80×24 window has not.
    expect(cardPanel(157, 47)).toBeDefined();
    expect(cardPanel(77, 23)).toBeUndefined();
  });

  it('a cell of the pond is where the layout says, for labels and for the eye', () => {
    const lay = splashLayout(120, 40, true);
    const a = cellOrigin(lay, 1, 1);
    const b = cellOrigin(lay, 2, 1);
    expect(b.x - a.x).toBe(lay.s);
    expect(a.x).toBe(lay.pond.x + lay.bank);
    const glyph = splashLayout(80, 24, false);
    const g = cellOrigin(glyph, 1, 1);
    expect(g).toEqual({ x: glyph.pond.x + 1, y: glyph.pond.y + 1 });
    expect(cellOrigin(glyph, 13, 11)).toEqual({ x: glyph.pond.x + 1 + 12 * glyph.cw, y: glyph.pond.y + 1 + 10 * glyph.ch });
  });
});

describe('splash arena renderer', () => {
  for (const [name, state] of ALL) {
    for (const [tier, depth] of [
      [1, 'truecolor'],
      [1, '256'],
      [2, 'truecolor'],
      [1, 'mono'],
      [0, '16'],
      [0, 'mono'],
    ] as const) {
      it(`draws ${name} at every size (G${tier}, ${depth}): every cell painted, the surface well formed`, () => {
        for (const [w, h] of SIZES) {
          for (const mode of ['vs-ai', 'attract'] as const) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            splashArena.render(state, s, ctx(mode));
            expect(s.toText().includes(SENTINEL), `${name} ${w}×${h} ${mode}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage), `${name} ${w}×${h} ${mode}`).toEqual([]);
          }
        }
      });
    }
  }

  it('never changes the state it draws, and draws the same frame for the same state', () => {
    for (const [name, state] of ALL) {
      const hash = hashSplash(state);
      const canon = canonicalHash(state);
      const first = draw(state, 120, 40).toText();
      draw(state, 30, 13, 0, 'mono');
      draw(state, 200, 60, 1, 'truecolor', 'attract');
      splashArena.titleCard!(surface(60, 28), { timeMs: 99, theme: TEST_THEME, reducedMotion: false });
      expect(hashSplash(state), name).toBe(hash);
      expect(canonicalHash(state), name).toBe(canon);
      // Nothing reads the clock: a later frame of the same state is the same picture.
      expect(draw(state, 120, 40, 1, 'truecolor', 'vs-ai', { timeMs: 987_654, frame: 4321 }).toText(), name).toBe(first);
    }
  });

  it('uses pixel art only where the terminal has colour and half blocks', () => {
    expect(canPaintPixels(surface(80, 24))).toBe(true);
    expect(canPaintPixels(surface(80, 24, 1, '256'))).toBe(true);
    expect(canPaintPixels(surface(80, 24, 1, 'mono'))).toBe(false);
    expect(canPaintPixels(surface(80, 24, 0, 'truecolor'))).toBe(false);
    const art = draw(showcase(), 80, 24).toText();
    expect(art).toMatch(/[▀▄]/u);
    const cells = draw(showcase(), 80, 24, 0, '16').toText();
    // An ASCII terminal gets nothing but ASCII.
    expect(/^[\x20-\x7e\n]*$/.test(cells)).toBe(true);
  });

  it('ducks glide between cells in play, and stand still under a card', () => {
    const state = openPond({ seed: 3 });
    place(state, 0, 3, 3);
    tick(state, [IN_RIGHT], 2);
    const d = state.ducks[0]!;
    expect(d.moveT).toBeGreaterThan(0);
    expect(moveProgress(d, 0)).toBeLessThan(moveProgress(d, 0.9));
    expect(moveProgress(d, 0.9)).toBeLessThanOrEqual(1);
    const a = draw(state, 200, 60, 1, 'truecolor', 'vs-ai', { alpha: 0 });
    const b = draw(state, 200, 60, 1, 'truecolor', 'vs-ai', { alpha: 0.9 });
    expect(canonicalHash(a.storage.cells)).not.toBe(canonicalHash(b.storage.cells));
    tick(state, [CMD_PAUSE], 1);
    const p0 = draw(state, 200, 60, 1, 'truecolor', 'vs-ai', { alpha: 0 });
    const p1 = draw(state, 200, 60, 1, 'truecolor', 'vs-ai', { alpha: 0.9 });
    expect(canonicalHash(p0.storage.cells)).toBe(canonicalHash(p1.storage.cells));
  });
});

/** The view's cells at (x, y, w, h) as one string: two frames differ there when these do. */
function cellsOf(s: RootSurface, r: { x: number; y: number; width: number; height: number }): string {
  let out = '';
  for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) out += JSON.stringify(s.cellAt(x, y));
  return out;
}

describe('splash arena: the HUD', () => {
  it('a panel beside the pond has every duck and what the clock stands for, and no list of words', () => {
    for (const [w, h] of [
      [57, 19],
      [80, 24],
      [120, 40],
      [157, 47],
      [200, 60],
    ] as const) {
      const state = showcase();
      state.round = 2;
      const text = draw(state, w, h).toText();
      for (const word of ['Tide in', 'You', 'Bot 2', 'Bot 3', 'Bot 4']) expect(text, `${w}×${h} ${word}`).toContain(word);
      for (const word of ['SPLASH ARENA', 'Controls', 'hold', 'You carry', 'to the tide', 'best of', 'Space', 'swim']) expect(text, `${w}×${h} ${word}`).not.toContain(word);
      // The kick is a key of its own for as long as the duck has it.
      expect(text, `${w}×${h}`).toContain(' E ');
      state.ducks[0]!.kick = 0;
      expect(draw(state, w, h).toText(), `${w}×${h}`).not.toContain(' E ');
    }
  });

  it('the panel’s pictures follow the state: the clock, the seeds, the reach, a win', () => {
    for (const [w, h] of [
      [57, 19],
      [80, 24],
      [120, 40],
      [157, 47],
    ] as const) {
      const lay = splashLayout(w, h, true);
      const of = (change: (s: SplashState) => void): string => {
        const state = openPond();
        state.round = 2;
        change(state);
        return cellsOf(draw(state, w, h), lay.panel!);
      };
      const looks = [
        of(() => undefined),
        of((s) => void (s.tick = 12 * 30)),
        of((s) => void (s.ducks[0]!.cap = 2)),
        of((s) => void (s.ducks[0]!.range = 3)),
        of((s) => void (s.ducks[1]!.wins = 1)),
        of((s) => void (s.ducks[0]!.flippers = 1)),
      ];
      expect(new Set(looks).size, `${w}×${h}`).toBe(looks.length);
    }
  });

  it('a match begins with the keys it takes, once: gone after a few seconds and in later rounds', () => {
    const sizes = [
      [30, 13, 0],
      [44, 18, 0],
      [57, 19, 1],
      [80, 24, 1],
      [157, 47, 1],
    ] as const;
    for (const [w, h, tier] of sizes) {
      const state = openPond();
      state.round = 1;
      state.tick = 0;
      const depth = tier === 0 ? 'mono' : 'truecolor';
      const text = draw(state, w, h, tier, depth).toText();
      for (const word of ['Space', 'swim', 'seed']) expect(text, `${w}×${h} ${word}`).toContain(word);
      expect(text).not.toContain('stop');
      // A duck that keeps swimming after a tap needs the key that stops it.
      const latched = structuredClone(state);
      latched.ducks[0]!.latch = 1;
      if (w >= 44) expect(draw(latched, w, h, tier, depth).toText(), `${w}×${h}`).toMatch(/ X +stop/);
      state.tick = 12 * 20;
      expect(draw(state, w, h, tier, depth).toText(), `${w}×${h}`).not.toContain('Space');
      state.tick = 0;
      state.round = 2;
      expect(draw(state, w, h, tier, depth).toText(), `${w}×${h}`).not.toContain('Space');
    }
  });

  it('at the minimum size the HUD is the frame’s two edges: clock and scores above, what you carry below', () => {
    // Four ducks, the local one carrying everything: the tightest case.
    const show = showcase();
    show.round = 2;
    const four = draw(show, 30, 13, 0, 'mono');
    expect(four.rowText(0)).toMatch(/2:00 1:0 2:0 3:0 4:0/);
    expect(four.rowText(12)).toMatch(/ [o.]{3} \+4 {2}E {2}kick fast/);
    const two = openPond();
    two.round = 2;
    const s = draw(two, 30, 13, 0, 'mono');
    expect(s.rowText(0)).toMatch(/2:00 {2}1 \.\. {2}2 \.\./);
    expect(s.rowText(12)).toMatch(/ o \+2/);
    // One row over a pixel pond where that is all there is.
    expect(draw(show, 44, 18).rowText(0)).toMatch(/2:00/);
    // Rows above and below, in words.
    const rows = draw(show, 60, 28).toText();
    expect(rows).toMatch(/2:00/);
    expect(rows).toMatch(/Seeds [●○]{3} {2}Splash \+4/);
  });

  it('the clock counts down to the tide, then says what to do; Party shows points', () => {
    const state = openPond();
    expect(clockText(state)).toBe('2:00');
    state.tick = 12 * 61;
    expect(clockText(state)).toBe('0:59');
    const tide = tideScene();
    expect(clockText(tide)).toBe('TIDE');
    expect(draw(tide, 120, 40).toText()).toContain('Swim inwards!');
    expect(draw(tide, 44, 18).toText()).toContain('TIDE');
    expect(draw(tide, 30, 13, 0, 'mono').toText()).toContain('TIDE');
    const party = structuredClone(ALL.find(([name]) => name === 'party')![1]);
    party.round = 2;
    party.phase = Phase.Play;
    party.sudden = 0;
    party.ducks[1]!.points = 3;
    const text = draw(party, 120, 40).toText();
    expect(text).toContain('Time left');
    expect(text).toContain('+3');
  });

  it('a duck that is out says so, and in Party when it is back', () => {
    for (const [w, h] of [
      [57, 19],
      [80, 24],
      [120, 40],
      [157, 47],
    ] as const) {
      const state = openPond();
      state.ducks[1]!.alive = 0;
      expect(draw(state, w, h).toText(), `${w}×${h}`).toMatch(/\bout\b/);
      state.ducks[1]!.respawn = 30;
      expect(draw(state, w, h).toText(), `${w}×${h}`).toMatch(w < 60 ? /back 3/ : /back in 3/);
    }
  });

  it('names: the seat’s own name, You for the local player, Bot n for the rest', () => {
    expect(duckNames(3, 0, false, undefined)).toEqual(['You', 'Bot 2', 'Bot 3']);
    expect(duckNames(3, 1, false, [{ kind: 'remote', name: 'Ada' }, { kind: 'local', name: '' }, { kind: 'bot', name: 'Bot' }])).toEqual(['Ada', 'You', 'Bot 3']);
    expect(duckNames(2, 0, true, [{ kind: 'local', name: 'Ada' }])).toEqual(['Bot 1', 'Bot 2']);
    const text = draw(showcase(), 120, 40, 1, 'truecolor', 'vs-ai', { seats: [{ kind: 'local', name: 'Mallory' }, { kind: 'bot', name: 'x', level: 'hard' }] }).toText();
    expect(text).toContain('Mallory');
  });

  it('a preview has no HUD and no cards: the pond, and a line saying who won', () => {
    for (const [name, state] of ALL) {
      const text = draw(state, 60, 28, 1, 'truecolor', 'attract').toText();
      for (const word of ['SPLASH ARENA', 'PAUSED', 'START', 'AGAIN', 'ITEMS', 'Space', 'Tide']) expect(text, `${name}: ${word}`).not.toContain(word);
      expect(text, name).not.toMatch(/\bYou\b/);
    }
    const round = ALL.find(([name]) => name === 'round card')![1];
    expect(draw(round, 60, 28, 1, 'mono', 'attract').toText()).toMatch(/BOT \d WINS/);
    const match = ALL.find(([name]) => name === 'match card')![1];
    expect(draw(match, 44, 24, 1, 'mono', 'attract').toText()).toMatch(/BOT \d WINS/);
  });
});

describe('splash arena: the cards', () => {
  const by = (name: string): SplashState => ALL.find(([n]) => n === name)![1];

  it('every row of the setup card is on the line a click reports for it, at every size', () => {
    const state = by('setup');
    for (const [w, h] of SIZES) {
      if (w < 30 || h < 13) continue;
      for (const [tier, depth] of [
        [1, 'truecolor'],
        [0, 'mono'],
      ] as const) {
        const s = draw(state, w, h, tier, depth);
        const box = cardBox(w, h);
        const where = `${w}×${h} G${tier}`;
        for (let row = 0; row < CARD_ROWS; row++) {
          const y = box.lineY + row * box.step;
          const line = s.rowText(y);
          expect(line, `${where} row ${row}`).toContain(setupLabel(row));
          expect(line, `${where} row ${row}`).toContain(setupValue(state, row));
          // The arrow left of the value is the choice before, the one right of it the next.
          const before = line.indexOf(tier === 0 ? '<' : '‹', box.lineX);
          const after = line.lastIndexOf(tier === 0 ? '>' : '›', box.lineX + box.lineW - 1);
          expect(before, `${where} row ${row}`).toBeGreaterThan(box.lineX);
          expect(lineAt(w, h, before, y), `${where} row ${row}`).toEqual({ line: row, side: 0 });
          expect(lineAt(w, h, after, y), `${where} row ${row}`).toEqual({ line: row, side: 1 });
        }
        const start = s.rowText(box.main.y + (box.main.height >> 1));
        expect(lineAt(w, h, start.indexOf('START'), box.main.y).line, where).toBe(ROW_START);
        expect(lineAt(w, h, start.indexOf('Items'), box.side.y).line, where).toBe(ROW_HOWTO);
      }
    }
  });

  it('the places of a card are inside the view and never on top of each other', () => {
    for (const [w, h] of SIZES) {
      if (w < 30 || h < 13) continue;
      const box = cardBox(w, h);
      const where = `${w}×${h}`;
      expect(box.x + box.w, where).toBeLessThanOrEqual(w);
      expect(box.y + box.h, where).toBeLessThanOrEqual(h);
      expect(box.lineY, where).toBeGreaterThanOrEqual(box.y);
      expect(box.titleY + box.titleRows, where).toBeLessThanOrEqual(box.lineY);
      const last = box.lineY + (CARD_ROWS - 1) * box.step;
      expect(box.noteY, where).toBeGreaterThan(last);
      expect(box.main.y, where).toBeGreaterThan(box.noteY);
      expect(box.main.y + box.main.height, where).toBeLessThanOrEqual(h);
      expect(box.main.x + box.main.width, where).toBeLessThan(box.side.x);
      expect(box.side.x + box.side.width, where).toBeLessThanOrEqual(box.x + box.w);
    }
  });

  it('the row in focus has its keys beside it, and stands out without colour', () => {
    const state = structuredClone(by('setup'));
    const box = cardBox(80, 24);
    const row = (s: RootSurface, k: number): string => s.rowText(box.lineY + k * box.step);
    const start = draw(state, 80, 24, 1, 'mono');
    expect(start.rowText(box.main.y + (box.main.height >> 1))).toMatch(/Enter +START +\? +Items/);
    expect(start.cellAt(box.main.x + 1, box.main.y)!.attrs & Attr.Inverse).toBe(Attr.Inverse);
    state.menuRow = 1;
    const second = draw(state, 80, 24, 1, 'mono');
    expect(row(second, 1)).toMatch(/Bots +← +\S.* → */);
    expect(row(second, 0)).toMatch(/Rivals +‹/);
    expect(second.cellAt(box.main.x + 1, box.main.y)!.attrs & Attr.Inverse).toBe(0);
    expect(second.toText()).not.toContain('Enter');
  });

  it('the pause and match cards: rows on their lines, each with its key, and nothing else to read', () => {
    for (const [w, h] of [
      [30, 13],
      [57, 19],
      [80, 24],
      [157, 47],
      [200, 60],
    ] as const) {
      for (const [tier, depth] of [
        [1, 'truecolor'],
        [0, 'mono'],
      ] as const) {
        const box = cardBox(w, h);
        const where = `${w}×${h} G${tier}`;
        const paused = draw(by('paused'), w, h, tier, depth);
        const labels = [/ P +Go on/, / \? +Items/, / T +Hold to swim/];
        for (let row = 0; row < PAUSE_ROWS; row++) expect(paused.rowText(box.lineY + row * box.step), where).toMatch(labels[row]!);
        const match = draw(by('match card'), w, h, tier, depth);
        const buttons = match.rowText(box.main.y + (box.main.height >> 1));
        expect(buttons, where).toMatch(/AGAIN +.*Setup/);
        expect(lineAt(w, h, buttons.indexOf('AGAIN'), box.main.y).line, where).toBe(matchRowLine(0));
        expect(lineAt(w, h, buttons.indexOf('Setup'), box.side.y).line, where).toBe(matchRowLine(1));
        expect(MATCH_ROWS).toBe(2);
        for (const text of [paused.toText(), match.toText()]) expect(text, where).not.toMatch(/quit|menu|resume/i);
        if (depth === 'mono') {
          expect(paused.toText(), where).toContain('PAUSED');
          expect(match.toText(), where).toMatch(/BOT \d WINS|YOU WIN!/);
        }
      }
    }
    const latched = structuredClone(by('paused'));
    latched.ducks[0]!.latch = 1;
    expect(draw(latched, 80, 24).toText()).toContain('Tap to swim, X stops');
  });

  it('the end of a round says who won, over the pond', () => {
    const text = draw(by('round card'), 80, 24, 1, 'mono').toText();
    expect(text).toContain('BOT 3 WINS');
    expect(text).toContain('First to 2');
    const mine = structuredClone(by('round card'));
    mine.roundWinner = 0;
    expect(draw(mine, 80, 24, 1, 'mono').toText()).toContain('YOU WIN!');
    mine.roundWinner = -1;
    const drawn = draw(mine, 80, 24, 1, 'mono').toText();
    expect(drawn).toContain('A DRAW');
    expect(drawn).toContain('Once more!');
  });

  it('says so when a tie at the tide decided the round, and what decided it', () => {
    const tied = structuredClone(by('round card'));
    tied.phaseT = 20;
    const w = tied.ducks[tied.roundWinner]!;
    const other = tied.ducks[(tied.roundWinner + 1) % tied.ducksN]!;
    w.alive = 0;
    w.outTick = other.outTick = 500;
    w.points = other.points = 0;
    w.reeds = 6;
    other.reeds = 2;
    for (const [cols, rows, tier, depth] of [
      [80, 24, 1, 'truecolor'],
      [157, 47, 1, 'truecolor'],
      [30, 13, 0, 'mono'],
    ] as const) {
      w.points = 0;
      expect(draw(tied, cols, rows, tier, depth).toText()).toContain('More reeds at the tide');
      w.points = 1;
      expect(draw(tied, cols, rows, tier, depth).toText()).toContain('More soaks at the tide');
      expect(draw(by('round card'), cols, rows, tier, depth).toText()).not.toContain('at the tide');
    }
  });

  it('a card has the view to itself: nothing of the panel is left beside or under it', () => {
    for (const name of ['setup', 'paused', 'how to play', 'match card']) {
      for (const [w, h] of [
        [57, 19],
        [80, 24],
        [120, 40],
        [160, 48],
        [200, 60],
      ] as const) {
        for (const [tier, depth] of [
          [1, 'truecolor'],
          [1, 'mono'],
        ] as const) {
          const text = draw(by(name), w, h, tier, depth).toText();
          for (const word of ['Tide in', 'Time left', 'First to', 'back in']) expect(text, `${name} ${w}×${h} ${depth}: ${word}`).not.toContain(word);
        }
      }
    }
  });

  it('the items card has every power-up with a few words, at every size', () => {
    const state = by('how to play');
    for (const [w, h] of SIZES) {
      if (w < 30 || h < 13) continue;
      for (const [tier, depth] of [
        [1, 'truecolor'],
        [0, 'mono'],
      ] as const) {
        const text = draw(state, w, h, tier, depth).toText();
        const where = `${w}×${h} G${tier}`;
        for (let item = 1; item <= 5; item++) expect(text, `${where} ${POWERS[item]}`).toContain(POWERS[item]);
        expect(text, where).toContain('BACK');
        // Among marks each has the mark it has in the pond.
        if (tier === 0) for (let item = 1; item <= 5; item++) expect(text, where).toContain(ITEM_MARK3[item]);
      }
    }
  });

  it('with reduced motion the end of a round, the countdown and the start stand still', () => {
    const states = [by('round card'), by('countdown'), by('match card')].map((s) => structuredClone(s));
    for (const state of states) {
      for (const [w, h] of [
        [80, 24],
        [157, 47],
      ] as const) {
        const at = (phaseT: number, alpha: number): string => {
          const st = structuredClone(state);
          st.phaseT = phaseT;
          return canonicalHash(draw(st, w, h, 1, 'truecolor', 'vs-ai', { reducedMotion: true, alpha }).storage.cells).toString();
        };
        expect(at(1, 0.2), `${w}×${h}`).toBe(at(6, 0.7));
      }
    }
  });

  it('no card of the game shows through the host’s pause menu', () => {
    for (const [name, state] of ALL) {
      const text = draw(state, 120, 40, 1, 'truecolor', 'vs-ai', { quitKey: 'menu', menuOpen: true }).toText();
      for (const word of ['Go on', 'START', 'AGAIN', 'BACK', 'Setup']) expect(text, `${name}: ${word}`).not.toContain(word);
    }
  });

  it('a click outside every line is reported as elsewhere', () => {
    for (const [w, h] of [
      [80, 24],
      [157, 47],
    ] as const) {
      const box = cardBox(w, h);
      expect(lineAt(w, h, box.lineX - 1, box.lineY).line).toBe(PICK_ELSEWHERE);
      expect(lineAt(w, h, box.lineX, box.lineY - 1).line).toBe(PICK_ELSEWHERE);
      expect(lineAt(w, h, box.lineX, box.noteY).line).toBe(PICK_ELSEWHERE);
      expect(lineAt(w, h, box.lineX + box.lineW, box.lineY).line).toBe(PICK_ELSEWHERE);
      expect(lineAt(w, h, box.main.x + box.main.width, box.main.y).line).toBe(PICK_ELSEWHERE);
      expect(lineAt(w, h, box.main.x, box.main.y + box.main.height).line).toBe(PICK_ELSEWHERE);
      expect(lineAt(w, h, box.lineX, box.lineY).line).toBe(0);
    }
    // Rows with air between them: the air is nobody's.
    const airy = cardBox(157, 47);
    expect(airy.step).toBe(2);
    expect(lineAt(157, 47, airy.lineX, airy.lineY + 1).line).toBe(PICK_ELSEWHERE);
  });
});

describe('splash arena reads without colour', () => {
  /** The pond's text rows in glyph cells, without colour. */
  function mono(state: SplashState, w = 80, h = 24, tier: GlyphTier = 1): string {
    return draw(state, w, h, tier, 'mono').toText();
  }

  it('a seed shows the seconds it has left, then ! for its last half second', () => {
    expect(seedMark(FUSE_TICKS, 3)).toBe('(3)');
    expect(seedMark(24, 3)).toBe('(2)');
    expect(seedMark(12, 3)).toBe('(1)');
    expect(seedMark(6, 3)).toBe('(!)');
    expect(seedMark(1, 2)).toBe('o!');
    expect(seedMark(13, 1)).toBe('2');
    const state = openPond();
    place(state, 0, 1, 1);
    place(state, 1, 11, 11);
    plant(state, 3, 5, 0, FUSE_TICKS, 2);
    plant(state, 5, 5, 0, 20, 2);
    plant(state, 7, 5, 0, 10, 2);
    plant(state, 9, 5, 0, 4, 2);
    const text = mono(state);
    for (const mark of ['(3)', '(2)', '(1)', '(!)']) expect(text, mark).toContain(mark);
    // The one about to go is in reverse video as well.
    const s = draw(state, 80, 24, 1, 'mono');
    const lay = splashLayout(80, 24, false);
    const at = markAt(lay, 9, 5);
    expect(s.cellAt(at.x + 1, at.y)!.glyph).toBe('!');
    const hot = structuredClone(state);
    hot.seeds[3]!.fuse = 1;
    const sh = draw(hot, 80, 24, 1, 'mono');
    expect(sh.cellAt(at.x + 1, at.y)!.attrs & Attr.Inverse).toBe(Attr.Inverse);
  });

  it('a burst is a plus of marks that thin out as it fades: * then : then .', () => {
    const state = openPond();
    place(state, 0, 1, 1);
    place(state, 1, 11, 11);
    plant(state, 6, 6, 0, 1, 2);
    tick(state, [], 1);
    const lay = splashLayout(80, 24, false);
    const marksAt = (st: SplashState, gx: number, gy: number): string => {
      const s = draw(st, 80, 24, 1, 'mono');
      const at = cellOrigin(lay, gx, gy);
      return s.rowText(at.y).slice(at.x, at.x + lay.cw);
    };
    for (const [gx, gy] of [
      [6, 6],
      [4, 6],
      [8, 6],
      [6, 4],
      [6, 8],
    ] as const) {
      expect(marksAt(state, gx, gy), `${gx},${gy}`).toBe('*'.repeat(lay.cw));
    }
    expect(marksAt(state, 5, 5)).toBe(' '.repeat(lay.cw));
    expect(marksAt(state, 9, 6)).toBe(' '.repeat(lay.cw));
    tick(state, [], 2);
    expect(marksAt(state, 6, 6)).toBe(':'.repeat(lay.cw));
    tick(state, [], 2);
    expect(marksAt(state, 6, 6)).toBe('.'.repeat(lay.cw));
    tick(state, [], 2);
    expect(marksAt(state, 6, 6)).toBe(' '.repeat(lay.cw));
  });

  it('a chain reads as a ripple: the first cells are fading while the last are fresh', () => {
    const state = chainScene(8);
    const text = mono(state, 120, 40);
    expect(text).toContain('***');
    expect(text).toContain(':::');
    expect(text).toContain('...');
    // The chain's length is written where it ran.
    expect(text).toMatch(/x[2-9]/);
    expect(draw(state, 120, 40).toText()).toMatch(/x[2-9]/);
  });

  it('ducks are their number and the way they face; the local duck is in reverse video; a shield is brackets', () => {
    expect(duckMark(1, 2, false, 3)).toBe('=1>');
    expect(duckMark(2, 4, false, 3)).toBe('<2=');
    expect(duckMark(3, 1, false, 3)).toBe('^3^');
    expect(duckMark(4, 3, false, 3)).toBe('v4v');
    expect(duckMark(1, 2, true, 3)).toBe('[1]');
    expect(duckMark(2, 2, false, 2)).toBe('2>');
    expect(duckMark(3, 2, false, 1)).toBe('3');
    const state = showcase();
    const s = draw(state, 80, 24, 1, 'mono');
    const text = s.toText();
    expect(text).toContain('[1]');
    for (const n of [2, 3, 4]) expect(text, `duck ${n}`).toMatch(new RegExp(`[=<^v]${n}[>=^v]`));
    const lay = splashLayout(80, 24, false);
    const d = state.ducks[0]!;
    const at = markAt(lay, d.x, d.y);
    expect(s.cellAt(at.x + 1, at.y)!.glyph).toBe('1');
    expect(s.cellAt(at.x + 1, at.y)!.attrs & Attr.Inverse).toBe(Attr.Inverse);
    const other = state.ducks[1]!;
    const bt = markAt(lay, other.x, other.y);
    expect(s.cellAt(bt.x + 1, bt.y)!.glyph).toBe('2');
    expect(s.cellAt(bt.x + 1, bt.y)!.attrs & Attr.Inverse).toBe(0);
  });

  it('every power-up has its own mark, at every cell width, and none looks like a seed, a duck or the pond', () => {
    for (const cw of [1, 2, 3]) {
      const marks = [1, 2, 3, 4, 5].map((item) => itemMark(item, cw));
      expect(new Set(marks).size, `cw ${cw}`).toBe(5);
      for (const m of marks) {
        expect(m.length).toBe(cw);
        // Digits are ducks and fuses; * : . are bursts; # ~ _ are stone, deep water and the tide's edge.
        expect(m).not.toMatch(/[0-9!*:.#~_]/);
        // Reeds are a cell of bars and nothing else.
        expect(m).not.toMatch(/^\|+$/);
      }
    }
    expect(ITEM_MARK2).toHaveLength(6);
    const text = mono(showcase());
    for (let item = 1; item <= 5; item++) expect(text, ITEM_MARK3[item]).toContain(ITEM_MARK3[item]);
  });

  it('stones, reeds and deep water are different marks; the cells the tide takes next are dotted', () => {
    const state = tideScene();
    const s = draw(state, 80, 24, 1, 'mono');
    const lay = splashLayout(80, 24, false);
    const glyphOf = (tile: number): string => {
      for (let c = 0; c < state.tiles.length; c++) {
        const gx = c % GRID_W;
        const gy = (c - gx) / GRID_W;
        if (state.tiles[c] !== tile || gx < 1 || gx > POND_W || gy < 1 || gy > POND_H) continue;
        const at = cellOrigin(lay, gx, gy);
        return s.cellAt(at.x, at.y)!.glyph;
      }
      return '';
    };
    expect(glyphOf(Tile.Stone)).toBe('▓');
    expect(glyphOf(Tile.Deep)).toBe('~');
    const reeds = openPond();
    setTile(reeds, 4, 4, Tile.Reed, Item.None);
    const r = draw(reeds, 80, 24, 1, 'mono');
    const at = cellOrigin(lay, 4, 4);
    expect(r.cellAt(at.x, at.y)!.glyph).toBe('|');
    expect(draw(tideScene(), 80, 24, 0, 'mono').toText()).toContain('#');
    // The warning: a water line at the foot of the cells that go under next.
    expect(s.toText()).toMatch(/_{3,}/);
  });

  it('in pixels too the power-ups differ by shape, not only by colour, at every art size', () => {
    for (const k of [0, 1, 2]) {
      const shapes = [1, 2, 3, 4, 5].map((item) => {
        const sp = itemSprite(item, k);
        return `${sp.size}:${Array.from(sp.data, (v) => (v === 0 ? '.' : 'X')).join('')}`;
      });
      expect(new Set(shapes).size, `art size ${k}`).toBe(5);
      expect(SEEDS[k]!.size).toBe(itemSprite(1, k).size);
    }
    // One more seed is drawn as a seed, so what tells it from a live one is the pad it lies on:
    // a power-up's cell has the pad's colour in its corner, a seed's cell has water there.
    const state = openPond();
    place(state, 0, 1, 1);
    place(state, 1, 11, 11);
    state.items[6 * GRID_W + 4] = Item.Seeds;
    plant(state, 8, 6, 0, FUSE_TICKS, 2);
    const lay = splashLayout(200, 60, true);
    const s = draw(state, 200, 60);
    const item = cellOrigin(lay, 4, 6);
    const seed = cellOrigin(lay, 8, 6);
    const water = cellOrigin(lay, 6, 6);
    expect(JSON.stringify(s.cellAt(seed.x, seed.y))).toBe(JSON.stringify(s.cellAt(water.x, water.y)));
    expect(JSON.stringify(s.cellAt(item.x + 1, item.y))).not.toBe(JSON.stringify(s.cellAt(water.x + 1, water.y)));
  });

  it('a duck’s picture turns with it, at every size the art exists for', () => {
    for (const s of [3, 4, 5, 7, 10, 14]) {
      const { faces, size } = duckFor(s);
      expect(size).toBeLessThanOrEqual(s);
      const shapes = [1, 2, 3, 4].map((f) => Array.from(faces[f]!.data).join(''));
      expect(new Set(shapes).size, `size ${s}`).toBeGreaterThanOrEqual(s === 3 ? 2 : 4);
    }
  });

  it('a seed fills with water as its fuse runs down (pixels), so its time shows without the number', () => {
    const lay = splashLayout(200, 60, true);
    const cellsOf = (fuse: number): string => {
      const state = openPond();
      place(state, 0, 1, 1);
      place(state, 1, 11, 11);
      plant(state, 6, 6, 0, fuse, 2);
      const s = draw(state, 200, 60);
      const at = cellOrigin(lay, 6, 6);
      let out = '';
      for (let y = at.y; y < at.y + (lay.s >> 1); y++) for (let x = at.x; x < at.x + lay.s; x++) out += JSON.stringify(s.cellAt(x, y));
      return out;
    };
    const looks = new Set([cellsOf(FUSE_TICKS), cellsOf(20), cellsOf(10), cellsOf(4), cellsOf(1)]);
    expect(looks.size).toBeGreaterThanOrEqual(4);
  });
});

describe('splash arena title card', () => {
  it('shows the pond in mid-round with the name over it, at any slot size and tier', () => {
    for (const [w, h] of SIZES) {
      for (const [tier, depth] of [
        [1, 'truecolor'],
        [0, 'mono'],
      ] as const) {
        const s = surface(w, h, tier, depth);
        s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
        splashArena.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
        const text = s.toText();
        expect(text.includes(SENTINEL), `${w}×${h}`).toBe(false);
        expect(checkSurfaceInvariants(s.storage)).toEqual([]);
        // Large letters where the pond is a picture, words among marks.
        const lay = splashLayout(w, h, tier === 1, false);
        if (lay.pixels && w >= 50) expect(text, `${w}×${h}`).not.toContain('SPLASH');
        else if (w >= 18) expect(text, `${w}×${h}`).toContain('SPLASH ARENA');
        else if (w >= 8) expect(text, `${w}×${h}`).toContain('SPLASH');
        expect(text).not.toMatch(/Tide|You/);
      }
    }
  });

  it('is the same picture every time', () => {
    const a = surface(60, 28);
    const b = surface(60, 28);
    splashArena.titleCard!(a, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
    playOn(showcase(), 5);
    splashArena.titleCard!(b, { timeMs: 5000, theme: TEST_THEME, reducedMotion: true });
    expect(b.toText()).toBe(a.toText());
  });
});

describe('splash arena: what the test scenes hold', () => {
  it('between them the scenes show every phase, every tile and every power-up', () => {
    const phases = new Set(ALL.map(([, s]) => s.phase));
    for (const phase of [Phase.Setup, Phase.Countdown, Phase.Play, Phase.RoundOver, Phase.MatchOver]) expect(phases.has(phase), `phase ${phase}`).toBe(true);
    const show = showcase();
    expect(new Set(Array.from(show.items).filter((v) => v !== 0)).size).toBe(5);
    expect(show.seeds.length).toBeGreaterThanOrEqual(4);
    expect(Array.from(show.wet).some((w) => w > 0)).toBe(true);
    expect(Array.from(tideScene().tiles).filter((t) => t === Tile.Deep).length).toBeGreaterThan(20);
    expect(Array.from(chainScene(8).wet).filter((w) => w > 0).length).toBeGreaterThanOrEqual(15);
  });
});
