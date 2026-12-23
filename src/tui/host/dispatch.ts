/**
 * Keyboard, paste and action routing for a UI root (hub.md §9.2): raw keys to `onKey` (focused
 * element outwards), then the focused text field, then the keymap chain; actions to `onAction`
 * innermost first, then the host's built-ins, then `onUnhandledAction`.
 */

import type { ActionId, GlyphMeasure, KeyEvent, PasteEvent } from '../../engine/contracts/index.js';
import { LOCK_MODS, Mod } from '../../engine/contracts/index.js';
import { resolveKey, type CompiledChain } from '../../engine/input/index.js';
import type { InputProps, UiDispatchResult, UiPointerEvent } from '../../hub/contracts/index.js';
import type { Damage } from './damage.js';
import type { FocusDirection, FocusManager } from './focus.js';
import { editInput, insertText } from './input-edit.js';
import { propsOf, type UiNode } from './node.js';

/** What routing needs from the root. */
export interface DispatchHost {
  readonly focus: FocusManager;
  readonly measure: GlyphMeasure;
  readonly damage: Damage;
  /** The focused element and its ancestors up to the active focus scope. */
  focusPath(): UiNode[];
  /** The compiled keymap chain for a focus path. */
  compiledFor(path: readonly UiNode[]): CompiledChain;
  onUnhandledAction(action: ActionId): void;
}

export const NOT_HANDLED: UiDispatchResult = Object.freeze({ handled: false, actions: Object.freeze([]) as readonly ActionId[] });
const HANDLED: UiDispatchResult = Object.freeze({ handled: true, actions: Object.freeze([]) as readonly ActionId[] });
const SPATIAL: Readonly<Record<string, FocusDirection>> = { 'nav.up': 'up', 'nav.down': 'down', 'nav.left': 'left', 'nav.right': 'right' };

/** Routes a key event. Tab and Shift+Tab move focus when no keymap binds them, or nothing takes what they are bound to. */
export function dispatchKey(host: DispatchHost, ev: KeyEvent): UiDispatchResult {
  const path = host.focusPath();
  const focused = host.focus.focused;
  if (ev.action !== 'release') {
    for (const n of path) {
      const onKey = n.props.onKey as ((e: KeyEvent) => boolean | void) | undefined;
      if (onKey !== undefined && n.props.disabled !== true && onKey(ev) === true) return HANDLED;
    }
    if (focused !== null && focused.kind === 'input' && focused.props.disabled !== true) {
      const r = editInput(focused, host.measure, ev);
      if (r.handled) {
        host.damage.addEdges(focused.bounds);
        if (r.value !== undefined && r.value !== focused.props.value) propsOf<InputProps>(focused).onChange(r.value);
        return HANDLED;
      }
    }
  }
  const fired = resolveKey(host.compiledFor(path), ev);
  const actions: ActionId[] = [];
  let handled = false;
  for (const f of fired) {
    actions.push(f.action);
    if (deliverAction(host, f.action, ev, path, false)) handled = true;
  }
  if (!handled && ev.action !== 'release' && ev.key === 'tab' && (ev.mods & ~Mod.Shift & ~LOCK_MODS) === 0) {
    handled = host.focus.move((ev.mods & Mod.Shift) !== 0 ? -1 : 1);
  }
  return { handled, actions };
}

/** Pastes into the focused text field (control characters removed, `maxLength` kept). */
export function dispatchPaste(host: DispatchHost, ev: PasteEvent): UiDispatchResult {
  const f = host.focus.focused;
  if (f === null || f.kind !== 'input' || f.props.disabled === true) return NOT_HANDLED;
  const r = insertText(f, host.measure, ev.text);
  host.damage.addEdges(f.bounds);
  if (r.value !== undefined && r.value !== f.props.value) propsOf<InputProps>(f).onChange(r.value);
  return HANDLED;
}

/**
 * Delivers an action: `onAction` from the focused element outwards, then the host's built-ins
 * (spatial focus for unhandled arrows, Enter on a clickable, submit on a field, Esc in a field
 * acting as Back), then `onUnhandledAction`. Returns whether something handled it.
 */
export function deliverAction(host: DispatchHost, action: ActionId, ev: KeyEvent | UiPointerEvent | undefined, path: readonly UiNode[], nested: boolean): boolean {
  const event = ev ?? syntheticPointer();
  for (const n of path) {
    const onAction = n.props.onAction as ((a: ActionId, e: KeyEvent | UiPointerEvent) => boolean | void) | undefined;
    if (onAction !== undefined && n.props.disabled !== true && onAction(action, event) === true) return true;
  }
  const focused = host.focus.focused;
  const dir = SPATIAL[action];
  if (dir !== undefined && host.focus.moveSpatial(dir)) return true;
  if (action === 'nav.confirm' && focused !== null && focused.props.disabled !== true) {
    const onClick = focused.props.onClick as ((e: UiPointerEvent) => void) | undefined;
    if (onClick !== undefined) {
      onClick(syntheticPointer(focused));
      return true;
    }
    const own = focused.props.action as ActionId | undefined;
    if (own !== undefined && own !== action && !nested) return deliverAction(host, own, ev, path, true);
  }
  if (action === 'text.submit' && focused !== null && focused.kind === 'input') {
    const p = propsOf<InputProps>(focused);
    if (p.onSubmit !== undefined) {
      p.onSubmit(p.value);
      return true;
    }
  }
  if (action === 'text.cancel' && !nested) return deliverAction(host, 'nav.back', ev, path, true);
  host.onUnhandledAction(action);
  return false;
}

/** A pointer event for actions that did not come from the mouse (Enter on a button). */
export function syntheticPointer(node?: UiNode): UiPointerEvent {
  const x = node === undefined ? 0 : node.x + Math.floor(node.width / 2);
  const y = node === undefined ? 0 : node.y + Math.floor(node.height / 2);
  return { x, y, localX: node === undefined ? 0 : x - node.x, localY: node === undefined ? 0 : y - node.y, button: 'none', mods: 0, clickCount: 0, stopPropagation: () => undefined };
}
