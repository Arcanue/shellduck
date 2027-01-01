/**
 * `<home>` on disk (docs/architecture/hub.md §3; contracts/home.ts): creating the private
 * directories, atomic versioned writes, the launch claim, the rotating redacted log, the settings
 * file and the hub launcher. Everything that writes under the home goes through here.
 *
 * Module map:
 * - `host.ts`            process facts → HomeEnv → SudocadePaths
 * - `dirs.ts`            private directory checks (`lstat` + `privateDirProblems`), `ensureHome`
 * - `atomic.ts`          `createAtomicWriter`, `readJsonFile`, `cleanupTempFiles`
 * - `claim.ts`           the launch claim (`claimLaunch`, `releaseLaunch`, `clearLaunchClaim`)
 * - `log.ts`             `createLogWriter` (rotation, redaction, line caps)
 * - `settings-store.ts`  `readSettingsOnce`, `createSettingsStore`, `openSettingsStore`
 * - `import-old.ts`     `importOldHome`: a player's files from the home under the old name, once
 * - `launcher.ts`        `bin/sudocade-hub` (sh) and `bin\sudocade-hub.cmd`, `installLauncher`
 */

export { currentUid, homeEnvOf, homeWarningOf, pathsFor, type HomeHost } from './host.js';
export { checkPrivateDir, ensureHome, ensurePrivateDir, tightenOwnedDir, type DirCheck, type DirOwner, type HomeCheck } from './dirs.js';
export { cleanupTempFiles, createAtomicWriter, isVersioned, MAX_JSON_FILE_BYTES, readJsonFile, type AtomicWriterOptions, type JsonRead, type JsonReadFailure } from './atomic.js';
export { BREAK_STALE_MS, claimLaunch, clearLaunchClaim, isProcessAlive, parseLaunchClaim, readLaunchClaim, releaseLaunch, type ClaimOptions, type ClaimOutcome } from './claim.js';
export { CRASH_LINE_MAX_BYTES, createLogWriter, cutUtf8, formatLogLine, writeCrashLineSync, type HubLog, type LogLevel, type LogWriterOptions } from './log.js';
export { importOldHome, type ImportOutcome } from './import-old.js';
export {
  createSettingsStore,
  DEFAULT_SETTINGS_DEBOUNCE_MS,
  openSettingsStore,
  readSettingsOnce,
  type FileSettingsStore,
  type SettingsRead,
  type SettingsStoreOptions,
} from './settings-store.js';
export { hubLauncherCmd, hubLauncherSh, installLauncher, launcherArgv, launcherScriptFor, shQuote, type LauncherInstall, type LauncherTarget } from './launcher.js';
