/**
 * The real built-in adapters through the chain, against recorded command output (no process starts).
 */

import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AtomicWriter } from '../contracts/index.js';
import { createRegistry } from '../../engine/util/index.js';
import type { WindowAdapter } from '../contracts/index.js';
import { GHOSTTY_FOCUS_SCRIPT } from './adapters/ghostty-mac.js';
import { builtinWindowAdapters, registerBuiltinWindowAdapters } from './builtins.js';
import { createWindowChain } from './chain.js';
import { HYPR_CLIENTS, HYPR_VERSION_055, LSAPPINFO_RUNNING, OSASCRIPT, PS_LINUX, tmuxClients } from './fixtures/recorded.js';
import { appVersion, createFakeRunner, isScript, NOW, openSpec, pgrep, target, type RunnerFixture } from './testing/harness.js';

const writer = (): AtomicWriter & { paths: string[] } => {
  const paths: string[] = [];
  return {
    paths,
    async writeFile(p) {
      paths.push(p);
    },
    async writeJson(p) {
      paths.push(p);
    },
  };
};

function macChain(fixtures: RunnerFixture[], env: Record<string, string> = { TERM_PROGRAM: 'ghostty' }) {
  const runner = createFakeRunner(fixtures, { platform: 'darwin', programs: { osascript: '/usr/bin/osascript', open: '/usr/bin/open', tmux: '/opt/homebrew/bin/tmux' } });
  const w = writer();
  const chain = createWindowChain({ platform: 'darwin', env, runner, now: () => NOW, builtins: { raise: { dir: '/h/.sudocade/run/raise', writer: w, nonce: () => 'n' } } });
  return { chain, runner, w };
}

const ghosttyRunning: RunnerFixture[] = [pgrep('ghostty', true, 812), ...appVersion(812, 'Ghostty.app', 'ghostty', '1.4.0')];

describe('macOS jumps', () => {
  it('Ghostty → Ghostty: exact, no notification, no directions', async () => {
    const { chain, w } = macChain([...ghosttyRunning, { match: isScript(GHOSTTY_FOCUS_SCRIPT), result: { stdout: 'ok 7A1F0C9E-0001\n' } }]);
    const r = await chain.focus(target({ TERM_PROGRAM: 'ghostty' }, { tty: '/dev/ttys004' }));
    expect(r).toMatchObject({ ok: true, precision: 'exact', resolved: { kind: 'ghostty-mac', id: '/dev/ttys004' } });
    expect(r.attempts.map((a) => a.adapter)).toEqual(['ghostty-mac']);
    expect(w.paths).toEqual([]);
  });

  it('a TCC denial falls to app activation, asks the session to notify and shows directions', async () => {
    const { chain, w } = macChain(
      [
        ...ghosttyRunning,
        { match: isScript(GHOSTTY_FOCUS_SCRIPT), result: { code: 1, stderr: OSASCRIPT.denied } },
        { match: ['lsappinfo', 'find', 'bundleid=com.mitchellh.ghostty'], result: { stdout: LSAPPINFO_RUNNING } },
        { match: ['open', '-b', 'com.mitchellh.ghostty'] },
      ],
      { TERM_PROGRAM: 'iTerm.app' },
    );
    const r = await chain.focus(target({ TERM_PROGRAM: 'ghostty' }, { tty: '/dev/ttys004' }));
    expect(r.attempts.map((a) => [a.adapter, a.ok, a.precision])).toEqual([
      ['ghostty-mac', false, 'none'],
      ['mac-app', true, 'app'],
      ['claude-notify', true, 'none'],
    ]);
    expect(r).toMatchObject({ ok: true, precision: 'app', notified: true, permission: { app: 'iTerm2 → Ghostty' } });
    expect(r.directions).toContain('"api-server" (Claude) is in Ghostty, tty s004.');
    expect(w.paths).toEqual([join('/h/.sudocade/run/raise', 'claude-abc123.json')]);
  });

  it('a session in tmux inside Ghostty: tmux selects, Ghostty focuses the client tty', async () => {
    const SOCK = '/private/tmp/tmux-501/default';
    const clients = tmuxClients([['/dev/ttys009', 950, '$2', 1700000000, 'xterm-ghostty', 'ghostty 1.4.0']]);
    const { chain, runner } = macChain([
      { match: ['tmux', '-S', SOCK, 'display-message', '-p', '-t', '%5', '#{session_id}'], result: { stdout: '$2\n' } },
      { match: ['tmux', '-S', SOCK, 'list-clients', '…'], result: { stdout: clients } },
      { match: ['tmux', '-S', SOCK, 'select-window', '…'] },
      { match: ['ps', '-A', '-o', 'pid=,ppid=,comm='], result: { stdout: '' } },
      ...ghosttyRunning,
      { match: isScript(GHOSTTY_FOCUS_SCRIPT), result: { stdout: 'ok 7A1F0C9E-0001\n' } },
    ]);
    const r = await chain.focus(target({ TMUX: `${SOCK},100,0`, TMUX_PANE: '%5', TERM_PROGRAM: 'tmux' }, { tty: '/dev/ttys020' }));
    expect(r).toMatchObject({ ok: true, precision: 'exact' });
    expect(r.attempts.map((a) => a.adapter)).toEqual(['tmux', 'ghostty-mac']);
    expect(runner.calls.find((c) => c.kind === 'run' && c.argv[0] === 'osascript')!.argv[3]).toBe('/dev/ttys009');
  });

  it('opens the hub window in the running Ghostty when invoked from Ghostty', async () => {
    const { chain } = macChain([...ghosttyRunning, { match: (argv) => argv[0] === 'osascript', result: { stdout: 'ok 1 /dev/ttys011\n' } }]);
    expect(await chain.openWindow(openSpec({ TERM_PROGRAM: 'ghostty' }), { kind: 'auto' })).toMatchObject({ ok: true, adapter: 'ghostty-mac' });
  });

  it('opens Terminal.app as the last macOS default', async () => {
    const { chain } = macChain([pgrep('ghostty', false), pgrep('iTerm2', false), { match: (argv) => argv[0] === 'osascript', result: { stdout: 'ok\n' } }]);
    expect(await chain.openWindow(openSpec({}), { kind: 'auto' })).toMatchObject({ ok: true, adapter: 'terminal-app' });
  });
});

