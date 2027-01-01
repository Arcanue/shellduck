/**
 * Test doubles shared by every hub builder: a scripted CommandRunner (no process is ever started),
 * so window adapters, the `claude agents` source and `sudocade open` are tested against recorded
 * fixtures (research 07: "adapters are tested through an injected command runner").
 *
 * Fixture matching: the first fixture whose `match` accepts the argv answers; a fixture with
 * `times` answers that many calls and is then skipped. An unmatched call answers `not-found`
 * (as if the program were missing) unless `strict` is set, which throws so the test fails loudly.
 */

import type { CommandResult, CommandRunner, DetachedOptions, DetachedResult, RunOptions } from './runner.js';
import { spawnFailure, validateArgv } from './runner.js';

/** One scripted answer. */
export interface RunnerFixture {
  /**
   * Which calls it answers: an exact argv, an argv prefix ending in '…' (`['osascript', '…']`), or a
   * predicate.
   */
  readonly match: readonly string[] | ((argv: readonly string[], options?: RunOptions) => boolean);
  /** The result (fields default to a clean exit with empty output). */
  readonly result?: Partial<CommandResult>;
  /** Answers this many calls, then is skipped (default: unlimited). */
  readonly times?: number;
  /** For `spawnDetached` calls. */
  readonly detached?: DetachedResult;
}

/** One call the fake saw. */
export interface RecordedCall {
  readonly kind: 'run' | 'detached' | 'which';
  readonly argv: readonly string[];
  readonly options?: RunOptions | DetachedOptions;
}

/** A CommandRunner that answers from fixtures and records every call. */
export interface FakeRunner extends CommandRunner {
  readonly calls: readonly RecordedCall[];
  /** The argv of every `run` call, joined with spaces (handy for snapshot assertions). */
  commands(): string[];
  /** Adds fixtures at the end. */
  add(...fixtures: RunnerFixture[]): void;
}

/** Options of `createFakeRunner`. */
export interface FakeRunnerOptions {
  /** Program name → absolute path for `which` (missing names resolve to undefined). */
  readonly programs?: Readonly<Record<string, string>>;
  /** Throw on a call no fixture answers. */
  readonly strict?: boolean;
  /** Validate argv as this platform's runner would (`validateArgv(argv, platform)`: 'win32' refuses batch files). */
  readonly platform?: string;
}

/** The prefix marker in fixture argv. */
export const ANY_REST = '…';

/** A new fake runner. */
export function createFakeRunner(fixtures: readonly RunnerFixture[] = [], options: FakeRunnerOptions = {}): FakeRunner {
  const list: Array<{ fixture: RunnerFixture; used: number }> = fixtures.map((fixture) => ({ fixture, used: 0 }));
  const calls: RecordedCall[] = [];

  const matches = (f: RunnerFixture, argv: readonly string[], opts?: RunOptions): boolean => {
    if (typeof f.match === 'function') return f.match(argv, opts);
    const m = f.match;
    if (m[m.length - 1] === ANY_REST) {
      const prefix = m.slice(0, -1);
      return argv.length >= prefix.length && prefix.every((p, i) => argv[i] === p);
    }
    return m.length === argv.length && m.every((p, i) => argv[i] === p);
  };

  const find = (argv: readonly string[], opts?: RunOptions): RunnerFixture | undefined => {
    for (const entry of list) {
      if (entry.fixture.times !== undefined && entry.used >= entry.fixture.times) continue;
      if (!matches(entry.fixture, argv, opts)) continue;
      entry.used++;
      return entry.fixture;
    }
    if (options.strict === true) throw new Error(`fake runner: no fixture for ${JSON.stringify(argv)}`);
    return undefined;
  };

  return {
    calls,
    commands: () => calls.filter((c) => c.kind === 'run').map((c) => c.argv.join(' ')),
    add: (...more) => {
      for (const fixture of more) list.push({ fixture, used: 0 });
    },
    async run(argv, opts) {
      calls.push({ kind: 'run', argv: [...argv], options: opts });
      const problems = validateArgv(argv, options.platform);
      if (problems.length > 0) return spawnFailure('bad-argv', problems.join('; '));
      const f = find(argv, opts);
      if (f === undefined) return spawnFailure('not-found');
      return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false, ...f.result };
    },
    async spawnDetached(argv, opts) {
      calls.push(opts !== undefined ? { kind: 'detached', argv: [...argv], options: opts } : { kind: 'detached', argv: [...argv] });
      const problems = validateArgv(argv, options.platform);
      if (problems.length > 0) return { ok: false, error: 'bad-argv', detail: problems.join('; ') };
      const f = find(argv);
      if (f === undefined) return { ok: false, error: 'not-found' };
      return f.detached ?? { ok: true };
    },
    async which(program) {
      calls.push({ kind: 'which', argv: [program] });
      return options.programs?.[program];
    },
  };
}
