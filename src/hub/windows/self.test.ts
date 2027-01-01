import { describe, expect, it } from 'vitest';
import { GHOSTTY_ID_SCRIPT } from './adapters/ghostty-mac.js';
import { OSASCRIPT } from './fixtures/recorded.js';
import { hubTerminalFacts, resolveSelfTarget } from './self.js';
import { fakeContext, isScript, NOW } from './testing/harness.js';

describe('resolveSelfTarget', () => {
  it('records tty, terminal variables and the Ghostty terminal id on macOS', async () => {
    const { ctx, runner } = fakeContext([
      { match: ['ps', '-o', 'tty=', '-p', '4100'], result: { stdout: 'ttys001\n' } },
      { match: isScript(GHOSTTY_ID_SCRIPT), result: { stdout: 'ok 7A1F0C9E-4B6D-4D2A-9E55-0123456789AB\n' } },
    ]);
    const env = { TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0', ANTHROPIC_API_KEY: 'sk-secret', HOME: '/Users/u' };
    const self = await resolveSelfTarget({ pid: 4100, env, ctx, cwd: '/Users/u' });
    expect(self).toEqual({
      agent: 'sudocade',
      id: 'hub',
      pid: 4100,
      windowTitle: 'Sudocade',
      appId: 'dev.sudocade.hub',
      env: { TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0' },
      cwd: '/Users/u',
      tty: '/dev/ttys001',
      target: { kind: 'ghostty-mac-terminal', id: '7A1F0C9E-4B6D-4D2A-9E55-0123456789AB', precision: 'exact', adapter: 'ghostty-mac', app: 'com.mitchellh.ghostty', resolvedAt: NOW },
    });
    expect(runner.calls.find((c) => c.argv[0] === 'osascript')!.argv[3]).toBe('/dev/ttys001');
  });

  it('skips the script on Ghostty before 1.4 and survives a refusal', async () => {
    const old = fakeContext([{ match: ['ps', '-o', 'tty=', '-p', '4100'], result: { stdout: 'ttys001\n' } }]);
    const a = await resolveSelfTarget({ pid: 4100, env: { TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.3.1' }, ctx: old.ctx });
    expect(a.target).toBeUndefined();
    expect(old.runner.commands().some((c) => c.startsWith('osascript'))).toBe(false);
    const denied = fakeContext([{ match: isScript(GHOSTTY_ID_SCRIPT), result: { code: 1, stderr: OSASCRIPT.denied } }]);
    const b = await resolveSelfTarget({ pid: 4100, env: { TERM_PROGRAM: 'ghostty' }, ctx: denied.ctx, tty: '/dev/ttys001' });
    expect(b).toMatchObject({ tty: '/dev/ttys001' });
    expect(b.target).toBeUndefined();
  });

  it('finds the emulator on Linux and the named wt window on Windows', async () => {
    const linux = fakeContext(
      [
        { match: ['ps', '-o', 'tty=', '-p', '4300'], result: { stdout: 'pts/2\n' } },
        { match: ['ps', '-A', '-o', 'pid=,ppid=,comm='], result: { stdout: '4242 1 kitty\n4300 4242 node\n' } },
      ],
      { platform: 'linux' },
    );
    expect(await resolveSelfTarget({ pid: 4300, env: { TERM: 'xterm-kitty' }, ctx: linux.ctx })).toMatchObject({ tty: '/dev/pts/2', emulatorPid: 4242 });
    const win = fakeContext([], { platform: 'win32' });
    const w = await resolveSelfTarget({ pid: 10, env: { WT_SESSION: 'x', SUDOCADE_WT_WINDOW: 'sudocade' }, ctx: win.ctx });
    expect(w.target).toMatchObject({ kind: 'wt', id: 'sudocade', adapter: 'wt' });
    expect(win.runner.calls).toEqual([]);
  });

  it('describes the hub terminal for hub.json', () => {
    expect(hubTerminalFacts({ agent: 'sudocade', id: 'hub', pid: 1, windowTitle: 'Sudocade', appId: 'dev.sudocade.hub', env: { TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0' }, tty: '/dev/ttys001' })).toEqual({
      program: 'ghostty',
      version: '1.4.0',
      bundleId: 'com.mitchellh.ghostty',
      tty: '/dev/ttys001',
    });
    expect(hubTerminalFacts({ agent: 'sudocade', id: 'hub', pid: 1, windowTitle: 'Sudocade', appId: 'dev.sudocade.hub', env: { TERM_PROGRAM_VERSION: '$(rm -rf)' } })).toEqual({});
  });
});
