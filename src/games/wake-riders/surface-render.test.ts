import { describe, expect, it } from 'vitest';

import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR } from '../../engine/contracts/index.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { ARENAS, GRID_H, GRID_W } from './arena.js';
import { wakeRiders } from './engine.js';
import { hashWake } from './module-save.js';
import { CARD_MOVES, PHASE_RACE, arenaOf } from './module-state.js';
import { wakePalette } from './palette.js';
import { copyOf, shownStates, type Shown } from './render-states.js';
import { setupCard } from './menu.js';
import { riderSprite } from './sprites.js';
import { cellToView, edgeX, edgeY, wakeLayout } from './surface-layout.js';

const SENTINEL = '¤';

/** Play views of 80×24, 120×40, 160×48 and 200×60 windows, the game's smallest, previews, and nonsense. */
const SIZES: readonly (readonly [number, number])[] = [
  [56, 18],
  [57, 19],
  [77, 23],
  [117, 39],
  [157, 47],
  [197, 59],
  [60, 28],
  [44, 18],
  [30, 11],
  [12, 5],
  [1, 1],
];

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

function ctx(mode: RenderCtx['mode'] = 'vs-ai', over: Partial<RenderCtx> = {}): RenderCtx {
  return { timeMs: 1234, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, quitKey: 'menu', ...over };
}

const ALL: readonly Shown[] = shownStates();
const stateOf = (name: string): Shown => ALL.find((s) => s[0] === name)!;

/** The view drawn as text. */
function textOf(name: string, width: number, height: number, tier: GlyphTier = 1, depth: ColorDepth = 'truecolor', over: Partial<RenderCtx> = {}): string {
  const [, state, mode] = stateOf(name);
  const view = surface(width, height, tier, depth);
  wakeRiders.render(state, view, ctx(mode, over));
  return view.toText();
}

