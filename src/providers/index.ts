/**
 * The provider layer (synthesis §3.6, decisions O1 and D9): who can sit opposite the player.
 *
 * - `local.ts`        the games' own bots (free, the default, the fallback)
 * - `claude.ts`       the player's Claude Code CLI: probe, and one warm stream-json process per match
 * - `codex.ts`        the player's Codex CLI: probe, and one warm app-server process per match
 * - `seat-driver.ts`  plays a game's provider seats through a provider, with the timeout and the
 *                     visible fallback to the Normal bot
 * - `prompt.ts`       what a model is told (public state and candidates only) and may answer
 * - `process.ts`      child processes: tracked, capped, never through a shell
 * - `env.ts`          the child environment (`SUDOCADE_INTERNAL`)
 * - `types.ts`        probe detail, cost statements, failures
 *
 * Providers live in the provider registry (`Registries.providers`): `registerBuiltinProviders` adds
 * these three the same way a plugin adds its own (`registry.register(provider)`).
 */

import type { OpponentProvider, Registry } from '../engine/contracts/index.js';
import { createClaudeProvider, type CliProviderOptions } from './claude.js';
import { createCodexProvider } from './codex.js';
import { createLocalProvider } from './local.js';

export { CLAUDE_COST_NOTE, CLAUDE_MODELS, claudeMatchArgs, claudeSignedIn, claudeTurnCost, claudeUsageTokens, claudeUserLine, createClaudeProvider, notStartedProbe, type CliProviderOptions } from './claude.js';
export { CODEX_COST_NOTE, CODEX_MAX_MODELS, codexSignedIn, codexTurnTokens, createCodexProvider, parseCodexModels } from './codex.js';
export { AGENT_SESSION_PREFIXES, AGENT_SESSION_VARS, SUDOCADE_INTERNAL_ENV, LEGACY_INTERNAL_ENV, isAgentSessionVar, providerEnv } from './env.js';
export { LOCAL_COST_NOTE, LOCAL_LEVELS, LOCAL_PROVIDER_ID, createLocalProvider } from './local.js';
export { cliCommand, findOnPath, isBatchFile, liveProviderPids, runOnce, spawnLines, stopAllProviderProcesses, type CliCommand, type LineProcess, type ProcessExit, type RunResult } from './process.js';
export { DECISION_SCHEMA, TALK_DECISION_SCHEMA, MAX_CANDIDATES, MAX_LABEL_CHARS, MAX_RULES_CHARS, MAX_SAY_CHARS, MAX_STATE_CHARS, buildMovePrompt, buildSystemPrompt, cleanPromptText, decisionSchemaFor, listedCandidates, parseDecision, spokenLine } from './prompt.js';
export { CANDIDATE_POLL_STEPS, MATCH_TOKEN_BUDGET, MAX_SEAT_FAILURES, createSeatDriver, rulesOf, type SeatDriver, type SeatDriverEvent, type SeatDriverOptions, type SeatOffReason } from './seat-driver.js';
export { ProviderError, SIGN_IN_PATTERN, abortError, failureKindOf, probeDetail, type DescribedProvider, type MoveDecisionDetail, type ProviderCost, type ProviderFailureKind, type ProviderProbeDetail, type ProviderState, type Spent } from './types.js';

/**
 * Set by a test run that brings its own `claude` and `codex`: the directory of the fake executables'
 * script and log (tests/providers). It tells the default wiring that the CLIs on PATH are the run's
 * own stand-ins and may be started (`mayStartClis`).
 */
export const FAKE_AI_ENV = 'SUDOCADE_FAKE_AI_DIR';

/**
 * Whether a hub with this environment may start the `claude` and `codex` it finds on PATH.
 *
 * Not in a run that fakes the machine: the pty harness and CI (`SUDOCADE_NO_WINDOWS=1`,
 * `SUDOCADE_FAKE_RUNNER`) and anything under a test runner (`VITEST`, in `env` or in this process).
 * That is the rule the hub uses for windows (`wantsFakeRunner`, src/hub/fake-runner.ts) and for
 * sound, and for the same reason: no test, of any part of the hub, may reach the player's real
 * tools through the default wiring. Opening the Providers section in such a run would otherwise run
 * the real CLIs' version and sign-in commands. A run that brought its own CLIs says so with
 * `SUDOCADE_FAKE_AI_DIR`, and then they are started like the real ones.
 */
export function mayStartClis(env: Readonly<Record<string, string | undefined>>, processEnv: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const set = (value: string | undefined): boolean => value !== undefined && value !== '';
  const faked = set(env.SUDOCADE_FAKE_RUNNER) || env.SUDOCADE_NO_WINDOWS === '1' || env.VITEST !== undefined || processEnv.VITEST !== undefined;
  return !faked || set(env[FAKE_AI_ENV]);
}

/**
 * Registers the built-in providers (local, claude, codex). An id that is registered already (a
 * plugin's own 'claude', a test's fake) is left alone. Returns a function that removes what was added.
 * Unless `options.allowCli` says otherwise, the CLIs are started only where `mayStartClis` allows it.
 */
export function registerBuiltinProviders(registry: Registry<OpponentProvider>, options: CliProviderOptions): () => void {
  const off: (() => void)[] = [];
  const cli: CliProviderOptions = options.allowCli !== undefined ? options : { ...options, allowCli: mayStartClis(options.env) };
  for (const provider of [createLocalProvider(), createClaudeProvider(cli), createCodexProvider(cli)]) if (!registry.has(provider.id)) off.push(registry.register(provider));
  return () => {
    for (const remove of off.splice(0)) remove();
  };
}
