/**
 * Mouse routing for one UI root (hub.md §9.2, report 03 §4.12):
 *
 * - hover: enter/leave handlers and `hoverStyle` restyles, never selection;
 * - press: focuses the nearest focusable under the pointer (unless it says `pointerFocus: false`), `onPointerDown` bubbles and the handler
 *   captures the pointer for drags (`onPointerMove`, `onPointerUp`);
 * - click (synthesised from down/up on the same target): `onClick` bubbles, `onDoubleClick` on the
 *   second click, an element's `action` fires through its keymap chain, right click goes to
 *   `onContextMenu` and otherwise to the chain (`nav.back`);
 * - a double click belongs to what its first click hit: when that is gone (it opened another page),
 *   the second click does nothing, instead of pressing whatever is there now (a `pageButton`
 *   of the same name, such as Back, counts as still there);
 * - wheel: `onWheel` bubbles, then the nearest scroll view scrolls, then the chain (`nav.up/down`).
 */

import type { ActionId, MouseInputEvent } from '../../engine/contracts/index.js';
import { MULTI_CLICK_MS } from '../../engine/contracts/index.js';
import { createClickSynthesizer, type ClickSynthesizer } from '../../engine/input/index.js';
import type { ScrollProps, UiPointerEvent } from '../../hub/contracts/index.js';
import type { Damage } from './damage.js';
import { wantsHoverProps } from './hit.js';
import { isFocusable, propsOf, type UiNode } from './node.js';

/** Rows a sudocade-scroll moves per wheel notch. */
export const WHEEL_ROWS = 3;

/** What the router needs from its root. */
export interface PointerHost {
  readonly damage: Damage;
  /** Topmost hittable node at a root cell (null outside the active scope). */
  hitAt(x: number, y: number): UiNode | null;
  /** Focuses `node` (a press on a focusable). */
  focusNode(node: UiNode): void;
  /** Fires an action from `from`'s chain; returns whether a handler took it. */
  fireAction(action: ActionId, ev: UiPointerEvent, from: UiNode | null): boolean;
  /** Actions the focused chain binds to a mouse event (right click, double click, wheel). */
  resolveMouse(ev: MouseInputEvent): readonly ActionId[];
}

/** What one mouse event did. */
export interface PointerResult {
  handled: boolean;
  readonly actions: ActionId[];
}

type PointerHandler = (ev: UiPointerEvent) => void;

/** Builds the event a handler on `node` sees. */
function pointerEvent(ev: MouseInputEvent, node: UiNode, state: { stopped: boolean }, clickCount: number): UiPointerEvent {
  return {
    x: ev.x,
    y: ev.y,
    localX: ev.x - node.x,
    localY: ev.y - node.y,
    button: ev.button,
    mods: ev.mods,
    clickCount,
    ...(ev.wheel !== undefined ? { wheel: ev.wheel, notches: Math.max(1, Math.round(ev.notches ?? 1)) } : {}),
    stopPropagation: () => {
      state.stopped = true;
    },
  };
}

/** Mouse state and routing for one root. */
export class PointerRouter {
  /** The hit node and its ancestors under the pointer (hover styles read this). */
  readonly hovered = new Set<UiNode>();
  #hoverPath: UiNode[] = [];
  #x = -1;
  #y = -1;
  #capture: UiNode | null = null;
  #lastSynth: MouseInputEvent | undefined;
  /** The last left click that did something: where, when, and the element that took it. */
  #took: { readonly node: UiNode; readonly x: number; readonly y: number; readonly time: number } | undefined;
  /** The press under way is the second half of a double click whose element is gone. */
  #late = false;
  readonly #synth: ClickSynthesizer;
  readonly #host: PointerHost;

  constructor(host: PointerHost) {
    this.#host = host;
    this.#synth = createClickSynthesizer({ targetAt: (x, y) => host.hitAt(x, y) ?? undefined });
  }

