/**
 * Tier B controls (Phase 4, decision D4, risk R5): hold inference with tap, pending and held phases,
 * the hold / latch / cruise / turn-in-place schemes, capability-based defaults with a player override,
 * mouse look and click-to-move, and the wrapper that hands a game its `ctx.controls`.
 *
 * Imports only `contracts/` and the input layer's own held.ts constants (engine.md §2).
 */

export { bindControls, controlsHelpOf, withControls, type ControlsFactory } from './bind.js';
export {
  SCHEME_NAMES,
  TIER_B_PREFERENCE,
  chooseScheme,
  defaultScheme,
  isControlScheme,
  schemeHelp,
  sharedKeyboard,
  validateControls,
  type SchemeOverride,
  type SharedKeyboard,
} from './choose.js';
export { CONTROLS_GAP_MS, CONTROLS_GAP_STEPS, TURN_WALK_AFTER_MS, createControls, neutralFrame, type Controls, type ControlsCtx, type ControlsOptions } from './controls.js';
export { TAP_IMPULSE_MS, createHoldInference, type HoldInference, type HoldInferenceOptions, type HoldPhase } from './hold.js';
export { LOOK_DEFAULTS, createMouseLook, type LookDelta, type LookPointer, type MouseLook, type MouseLookOptions } from './look.js';
export {
  DEFAULT_CONTROLS_SETTINGS,
  LOOK_SENSITIVITY_RANGE,
  controlsFor,
  parseControlsSettings,
  schemeFor,
  serializeControlsSettings,
  withGameScheme,
  type ControlChoice,
  type ControlsSettings,
} from './settings.js';
