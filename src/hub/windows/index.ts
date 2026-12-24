/**
 * `src/hub/windows`: the real CommandRunner, the window adapters and the jump chain (hub.md §6,
 * research 07). Entry points:
 *
 * - `createNodeRunner()`: the CommandRunner every hub service uses (argv only, timeouts, no tty).
 * - `createWindowChain({ platform, env, runner, now, builtins: { raise } })`: the `WindowChain`
 *   (`focus` for jumps, `focusSelf` for `/play`, `openWindow` for `ducky open`, `detectAll` for
 *   Settings and `ducky doctor windows`) with every built-in adapter registered.
 * - `resolveSelfTarget(…)` / `hubTerminalFacts(…)`: the hub's own window, for `focusSelf` and
 *   `run/hub.json`.
 * - `pruneRaiseRequests(dir, now)`: housekeeping for `run/raise/`.
 *
 * Plugins add adapters to `chain.adapters` (a Registry<WindowAdapter>) the same way the built-ins are
 * added; the optional WindowAdapter facts (`promises`, `raises`, `defaultOpen`: contracts/windows.ts)
 * are theirs to declare too (`defaultOpen` makes an adapter a platform default for `ducky open`).
 */

export { createNodeRunner, mergeEnv, type NodeRunnerOptions } from './runner.js';
export { createWindowChain, withTimeout, type DuckyWindowChain, type WindowChainOptions } from './chain.js';
export { builtinWindowAdapters, registerBuiltinWindowAdapters, type BuiltinAdapterOptions } from './builtins.js';
export { resolveSelfTarget, hubTerminalFacts, type SelfTargetOptions } from './self.js';
export { pruneRaiseRequests, type SessionRaiseOptions } from './adapters/session.js';
export { sessionDirections } from './adapters/directions.js';
export { identifyTerminal, terminalDisplayName, bundleIdFor, TERMINALS, type TerminalId, type TerminalInfo } from './identify.js';
export { adapterEnv, type ChainTarget, type DuckyWindowAdapter, type FocusTargetExtras, type DefaultOpener } from './types.js';
export { ttyOfPid, emulatorOf } from './procinfo.js';
export { createLinuxNotifier } from './linux-notify.js';
export { createWinNotifier } from './win-notify.js';
export { rememberScreen } from './win-window.js';
