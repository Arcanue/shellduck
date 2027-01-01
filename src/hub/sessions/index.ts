/**
 * The sessions service (docs/architecture/hub.md §5): the session registry and its built-in sources,
 * liveness, the jump orchestration, the needs-you alert path, the bus wiring, the read-only
 * snapshot for `sudocade status`, and the `sudocade report` hook writer.
 *
 * Wiring in the hub (src/hub/main.ts):
 *
 * ```ts
 * const registry = createSessionRegistry({ paths, runner, platform, writer, sources: registries.sessionSources, windows: chain, now: Date.now, log }, { env: process.env });
 * attachSessionCommands({ bus, registry, pauseForJump: () => host.pauseForJump(), now: Date.now });
 * createAlertDispatcher({ registry, settings: () => settings.get().notifications, protocols: () => term.caps.notifications, focused, playing, writeRaw: presenter.writeRaw, now: Date.now });
 * onFocusEvent((focused) => registry.setFocused(focused));   // the hub window gained or lost the focus
 * ```
 *
 * `claude agents --json` (the 'claude-agents' source) polls every 3 s only while the hub window is
 * focused AND sessions are on screen (DEC-11): the Sessions screen and the play sidebar (panel or
 * strip) each call `registry.holdVisible()` while mounted and release it when they go; the header
 * strip alone does not. Regaining the focus with either shown runs it once at once.
 */

export { createAlertDispatcher, encodeNotification, needsYouText, NOTIFICATION_LADDER, pickNotificationProtocol, planNeedsYouAlert } from './alerts.js';
export type { AlertDispatcher, AlertDispatcherDeps, AlertInput, AlertPlan } from './alerts.js';
export { attachSessionCommands } from './commands.js';
export type { SessionCommandDeps } from './commands.js';
export { foldInboxEvent, judgeInboxFile } from './fold.js';
export { backgroundDirections, endedDirections, focusTargetFor, JUMP_GUARD_MS } from './jump.js';
export {
  checkAgentPid,
  compareStart,
  createProcessProbe,
  createProcProbe,
  createPsProbe,
  createWindowsProbe,
  findAgentProcess,
  isWrapperProcess,
  lookupAgentProcess,
  looksLikeAgent,
  startVerdictFor,
} from './liveness.js';
export type { AgentLookup, AgentLookupOptions, ProcInfo, ProcessProbe } from './liveness.js';
export { CLAUDE_BACKGROUND_TARGET, expectedPrecision } from './precision.js';
export { builtinSessionSources, createSessionRegistry, RESOLVE_RETRY_MS, TOMBSTONE_MS } from './registry.js';
export type { BuiltinSourceId, SessionRegistryOptions } from './registry.js';
export { pendingMarkerName, readStdinCapped, reportHookEvent } from './report.js';
export type { ReportDeps, ReportOutcome, StdinLike } from './report.js';
export { pidExists, readSessionSnapshot } from './snapshot.js';
export type { SnapshotDeps } from './snapshot.js';
export { createClaudeAgentsSource, parseClaudeAgents } from './sources/claude-agents.js';
export { createFilesSource } from './sources/files.js';
export { createInboxSource } from './sources/inbox.js';
export { acceptRecord, clampRecord, FUTURE_SKEW_MS } from './store.js';
export { isBuiltinContext, readsRecordFiles, realScheduler } from './types.js';
export type { BackfillFields, BuiltinSourceContext, EmitOptions, HubSessionRegistry, JumpEvent, RecordFileSource, Scheduler } from './types.js';
