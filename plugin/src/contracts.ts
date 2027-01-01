/**
 * The pure hub contracts the mod needs. The mod has no Node and imports nothing at run time
 * (hub.md §11), so plugin/scripts/build-mod.mjs bundles these into plugin/hooks/register.js.
 * Only pure code may come through here: no Node built-ins, no `process`.
 */

export { cleanUntrustedText } from '../../src/hub/contracts/text.js';
export {
  isInternalAgentEnv,
  isSafeSessionId,
  SESSION_FIELD_LIMITS,
  SESSION_RECORD_VERSION,
  sessionFileName,
  TERMINAL_ENV_KEYS,
  pickTerminalEnv,
  type SessionRecord,
  type SessionState,
  type TerminalEnv,
} from '../../src/hub/contracts/sessions.js';
export { parseRaiseRequest, RAISE_POLL_MS, raiseRequestFileName } from '../../src/hub/contracts/raise.js';
export { atomicTempPath, isAbsolutePath, joinPath, resolveSudocadeHome } from '../../src/hub/contracts/home.js';
export type { OpenResult } from '../../src/hub/contracts/open.js';