describe('wake riders layout', () => {
  const open = ARENAS[0]!.bounds;

  it('fills the view: the pond reaches two sides of it, with a pixel of bank where there is room', () => {
    expect(wakeLayout(57, 19, true, open)).toMatchObject({ scale: 1, half: true, hudRows: 1 });
    for (const [w, h, scale, hud] of [
      [77, 23, 1.31, 1],
      [117, 39, 2.05, 3],
      [157, 47, 2.69, 3],
      [197, 59, 3.44, 3],
    ] as const) {
      const lay = wakeLayout(w, h, true, open);
      expect(lay.scale, `${w}×${h}`).toBeCloseTo(scale, 1);
      expect(lay.hudRows, `${w}×${h}`).toBe(hud);
      // What is left over is less than a pond cell and the bank on both sides, one way or the other.
      const spareX = w - lay.visW * lay.scale;
      const spareY = (h - hud) * 2 - lay.visH * lay.scale;
      expect(Math.min(spareX, spareY), `${w}×${h}`).toBeLessThanOrEqual(2.01);
      expect(Math.min(spareX, spareY), `${w}×${h}`).toBeGreaterThanOrEqual(1.99);
    }
    // Glyphs: two columns a cell where they fit, else two pond rows per terminal row.
    expect(wakeLayout(117, 39, false, open).k).toBe(2);
    expect(wakeLayout(77, 23, false, open).k).toBe(1);
    // A preview has no HUD to keep room for.
    expect(wakeLayout(77, 23, true, open, false).hudRows).toBe(0);
  });

  it('cells tile the water without gaps at every scale', () => {
    for (let w = 57; w <= 260; w += 7) {
      for (let h = 18; h <= 80; h += 5) {
        const lay = wakeLayout(w, h, true, open);
        for (let x = 0; x < GRID_W; x++) expect(edgeX(lay, x + 1) - edgeX(lay, x), `${w}×${h} column ${x}`).toBeGreaterThanOrEqual(1);
        for (let y = 0; y < GRID_H; y++) expect(edgeY(lay, y + 1) - edgeY(lay, y), `${w}×${h} row ${y}`).toBeGreaterThanOrEqual(1);
        expect(edgeX(lay, 0)).toBeGreaterThanOrEqual(0);
        expect(edgeX(lay, GRID_W)).toBeLessThanOrEqual(w);
        expect(edgeY(lay, 0)).toBeGreaterThanOrEqual(lay.hudRows * 2);
        expect(edgeY(lay, GRID_H)).toBeLessThanOrEqual(h * 2);
      }
    }
  });

  it('shows the whole pond at the smallest size the game takes, on every pond', () => {
    const { minCols, minRows } = wakeRiders.meta;
    for (const arena of ARENAS) {
      for (const half of [true, false]) {
        const lay = wakeLayout(minCols!, minRows!, half, arena.bounds);
        // A place for the HUD, too.
        expect(half ? lay.hudRows : lay.frame, `${arena.id} ${half}`).toBeTruthy();
        expect(lay.visW).toBe(arena.bounds.w);
        expect(lay.visH).toBe(arena.bounds.h);
      }
    }
  });

  it('keeps the bank, the board and every pond cell inside the view', () => {
    for (const arena of ARENAS) {
      for (const [w, h] of SIZES) {
        for (const half of [true, false]) {
          const lay = wakeLayout(w, h, half, arena.bounds);
          const b = lay.board;
          const where = `${arena.id} ${w}×${h} ${half ? 'pixels' : 'glyphs'}`;
          expect(b.x, where).toBeGreaterThanOrEqual(0);
          expect(b.y, where).toBeGreaterThanOrEqual(0);
          expect(b.x + b.width, where).toBeLessThanOrEqual(Math.max(w, 1));
          expect(b.y + b.height, where).toBeLessThanOrEqual(Math.max(h, 1));
          if (lay.frame !== undefined) {
            expect(lay.frame.x).toBeGreaterThanOrEqual(0);
            expect(lay.frame.y).toBeGreaterThanOrEqual(0);
            expect(lay.frame.x + lay.frame.width).toBeLessThanOrEqual(w);
            expect(lay.frame.y + lay.frame.height).toBeLessThanOrEqual(h);
          }
          let shown = 0;
          for (let y = 0; y < GRID_H; y++) {
            for (let x = 0; x < GRID_W; x++) {
              const at = cellToView(lay, x, y);
              if (at === undefined) continue;
              shown++;
              expect(at.x >= b.x && at.x < b.x + b.width && at.y >= b.y && at.y < b.y + b.height, `${where} (${x},${y})`).toBe(true);
            }
          }
          expect(shown, where).toBe(lay.visW * lay.visH);
          // A view too small for the pond shows the middle of it.
          if (lay.visW < arena.bounds.w) {
            expect(lay.camX - arena.bounds.x).toBe(Math.floor((arena.bounds.w - lay.visW) / 2));
          }
        }
      }
    }
  });
});

