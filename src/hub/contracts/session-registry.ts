/**
 * The session registry and its plug-in sources (synthesis §3.4, research 06 §4.2, 07 §7.4).
 *
 * The registry (implemented in `src/hub/sessions`) owns every SessionView the hub shows: it starts
 * the sources, validates and merges what they emit (sessions.ts `shouldReplace` + `mergeRecord`),
 * applies the timing rules (done → idle, gone → hidden), keeps the user's view state (seen,
 * hidden), and runs jumps through the window adapter chain. The shell and the IPC server read it
 * only through this interface.
 *
 * Sources are plug-ins (O11). The built-ins:
 * - 'claude-files': `sessions/claude-*.json` written by the Claude mod (fs.watch + rescan).
 * - 'hook-inbox': `inbox/*.evt` from Codex hooks and Claude's fallback hooks, folded into records.
 * - 'claude-agents': `claude agents --json` every 3 s while the hub window is focused and the
 *   Sessions screen or the play sidebar is on screen (adds sessions the mod missed, corrects states,
 *   marks absent ones). Read-only and spends no tokens.
 * - liveness: every source's records are checked against `agentPid` + `agentStart`; a dead agent
 *   becomes 'gone' (source 'reconcile').
 * A plugin can add a source for another agent the same way.
 */

import type { Registry } from '../../engine/contracts/index.js';
import type { AtomicWriter, SudocadePaths } from './home.js';
import type { CommandRunner } from './runner.js';
import type { AgentId, SessionCounts, SessionRecord, SessionView } from './sessions.js';
import type { JumpResult, WindowChain } from './windows.js';

/** Ids of the built-in sources. */
export const BUILTIN_SESSION_SOURCES = Object.freeze(['claude-files', 'hook-inbox', 'claude-agents'] as const);

/** Why a source is asked to refresh. */
export type RefreshReason = 'start' | 'timer' | 'watch' | 'nudge' | 'visible' | 'jump';

/** What a source gets from the registry. */
export interface SessionSourceContext {
  readonly paths: SudocadePaths;
  readonly runner: CommandRunner;
  readonly platform: string;
  /** Epoch ms. */
  now(): number;
  /**
   * Reports a record. The registry validates it (`validateSessionRecord`), merges it with what it
   * has, and writes `sessions/<key>.json` when the source is not the file itself (the hub is the
   * single writer of hook-derived and reconciled records).
   */
  emit(record: SessionRecord): void;
  /** Reports that a session's file was deleted or its agent is unknown to this source now. */
  forget(agent: AgentId, id: string): void;
  /** The records the registry holds now (for reconciliation). */
  current(): readonly SessionRecord[];
  log(message: string): void;
}

/** A running source. */
export interface SessionSourceHandle {
  /** Re-reads now. Must not throw: errors are logged and the source keeps its last state. */
  refresh(reason: RefreshReason): Promise<void>;
  stop(): Promise<void> | void;
}

/** A plug-in that discovers sessions or their states. */
export interface SessionSource {
  /** Unique id ('claude-files', 'hook-inbox', a plugin's 'acme.aider'). */
  readonly id: string;
  readonly label: string;
  /** The agents it reports on. */
  readonly agents: readonly AgentId[];
  /** Refresh period; undefined means only on start, watch events and nudges. */
  readonly intervalMs?: number;
  /**
   * Only refresh on the timer while sessions are on screen and the hub window is focused
   * (`SessionRegistry.setVisible` / `holdVisible`, `HubSessionRegistry.setFocused`).
   */
  readonly onlyWhenVisible?: boolean;
  start(ctx: SessionSourceContext): Promise<SessionSourceHandle>;
}

/** What changed in the registry. */
export interface SessionChange {
  readonly kind: 'added' | 'updated' | 'removed' | 'view';
  readonly keys: readonly string[];
  /** Keys that just entered a needs-* or error state (alerts, the duck's sign, toasts). */
  readonly alerts: readonly string[];
}

/** Options for `SessionRegistry.list`. */
export interface ListOptions {
  readonly includeHidden?: boolean;
  /**
   * Include sessions shown as 'gone' (default false). The registry keeps a gone session for
   * SESSION_TIMING.goneHideMs (sessions.ts), ranked last, so the Sessions screen, the play sidebar
   * and `sudocade status` can show it dimmed; then it is dropped and its file deleted.
   */
  readonly includeGone?: boolean;
  readonly agent?: AgentId;
}

/** Options for a jump. */
export interface JumpOptions {
  /** Skip a cached target and run the whole chain. */
  readonly fresh?: boolean;
}

