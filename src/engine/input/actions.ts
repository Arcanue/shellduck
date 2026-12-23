/**
 * The action tracker: one receiver's view of input as actions (contracts/keymap.ts ActionTracker).
 *
 * Games and widgets ask "is Thrust held?", "was Jump pressed since the last step?", never "is W
 * down?", so a user remap changes nothing in the game. One tracker per receiver: keys pressed while
 * the pause menu had focus never leak into the game's held state.
 *
 * Holding an action is latched at press time: a press that fires actions through key chords holds
 * those actions until that physical key (by `code`) is released, really (Tier A) or by inference
 * (Tier B). This respects keymap shadowing (only actions that fired are held) and the modifiers at
 * the moment of the press. Mouse buttons hold every action with a mouse chord on that button and
 * modifiers, from 'down' to 'up'.
 */

import {
  LOCK_MODS,
  type ActionId,
  type ActionTracker,
  type HeldKeysTracker,
  type InputEvent,
  type KeyEvent,
  type KeyName,
  type Keymap,
  type MouseButton,
  type MouseInputEvent,
  type PointerState,
  type Size,
} from '../contracts/index.js';
import { compileChain, mouseHoldActions, resolveKey, resolveMouse, type FiredAction } from './keymaps.js';

/**
 * The contract's ActionTracker plus what the host needs to drive it: `tick` for Tier B hold
 * inference (the contract has no other place for it) and the view size for `PointerState.inside`.
 */
export interface InputActionTracker extends ActionTracker {
  /**
   * Advances hold inference: keys that went quiet are released, their release chords fire and their
   * held actions are released. Call once per frame (or per step) with the engine clock. Returns the
   * actions the synthesized releases fired.
   */
  tick(now: number): readonly ActionId[];
  /** The receiver's view size, so `pointer.inside` can be computed. Undefined: inside means x, y ≥ 0. */
  setView(size: Size | undefined): void;
}

/** Options for `createInputActionTracker`. */
export interface ActionTrackerOptions {
  /** The receiver's view size (see `InputActionTracker.setView`). */
  readonly view?: Size;
}

/** Mutable view of the PointerState the tracker exposes. */
type MutablePointer = { -readonly [K in keyof PointerState]: PointerState[K] } & { buttons: Set<MouseButton> };