describe('wake riders renderer', () => {
  for (const [name, state, mode] of ALL) {
    for (const tier of [0, 1, 2] as const) {
      for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
        if (tier === 2 && depth !== 'truecolor') continue;
        it(`draws ${name} at every size (G${tier}, ${depth}) without leaving gaps or breaking the surface`, () => {
          for (const [w, h] of SIZES) {
            for (const menuOpen of [false, true]) {
              const s = surface(w, h, tier, depth);
              s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
              wakeRiders.render(state, s, ctx(mode, { menuOpen }));
              expect(s.toText().includes(SENTINEL), `${name} ${w}×${h}`).toBe(false);
              expect(checkSurfaceInvariants(s.storage)).toEqual([]);
            }
          }
        });
      }
    }
  }

  it('never changes the state it draws, and draws a state the same way twice', () => {
    for (const [name, state, mode] of ALL) {
      const before = hashWake(state);
      const a = surface(117, 39);
      const b = surface(117, 39);
      wakeRiders.render(state, a, ctx(mode));
      wakeRiders.render(state, surface(44, 18, 0, 'mono'), ctx(mode));
      wakeRiders.render(state, b, ctx(mode));
      expect(hashWake(state), name).toBe(before);
      for (let y = 0; y < 39; y++) for (let x = 0; x < 117; x++) expect(a.cellAt(x, y), `${name} ${x},${y}`).toEqual(b.cellAt(x, y));
    }
  });

  it('holds still when motion is reduced: time does not change the picture', () => {
    const [, state, mode] = stateOf('race');
    const a = surface(117, 39);
    const b = surface(117, 39);
    wakeRiders.render(state, a, ctx(mode, { reducedMotion: true, timeMs: 0 }));
    wakeRiders.render(state, b, ctx(mode, { reducedMotion: true, timeMs: 5321 }));
    expect(a.toText()).toBe(b.toText());
    for (let y = 0; y < 39; y++) for (let x = 0; x < 117; x++) expect(a.cellAt(x, y)).toEqual(b.cellAt(x, y));
  });

  it('puts every rider afloat on the pond in its own colour (pixels)', () => {
    for (const [w, h] of [
      [77, 23],
      [117, 39],
      [197, 59],
    ] as const) {
      const [, state, mode] = stateOf('race');
      const view = surface(w, h);
      wakeRiders.render(state, view, ctx(mode));
      const lay = wakeLayout(w, h, true, arenaOf(state).bounds);
      const pal = wakePalette(TEST_THEME, 0);
      for (let i = 0; i < state.riders; i++) {
        const r = state.r[i]!;
        expect(r.alive).toBe(true);
        // Its hull colour shows (as ink or as paper) around the cell it is entering, no farther away
        // than its picture is large.
        const at = cellToView(lay, r.x, r.y)!;
        const { sprite, times } = riderSprite(r.dir, lay.scale);
        const reach = Math.max(sprite.width, sprite.height) * times + Math.ceil(lay.scale) + 1;
        const cells: string[] = [];
        for (let y = lay.hudRows; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const cell = view.cellAt(x, y)!;
            if (cell.fg === pal.hull[i] || cell.bg === pal.hull[i]) cells.push(`${x},${y}`);
          }
        }
        expect(cells.length, `rider ${i + 1} at ${w}×${h}`).toBeGreaterThan(0);
        for (const cell of cells) {
          const [x, y] = cell.split(',').map(Number) as [number, number];
          expect(Math.abs(x - at.x), `rider ${i + 1} column ${x}`).toBeLessThanOrEqual(reach);
          expect(Math.abs(y - at.y) * 2, `rider ${i + 1} row ${y}`).toBeLessThanOrEqual(reach + 1);
        }
      }
      // A rider that is out is not on the pond.
      const gone = copyOf(state);
      gone.r[1]!.alive = false;
      const after = surface(w, h);
      wakeRiders.render(gone, after, ctx(mode));
      for (let y = lay.hudRows; y < h; y++) for (let x = 0; x < w; x++) expect(after.cellAt(x, y)!.fg === pal.hull[1] || after.cellAt(x, y)!.bg === pal.hull[1]).toBe(false);
    }
  });

  it('shows riders as numbers where there is no colour or no block glyph, the local one first', () => {
    for (const [tier, depth] of [
      [1, 'mono'],
      [0, 'mono'],
      [0, '256'],
    ] as const) {
      for (const [w, h] of [
        [77, 23],
        [117, 39],
      ] as const) {
        const [, state, mode] = stateOf('race');
        const view = surface(w, h, tier, depth);
        wakeRiders.render(state, view, ctx(mode));
        const lay = wakeLayout(w, h, false, arenaOf(state).bounds);
        const b = lay.board;
        let pond = '';
        for (let y = b.y; y < b.y + b.height; y++) pond += view.rowText(y).slice(b.x, b.x + b.width);
        for (let i = 0; i < state.riders; i++) expect(pond.includes(String(i + 1)), `rider ${i + 1}, G${tier} ${depth} ${w}×${h}`).toBe(true);
        // The HUD names them by the same numbers.
        expect(view.rowText(lay.frame!.y)).toMatch(/1 You 0 .* 2 Bot 1 0 /);
      }
    }
  });

  it('says what each screen is for, and which key goes on', () => {
    for (const depth of ['truecolor', 'mono'] as const) {
      const text = (name: string, w: number, h: number): string => textOf(name, w, h, 1, depth);
      for (const [w, h] of [[57, 19], [77, 23], [157, 47]] as const) {
        const setup = text('setup card', w, h);
        for (const word of ['Rivals', 'Skill', 'Pond', 'First to', ' Space  Start ', ' ↑ ↓ ']) expect(setup, word).toContain(word);
        for (const chip of ['Tour', 'Open', 'Isles', 'Narrows', 'Stones', 'Puddle', 'Easy', 'Normal', 'Hard']) expect(setup, chip).toContain(chip);

        const count = text('countdown', w, h);
        expect(count).toMatch(/Round 1: /);
        expect(count).toContain(' YOU ');
        // The keys, once: before the first round and never again.
        expect(count).toMatch(/← ↑ ↓ → {2}steer {3}Space {2}boost/);
        for (const name of ['race', 'race with reeds', 'round end', 'match end']) expect(text(name, w, h), name).not.toMatch(/steer|boost/);

        const paused = text('paused', w, h);
        expect(paused).toMatch(/ P {2}Go on/);
        expect(paused).toMatch(/steer/);

        const roundEnd = text('round end', w, h);
        expect(roundEnd).toMatch(/You take round 1!|takes round 1/);
        expect(roundEnd).toMatch(/ Space {2}Next round/);

        const matchEnd = text('match end', w, h);
        expect(matchEnd).toMatch(/ Space {2,}Play again/);
        expect(matchEnd).toMatch(/ → {2,}Change setup/);
        // Quitting is the host's business.
        for (const [name] of ALL) expect(text(name, w, h), name).not.toMatch(/quit|menu/i);
      }
      expect(text('thrown, watching', 117, 39)).toMatch(/You hit the bank {2}» 3x/);
    }
    expect(textOf('setup card', 77, 23, 1, 'mono')).toContain('W A K E   R I D E R S');
    expect(textOf('match end', 77, 23, 1, 'mono')).toMatch(/YOU WIN!|WINS/);
  });

  it('a small HUD is one row: riders and their rounds, the goal or the reeds, the tank', () => {
    const [, state, mode] = stateOf('race');
    const two = copyOf(state);
    two.riders = 2;
    const row = (s: typeof state, w: number): string => {
      const view = surface(w, 23);
      wakeRiders.render(s, view, ctx(mode));
      return view.rowText(0);
    };
    expect(row(two, 77)).toMatch(/^ ■ You 0 {2}■ Bot 1 0 {2}to 2 +Boost █+/);
    // Four riders in a narrow view: the marks and the numbers.
    expect(row(state, 57)).toMatch(/^ ■ \d {2}■ \d {2}■ \d {2}■ \d {2}(to 2)? +Boost/);
    const [, reeds] = stateOf('race with reeds');
    expect(row(reeds, 77)).toMatch(/Reeds \d+s {2}Boost/);
  });

  it('a large HUD is pictures: a duck and a pip per round for every rider, and the tank', () => {
    const [, state, mode] = stateOf('race');
    const strip = (s: typeof state): string => {
      const view = surface(157, 47);
      wakeRiders.render(s, view, ctx(mode));
      let out = '';
      for (let y = 0; y < 3; y++) for (let x = 0; x < 157; x++) out += `${view.cellAt(x, y)!.fg},${view.cellAt(x, y)!.bg};`;
      return out;
    };
    const base = strip(state);
    for (const change of [(s: typeof state) => (s.r[1]!.points = 1), (s: typeof state) => (s.r[0]!.fuel = 20), (s: typeof state) => (s.r[2]!.alive = false)]) {
      const other = copyOf(state);
      change(other);
      expect(strip(other)).not.toBe(base);
    }
    // Every rider's name at every size and goal the big strip can meet, none over another or the tank.
    for (const w of [100, 117, 157, 197]) {
      for (const target of [2, 3, 5]) {
        for (const riders of [2, 3, 4]) {
          const s = copyOf(state);
          s.riders = riders;
          s.target = target;
          const view = surface(w, 40);
          wakeRiders.render(s, view, ctx(mode));
          const top = view.rowText(0);
          expect(top, `${w} ${target} ${riders}`).toMatch(/Boost/);
          expect(top.indexOf('Boost')).toBe(w - (w >= 140 ? 28 : 20));
          if (top.includes('You')) for (let i = 1; i < riders; i++) expect(top, `${w} ${target} ${riders}`).toMatch(new RegExp(`Bot ${i} `));
        }
      }
    }
  });

  it('fits every word of every card at the smallest size, in ASCII too', () => {
    const { minCols, minRows } = wakeRiders.meta;
    const setup = textOf('setup card', minCols!, minRows!, 0, 'mono');
    for (const word of ['W A K E   R I D E R S', 'Rivals', 'Easy', 'Normal', 'Hard', 'Tour', 'Open', 'Isles', 'Narrows', 'Stones', 'Puddle', 'First to', 'Start', ' ^ v ']) expect(setup, word).toContain(word);
    const end = textOf('match end', minCols!, minRows!, 0, 'mono');
    for (const word of ['WIN', 'Play again', 'Change setup', 'Space']) expect(end, word).toContain(word);
    expect(textOf('countdown', minCols!, minRows!, 0, 'mono')).toContain(' < ^ v >  steer ');
    // ASCII only: nothing outside the printable range at glyph tier 0.
    for (const [name] of ALL) expect(textOf(name, minCols!, minRows!, 0, 'mono'), name).toMatch(/^[\x20-\x7e\n]*$/);
  });

  it('the keys that change a row stand at its ends, and move with the cursor', () => {
    const [, state, mode] = stateOf('setup card');
    for (const [w, h] of [[57, 19], [77, 23], [157, 47]] as const) {
      const card = setupCard(w, h);
      for (const row of card.rows) {
        const s = copyOf(state);
        s.cursor = row.row;
        const view = surface(w, h);
        wakeRiders.render(s, view, ctx(mode));
        for (const other of card.rows) {
          // In the narrow view the ponds take two lines.
          const text = [...new Set(other.chips.map((c) => c.y))].map((y) => view.rowText(y)).join('');
          expect(text.includes('←') && text.includes('→'), `${w}×${h} row ${other.row}`).toBe(other.row === row.row);
          for (const chip of other.chips) expect(view.rowText(chip.y).slice(chip.x, chip.x + chip.width)).toBe(` ${chip.text} `);
        }
      }
    }
  });

  it('each choice of the setup card is a chip of its own, with card between it and the next', () => {
    const [, state, mode] = stateOf('setup card');
    for (const [w, h] of [[56, 18], [57, 19], [77, 23], [157, 47]] as const) {
      const view = surface(w, h);
      wakeRiders.render(copyOf(state), view, ctx(mode));
      const card = setupCard(w, h);
      const ground = view.cellAt(card.x + 1, card.rows[0]!.y)!.bg;
      for (const row of card.rows) {
        for (const chip of row.chips) {
          for (let x = chip.x; x < chip.x + chip.width; x++) expect(view.cellAt(x, chip.y)!.bg, `${w}×${h} ${chip.text}`).not.toBe(ground);
          for (const x of [chip.x - 1, chip.x + chip.width]) expect(view.cellAt(x, chip.y)!.bg, `${w}×${h} beside ${chip.text}`).toBe(ground);
        }
      }
    }
  });

  it("leaves the middle to the host's pause menu, and shows no card in a preview", () => {
    for (const name of ['setup card', 'paused', 'match end', 'countdown', 'round end']) {
      for (const depth of ['truecolor', 'mono'] as const) {
        const under = textOf(name, 77, 23, 1, depth, { menuOpen: true });
        for (const word of ['W A K E', 'PAUSED', 'WINS', 'YOU', 'Space', 'Start', 'Play again']) expect(under, `${name}: ${word}`).not.toContain(word);
      }
    }
    const preview = textOf('attract', 60, 28);
    for (const word of ['PAUSED', 'Space', 'YOU', 'Boost']) expect(preview).not.toContain(word);
  });

  it('with reduced motion a card stands where it ends from its first frame', () => {
    for (const name of ['setup card', 'match end', 'round end'] as const) {
      const [, state, mode] = stateOf(name);
      const at = (t: number): string => {
        const s = copyOf(state);
        s.t = t;
        const view = surface(157, 47);
        wakeRiders.render(s, view, ctx(mode, { reducedMotion: true }));
        let out = view.toText();
        for (let y = 0; y < 47; y++) for (let x = 0; x < 157; x++) out += view.cellAt(x, y)!.bg;
        return out;
      };
      expect(at(40), name).toBe(at(90));
    }
    // With motion they move, and are done before the host may rest.
    const [, end, mode] = stateOf('match end');
    const drawn = (t: number): number[] => {
      const s = copyOf(end);
      s.t = t;
      const view = surface(157, 47);
      wakeRiders.render(s, view, ctx(mode));
      return Array.from({ length: 47 * 157 }, (_, i) => view.cellAt(i % 157, Math.floor(i / 157))!.bg);
    };
    expect(drawn(4)).not.toEqual(drawn(30));
    expect(drawn(CARD_MOVES + 1)).toEqual(drawn(CARD_MOVES + 200));
  });

  it('names the riders from the seats when the host knows them', () => {
    const [, state, mode] = stateOf('race');
    const view = surface(117, 39);
    wakeRiders.render(state, view, ctx(mode, { seats: [{ kind: 'local', name: 'Mallory' }] }));
    const top = view.toText();
    expect(top).toContain('You');
    expect(top).toContain('Bot 1');
    // A watcher (no seat of their own) sees every name.
    const watch = surface(117, 39);
    wakeRiders.render(state, watch, ctx(mode, { player: -1, seats: [{ kind: 'local', name: 'Mallory' }] }));
    expect(watch.toText()).toContain('Mallory');
    expect(watch.toText()).not.toContain('Boost');
  });

  it('shows the tank emptying and the reeds on the pond', () => {
    const [, state, mode] = stateOf('race');
    const full = copyOf(state);
    full.r[0]!.fuel = 120;
    const dry = copyOf(state);
    dry.r[0]!.fuel = 0;
    dry.r[0]!.spent = true;
    const row = (s: typeof state): string => {
      const view = surface(77, 23, 0, 'mono');
      wakeRiders.render(s, view, ctx(mode));
      const lay = wakeLayout(77, 23, false, arenaOf(s).bounds);
      return view.rowText(lay.frame!.y + lay.frame!.height - 1);
    };
    expect(row(full)).not.toBe(row(dry));
    expect(row(full)).toContain('Boost');

    // Reeds: a pond with two rings closed draws differently from the same pond without them.
    const [, reeds] = stateOf('race with reeds');
    expect(reeds.phase).toBe(PHASE_RACE);
    expect(reeds.rings).toBeGreaterThanOrEqual(2);
    const clear = copyOf(reeds);
    clear.rings = 0;
    const a = surface(117, 39);
    const b = surface(117, 39);
    wakeRiders.render(reeds, a, ctx('vs-ai'));
    wakeRiders.render(clear, b, ctx('vs-ai'));
    let differ = 0;
    for (let y = 0; y < 39; y++) for (let x = 0; x < 117; x++) if (a.cellAt(x, y)!.bg !== b.cellAt(x, y)!.bg || a.cellAt(x, y)!.fg !== b.cellAt(x, y)!.fg) differ++;
    expect(differ).toBeGreaterThan(200);
  });

  it('draws a title card with the name on it at every preview size', () => {
    for (const [w, h] of SIZES) {
      for (const [tier, depth] of [
        [1, 'truecolor'],
        [0, 'mono'],
      ] as const) {
        const view = surface(w, h, tier, depth);
        view.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
        wakeRiders.titleCard!(view, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
        expect(view.toText().includes(SENTINEL)).toBe(false);
        expect(checkSurfaceInvariants(view.storage)).toEqual([]);
        // Where there are pixels the name is drawn in them.
        if (w >= 30 && h >= 11 && depth === 'mono') expect(view.toText().replace(/ /g, ''), `${w}×${h}`).toContain('WAKERIDERS');
        if (w >= 60 && h >= 11 && depth === 'truecolor') {
          const gold = wakePalette(TEST_THEME, 0).goBg;
          let cells = 0;
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (view.cellAt(x, y)!.fg === gold || view.cellAt(x, y)!.bg === gold) cells++;
          expect(cells, `${w}×${h}`).toBeGreaterThan(30);
        }
      }
    }
  });
});
