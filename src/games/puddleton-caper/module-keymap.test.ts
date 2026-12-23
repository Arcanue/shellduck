// Keys and clicks into one input per step, in both control schemes.
import { describe, expect, it } from 'vitest';
import type { ActionId, ControlFrame, InputEvent } from '../../engine/contracts/index.js';
import { ACTION_BOOST, ACTION_BRAKE, ACTION_CLICK, ACTION_MAP, ACTION_USE, CAPER_KEYMAP, PAD_QUEUE_MAX, createCaperPad, type CaperPad } from './module-keymap.js';
import { GOODS } from './sim-trade.js';
import { BTN } from './sim-types.js';
import { mapLayout, marketBox } from './surface-hud.js';
import { mapPixel } from './surface-map.js';

const KEY = { type: 'key' } as unknown as InputEvent;
const view = { width: 160, height: 47 } as never;
const frame = (over: Partial<ControlFrame> = {}): ControlFrame => ({ scheme: 'hold', inferred: false, moveX: 0, moveY: 0, facing: 'up', advance: false, speed: 0, steer: 0, lookX: 0, lookY: 0, ...over });

function bench(pad: CaperPad = createCaperPad()) {
  let n = 0;
  let pauses = 0;
  return {
    pad,
    press: (...actions: ActionId[]) => pad.input(KEY, { actions, view, pauses, frame: n }),
    click: (x: number, y: number) => pad.input({ type: 'mouse', x, y } as unknown as InputEvent, { actions: [ACTION_CLICK], view, pauses, frame: n }),
    away: () => pauses++,
    step: (controls?: ControlFrame, held: readonly ActionId[] = []) => pad.sample({ isHeld: (a: ActionId) => held.includes(a), ...(controls !== undefined ? { controls } : {}), pauses, frame: n++ }),
  };
}

describe('the pad', () => {
  it('a press goes out once, and the same key twice with a gap between', () => {
    const b = bench();
    b.step(frame());
    b.press(ACTION_USE);
    b.press(ACTION_USE);
    expect([1, 2, 3, 4].map(() => b.step(frame()).b & BTN.USE)).toEqual([BTN.USE, 0, BTN.USE, 0]);
  });

  it('two keys in one frame keep their order', () => {
    const b = bench();
    b.press(ACTION_MAP);
    b.press(ACTION_USE);
    expect(b.pad.waiting).toBe(2);
    expect([b.step(frame()).b, b.step(frame()).b]).toEqual([BTN.MAP, BTN.USE]);
    expect(b.pad.waiting).toBe(0);
  });

  it('keeps no more presses than somebody can mean', () => {
    const b = bench();
    for (let i = 0; i < 40; i++) b.press(ACTION_USE);
    expect(b.pad.waiting).toBe(PAD_QUEUE_MAX);
  });

  it('Hold: directions, handbrake and boost count while they are down', () => {
    const b = bench();
    expect(b.step(frame({ moveX: 1, moveY: -1 }), [ACTION_BRAKE]).b).toBe(BTN.RIGHT | BTN.UP | BTN.BRAKE);
    expect(b.step(frame({ moveX: -1, moveY: 1 }), [ACTION_BOOST]).b).toBe(BTN.LEFT | BTN.DOWN | BTN.BOOST);
    expect(b.step(frame()).b).toBe(0);
  });

  it('Cruise: taps go out one a step, and a held key keeps turning', () => {
    const b = bench();
    expect(b.step(frame({ scheme: 'cruise', taps: ['up', 'up'] })).b).toBe(BTN.CRUISE | BTN.TAP_UP);
    expect(b.step(frame({ scheme: 'cruise' })).b).toBe(BTN.CRUISE);
    expect(b.step(frame({ scheme: 'cruise' })).b).toBe(BTN.CRUISE | BTN.TAP_UP);
    expect(b.step(frame({ scheme: 'cruise', steer: -1 })).b).toBe(BTN.CRUISE | BTN.LEFT);
  });

  it('after an interruption nothing old goes out, and the rules hear of it once', () => {
    const b = bench();
    b.step(frame());
    b.press(ACTION_USE);
    b.away();
    expect(b.step(frame()).b).toBe(BTN.RESET);
    expect(b.step(frame()).b).toBe(0);
  });

  it('a click on the map is a place in the city, on the market a row', () => {
    const b = bench();
    const box = mapLayout(160, 47);
    const at = mapPixel(box, 900, 700);
    b.click(at.x, at.y >> 1);
    const word = b.step(frame());
    expect(word.b & BTN.CLICK).toBe(BTN.CLICK);
    expect(Math.abs(word.x! - 900)).toBeLessThan(2 * (8 / box.scale));
    expect(Math.abs(word.y! - 700)).toBeLessThan(2 * (8 / box.scale));
    b.step(frame());
    const m = marketBox(160, 47);
    for (let row = 0; row < GOODS.length; row++) {
      b.click(m.x + 5, m.y + 3 + row);
      const w = b.step(frame());
      expect(w.b & BTN.ROW).toBe(BTN.ROW);
      expect(w.r).toBe(row);
      b.step(frame());
    }
    b.click(0, 0);
    expect(b.step(frame())).toEqual({ b: BTN.CLICK });
  });
});

describe('the keymap', () => {
  it('leaves the host its keys and binds every action once', () => {
    const chords = CAPER_KEYMAP.bindings.flatMap((b) => b.chords.map((c) => JSON.stringify(c)));
    expect(new Set(chords).size).toBe(chords.length);
    for (const a of CAPER_KEYMAP.actions) expect(CAPER_KEYMAP.bindings.some((b) => b.action === a.id), a.id).toBe(true);
    expect(chords.join()).not.toMatch(/escape|"f1"|"f3"/i);
  });
});
