import { describe, expect, it } from 'vitest';
import type { InputEvent } from '../../engine/contracts/index.js';
import { hintsFor } from '../../engine/contracts/index.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { mergeUp } from './engine.js';
import { ACTION_QUIT, MERGE_UP_KEYMAP, isMergeInput, type MergeInput } from './module-keymap.js';
import { mergeLayout, tileRect } from './surface-layout.js';

const VIEW = { width: 80, height: 24 };

function feed(ev: InputEvent, view = VIEW): MergeInput | null {
  const tracker = fakeTracker([MERGE_UP_KEYMAP]);
  return mergeUp.input(ev, { actions: tracker.feed(ev), view } as never);
}

/** The controls line the catalog shows for the engine game (the integrator copies it into catalog.ts). */
const CONTROLS = 'Arrows, WASD or hjkl slide · U undo · R new game · P pause · Click the board or a button';

describe('merge-up input', () => {
  it('slides with arrows, WASD by position and vi keys', () => {
    expect(feed(key('up'))).toEqual({ kind: 'slide', dir: 'up' });
    expect(feed(key('down'))).toEqual({ kind: 'slide', dir: 'down' });
    expect(feed(key('h'))).toEqual({ kind: 'slide', dir: 'left' });
    expect(feed(key('l'))).toEqual({ kind: 'slide', dir: 'right' });
    expect(feed(key('z', { code: 'w' }))).toEqual({ kind: 'slide', dir: 'up' });
    expect(feed(key('d'))).toEqual({ kind: 'slide', dir: 'right' });
  });

  it('maps undo, keep going, pause and new game, and leaves Q to the host', () => {
    expect(feed(key('u'))).toEqual({ kind: 'undo' });
    expect(feed(key('backspace'))).toEqual({ kind: 'undo' });
    expect(feed(key('enter'))).toEqual({ kind: 'go' });
    expect(feed(key('space'))).toEqual({ kind: 'go' });
    expect(feed(key('c'))).toEqual({ kind: 'go' });
    expect(feed(key('p'))).toEqual({ kind: 'pause' });
    expect(feed(key('r'))).toEqual({ kind: 'restart' });
    expect(feed(key('n'))).toEqual({ kind: 'restart' });
    expect(feed(key('q'))).toBeNull();
    expect(MERGE_UP_KEYMAP.bindings.find((b) => b.action === ACTION_QUIT)).toBeDefined();
  });

  it('turns clicks into slides, button presses and card choices', () => {
    const lay = mergeLayout(VIEW.width, VIEW.height);
    const top = tileRect(lay, 1);
    expect(feed(mouse('click', top.x + 2, lay.board.y))).toEqual({ kind: 'tap', dir: 'up' });
    const right = tileRect(lay, 11);
    expect(feed(mouse('click', right.x + right.width - 1, right.y + 1))).toEqual({ kind: 'tap', dir: 'right' });
    for (const b of lay.buttons) expect(feed(mouse('click', b.rect.x + 1, b.rect.y))).toEqual(b.id === 'undo' ? { kind: 'undo' } : b.id === 'new' ? { kind: 'restart' } : { kind: 'pause' });
    expect(feed(mouse('click', lay.card.go.x + 1, lay.card.go.y))).toMatchObject({ kind: 'tap', card: 'go' });
    expect(feed(mouse('click', 0, VIEW.height - 1))).toBeNull();
    // A press without a release is not a click (no accidental slides while dragging).
    expect(feed(mouse('down', top.x + 2, lay.board.y))).toBeNull();
  });

  it('says in help what every key does, and the controls line matches the keymap', () => {
    const ids = new Set(MERGE_UP_KEYMAP.actions.map((a) => a.id));
    for (const b of MERGE_UP_KEYMAP.bindings) expect(ids.has(b.action), b.action).toBe(true);
    for (const a of MERGE_UP_KEYMAP.actions) {
      expect(a.description, a.id).toBeTruthy();
      expect(MERGE_UP_KEYMAP.bindings.some((b) => b.action === a.id), a.id).toBe(true);
    }
    const hints = hintsFor([MERGE_UP_KEYMAP], { tier: 1 }).map((h) => h.label);
    expect(hints).toEqual(expect.arrayContaining(['Slide', 'Undo', 'Pause', 'New game', 'Quit']));
    const chordsOf = (id: string): string => JSON.stringify(MERGE_UP_KEYMAP.bindings.find((b) => b.action === `merge-up.${id}`)!.chords);
    expect(chordsOf('undo')).toContain('"u"');
    expect(chordsOf('restart')).toContain('"r"');
    expect(chordsOf('pause')).toContain('"p"');
    expect(chordsOf('left')).toContain('"h"');
    expect(chordsOf('point')).toContain('"mouse"');
    expect(CONTROLS).toMatch(/U undo/);
    // Holds never matter: no action fires on auto-repeat, and nothing waits for a key release.
    expect(MERGE_UP_KEYMAP.actions.every((a) => a.repeat !== true)).toBe(true);
    expect(mergeUp.meta.needsReleaseEvents).toBe(false);
  });

  it('validates inputs from untrusted replays', () => {
    expect(isMergeInput({ kind: 'slide', dir: 'up' })).toBe(true);
    expect(isMergeInput({ kind: 'tap', dir: 'left', card: 'go' })).toBe(true);
    expect(isMergeInput({ kind: 'undo' })).toBe(true);
    expect(isMergeInput({ kind: 'slide', dir: 'north' })).toBe(false);
    expect(isMergeInput({ kind: 'tap', dir: 'up', card: 'maybe' })).toBe(false);
    expect(isMergeInput({ kind: 'fly' })).toBe(false);
    expect(isMergeInput(null)).toBe(false);
  });
});
