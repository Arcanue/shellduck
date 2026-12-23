/**
 * Loop layer (owner: the loop/game-host builder; see docs/architecture/engine.md §11).
 *
 * The monotonic Clock with absolute-deadline timers (`systemClock`, and `manualClock` for tests), the
 * fixed-step loop with render interpolation, pause reasons and idle sleep (`createFixedStepLoop`),
 * and the adaptive quality ladder (`createQualityLadder`, `defaultLadderRungs`).
 *
 * Imports only `contracts/` and `util/` (engine.md §2), so the game host, the hub and the demo
 * runner can all drive it.
 */

export { DEFAULT_SPIN_MS, MANUAL_CLOCK_MAX_FIRES, isPreciseClock, manualClock, systemClock } from './clock.js';
export type { ManualClock, PreciseClock } from './clock.js';
export { frameClock } from './win-clock.js';
export { applyWindowEvent, createFixedStepLoop, resolveFixedStepConfig } from './fixed-step.js';
export type { FixedStepOptions } from './fixed-step.js';
export { LADDER_DEFAULTS, LADDER_FPS, createQualityLadder, defaultLadderRungs, frameTarget } from './ladder.js';
export type { AdaptiveQualityLadder, LadderOptions, LadderRungInputs } from './ladder.js';
