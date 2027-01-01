/**
 * Test helpers for the window adapters: an AdapterContext around a fake runner, targets, specs and
 * the osascript answers macOS gives (recorded stderr lines). Nothing here starts a process.
 */

import type { AdapterContext, OpenWindowSpec, SelfTarget, TerminalEnv } from '../../contracts/index.js';
import type { ChainTarget } from '../types.js';
import { createFakeRunner, type FakeRunner, type FakeRunnerOptions, type RunnerFixture } from '../../contracts/testing.js';

export { ANY_REST, createFakeRunner, type FakeRunner, type RunnerFixture } from '../../contracts/testing.js';

/** A fixed epoch for tests. */
export const NOW = 1_766_000_000_000;

/** A context with a fake runner. */
export function fakeContext(
  fixtures: readonly RunnerFixture[] = [],
  options: FakeRunnerOptions & { platform?: string; env?: Record<string, string | undefined>; now?: () => number } = {},
): { ctx: AdapterContext; runner: FakeRunner; logs: string[] } {
  const platform = options.platform ?? 'darwin';
  const runner = createFakeRunner(fixtures, { ...options, platform });
  const logs: string[] = [];
  return {
    runner,
    logs,
    ctx: { platform, env: options.env ?? {}, runner, now: options.now ?? (() => NOW), log: (m) => logs.push(m) },
  };
}

/** A Claude session target (with the chain's optional extras). */
export function target(env: TerminalEnv, more: Partial<ChainTarget> = {}): ChainTarget {
  return { agent: 'claude', id: 'abc123', title: 'api-server', cwd: '/home/u/code/api-server', env, ...more };
}

/** The hub's self target. */
export function selfTarget(env: TerminalEnv, more: Partial<SelfTarget> = {}): SelfTarget {
  return { agent: 'sudocade', id: 'hub', pid: 4100, windowTitle: 'Sudocade', appId: 'dev.sudocade.hub', env, ...more };
}

/** An OpenWindowSpec for the hub window. */
export function openSpec(invoking: TerminalEnv = {}, more: Partial<OpenWindowSpec> = {}): OpenWindowSpec {
  return {
    argv: ['/usr/local/bin/node', '/opt/sudocade/dist/main.js', 'hub'],
    title: 'Sudocade',
    appId: 'dev.sudocade.hub',
    cwd: '/home/u',
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/home/u', SUDOCADE_HOME: '/home/u/.sudocade', ANTHROPIC_API_KEY: 'sk-secret', SUDOCADE_HUB: '1' },
    invoking,
    ...more,
  };
}

/** Fixture answering `pgrep -a -x <name>` (running or not; `-a`: see pgrepExact). */
export function pgrep(name: string, running: boolean, pid = 812): RunnerFixture {
  return { match: ['pgrep', '-a', '-x', name], result: running ? { code: 0, stdout: `${pid}\n` } : { code: 1 } };
}

/** Fixtures answering the bundle-version lookup of a running macOS app. */
export function appVersion(pid: number, app: string, exe: string, version: string): RunnerFixture[] {
  return [
    { match: ['ps', '-o', 'comm=', '-p', String(pid)], result: { stdout: `/Applications/${app}/Contents/MacOS/${exe}\n` } },
    { match: ['plutil', '-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', `/Applications/${app}/Contents/Info.plist`], result: { stdout: `${version}\n` } },
  ];
}

/** True when the argv is an osascript call running `script`. */
export function isScript(script: string): (argv: readonly string[]) => boolean {
  return (argv) => argv[0] === 'osascript' && argv[1] === '-e' && argv[2] === script;
}