  /** Routes one mouse event. */
  handle(ev: MouseInputEvent): PointerResult {
    const result: PointerResult = { handled: false, actions: [] };
    if (ev.action !== 'wheel') this.#moveTo(ev.x, ev.y);
    switch (ev.action) {
      case 'move':
        return result;
      case 'drag':
        if (this.#capture !== null && !this.#capture.detached) result.handled = this.#call(this.#capture, 'onPointerMove', ev, 0);
        return result;
      case 'down': {
        this.#late = this.#isLate(ev);
        if (this.#late) {
          this.#synth.cancel();
          this.#capture = null;
          return { ...result, handled: true };
        }
        const target = this.#host.hitAt(ev.x, ev.y);
        if (ev.button === 'left' && target !== null) {
          const focusable = nearest(target, (n) => isFocusable(n) && n.props.disabled !== true);
          // pointerFocus: false keeps the focus where it is (a chip strip's click only picks a value).
          if (focusable !== null && focusable.props.pointerFocus !== false) this.#host.focusNode(focusable);
        }
        const handler = target === null ? null : this.#bubble(target, 'onPointerDown', ev, 0, result);
        this.#capture = handler ?? (target === null ? null : nearest(target, (n) => n.props.onPointerMove !== undefined));
        this.#synth.feed(ev);
        return result;
      }
      case 'up': {
        if (this.#late) {
          this.#late = false;
          this.#took = undefined;
          return { ...result, handled: true };
        }
        const captured = this.#capture;
        this.#capture = null;
        if (captured !== null && !captured.detached) result.handled = this.#call(captured, 'onPointerUp', ev, 0) || result.handled;
        const click = this.#synth.feed(ev);
        if (click !== undefined) {
          this.#lastSynth = click;
          this.#click(click, result);
        }
        return result;
      }
      case 'click': {
        const s = this.#lastSynth;
        // The shell may synthesise clicks too: skip the copy of one we already delivered.
        if (s !== undefined && s.time === ev.time && s.x === ev.x && s.y === ev.y && s.button === ev.button) return result;
        this.#click(ev, result);
        return result;
      }
      case 'wheel':
        this.#wheel(ev, result);
        return result;
    }
  }

  /** Re-evaluates hover after a layout change (things moved under a still pointer). */
  rehover(): void {
    if (this.#x >= 0) this.#updateHover(this.#host.hitAt(this.#x, this.#y));
  }

  /** The pointer left the window or the app lost focus. */
  reset(): void {
    this.#synth.cancel();
    this.#capture = null;
    this.#x = this.#y = -1;
    this.#updateHover(null);
  }

  /** Drops detached nodes (after commits). */
  prune(): void {
    if (this.#capture?.detached === true) this.#capture = null;
    for (const n of this.hovered) if (n.detached) this.hovered.delete(n);
    if (this.#hoverPath.some((n) => n.detached)) this.#hoverPath = this.#hoverPath.filter((n) => !n.detached);
  }

  #moveTo(x: number, y: number): void {
    if (x === this.#x && y === this.#y) return;
    this.#x = x;
    this.#y = y;
    this.#updateHover(this.#host.hitAt(x, y));
  }

  #updateHover(target: UiNode | null): void {
    const path: UiNode[] = [];
    for (let n = target; n !== null; n = n.parent) path.push(n);
    const old = this.#hoverPath;
    if (old.length === path.length && old.every((n, i) => n === path[i])) return;
    const next = new Set(path);
    const fake: MouseInputEvent = { type: 'mouse', action: 'move', button: 'none', x: this.#x, y: this.#y, dx: 0, dy: 0, mods: 0, time: 0 };
    for (const n of old) {
      if (next.has(n)) continue;
      this.hovered.delete(n);
      if (n.props.hoverStyle !== undefined) this.#host.damage.addEdges(n.bounds);
      if (!n.detached) this.#call(n, 'onPointerLeave', fake, 0);
    }
    for (let i = path.length - 1; i >= 0; i--) {
      const n = path[i]!;
      if (this.hovered.has(n)) continue;
      this.hovered.add(n);
      if (n.props.hoverStyle !== undefined) this.#host.damage.addEdges(n.bounds);
      this.#call(n, 'onPointerEnter', fake, 0);
    }
    this.#hoverPath = path;
  }

  /** A second click soon after one, on the same cell (as a double click is), while what took the first is no longer there. */
  #isLate(ev: MouseInputEvent): boolean {
    const t = this.#took;
    if (t === undefined || ev.button !== 'left' || !t.node.detached || ev.time - t.time > MULTI_CLICK_MS || ev.x !== t.x || ev.y !== t.y) return false;
    // The same button of the next page (Back): clicked twice, it goes back twice.
    const name = t.node.props.pageButton;
    const target = this.#host.hitAt(ev.x, ev.y);
    return name === undefined || target === null || nearest(target, (n) => n.props.pageButton === name) === null;
  }

  #click(ev: MouseInputEvent, result: PointerResult): void {
    if (this.#isLate(ev)) {
      this.#took = undefined;
      result.handled = true;
      return;
    }
    const target = this.#host.hitAt(ev.x, ev.y);
    const count = ev.clicks ?? 1;
    if (ev.button === 'left' && target !== null) {
      const state = { stopped: false };
      let fired = false;
      let doubleHandled = false;
      this.#took = undefined;
      for (let n: UiNode | null = target; n !== null && !state.stopped; n = n.parent) {
        if (n.props.disabled === true) continue;
        const e = pointerEvent(ev, n, state, count);
        const onClick = n.props.onClick as PointerHandler | undefined;
        if (onClick !== undefined || n.props.action !== undefined) this.#took ??= { node: n, x: ev.x, y: ev.y, time: ev.time };
        if (onClick !== undefined) {
          onClick(e);
          result.handled = true;
        }
        const onDouble = n.props.onDoubleClick as PointerHandler | undefined;
        if (count === 2 && onDouble !== undefined && !state.stopped) {
          onDouble(e);
          result.handled = true;
          doubleHandled = true;
        }
        const action = n.props.action as ActionId | undefined;
        if (action !== undefined && !fired && !state.stopped) {
          fired = true;
          result.actions.push(action);
          if (this.#host.fireAction(action, e, n)) result.handled = true;
        }
      }
      if (count === 2 && !doubleHandled) this.#chain(ev, target, result);
      else if (!result.handled) this.#chain(ev, target, result);
      return;
    }
    if (ev.button === 'right' && target !== null) {
      if (this.#bubble(target, 'onContextMenu', ev, count, result) !== null) return;
    }
    this.#chain(ev, target, result);
  }

  #wheel(ev: MouseInputEvent, result: PointerResult): void {
    const target = this.#host.hitAt(ev.x, ev.y);
    if (target !== null) {
      if (this.#bubble(target, 'onWheel', ev, 0, result) !== null) return;
      const scroll = nearest(target, (n) => n.kind === 'scroll');
      if (scroll !== null && (ev.wheel === 'up' || ev.wheel === 'down')) {
        const props = propsOf<ScrollProps>(scroll);
        const max = scroll.scrollMax;
        const step = WHEEL_ROWS * Math.max(1, Math.round(ev.notches ?? 1));
        const next = Math.max(0, Math.min(max, scroll.scrollOffset + (ev.wheel === 'up' ? -step : step)));
        if (max > 0) {
          if (next !== scroll.scrollOffset) props.onScroll(next);
          result.handled = true;
          return;
        }
      }
    }
    this.#chain(ev, target, result);
  }

  /** Mouse chords of the focus chain (right click = back, wheel = up/down, double click = play). */
  #chain(ev: MouseInputEvent, target: UiNode | null, result: PointerResult): void {
    const actions = this.#host.resolveMouse(ev);
    for (const action of actions) {
      result.actions.push(action);
      const e = pointerEvent(ev, target ?? ({ x: 0, y: 0 } as UiNode), { stopped: false }, ev.clicks ?? 0);
      if (this.#host.fireAction(action, e, null)) result.handled = true;
    }
  }

  /** Calls `name` from `target` up; returns the node whose handler ran first (or null). */
  #bubble(target: UiNode, name: string, ev: MouseInputEvent, count: number, result: PointerResult): UiNode | null {
    const state = { stopped: false };
    let first: UiNode | null = null;
    for (let n: UiNode | null = target; n !== null && !state.stopped; n = n.parent) {
      const handler = n.props[name] as PointerHandler | undefined;
      if (handler === undefined || n.props.disabled === true) continue;
      handler(pointerEvent(ev, n, state, count));
      result.handled = true;
      first ??= n;
    }
    return first;
  }

  #call(node: UiNode, name: string, ev: MouseInputEvent, count: number): boolean {
    const handler = node.props[name] as PointerHandler | undefined;
    if (handler === undefined) return false;
    handler(pointerEvent(ev, node, { stopped: false }, count));
    return true;
  }

  /** True when some node under the pointer is hovered with a style or handler (tests). */
  hoverActive(): boolean {
    for (const n of this.hovered) if (wantsHoverProps(n)) return true;
    return false;
  }
}

/** The nearest node from `start` up that matches. */
export function nearest(start: UiNode, test: (n: UiNode) => boolean): UiNode | null {
  for (let n: UiNode | null = start; n !== null; n = n.parent) if (test(n)) return n;
  return null;
}
