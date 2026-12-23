/**
 * Game host layer (owner: the loop/game-host builder; see docs/architecture/engine.md §11).
 *
 * - `startGameSession`: runs one GameModule in a viewport: seeds it, feeds `input()`/`sample()` and
 *   bot inputs into `step()` at `meta.simHz`, renders into the view it is given, drains events to
 *   audio and progression callbacks, pauses on focus loss, and owns the pause menu and the "make it
 *   bigger" card. It reaches the terminal only through GameDisplay and InputSource, so the hub
 *   (Phase 1) reuses it beside the sessions sidebar and tests drive it with fakes.
 * - `startDemo`: attract mode for picker previews (bots, recordings or a custom loop; muted; budgeted).
 * - `runSimulation`, `checkDeterminism`, `rollbackSyncTest`, `stateHash`: the deterministic harness
 *   for replay, lockstep and rollback tests.
 * - `createMatch`: the input-ordering core all three share.
 */

export { DEFAULT_BOT_LEVEL, botRngSeed, createMatch, restartSeed, usesStrictInputs } from './match.js';
export type { Match, MatchOptions, MatchRestore, StepInputs } from './match.js';

export { DEFAULT_RENDER_FPS, DEFAULT_RESULT_DELAY_MS, QUIT_KEY_GUARD_MS, startGameSession } from './session.js';
export type { GameSession, GameSessionEnd, GameSessionEndReason, GameSessionHooks, GameSessionOptions, ChatCard, SessionOwnTalk, SessionTalk } from './session.js';

export { connectFenceAcks, presenterDisplay } from './display.js';
export type { FenceAckListener, GameDisplay, InputSource, PresenterDisplayOptions } from './display.js';

export { ACTION_CHAT, ACTION_PAUSE, ACTION_QUIT, GAME_HOST_CONTEXT, GAME_HOST_KEYMAP, HOST_ACTIONS, gameHostActionFor, hostActionFor } from './host-keymap.js';
export { defaultPauseOverlay } from './overlay.js';
export type { DefaultPauseOverlay, PauseCommand, PauseOverlay, PauseOverlayCtx } from './overlay.js';
export { centerLines, centerText, drawTitleCard, drawTooSmallCard, firstFitting } from './cards.js';
export { VERSUS_XP, baseXpFor, cueOptionsOf, forwardToAudio } from './events.js';
export type { CueFallbacks } from './events.js';

export {
  DEMO_BUDGET_CELLS,
  DEMO_BUDGET_RETRY_MAX_MS,
  DEMO_BUDGET_RETRY_MS,
  DEMO_BUDGET_STRIKES,
  DEMO_BUDGET_WINDOW,
  DEMO_DEFAULT_FPS,
  DEMO_DEFAULT_LOOP_MS,
  DEMO_DISSOLVE_FRAMES,
  DEMO_DWELL_MS,
  DEMO_FRAME_BUDGET_MS,
  DEMO_MAX_FPS,
  DEMO_MIN_FPS,
  DEMO_TITLE_MS,
  DEMO_WARMUP_FRAMES,
  createDemoRun,
  demoBudgetMs,
  demoFps,
  demoOpts,
  dissolveShowsDemo,
  drawGameTitleCard,
  isAnimatedDemo,
  runDemoHeadless,
  startDemo,
} from './demo.js';
export type {
  DemoBudgetReport,
  DemoPhase,
  DemoRunContext,
  DemoRunState,
  DemoRunner,
  DemoRunnerOptions,
  DemoStaticReason,
  DemoStats,
  HeadlessDemoOptions,
  HeadlessDemoResult,
} from './demo.js';

export { canonicalHash, checkDeterminism, checkInputCodec, rollbackSyncTest, runSimulation, simulationOpts, stateHash } from './sim.js';
export type { DeterminismReport, SimScript, SimulationOptions, SimulationResult, SyncTestOptions, SyncTestProblem, TaggedEvent } from './sim.js';
