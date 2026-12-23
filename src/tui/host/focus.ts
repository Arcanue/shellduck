/**
 * Keyboard focus: one focused node at a time, Tab order = tree order inside the active focus scope
 * (the last mounted, visible `focusScope` box in tree order: dialogs, the palette), focus restored
 * when a scope closes, `autoFocus` honoured on mount, and a fallback whenever the focused node goes
 * away, so the keyboard always has somewhere to go.
 */

import type { Damage } from './damage.js';
import { isFocusable, type UiNode } from './node.js';

/** Directions for spatial navigation. */
export type FocusDirection = 'up' | 'down' | 'left' | 'right';

/** Focus state for one UI root. */
export class FocusManager {
  focused: UiNode | null = null;
  /** Set by the root after every layout (tree order). */
  focusables: readonly UiNode[] = [];
  scopes: readonly UiNode[] = [];
  readonly #saved = new Map<UiNode, UiNode | null>();
  readonly #pendingAuto: UiNode[] = [];
  readonly #listeners = new Set<() => void>();
  readonly #damage: Damage;

  constructor(damage: Damage) {
    this.#damage = damage;
  }

  /** The scope Tab and focus are confined to, or null for the whole tree. */
  activeScope(): UiNode | null {
    return this.scopes.length > 0 ? this.scopes[this.scopes.length - 1]! : null;
  }

  /** True when `node` lies inside the active scope (or there is none). */
  inScope(node: UiNode): boolean {
    const scope = this.activeScope();
    return scope === null || node.isWithin(scope);
  }

  /** Focusables Tab cycles through right now. */
  candidates(): UiNode[] {
    const scope = this.activeScope();
    return scope === null ? [...this.focusables] : this.focusables.filter((n) => n.isWithin(scope));
  }

  /** Listens for focus changes (hooks re-render on them). */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  /** Asks to focus `node` once it is laid out (its `autoFocus` prop, on mount). */
  requestAutoFocus(node: UiNode): void {
    this.#pendingAuto.push(node);
  }

  /** Focuses `node` (or clears focus). Returns whether focus changed. */
  set(node: UiNode | null): boolean {
    if (node === this.focused) return false;
    const old = this.focused;
    this.focused = node;
    if (old !== null) {
      this.#damage.addEdges(old.bounds);
      if (!old.detached) (old.props.onBlur as (() => void) | undefined)?.();
    }
    if (node !== null) {
      this.#damage.addEdges(node.bounds);
      (node.props.onFocus as (() => void) | undefined)?.();
    }
    for (const l of [...this.#listeners]) l();
    return true;
  }

  /** Whether `node` can take focus now. */
  canFocus(node: UiNode): boolean {
    return !node.detached && node.visible && isFocusable(node) && node.props.disabled !== true && this.inScope(node);
  }

  /**
   * Brings focus in line with the tree after a commit and layout: opens and closes scopes, applies
   * pending autoFocus requests, and moves focus off nodes that went away.
   */
  reconcile(): void {
    // Scopes that closed: give focus back to where it was before they opened.
    for (const [scope, before] of [...this.#saved]) {
      if (this.scopes.includes(scope)) continue;
      this.#saved.delete(scope);
      const focusedInside = this.focused !== null && this.focused.isWithin(scope);
      if ((focusedInside || this.focused === null || this.focused.detached) && before !== null && this.canFocus(before)) this.set(before);
    }
    // Scopes that opened: remember the focus, move it inside.
    for (const scope of this.scopes) {
      if (this.#saved.has(scope)) continue;
      this.#saved.set(scope, this.focused);
      if (this.focused === null || !this.focused.isWithin(scope)) {
        const inside = this.focusables.filter((n) => n.isWithin(scope));
        this.set(inside.find((n) => n.props.autoFocus === true) ?? inside[0] ?? null);
      }
    }
    // autoFocus on mount (the latest request wins).
    if (this.#pendingAuto.length > 0) {
      const pending = this.#pendingAuto.splice(0);
      for (let i = pending.length - 1; i >= 0; i--) {
        const n = pending[i]!;
        if (this.canFocus(n)) {
          this.set(n);
          break;
        }
      }
    }
    // The focused node went away (unmounted, hidden, disabled, outside the scope): fall back.
    const f = this.focused;
    if (f !== null && !this.canFocus(f)) this.set(null);
    if (this.focused === null) {
      const candidates = this.candidates();
      this.set(candidates.find((n) => n.props.autoFocus === true) ?? candidates[0] ?? null);
    }
  }

  /** Tab (1) or Shift+Tab (-1): the next focusable in tree order, wrapping. */
  move(step: 1 | -1): boolean {
    const list = this.candidates();
    if (list.length === 0) return false;
    const i = this.focused === null ? -1 : list.indexOf(this.focused);
    const next = i < 0 ? (step === 1 ? list[0]! : list[list.length - 1]!) : list[(i + step + list.length) % list.length]!;
    return this.set(next) || list.length === 1;
  }

  /**
   * Arrow-key navigation between focusables (when no widget used the arrow): the nearest focusable
   * whose centre lies in that direction, preferring ones aligned with the current one.
   */
  moveSpatial(dir: FocusDirection): boolean {
    const from = this.focused;
    if (from === null) return this.move(dir === 'up' || dir === 'left' ? -1 : 1);
    const cx = from.x + from.width / 2;
    const cy = from.y + from.height / 2;
    let best: UiNode | null = null;
    let bestScore = Infinity;
    for (const n of this.candidates()) {
      if (n === from) continue;
      const nx = n.x + n.width / 2;
      const ny = n.y + n.height / 2;
      const dx = nx - cx;
      const dy = ny - cy;
      let along: number;
      let across: number;
      switch (dir) {
        case 'up':
          along = -dy;
          across = Math.abs(dx);
          break;
        case 'down':
          along = dy;
          across = Math.abs(dx);
          break;
        case 'left':
          along = -dx;
          across = Math.abs(dy);
          break;
        case 'right':
          along = dx;
          across = Math.abs(dy);
          break;
      }
      if (along <= 0) continue;
      // Sideways is only what stands beside: a strip over the whole width (the hub's tabs) has its
      // middle to the right of a list at the left, and is above it all the same.
      const [starts, ends] = [n.x - from.x, n.x + n.width - from.x - from.width];
      if (dir === 'right' && (starts <= 0 || ends <= 0)) continue;
      if (dir === 'left' && (starts >= 0 || ends >= 0)) continue;
      // Rows are ~2× taller than columns are wide, so vertical distances weigh double.
      const score = dir === 'up' || dir === 'down' ? along * 2 + across : along + across * 2;
      if (score < bestScore) {
        bestScore = score;
        best = n;
      }
    }
    return best !== null && this.set(best);
  }

  /** Forgets everything (unmount). */
  clear(): void {
    this.focused = null;
    this.#saved.clear();
    this.#pendingAuto.length = 0;
    this.#listeners.clear();
  }
}
