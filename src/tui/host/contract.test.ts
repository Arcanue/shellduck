import { describe, expect, it } from 'vitest';

import type { CreateUiRoot, UiRoot } from '../../hub/contracts/index.js';
import { h, Text } from '../components/primitives.js';
import { renderUi } from '../testing/render.js';
import { createUiRoot } from './root.js';

// Compile-time: the host implements the hub contract.
const create: CreateUiRoot = createUiRoot;

describe('hub contract', () => {
  it('createUiRoot is a CreateUiRoot and returns every UiRoot member', () => {
    expect(typeof create).toBe('function');
    const ui = renderUi(h(Text, null, 'x'), { width: 4, height: 1 });
    const members: (keyof UiRoot)[] = ['render', 'paint', 'paintOverlays', 'overlaysOverSlots', 'dispatch', 'resize', 'setTheme', 'setGlyphTier', 'setReducedMotion', 'slots', 'focused', 'focus', 'hitTest', 'wantsHover', 'textInputFocused', 'unmount'];
    for (const m of members) expect(typeof ui.root[m], m).toBe('function');
    expect(typeof ui.root.dirty).toBe('boolean');
  });

  it('unmounts cleanly and ignores input afterwards', () => {
    const ui = renderUi(h(Text, null, 'x'), { width: 4, height: 1 });
    ui.root.unmount();
    expect(ui.root.dispatch({ type: 'paste', text: 'a', truncated: false, time: 0 })).toEqual({ handled: false, actions: [] });
    expect(() => ui.root.render(h(Text, null, 'y'))).toThrow();
  });

  it('rethrows render errors from the component tree', () => {
    function Boom(): never {
      throw new Error('boom');
    }
    expect(() => renderUi(h(Boom, {}), { width: 4, height: 1 })).toThrow('boom');
  });
});
