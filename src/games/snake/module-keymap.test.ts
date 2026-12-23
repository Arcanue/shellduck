import { describe, expect, it } from 'vitest';
import type { InputEvent } from '../../engine/contracts/index.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { snake } from './engine.js';
import { ACTION_QUIT, SNAKE_KEYMAP, aimFromClick, isSnakeInput, type SnakeInput } from './module-keymap.js';
import { snakeLayout, cellOf } from './surface-layout.js';

const VIEW = { width: 117, height: 39 };

function feed(ev: InputEvent, view = VIEW): SnakeInput | null {
  const tracker = fakeTracker([SNAKE_KEYMAP]);
  return snake.input(ev, { actions: tracker.feed(ev), view } as never);
}

describe('snake input', () => {
  it('steers with arrows, WASD by position and vi keys', () => {
    expect(feed(key('up'))).toEqual({ kind: 'turn', dir: 'up' });
    expect(feed(key('down'))).toEqual({ kind: 'turn', dir: 'down' });
    expect(feed(key('h'))).toEqual({ kind: 'turn', dir: 'left' });
    expect(feed(key('l'))).toEqual({ kind: 'turn', dir: 'right' });
    expect(feed(key('z', { code: 'w' }))).toEqual({ kind: 'turn', dir: 'up' });
    expect(feed(key('d'))).toEqual({ kind: 'turn', dir: 'right' });
  });

  it('maps Enter/Space, P and R, and leaves Q to the host', () => {
    expect(feed(key('enter'))).toEqual({ kind: 'go' });
    expect(feed(key('space'))).toEqual({ kind: 'go' });
    expect(feed(key('p'))).toEqual({ kind: 'pause' });
    expect(feed(key('r'))).toEqual({ kind: 'restart' });
    expect(feed(key('q'))).toBeNull();
    expect(SNAKE_KEYMAP.bindings.find((b) => b.action === ACTION_QUIT)).toBeDefined();
  });

  it('aims a click at the world cell under it', () => {
    const lay = snakeLayout(VIEW.width, VIEW.height, true);
    const target = cellOf(lay, { x: 0, y: 0 }, 20, 5);
    expect(feed(mouse('down', target.x, target.y))).toEqual({ kind: 'aim', x: 20, y: 5 });
    expect(feed(mouse('down', 0, 0))).toBeNull();
    expect(aimFromClick(lay.board.x, lay.board.y, VIEW.width, VIEW.height)).toEqual({ kind: 'aim', x: 0, y: 0 });
  });

  it('validates inputs from untrusted replays', () => {
    expect(isSnakeInput({ kind: 'turn', dir: 'up' })).toBe(true);
    expect(isSnakeInput({ kind: 'aim', x: 3, y: 4 })).toBe(true);
    expect(isSnakeInput({ kind: 'go' })).toBe(true);
    expect(isSnakeInput({ kind: 'turn', dir: 'north' })).toBe(false);
    expect(isSnakeInput({ kind: 'aim', x: 300, y: 4 })).toBe(false);
    expect(isSnakeInput({ kind: 'fly' })).toBe(false);
    expect(isSnakeInput(null)).toBe(false);
  });
});