describe('Linux jumps', () => {
  it('Hyprland + Ghostty on Wayland: present-surface, then the compositor focuses the window', async () => {
    const env = { HYPRLAND_INSTANCE_SIGNATURE: 'sig', WAYLAND_DISPLAY: 'wayland-1' };
    const runner = createFakeRunner(
      [
        { match: ['ps', '-o', 'tty=', '-p', '4321'], result: { stdout: 'pts/4\n' } },
        { match: ['ps', '-A', '-o', 'pid=,ppid=,comm='], result: { stdout: PS_LINUX } },
        { match: ['gdbus', '…'] },
        { match: ['hyprctl', '-j', 'version'], result: { stdout: HYPR_VERSION_055 } },
        { match: ['hyprctl', '-j', 'clients'], result: { stdout: HYPR_CLIENTS } },
        { match: ['hyprctl', 'dispatch', '…'], result: { stdout: 'ok\n' } },
      ],
      { platform: 'linux', programs: { gdbus: '/usr/bin/gdbus', ghostty: '/usr/bin/ghostty', hyprctl: '/usr/bin/hyprctl' } },
    );
    const chain = createWindowChain({ platform: 'linux', env, runner, now: () => NOW });
    const r = await chain.focus(target({ ...env, TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: '0x10' }, { agentPid: 4321 }));
    expect(r.attempts.map((a) => [a.adapter, a.ok, a.precision])).toEqual([
      ['ghostty-gtk', true, 'exact'],
      ['hyprland', true, 'window'],
    ]);
    expect(r.precision).toBe('exact');
    expect(r.resolved).toMatchObject({ kind: 'hyprland', id: '0x55d0c5d8a0b0' });
    expect(runner.commands()).toContain('hyprctl dispatch hl.dsp.focus({ window = "address:0x55d0c5d8a0b0" })');
  });

  it('opens the hub window through xdg-terminal-exec when nothing matches the invoking terminal', async () => {
    const runner = createFakeRunner([{ match: ['/usr/bin/xdg-terminal-exec', '…'] }], { platform: 'linux', programs: { 'xdg-terminal-exec': '/usr/bin/xdg-terminal-exec' } });
    const chain = createWindowChain({ platform: 'linux', env: {}, runner, now: () => NOW });
    expect(await chain.openWindow(openSpec({}), { kind: 'auto' })).toMatchObject({ ok: true, adapter: 'xdg-terminal-exec' });
  });
});

describe('builtins', () => {
  it('registers every built-in once and keeps a plugin that took an id', () => {
    const registry = createRegistry<WindowAdapter>('window adapter', (a) => a.id);
    const plugin: WindowAdapter = { id: 'kitty', label: 'my kitty', layer: 'terminal', detect: async () => ({ available: true }) };
    registry.register(plugin);
    const undo = registerBuiltinWindowAdapters(registry, 'linux');
    expect(registry.get('kitty')).toBe(plugin);
    const ids = builtinWindowAdapters('linux').map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain('claude-notify');
    expect(registry.list().length).toBe(ids.length);
    undo();
    expect(registry.list()).toEqual([plugin]);
  });

  it('every built-in declares a layer, a label and platforms that exist', () => {
    for (const a of builtinWindowAdapters('darwin', { raise: { dir: '/d', writer: writer() } })) {
      expect(a.label.length).toBeGreaterThan(2);
      for (const p of a.platforms ?? []) expect(['darwin', 'linux', 'win32', 'freebsd', 'openbsd', 'netbsd']).toContain(p);
    }
  });
});