/** The hub's sessions. */
export interface SessionRegistry {
  /** Sessions in display order (`compareSessions`). */
  list(options?: ListOptions): readonly SessionView[];
  get(key: string): SessionView | undefined;
  counts(): SessionCounts;
  /** The session `J` jumps to: the first needs-* or error, else the oldest unseen done. */
  mostUrgent(): SessionView | undefined;
  /** Calls `listener` after every change; returns the unsubscribe function. */
  subscribe(listener: (change: SessionChange) => void): () => void;
  /** The user saw the session (it was jumped to, or selected for a while in Sessions). */
  markSeen(key: string): void;
  /** Hides a session until its state changes. */
  hide(key: string): void;
  unhide(key: string): void;
  /** Whether sessions are on screen (gates 'onlyWhenVisible' sources such as `claude agents`). */
  setVisible(visible: boolean): void;
  /**
   * Holds "sessions are on screen" until the returned release is called (idempotent). Holds are
   * counted, so the Sessions screen and the play sidebar can each hold it while mounted without
   * undoing each other; `setVisible(true)` counts as one more hold. Optional: a registry without it
   * is driven through `setVisible`.
   */
  holdVisible?(): () => void;
  /** Refreshes every source now (an IPC `sessions-changed` nudge, the Sessions screen opening). */
  refresh(reason?: RefreshReason): Promise<void>;
  /**
   * Focuses the session's terminal through the window adapter chain and marks it seen. The caller
   * (the hub host) pauses the running game first (`session-jump`). Never throws.
   */
  jump(key: string, options?: JumpOptions): Promise<JumpResult>;
  stop(): Promise<void>;
}

/**
 * What `createSessionRegistry` (src/hub/sessions) needs; the hub's composition root (src/hub/main.ts)
 * builds it. Sources come from a registry (O11) so a plugin can add one before or after start.
 */
export interface SessionRegistryDeps {
  readonly paths: SudocadePaths;
  readonly runner: CommandRunner;
  readonly platform: string;
  readonly writer: AtomicWriter;
  /** Built-in sources are registered here by the sessions module itself; plugins add theirs. */
  readonly sources: Registry<SessionSource>;
  /** Runs jumps (windows.ts). The registry builds the FocusTarget from the record and caches `resolved`. */
  readonly windows: Pick<WindowChain, 'focus'>;
  /** Epoch ms. */
  now(): number;
  log(message: string): void;
}

/** Options of a read-only snapshot. */
export interface SnapshotOptions {
  /** Fold `inbox/*.evt` into the result too, without writing or deleting anything. */
  readonly foldInbox?: boolean;
  /**
   * List gone sessions younger than SESSION_TIMING.goneHideMs (last, with state 'gone'), as the hub
   * does. Default true: `sudocade status` shows what ended in the last minutes; `false` leaves them out.
   */
  readonly includeGone?: boolean;
}

/**
 * Reads the sessions without a hub (`sudocade status` when no hub answers, `sudocade doctor`): validates
 * the record files, optionally folds the inbox in memory, applies the timing rules and sorts. Never
 * writes, deletes or runs anything. Implemented in src/hub/sessions as `readSessionSnapshot`.
 */
export type ReadSessionSnapshot = (paths: SudocadePaths, now: number, options?: SnapshotOptions) => Promise<readonly SessionView[]>;

// ─── The hub registry's extras (what `createSessionRegistry` returns and gives its sources) ──────

/**
 * Fields a source (or the liveness pass) may fill in on a record it does not own, without changing
 * its `seq`, `state` or `source`: what it learned about the same session from elsewhere.
 */
export type BackfillFields = Partial<Pick<SessionRecord, 'agentPid' | 'agentStart' | 'tty' | 'title' | 'target'>>;

/** Options of an emit (BuiltinSourceContext). */
export interface EmitOptions {
  /**
   * Accept the record but raise no alert for it: a session discovered in a state it was already in
   * (the first `claude agents` poll after the hub starts).
   */
  readonly quiet?: boolean;
}

/**
 * The context the hub's registry gives every source: the contract's, plus extras a source may
 * feature-detect (`typeof ctx.backfill === 'function'`), so a plain SessionSourceContext still works.
 */
export interface BuiltinSourceContext extends SessionSourceContext {
  emit(record: SessionRecord, options?: EmitOptions): void;
  /** Fills in fields of a known session (see BackfillFields); a no-op for unknown sessions. */
  backfill(agent: AgentId, id: string, fields: BackfillFields): void;
}

/**
 * A source whose records are the record files themselves (`claude-files`): the registry never
 * writes back what such a source emits (it is already on disk), and a `forget` from it means the
 * file was deleted.
 */
export interface RecordFileSource extends SessionSource {
  readonly recordFiles: true;
}

/**
 * Jump lifecycle events. `started` fires before the window chain runs, so the host can pause the
 * live game ('session-jump') and open its pause menu first: only one game is ever live, and `/play`
 * from any session comes back to it paused (O3).
 */
export type JumpEvent = { readonly type: 'started'; readonly key: string } | { readonly type: 'finished'; readonly key: string; readonly result: JumpResult };

/** The registry the hub runs (`createSessionRegistry`): the contract plus lifecycle extras. */
export interface HubSessionRegistry extends SessionRegistry {
  /** Resolves once every source started and the first scan finished (errors are logged, never thrown). */
  readonly ready: Promise<void>;
  /** Calls `listener` around every jump (see JumpEvent); returns the unsubscribe function. */
  onJump(listener: (event: JumpEvent) => void): () => void;
  /** Whether sessions are on screen (a `setVisible(true)` or a `holdVisible` hold is in force). */
  isVisible(): boolean;
  holdVisible(): () => void;
  /**
   * Whether the hub window has the focus (starts true). 'onlyWhenVisible' sources (`claude agents`)
   * poll only while sessions are on screen AND the window is focused; regaining the focus with
   * sessions on screen refreshes them once at once.
   */
  setFocused(focused: boolean): void;
}
