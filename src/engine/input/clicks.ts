/**
 * Click synthesis. Terminals report presses and releases only; a click is a release of the button
 * that was pressed, on the same thing (synthesis §4.2). "The same thing" is the same hit target when
 * a target lookup is given (so a press and release anywhere on one button count), and otherwise the
 * same cell. Presses of the same button on the same cell within MULTI_CLICK_MS count up to double
 * and triple clicks, then start again at 1.
 */

import { MULTI_CLICK_MS, type MouseButton, type MouseInputEvent } from '../contracts/index.js';

/** Options for `createClickSynthesizer`. */
export interface ClickOptions {
  /** Max time between presses for a multi-click (default MULTI_CLICK_MS). */
  readonly multiClickMs?: number;
  /**
   * What is under a cell (usually `HitRegistry.hitTest`). A press and release over the same defined
   * target are a click even on different cells; with no target under the press, the cell decides.
   */
  readonly targetAt?: (x: number, y: number) => unknown;
}

/** Turns down/up pairs into click events. */
export interface ClickSynthesizer {
  /** Feeds a decoded mouse event; returns the click it completes, to deliver right after it. */
  feed(ev: MouseInputEvent): MouseInputEvent | undefined;
  /** Forgets pending presses (focus lost, receiver changed). The multi-click count is kept. */
  cancel(): void;
}

interface Press {
  readonly x: number;
  readonly y: number;
  readonly time: number;
  readonly target: unknown;
}

interface LastClick {
  readonly button: MouseButton;
  readonly x: number;
  readonly y: number;
  readonly pressTime: number;
  readonly count: number;
}

/** Creates a click synthesizer. */
export function createClickSynthesizer(options: ClickOptions = {}): ClickSynthesizer {
  const multiClickMs = options.multiClickMs ?? MULTI_CLICK_MS;
  const pending = new Map<MouseButton, Press>();
  let last: LastClick | undefined;

  return {
    feed(ev: MouseInputEvent): MouseInputEvent | undefined {
      if (ev.button === 'none') return undefined;
      if (ev.action === 'down') {
        pending.set(ev.button, { x: ev.x, y: ev.y, time: ev.time, target: options.targetAt?.(ev.x, ev.y) });
        return undefined;
      }
      if (ev.action !== 'up') return undefined;
      const press = pending.get(ev.button);
      pending.delete(ev.button);
      if (!press) return undefined;
      const sameCell = press.x === ev.x && press.y === ev.y;
      const same = press.target !== undefined && options.targetAt ? options.targetAt(ev.x, ev.y) === press.target : sameCell;
      if (!same) return undefined;
      const multi = last !== undefined && last.button === ev.button && last.x === press.x && last.y === press.y && press.time - last.pressTime <= multiClickMs;
      const count = multi ? (last!.count % 3) + 1 : 1;
      last = { button: ev.button, x: press.x, y: press.y, pressTime: press.time, count };
      return {
        type: 'mouse',
        action: 'click',
        button: ev.button,
        clicks: count,
        x: ev.x,
        y: ev.y,
        ...(ev.px !== undefined ? { px: ev.px } : {}),
        ...(ev.py !== undefined ? { py: ev.py } : {}),
        dx: 0,
        dy: 0,
        mods: ev.mods,
        time: ev.time,
      };
    },
    cancel(): void {
      pending.clear();
    },
  };
}
