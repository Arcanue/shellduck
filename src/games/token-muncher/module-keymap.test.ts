import { describe, expect, it } from 'vitest';
import type { InputEvent } from '../../engine/contracts/index.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { tokenMuncher } from './engine.js';
import { ACTION_QUIT, TOKEN_MUNCHER_KEYMAP, clickInput, isTmInput, type TmInput } from './module-keymap.js';
import { MAZE_H, MAZE_W, boardSize, cameraFor, cellOf, tileUnder, tmLayout, type TmMode } from './surface-layout.js';

const VIEW = { width: 157, height: 47 };

function feed(ev: InputEvent, view: { width: number; height: number } = VIEW): TmInput | null {
  const tracker = fakeTracker([TOKEN_MUNCHER_KEYMAP]);
  return tokenMuncher.input(ev, { actions: tracker.feed(ev), view } as never);
}

describe('token-muncher keys', () => {
  it('steers with arrows, WASD by position and vi keys', () => {
    expect(feed(key('up'))).toEqual({ kind: 'dir', dir: 'up' });
    expect(feed(key('down'))).toEqual({ kind: 'dir', dir: 'down' });
    expect(feed(key('left'))).toEqual({ kind: 'dir', dir: 'left' });
    expect(feed(key('right'))).toEqual({ kind: 'dir', dir: 'right' });
    expect(feed(key('z', { code: 'w' }))).toEqual({ kind: 'dir', dir: 'up' });
    expect(feed(key('s'))).toEqual({ kind: 'dir', dir: 'down' });
    expect(feed(key('a'))).toEqual({ kind: 'dir', dir: 'left' });
    expect(feed(key('d'))).toEqual({ kind: 'dir', dir: 'right' });
    expect(feed(key('k'))).toEqual({ kind: 'dir', dir: 'up' });
    expect(feed(key('j'))).toEqual({ kind: 'dir', dir: 'down' });
    expect(feed(key('h'))).toEqual({ kind: 'dir', dir: 'left' });
    expect(feed(key('l'))).toEqual({ kind: 'dir', dir: 'right' });
  });

  it('maps Enter and Space to go, P to pause, R to restart, and leaves Q to the host', () => {
    expect(feed(key('enter'))).toEqual({ kind: 'go' });
    expect(feed(key('space'))).toEqual({ kind: 'go' });
    expect(feed(key('p'))).toEqual({ kind: 'pause' });
    expect(feed(key('r'))).toEqual({ kind: 'restart' });
    expect(feed(key('q'))).toBeNull();
    expect(feed(key('x'))).toBeNull();
    expect(TOKEN_MUNCHER_KEYMAP.bindings.find((b) => b.action === ACTION_QUIT)).toBeDefined();
  });

  it('validates inputs from untrusted replays', () => {
    expect(isTmInput({ kind: 'dir', dir: 'up' })).toBe(true);
    expect(isTmInput({ kind: 'goto', x: 0, y: 0 })).toBe(true);
    expect(isTmInput({ kind: 'goto', x: MAZE_W - 1, y: MAZE_H - 1 })).toBe(true);
    expect(isTmInput({ kind: 'go' })).toBe(true);
    expect(isTmInput({ kind: 'pause' })).toBe(true);
    expect(isTmInput({ kind: 'restart' })).toBe(true);
    expect(isTmInput({ kind: 'dir', dir: 'north' })).toBe(false);
    expect(isTmInput({ kind: 'goto', x: MAZE_W, y: 0 })).toBe(false);
    expect(isTmInput({ kind: 'goto', x: 1.5, y: 0 })).toBe(false);
    expect(isTmInput({ kind: 'warp' })).toBe(false);
    expect(isTmInput(null)).toBe(false);
    expect(isTmInput('go')).toBe(false);
  });
});

