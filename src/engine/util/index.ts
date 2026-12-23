/**
 * Small shared helpers for the engine layers. Nothing here may import from a layer directory
 * (`term/`, `input/`, `render/`, `loop/`, `game/`): util sits below all of them.
 */

import type { RegisterOptions, Registry } from '../contracts/registry.js';

/** Colours against each other, and the ducks: the hub draws the player's duck as a game does. */
export { GLYPH_CONTRAST, TEXT_CONTRAST, contrastRatio, progressTrack, readableOn, themedAccent } from './contrast.js';
export { bigDuck, bigDuckPalette, dressedDuck, duckPalette, type DressedDuck, type DuckLook, type DuckPose } from './duck-art.js';
export { WEAR_IDS, wearColors, wearIcon } from './duck-wear.js';

/** The rivals' pictures: the hub's Rivals page and the speech bubble in a game show the same characters. */
export { isDarkTheme } from './pixkit.js';
export { RIVAL_SIZE, characterOf, pickBy, posedRival, rivalColor, rivalPalette } from './rival-art.js';

/**
 * Thrown by Phase 0 placeholders. The message names the feature so a stray call in a test or the CLI
 * points straight at the module that still needs building.
 */
export class NotImplementedError extends Error {
  override readonly name = 'NotImplementedError';
  /** The feature that is missing, e.g. 'render.createSurface'. */
  readonly feature: string;
  constructor(feature: string) {
    super(`${feature} is not implemented yet`);
    this.feature = feature;
  }
}

/** Throws NotImplementedError. Typed `never` so placeholders satisfy any return type. */
export function notImplemented(feature: string): never {
  throw new NotImplementedError(feature);
}

/**
 * Exhaustiveness guard for `switch` statements over unions: the call only compiles when every case
 * was handled, and throws if a value from a newer peer or file slips through at run time.
 */
export function assertNever(value: never, what = 'value'): never {
  throw new Error(`unexpected ${what}: ${JSON.stringify(value)}`);
}

/**
 * A Registry (contracts/registry.ts) keyed by `idOf(item)`. Lookups are O(1); `list()` returns a
 * cached frozen array in registration order, so the picker can call it every frame. A replaced item
 * keeps its position. Listener errors are not caught: a broken listener is a bug to see, not hide.
 */
export function createRegistry<T>(kind: string, idOf: (item: T) => string): Registry<T> {
  const items = new Map<string, T>();
  const listeners = new Set<() => void>();
  let snapshot: readonly T[] | undefined;

  const changed = (): void => {
    snapshot = undefined;
    for (const listener of [...listeners]) listener();
  };

  return {
    kind,
    register(item: T, options?: RegisterOptions): () => void {
      const id = idOf(item);
      if (id === '') throw new Error(`${kind} id is empty`);
      if (items.has(id) && options?.replace !== true) throw new Error(`${kind} "${id}" is already registered`);
      items.set(id, item);
      changed();
      return () => {
        if (items.get(id) !== item) return;
        items.delete(id);
        changed();
      };
    },
    get: (id) => items.get(id),
    has: (id) => items.has(id),
    list(): readonly T[] {
      snapshot ??= Object.freeze([...items.values()]);
      return snapshot;
    },
    onChange(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export { quickSay, type QuickSay } from './quick-says.js';
export { drawOwnTalkLabel, drawTalkLabel } from './talk-bubble.js';
