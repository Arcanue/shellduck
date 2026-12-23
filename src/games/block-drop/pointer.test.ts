/**
 * Clicks map through the layout the last frame was drawn with: glyph terminals (ASCII, monochrome)
 * and half-block ones place the pond differently in views under 20 rows, and a cropped pond shows a
 * window that follows the piece.
 */

import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, InputEvent, PixelMode, RenderCtx, RootSurface, SeatInput } from '../../engine/contracts/index.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { blockDrop } from './engine.js';
import { ACTION_POINT, INPUT, blockDropInput, isBlockDropInput, pointAt, type BlockDropInput } from './module-keymap.js';
import { aimedRow, drainBlockDrop, initBlockDrop, stepBlockDrop, type BlockDropGame } from './module-state.js';
import { POND_H, POND_W, cellsOf } from './rules.js';
import { cameraFocus, cameraRow, cellRect, drawnMode, inRect, pondLayout } from './surface-layout.js';

const at = (input: BlockDropInput): SeatInput<BlockDropInput>[] => [{ player: 0, input }];

function surface(width: number, height: number, glyphTier: GlyphTier, colorDepth: ColorDepth): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

const ctx: RenderCtx = { timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'solo' };

/** A run with a T-like piece (kind 2) at row `y`, column 4. */
function withPiece(y: number): BlockDropGame {
  const st = initBlockDrop(3, { mode: 'solo' });
  stepBlockDrop(st, at(INPUT.go));
  drainBlockDrop(st);
  st.rules.piece = { kind: 2, rot: 0, x: 4, y };
  return st;
}

function click(st: BlockDropGame, x: number, y: number, w: number, h: number): BlockDropInput | null {
  const ev = { type: 'mouse', action: 'down', button: 'left', x, y, mods: 0, time: 0 } as InputEvent;
  return blockDropInput(ev, { actions: [ACTION_POINT], view: { width: w, height: h } });
}

describe('block-drop clicks on every layout', () => {
  it('a click on any drawn pond cell aims at a pond row drawn in that same text cell', () => {
    const sizes: (readonly [number, number])[] = [];
    for (const w of [24, 30, 44, 60, 80]) for (const h of [5, 7, 9, 11, 14, 17, 18, 19, 20, 23, 29, 40, 47]) sizes.push([w, h]);
    let cropped = 0;
    for (const half of [true, false]) {
      for (const [w, h] of sizes) {
        const lay = pondLayout(w, h, half);
        if (lay.crop) cropped++;
        for (const py of [0, 7, 14]) {
          const piece = { kind: 2, rot: 0, x: 4, y: py };
          const cam = cameraRow(lay, cameraFocus(piece));
          for (let y = cam; y < cam + lay.visH; y++) {
            for (let x = 0; x < POND_W; x++) {
              const r = cellRect(lay, x, y, cam);
              const input = pointAt(r.x, r.y, w, h, half);
              const label = `${half ? 'half' : 'glyph'} ${w}x${h} piece@${py} cell ${x},${y}`;
              expect(input.kind, label).toBe('aim');
              if (input.kind !== 'aim') continue;
              expect(isBlockDropInput(input), label).toBe(true);
              expect(input.col, label).toBe(x);
              const row = aimedRow(input, piece);
              expect(row, label).toBeGreaterThanOrEqual(0);
              expect(inRect(cellRect(lay, x, row, cam), r.x, r.y), label).toBe(true);
            }
          }
        }
      }
    }
    expect(cropped).toBeGreaterThan(4);
  });

  it('maps with the layout the last frame was drawn in', () => {
    const st = withPiece(2);
    blockDrop.render(st, surface(60, 19, 0, 'mono'), ctx);
    expect(drawnMode()).toBe(false);
    blockDrop.render(st, surface(60, 19, 1, 'truecolor'), ctx);
    expect(drawnMode()).toBe(true);
  });

  for (const [w, h, label] of [
    [60, 29, 'a whole glyph pond beside a larger half-block one'],
    [30, 11, 'a cropped glyph pond'],
    [44, 14, 'a glyph pond cropped to twelve rows'],
  ] as const) {
    it(`on an ASCII terminal at ${w}x${h} (${label}) a click on the piece turns it`, () => {
      const st = withPiece(3);
      blockDrop.render(st, surface(w, h, 0, 'mono'), ctx);
      const lay = pondLayout(w, h, false);
      // The layouts this test is about really differ from the half-block one.
      const halfLay = pondLayout(w, h, true);
      expect(lay.pond.x !== halfLay.pond.x || lay.pond.height !== halfLay.pond.height || lay.crop !== halfLay.crop).toBe(true);
      const cam = cameraRow(lay, cameraFocus(st.rules.piece));
      const cell = cellsOf(st.rules.piece!)[1]!;
      const r = cellRect(lay, cell.x, cell.y, cam);
      const before = { ...st.rules.piece! };
      const dealt = st.rules.dealt;
      const input = click(st, r.x, r.y, w, h);
      expect(input).not.toBeNull();
      stepBlockDrop(st, at(input!));
      expect(st.rules.dealt).toBe(dealt);
      expect(st.rules.piece!.rot).toBe((before.rot + 1) % 4);
    });

    it(`on an ASCII terminal at ${w}x${h} a click at the pond's lowest drawn row steers and drops there`, () => {
      const st = withPiece(3);
      blockDrop.render(st, surface(w, h, 0, 'mono'), ctx);
      const lay = pondLayout(w, h, false);
      const cam = cameraRow(lay, cameraFocus(st.rules.piece));
      const lowest = cam + lay.visH - 1;
      const r = cellRect(lay, 9, lowest, cam);
      const dealt = st.rules.dealt;
      const input = click(st, r.x, r.y, w, h)!;
      stepBlockDrop(st, at(input));
      // The pond is empty, so the piece lands on the floor: the click drops it only when the floor is
      // drawn (no crop, or the window reaches it); either way it steered to column 9.
      if (lowest === POND_H - 1) {
        expect(st.rules.dealt).toBe(dealt + 1);
        expect(st.rules.board.some((v, i) => v !== 0 && i % POND_W === 9)).toBe(true);
      } else {
        expect(st.rules.dealt).toBe(dealt);
        const xs = cellsOf(st.rules.piece!).map((c) => c.x);
        expect(Math.floor((Math.min(...xs) + Math.max(...xs)) / 2)).toBe(9);
      }
    });
  }

  it('a press on an edge column still drops a piece too wide to centre there', () => {
    for (const col of [0, POND_W - 1]) {
      const st = withPiece(3);
      const dealt = st.rules.dealt;
      stepBlockDrop(st, at({ kind: 'aim', col, row: POND_H - 1 }));
      expect(st.rules.dealt, `col ${col}`).toBe(dealt + 1);
    }
  });

  it('rejects windowed aims that do not fit the pond', () => {
    expect(isBlockDropInput({ kind: 'aim', col: 3, row: 4, win: 9 })).toBe(true);
    expect(isBlockDropInput({ kind: 'aim', col: 3, row: -1, win: 9 })).toBe(true);
    expect(isBlockDropInput({ kind: 'aim', col: 3, row: 9, win: 9 })).toBe(false);
    expect(isBlockDropInput({ kind: 'aim', col: 3, row: 2, win: 0 })).toBe(false);
    expect(isBlockDropInput({ kind: 'aim', col: 3, row: 2, win: POND_H + 1 })).toBe(false);
    expect(isBlockDropInput({ kind: 'aim', col: 3, row: 2, win: 2.5 })).toBe(false);
  });
});