describe('token-muncher layout', () => {
  // `sudocade play` at a W×H window gives the game (W-3)×(H-1): the collapsed sidebar and the hint row.
  // The hub with its sessions panel open gives 76×33, 91×39, 108×39, 128×47, 148×49, 168×59 at
  // 100×34, 120×40, 140×40, 160×48, 180×50 and 200×60.
  const HUB: readonly [number, number, TmMode, number][] = [
    [77, 23, 'frame', 1],
    [97, 33, 'side', 1],
    [117, 39, 'big', 2],
    [157, 47, 'big', 3],
    [197, 59, 'big', 3],
    [76, 33, 'frame', 1],
    [91, 39, 'frame', 1],
    [108, 39, 'big', 2],
    [128, 47, 'big', 2],
    [148, 49, 'big', 3],
    [168, 59, 'big', 3],
    // Picker preview slots.
    [32, 11, 'crop', 0],
    [44, 22, 'mini', 0],
    [44, 24, 'mini', 0],
    [60, 28, 'miniside', 0],
    [60, 36, 'miniside', 0],
  ];

  it('picks pixel art (4×2, else 3×2) wherever it fits, thin lines below that, then a small maze', () => {
    for (const [w, h, mode, scale] of HUB) {
      expect(tmLayout(w, h).mode, `${w}×${h}`).toBe(mode);
      expect(tmLayout(w, h).scale, `${w}×${h}`).toBe(scale);
    }
    expect(tmLayout(140, 37)).toMatchObject({ mode: 'tall', scale: 3 });
    expect(tmLayout(110, 37)).toMatchObject({ mode: 'tall', scale: 2 });
    expect(tmLayout(35, 19).mode).toBe('mini');
    // Every play-area width from 99 to 131 with the rows for a score line gets pixel art.
    for (let w = 99; w <= 131; w++) for (const h of [36, 39, 47]) expect(tmLayout(w, h).scale, `${w}×${h}`).toBe(2);
  });

  it('keeps everything inside the view at every size', () => {
    for (let w = 1; w <= 210; w += 3) {
      for (let h = 1; h <= 64; h += 2) {
        const lay = tmLayout(w, h);
        const inside = (r: { x: number; y: number; width: number; height: number } | undefined): void => {
          if (r === undefined) return;
          expect(r.x, `${w}×${h} ${lay.mode}`).toBeGreaterThanOrEqual(0);
          expect(r.y).toBeGreaterThanOrEqual(0);
          expect(r.x + r.width).toBeLessThanOrEqual(w);
          expect(r.y + r.height).toBeLessThanOrEqual(h);
        };
        inside(lay.board);
        inside(lay.top);
        inside(lay.side);
        expect(lay.statusY).toBeLessThan(h);
        expect(lay.headY).toBeLessThan(h);
        if (lay.mode !== 'crop') {
          expect(lay.board.width).toBe(boardSize(lay.scale).cols);
          expect(lay.board.height).toBe(boardSize(lay.scale).rows);
        }
        if (lay.side !== undefined) expect(lay.side.x).toBeGreaterThanOrEqual(lay.board.x + lay.board.width);
        if (lay.top !== undefined) expect(lay.top.y + lay.top.height).toBeLessThanOrEqual(lay.board.y);
      }
    }
  });

  it('the crop camera follows the spark and stays on the maze', () => {
    const lay = tmLayout(20, 8);
    expect(lay.mode).toBe('crop');
    expect(cameraFor(lay, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(cameraFor(lay, { x: MAZE_W - 1, y: MAZE_H - 1 })).toEqual({ x: MAZE_W - lay.visW, y: MAZE_H - lay.visH });
    expect(cameraFor(tmLayout(157, 47), { x: 20, y: 10 })).toEqual({ x: 0, y: 0 });
  });
});

describe('token-muncher clicks', () => {
  it('a click on the maze walks to that tile, at every scale', () => {
    for (const [w, h] of [
      [157, 47],
      [128, 47],
      [117, 39],
      [77, 23],
      [60, 28],
      [44, 22],
    ] as const) {
      const lay = tmLayout(w, h);
      for (const [tx, ty] of [
        [0, 0],
        [5, 3],
        [MAZE_W - 1, MAZE_H - 1],
      ] as const) {
        const c = cellOf(lay, tx, ty);
        expect(tileUnder(lay, c.x, c.y)).toEqual({ x: tx, y: ty });
        expect(feed(mouse('down', c.x, c.y), { width: w, height: h }), `${w}×${h} ${tx},${ty}`).toEqual({ kind: 'goto', x: tx, y: ty });
      }
    }
  });

  it('a click off the maze means go (start, resume, play again)', () => {
    const lay = tmLayout(VIEW.width, VIEW.height);
    expect(feed(mouse('down', 0, 0))).toEqual({ kind: 'go' });
    // The row under the maze, where a pause chip used to be, is off the maze like the rest.
    expect(feed(mouse('down', lay.board.x + lay.board.width - 2, lay.statusY))).toEqual({ kind: 'go' });
  });

  it('tiny previews take no clicks on tiles', () => {
    expect(clickInput(10, 4, 20, 8)).toEqual({ kind: 'go' });
  });

  it('only the left button pressing down counts', () => {
    const lay = tmLayout(VIEW.width, VIEW.height);
    const c = cellOf(lay, 3, 3);
    expect(feed(mouse('up', c.x, c.y))).toBeNull();
    expect(feed(mouse('down', c.x, c.y, { button: 'right' }))).toBeNull();
  });
});
