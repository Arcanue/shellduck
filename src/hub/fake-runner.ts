/**
 * A CommandRunner that never touches another program's window: what the hub and `sudocade open` use in
 * the pty harness, in CI and in any run that sets `SUDOCADE_NO_WINDOWS=1` or `SUDOCADE_FAKE_RUNNER=<file>`.
 *
 * Every command is answered "failed" (exit 1) without running, and recorded, one JSON line per
 * command, in the file `SUDOCADE_FAKE_RUNNER` names (or nowhere). The only exception is `ps`, which is
 * read-only and which liveness and self-registration need: it runs for real when a real runner is
 * given. So a jump in a test runs the whole window chain (adapters see their tools "on PATH") and
 * ends in written directions, and the recording shows exactly what the chain would have run.
 */

import { appendFileSync } from 'node:fs';

import type { CommandResult, CommandRunner, DetachedResult } from './contracts/index.js';

/** Programs the fake runner passes through to the real one (read-only process lookups). */
export const FAKE_RUNNER_PASSTHROUGH: ReadonlySet<string> = new Set(['ps']);

/** One recorded command. */
export interface FakeRunnerEntry {
  readonly at: number;
  readonly kind: 'run' | 'spawn' | 'which';
  readonly argv: readonly string[];
  readonly passthrough?: boolean;
}

/** Options of `createFakeWindowRunner`. */
export interface FakeWindowRunnerOptions {
  /** Where each command goes (default: nowhere). */
  readonly record?: (entry: FakeRunnerEntry) => void;
  /** The real runner, for the passthrough programs (default: none, so `ps` fails too). */
  readonly real?: CommandRunner;
  readonly now?: () => number;
}

const FAILED = 'sudocade: fake runner (no real windows in this run)';

function baseName(program: string): string {
  const parts = program.split(/[\\/]/);
  return (parts[parts.length - 1] ?? program).replace(/\.exe$/i, '');
}

/** The fake runner. */
export function createFakeWindowRunner(options: FakeWindowRunnerOptions = {}): CommandRunner {
  const now = options.now ?? Date.now;
  const record = (entry: Omit<FakeRunnerEntry, 'at'>): void => {
    try {
      options.record?.({ at: now(), ...entry });
    } catch {
      // Recording is best effort.
    }
  };
  return {
    async run(argv, runOptions): Promise<CommandResult> {
      const program = argv[0] ?? '';
      if (options.real !== undefined && FAKE_RUNNER_PASSTHROUGH.has(baseName(program))) {
        record({ kind: 'run', argv, passthrough: true });
        return options.real.run(argv, runOptions);
      }
      record({ kind: 'run', argv });
      return { code: 1, signal: null, stdout: '', stderr: FAILED, timedOut: false, ms: 0 };
    },
    async spawnDetached(argv): Promise<DetachedResult> {
      record({ kind: 'spawn', argv });
      return { ok: false, error: 'spawn-failed', detail: FAILED };
    },
    async which(program): Promise<string | undefined> {
      if (options.real !== undefined && FAKE_RUNNER_PASSTHROUGH.has(baseName(program))) return options.real.which(program);
      record({ kind: 'which', argv: [program] });
      return /^[\w.+-]{1,64}$/.test(program) ? `/fake/bin/${program}` : undefined;
    },
  };
}

/**
 * Whether this environment asks for the fake runner: `SUDOCADE_FAKE_RUNNER` or `SUDOCADE_NO_WINDOWS=1` in
 * `env`, and always under vitest (`VITEST` in `env` or in this process), so no test can open, focus
 * or query a real window through the default wiring (tests that need a runner inject their own).
 */
export function wantsFakeRunner(env: Readonly<Record<string, string | undefined>>, processEnv: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.SUDOCADE_FAKE_RUNNER !== undefined && env.SUDOCADE_FAKE_RUNNER !== '') || env.SUDOCADE_NO_WINDOWS === '1' || env.VITEST !== undefined || processEnv.VITEST !== undefined;
}

/**
 * The runner for this environment: the fake one (recording to `SUDOCADE_FAKE_RUNNER` when it names a
 * file) when `wantsFakeRunner`, else `real()`.
 */
export function runnerForEnv(env: Readonly<Record<string, string | undefined>>, real: () => CommandRunner): CommandRunner {
  if (!wantsFakeRunner(env)) return real();
  const file = env.SUDOCADE_FAKE_RUNNER;
  return createFakeWindowRunner({
    real: real(),
    ...(file !== undefined && file !== '' ? { record: (entry: FakeRunnerEntry) => appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 }) } : {}),
  });
}
