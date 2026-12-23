import { describe, expect, it } from 'vitest';
import { MULTI_CLICK_MS, Mod, type MouseInputEvent } from '../contracts/index.js';
import { createClickSynthesizer } from './clicks.js';
import { createHitRegistryImpl } from './hits.js';

const m = (action: MouseInputEvent['action'], x: number, y: number, time: number, over: Partial<MouseInputEvent> = {}): MouseInputEvent => ({
  type: 'mouse',
  action,
  button: 'left',
  x,
  y,
  dx: 0,
  dy: 0,
  mods: 0,
  time,
  ...over,
});

/** Presses and releases at (x, y) at `time`, returning the click (if any). */
function click(s: ReturnType<typeof createClickSynthesizer>, x: number, y: number, time: number, over: Partial<MouseInputEvent> = {}): MouseInputEvent | undefined {
  expect(s.feed(m('down', x, y, time, over))).toBeUndefined();
  return s.feed(m('up', x, y, time + 30, over));
}

describe('click synthesis', () => {
  it('makes a click from a down and an up on the same cell', () => {
    const s = createClickSynthesizer();
    expect(click(s, 3, 4, 0, { mods: Mod.Shift })).toEqual({ type: 'mouse', action: 'click', button: 'left', clicks: 1, x: 3, y: 4, dx: 0, dy: 0, mods: Mod.Shift, time: 30 });
  });

  it('makes no click when the pointer moved to another cell', () => {
    const s = createClickSynthesizer();
    s.feed(m('down', 3, 4, 0));
    expect(s.feed(m('up', 5, 4, 30))).toBeUndefined();
  });

  it('makes no click from an up with no down', () => {
    expect(createClickSynthesizer().feed(m('up', 0, 0, 0))).toBeUndefined();
  });

  it('pairs each button separately', () => {
    const s = createClickSynthesizer();
    s.feed(m('down', 1, 1, 0));
    s.feed(m('down', 1, 1, 5, { button: 'right' }));
    expect(s.feed(m('up', 1, 1, 10, { button: 'right' }))).toMatchObject({ button: 'right', clicks: 1 });
    expect(s.feed(m('up', 1, 1, 15))).toMatchObject({ button: 'left', clicks: 1 });
  });

  it('counts double and triple clicks within MULTI_CLICK_MS, then starts again', () => {
    const s = createClickSynthesizer();
    const counts = [0, 150, 300, 450].map((t) => click(s, 2, 2, t)!.clicks);
    expect(counts).toEqual([1, 2, 3, 1]);
  });

  it('measures the multi-click window between presses', () => {
    const s = createClickSynthesizer();
    click(s, 2, 2, 0);
    expect(click(s, 2, 2, MULTI_CLICK_MS)!.clicks).toBe(2);
    expect(click(s, 2, 2, MULTI_CLICK_MS * 3)!.clicks).toBe(1);
  });

  it('does not count clicks on another cell or with another button as a double click', () => {
    const s = createClickSynthesizer();
    click(s, 2, 2, 0);
    expect(click(s, 3, 2, 100)!.clicks).toBe(1);
    expect(click(s, 3, 2, 200, { button: 'right' })!.clicks).toBe(1);
  });

  it('honours a custom multi-click time', () => {
    const s = createClickSynthesizer({ multiClickMs: 100 });
    click(s, 0, 0, 0);
    expect(click(s, 0, 0, 150)!.clicks).toBe(1);
  });

  it('counts a press and release anywhere on one hit target as a click', () => {
    const hits = createHitRegistryImpl();
    hits.add({ rect: { x: 0, y: 0, width: 10, height: 1 }, id: 'button' });
    const s = createClickSynthesizer({ targetAt: (x, y) => hits.hitTest(x, y) });
    s.feed(m('down', 1, 0, 0));
    expect(s.feed(m('up', 8, 0, 30))).toMatchObject({ action: 'click', x: 8 });
    s.feed(m('down', 1, 0, 1000));
    expect(s.feed(m('up', 1, 1, 1030))).toBeUndefined(); // released off the button
  });

  it('forgets pending presses on cancel', () => {
    const s = createClickSynthesizer();
    s.feed(m('down', 0, 0, 0));
    s.cancel();
    expect(s.feed(m('up', 0, 0, 10))).toBeUndefined();
  });

  it('passes pixel positions through', () => {
    const s = createClickSynthesizer();
    expect(click(s, 1, 1, 0, { px: 15, py: 25 })).toMatchObject({ px: 15, py: 25 });
  });

  it('ignores moves, drags and wheel', () => {
    const s = createClickSynthesizer();
    for (const a of ['move', 'drag', 'wheel'] as const) expect(s.feed(m(a, 0, 0, 0, { button: a === 'drag' ? 'left' : 'none' }))).toBeUndefined();
  });
});

describe('hit registry', () => {
  it('finds the topmost region (the last added) and ignores empty ones', () => {
    const hits = createHitRegistryImpl();
    hits.add({ rect: { x: 0, y: 0, width: 20, height: 5 }, id: 'panel' });
    hits.add({ rect: { x: 2, y: 1, width: 4, height: 1 }, id: 'chip', action: 'app.help' });
    hits.add({ rect: { x: 2, y: 1, width: 0, height: 1 }, id: 'empty' });
    expect(hits.hitTest(3, 1)?.id).toBe('chip');
    expect(hits.hitTest(6, 1)?.id).toBe('panel');
    expect(hits.hitTest(20, 0)).toBeUndefined();
    hits.begin();
    expect(hits.hitTest(3, 1)).toBeUndefined();
  });
});