/** Creates an action tracker over `chain` (innermost keymap first, remaps applied) and its own `held`. */
export function createInputActionTracker(chain: readonly Keymap[], held: HeldKeysTracker, options: ActionTrackerOptions = {}): InputActionTracker {
  const compiled = compileChain(chain);
  let view: Size | undefined = options.view;
  /** Physical keys (by code) and the actions their press holds. */
  const keyHolds = new Map<KeyName, ReadonlySet<ActionId>>();
  /** Mouse buttons and the actions they hold. */
  const buttonHolds = new Map<MouseButton, ReadonlySet<ActionId>>();
  const pressed = new Set<ActionId>();
  const released = new Set<ActionId>();
  let heldActions = new Set<ActionId>();

  const pointer: MutablePointer = { known: false, x: 0, y: 0, inside: false, buttons: new Set(), moveX: 0, moveY: 0, wheelX: 0, wheelY: 0 };

  /** Recomputes which actions are held; actions no longer held get the `released` latch. */
  const refreshHeld = (): void => {
    const next = new Set<ActionId>();
    for (const [code, ids] of keyHolds) {
      if (!held.isHeld(code)) keyHolds.delete(code);
      else for (const id of ids) next.add(id);
    }
    for (const [button, ids] of buttonHolds) {
      if (!pointer.buttons.has(button)) buttonHolds.delete(button);
      else for (const id of ids) next.add(id);
    }
    for (const id of heldActions) if (!next.has(id)) released.add(id);
    heldActions = next;
  };

  const latch = (fired: readonly FiredAction[]): ActionId[] => {
    for (const f of fired) (f.release ? released : pressed).add(f.action);
    return fired.map((f) => f.action);
  };

  /** Actions a press of this key would hold (press chords only, whatever their repeat flag). */
  const pressHolds = (ev: KeyEvent): ReadonlySet<ActionId> =>
    new Set(
      resolveKey(compiled, ev.action === 'press' ? ev : { ...ev, action: 'press' })
        .filter((f) => !f.release)
        .map((f) => f.action),
    );

  const feedKey = (ev: KeyEvent): readonly ActionId[] => {
    const action = held.classify?.(ev) ?? ev.action;
    const effective: KeyEvent = action === ev.action ? ev : { ...ev, action };
    held.update(ev);
    const fired = resolveKey(compiled, effective);
    if (action === 'press' || (action === 'repeat' && !keyHolds.has(ev.code))) {
      // A repeat with no recorded press: the key went down before this tracker was listening
      // (focus moved here mid-hold). Hold what its press would have held, without firing it.
      const ids = pressHolds(effective);
      if (ids.size > 0 && held.isHeld(ev.code)) keyHolds.set(ev.code, ids);
      else keyHolds.delete(ev.code);
    }
    const out = latch(fired);
    refreshHeld();
    return out;
  };

  const updatePointer = (ev: MouseInputEvent): void => {
    if (ev.action === 'click') return; // a click repeats the position of the 'up' before it
    pointer.known = true;
    pointer.x = ev.x;
    pointer.y = ev.y;
    if (ev.px !== undefined && ev.py !== undefined) {
      pointer.px = ev.px;
      pointer.py = ev.py;
    } else {
      delete pointer.px;
      delete pointer.py;
    }
    pointer.inside = ev.x >= 0 && ev.y >= 0 && (view === undefined || (ev.x < view.width && ev.y < view.height));
    pointer.moveX += ev.dx;
    pointer.moveY += ev.dy;
    if (ev.dpx !== undefined) pointer.movePx = (pointer.movePx ?? 0) + ev.dpx;
    if (ev.dpy !== undefined) pointer.movePy = (pointer.movePy ?? 0) + ev.dpy;
    if (ev.action === 'wheel') {
      const n = ev.notches ?? 1;
      if (ev.wheel === 'up') pointer.wheelY -= n;
      else if (ev.wheel === 'down') pointer.wheelY += n;
      else if (ev.wheel === 'left') pointer.wheelX -= n;
      else if (ev.wheel === 'right') pointer.wheelX += n;
    }
  };

  const feedMouse = (ev: MouseInputEvent): readonly ActionId[] => {
    updatePointer(ev);
    switch (ev.action) {
      case 'down':
        if (ev.button !== 'none') {
          pointer.buttons.add(ev.button);
          const ids = mouseHoldActions(compiled, ev.button, ev.mods & ~LOCK_MODS);
          if (ids.length > 0) buttonHolds.set(ev.button, new Set(ids));
          else buttonHolds.delete(ev.button);
        }
        break;
      case 'up':
        pointer.buttons.delete(ev.button);
        break;
      case 'drag':
        // The press happened outside the window or before tracking started: the button is down.
        if (ev.button !== 'none') pointer.buttons.add(ev.button);
        break;
      case 'move':
        // Motion with no button means every button is up, whatever releases were lost.
        pointer.buttons.clear();
        break;
      default:
        break;
    }
    const out = latch(resolveMouse(compiled, ev));
    refreshHeld();
    return out;
  };

  const tracker: InputActionTracker = {
    chain,
    held,
    pointer,

    isHeld: (action) => heldActions.has(action),
    pressed: (action) => pressed.has(action),
    released: (action) => released.has(action),

    feed(ev: InputEvent): readonly ActionId[] {
      switch (ev.type) {
        case 'key':
          return feedKey(ev);
        case 'mouse':
          return feedMouse(ev);
        case 'focus':
          // A release can be lost when focus leaves mid-hold (report 02 §7 #3).
          if (!ev.focused) tracker.releaseAll(ev.time);
          return [];
        case 'visibility':
          if (!ev.visible) tracker.releaseAll(ev.time);
          return [];
        default:
          return [];
      }
    },

    endStep(): void {
      pressed.clear();
      released.clear();
      pointer.moveX = 0;
      pointer.moveY = 0;
      if (pointer.movePx !== undefined) pointer.movePx = 0;
      if (pointer.movePy !== undefined) pointer.movePy = 0;
      pointer.wheelX = 0;
      pointer.wheelY = 0;
    },

    releaseAll(now: number): void {
      // Release chords do not fire: a charge attack must not go off because the window lost focus.
      held.releaseAll(now);
      keyHolds.clear();
      pointer.buttons.clear();
      buttonHolds.clear();
      refreshHeld();
    },

    tick(now: number): readonly ActionId[] {
      const fired: ActionId[] = [];
      for (const ev of held.tick(now)) for (const id of latch(resolveKey(compiled, ev))) if (!fired.includes(id)) fired.push(id);
      refreshHeld();
      return fired;
    },

    setView(size: Size | undefined): void {
      view = size;
      if (pointer.known) pointer.inside = pointer.x >= 0 && pointer.y >= 0 && (view === undefined || (pointer.x < view.width && pointer.y < view.height));
    },
  };
  return tracker;
}
