/**
 * Terminal layer (owner: the term builder; see docs/architecture/engine.md §Ownership).
 *
 * Responsibilities: raw mode, fingerprinting from the environment, the DA1-sentinel probe batch,
 * the per-terminal caps cache, the built-in TerminalProfiles (quirks and allowlists), pushing and
 * popping modes (kitty flags or win32-input-mode), exit/signal/SIGTSTP handling, and the canonical
 * teardown. Also backs `sudocade doctor` and `sudocade term-reset`.
 *
 * Module map:
 * - `env.ts`       what the environment says (multiplexers, SSH, CI, ConPTY, overrides, timeouts)
 * - `profiles.ts`  built-in TerminalProfiles and identity resolution
 * - `probe.ts`     query batches, ProbeFacts, the reply collector (the reply-matching hook)
 * - `derive.ts`    facts + environment + profile + overrides → TerminalCaps
 * - `cache.ts`     `$SUDOCADE_HOME/terminals.json`
 * - `modes.ts`     mode transitions, teardown, `term-reset`, launcher commands
 * - `process.ts`   exit, signal and job-control hooks
 * - `node-io.ts`   TermIO over Node's stdin/stdout
 * - `session.ts`   the TerminalSession and `openTerminal`
 * - `testkit.ts`   fakes for tests and the harness (a scripted terminal, decoder, clock, process)
 */

import type { CapsOverrides, TermIO, TerminalCaps } from '../contracts/index.js';
import { deriveCaps, estimatedFacts } from './derive.js';
import { fingerprintEnvironment, isInteractive, mergeOverrides, overridesFromEnv } from './env.js';
import { resetTerminal } from './modes.js';
import { DEFAULT_SIZE, createNodeTermIO } from './node-io.js';
import { resolveIdentity } from './profiles.js';

export { CAPS_CACHE_VERSION, cacheKey, createFileCapsCache, createMemoryCapsCache, type CachedTerminal, type CapsCache } from './cache.js';
export { cellSizeOf, deriveCaps, estimatedFacts, repaintMode, sameCaps, type DeriveInput } from './derive.js';
export {
  PROBE_TIMEOUT_LOCAL_MS,
  PROBE_TIMEOUT_REMOTE_MS,
  escTimeoutMs,
  fingerprintEnvironment,
  isInteractive,
  mergeOverrides,
  overridesFromEnv,
  passiveReason,
  probeTimeoutMs,
  type Env,
  type EnvFingerprint,
  type PassiveReason,
} from './env.js';
export {
  KITTY_DELETE_IMAGES,
  MODES_OFF,
  TERM_RESET_SEQUENCE,
  resetTerminal,
  teardownPowerShellCommand,
  teardownSequence,
  teardownPrintfCommand,
  teardownShellCommand,
  transition,
  type ModeState,
} from './modes.js';
export { DEFAULT_SIZE, createNodeTermIO, vtInputState, type NodeTermIOOptions, type VtInputSource } from './node-io.js';
export { TERMINALS_CACHE_FILE, sudocadeHome, terminalsCachePath } from './paths.js';
export { NO_FACTS, PROBED_MODES, ReplyCollector, identifyBatch, type ProbeFacts, type WidthFacts } from './probe.js';
export { exitSignals, installExitHooks, nodeProcess, type ExitSignal, type ProcessLike } from './process.js';
export {
  BUILTIN_TERMINAL_PROFILES,
  extendedQuirks,
  parseXtversion,
  registerBuiltinTerminalProfiles,
  resolveIdentity,
  type BuiltinTerminalProfile,
  type ExtendedQuirks,
} from './profiles.js';
export { SUSPEND_WAIT_MS, openTerminal, systemTermClock, type SudocadeTerminalSession, type OpenTerminalOptions, type SessionState } from './session.js';

/**
 * Caps from the environment alone (no probe): Tier D when there is no TTY. For `--json` and CI.
 * `io` supplies the environment, TTY state, platform and VT-input state (no I/O is done). On a TTY
 * whose terminal a profile recognises, the estimate assumes what the profile says the terminal has
 * (kitty keyboard, sync); `probe.answered` stays false and `probe.source` is 'env'.
 */
export function capsFromEnvironment(io: Pick<TermIO, 'env' | 'isTTY' | 'platform' | 'vtInput'>, overrides?: CapsOverrides): TerminalCaps {
  const fp = fingerprintEnvironment(io);
  const { identity, profile } = resolveIdentity({ term: fp.term }, io.env);
  return deriveCaps({
    env: fp,
    facts: estimatedFacts(profile),
    identity,
    profile,
    overrides: mergeOverrides(overrides, overridesFromEnv(io.env)),
    size: DEFAULT_SIZE,
    source: 'env',
    assumeAnswered: isInteractive(fp) && profile !== undefined,
  });
}

/**
 * `sudocade term-reset`: writes the canonical teardown to the terminal and restores cooked mode (`stty
 * sane` on POSIX, a raw/cooked toggle on Windows). The hub launcher runs it after the hub exits
 * abnormally, which covers `kill -9`. Returns false when cooked mode could not be restored.
 */
export function termReset(io: TermIO = createNodeTermIO()): boolean {
  return resetTerminal({ write: (bytes) => io.write(bytes), platform: io.platform, setRawMode: (raw) => io.setRawMode(raw) });
}
