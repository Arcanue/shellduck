/**
 * The engine's public API: what `src/commands`, the hub (Phase 1) and plugins import. Layers keep
 * their own index files for engine-internal use; this file picks what an embedder needs and leaves
 * out internals (encoder tables, probe batches, sink plumbing) so they can change freely.
 *
 * Contracts come through whole: they are the stable types and pure helpers every game and plugin
 * codes against (docs/architecture/engine.md §1). Games import contracts directly
 * (`src/engine/contracts/index.js`), never this file, so loading a game never loads the terminal,
 * the presenter or the writer worker.
 */

export * from './contracts/index.js';

// ─── Terminal ────────────────────────────────────────────────────────────────────────────────────
export {
  TERM_RESET_SEQUENCE,
  capsFromEnvironment,
  createFileCapsCache,
  createMemoryCapsCache,
  createNodeTermIO,
  nodeProcess,
  openTerminal,
  resetTerminal,
  teardownPowerShellCommand,
  teardownShellCommand,
  termReset,
} from './term/index.js';
export type { CapsCache, SudocadeTerminalSession, ExitSignal, OpenTerminalOptions, ProbeFacts, ProcessLike, SessionState } from './term/index.js';

// ─── Input ───────────────────────────────────────────────────────────────────────────────────────
export { createActionTracker, createDecoder, createHeldKeys, createHitRegistry, createInputRouter } from './input/index.js';
export type { InferringHeldKeys, InputActionTracker, InputRouterOptions, StdinDecoder, SystemEvent } from './input/index.js';
// Control schemes (Tier B controls): the host binds them to games that declare `controls`.
export {
  DEFAULT_CONTROLS_SETTINGS,
  SCHEME_NAMES,
  bindControls,
  chooseScheme,
  controlsFor,
  createControls,
  parseControlsSettings,
  schemeFor,
  schemeHelp,
  serializeControlsSettings,
  sharedKeyboard,
  validateControls,
  withControls,
  withGameScheme,
} from './input/index.js';
export type { ControlChoice, Controls, ControlsFactory, ControlsOptions, ControlsSettings, SchemeOverride, SharedKeyboard } from './input/index.js';

// ─── Render ──────────────────────────────────────────────────────────────────────────────────────
export { CellPresenter, createCellPresenter, createGlyphMeasure, createQuantizer, createSurface, fitPicture, reduceRgbBits, truncateText, wrapText } from './render/index.js';
export type { CellFrameStats, CellPresenterOptions, CellPresenterTotals } from './render/index.js';

// ─── Loop ────────────────────────────────────────────────────────────────────────────────────────
export { createFixedStepLoop, createQualityLadder, defaultLadderRungs, systemClock } from './loop/index.js';
export type { AdaptiveQualityLadder, PreciseClock } from './loop/index.js';

// ─── Game host ───────────────────────────────────────────────────────────────────────────────────
export {
  ACTION_PAUSE,
  ACTION_QUIT,
  DEMO_MIN_FPS,
  GAME_HOST_KEYMAP,
  connectFenceAcks,
  defaultPauseOverlay,
  drawTitleCard,
  drawTooSmallCard,
  presenterDisplay,
  runDemoHeadless,
  startDemo,
  startGameSession,
} from './game/index.js';
export type {
  DemoBudgetReport,
  DemoRunner,
  DemoRunnerOptions,
  GameDisplay,
  GameSession,
  GameSessionEnd,
  GameSessionHooks,
  GameSessionOptions,
  InputSource as GameInputSource,
  PauseOverlay,
} from './game/index.js';

// ─── Deterministic fixed-point maths (real-time netplay games import it straight from here or from './fixed')
export * from './fixed/index.js';

// ─── Rollback netcode ────────────────────────────────────────────────────────────────────────────
// What a LAN host needs; the test tools (sync-test, simulated network, swarm) come from './rollback/index.js'.
export { ROLLBACK_DEFAULTS, createRollbackMatch, createRollbackSession } from './rollback/index.js';
export type { PeerInfo, RollbackConfig, RollbackEvent, RollbackLink, RollbackMatch, RollbackMatchOptions, RollbackSession, RollbackStats, RollbackStatus } from './rollback/index.js';

// ─── App (composition) ───────────────────────────────────────────────────────────────────────────
export * from './app/index.js';
