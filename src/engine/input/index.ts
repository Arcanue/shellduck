/**
 * Input layer (owner: the input builder; see docs/architecture/engine.md §11).
 *
 * The single stdin decoder (kitty CSI u, win32-input-mode, legacy xterm/VT/rxvt/Linux console, SGR
 * mouse with 1016 pixels, focus, bracketed paste, in-band resize, and probe replies split off as
 * TermReplies), held-key tracking with Tier B inference, action tracking (held/pressed/released per
 * action, pointer state with per-step motion and wheel sums), click synthesis with multi-click
 * counts, keymap chains with remaps, hints and help, the router and the hit registry.
 *
 * Imports only `contracts/` and `util/` (engine.md §2).
 */

import type { HeldKeysTracker, HitRegistry, Keymap, RepeatTiming, DecoderOptions } from '../contracts/index.js';
import { createInputActionTracker, type ActionTrackerOptions, type InputActionTracker } from './actions.js';
import { createStdinDecoder, type StdinDecoder } from './decoder.js';
import { createHeldKeysTracker, type HeldKeysOptions, type InferringHeldKeys } from './held.js';
import { createHitRegistryImpl } from './hits.js';

export { createInputActionTracker, type ActionTrackerOptions, type InputActionTracker } from './actions.js';
export { createClickSynthesizer, type ClickOptions, type ClickSynthesizer } from './clicks.js';
export { MAX_CSI_BYTES, MAX_STRING_BYTES, PASTE_IDLE_MS, REPLY_PATIENCE_MS, createStdinDecoder, type StdinDecoder } from './decoder.js';
export { FIRST_REPEAT_FRACTION, HUMAN_TAP_FLOOR_MS, MIN_REPEAT_WINDOW_MS, createHeldKeysTracker, type HeldKeysOptions, type InferringHeldKeys } from './held.js';
export {
  DEFAULT_KEYMAPS,
  applyRemaps,
  chipWidth,
  chordIdentity,
  compileChain,
  createKeymapSet,
  defineKeymap,
  fitHints,
  helpEntries,
  helpLegend,
  hintsForContext,
  keymapChain,
  liveChords,
  mouseHoldActions,
  parseRemaps,
  resolveKey,
  resolveMouse,
  validateKeymap,
  validateKeymaps,
  type ActionDef,
  type CompiledChain,
  type CompiledEntry,
  type FiredAction,
  type HelpEntry,
  type KeymapRemaps,
  type KeymapSet,
} from './keymaps.js';
export { createInputRouter, type InputReceiver, type InputRouter, type InputRouterOptions, type SystemEvent } from './router.js';
// Tier B control schemes (Phase 4): hold inference phases, hold/latch/cruise/turn, mouse look, settings.
export * from './schemes/index.js';

/**
 * A fresh decoder. Pure: feed it bytes and times, read events back. Tell it when 1016 pixel mouse
 * reports are switched on (`setMousePixels`), since they look exactly like cell reports.
 */
export function createDecoder(options?: Partial<DecoderOptions>): StdinDecoder {
  return createStdinDecoder(options);
}

/**
 * A held-key tracker. `inferred` is true on Tier B (no release events): holds then come from
 * auto-repeat timing, starting from HOLD_INFERENCE_DEFAULTS or the player's learned `timing`.
 */
export function createHeldKeys(inferred: boolean, timing?: RepeatTiming, options?: HeldKeysOptions): InferringHeldKeys {
  return createHeldKeysTracker(inferred, timing, options);
}

/**
 * An action tracker for one receiver over `chain` (innermost keymap first, user remaps applied) and
 * its own held-key tracker. The game host creates one per game session, and calls `tick(now)` every
 * frame so Tier B holds end on time.
 */
export function createActionTracker(chain: readonly Keymap[], held: HeldKeysTracker, options?: ActionTrackerOptions): InputActionTracker {
  return createInputActionTracker(chain, held, options);
}

/** An empty hit registry. */
export function createHitRegistry(): HitRegistry {
  return createHitRegistryImpl();
}
