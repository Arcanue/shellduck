/**
 * Registries: how everything pluggable is found (decision O11: games, themes, terminal adapters,
 * audio sinks and AI providers are all plugins). Built-ins register at startup exactly the way a
 * third-party plugin would, so there is no second, privileged path to keep working.
 *
 * Rules every registry follows:
 * - Ids are unique per registry. Registering a taken id throws unless `replace` is set, so two
 *   plugins never shadow each other by accident.
 * - `list()` is in registration order; consumers that need another order (the picker's shelves,
 *   terminal profiles' first-match) sort or scan it themselves.
 * - Registering and unregistering notify listeners synchronously, so the picker or Settings can
 *   refresh when a plugin loads late.
 *
 * The generic implementation is `createRegistry` in `src/engine/util`.
 */

import type { AudioSinkProvider } from './audio.js';
import type { TerminalProfile } from './caps.js';
import type { GameCatalogEntry } from './game.js';
import type { OpponentProvider } from './provider.js';
import type { Theme } from './theme.js';

/** Options for `Registry.register`. */
export interface RegisterOptions {
  /** Replace an item already registered under the same id instead of throwing. */
  readonly replace?: boolean;
}

/** A keyed, observable collection of plugins of one kind. */
export interface Registry<T> {
  /** What the registry holds ('game', 'theme', …), for error messages. */
  readonly kind: string;
  /** Adds `item`; returns a function that removes exactly this registration. */
  register(item: T, options?: RegisterOptions): () => void;
  get(id: string): T | undefined;
  has(id: string): boolean;
  /** Every item, in registration order. */
  list(): readonly T[];
  /** Calls `listener` after every change; returns the unsubscribe function. */
  onChange(listener: () => void): () => void;
}

/** The registries the hub creates at startup and hands to plugins. */
export interface Registries {
  /** Keyed by `meta.id`. */
  readonly games: Registry<GameCatalogEntry>;
  /** Keyed by `id`. */
  readonly themes: Registry<Theme>;
  /** Keyed by `id`; the probe uses the first profile whose `matches()` is true. */
  readonly terminals: Registry<TerminalProfile>;
  /** Keyed by `id`; the audio engine opens the best available sink by `priority`. */
  readonly audioSinks: Registry<AudioSinkProvider>;
  /** Keyed by `id`. */
  readonly providers: Registry<OpponentProvider>;
}
