import { describe, expect, it } from 'vitest';
import type { ChainTarget } from '../types.js';
import { PS_LINUX, tmuxClients } from '../fixtures/recorded.js';
import { fakeContext, target, type RunnerFixture } from '../testing/harness.js';
import { createTmuxAdapter, parseTmuxClients, TMUX_CLIENT_FORMAT, tmuxSocket } from './tmux.js';

const SOCK = '/tmp/tmux-1000/default';
const ENV = { TMUX: `${SOCK},6000,0`, TMUX_PANE: '%12', TERM_PROGRAM: 'tmux', KITTY_WINDOW_ID: '3', WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 'abc_123' };
const tmux = (args: readonly string[], result: NonNullable<RunnerFixture['result']>): RunnerFixture => ({ match: ['tmux', '-S', SOCK, ...args], result });
const display = tmux(['display-message', '-p', '-t', '%12', '#{session_id}'], { stdout: '$3\n' });
const ps: RunnerFixture = { match: ['ps', '-A', '-o', 'pid=,ppid=,comm='], result: { stdout: PS_LINUX } };

describe('tmux adapter', () => {
  it('selects the pane and hands the client tty and terminal to the next layer', async () => {
    const clients = tmuxClients([
      ['/dev/pts/7', 5020, '$3', 1700000300, 'alacritty', 'alacritty 0.15.1'],
      ['/dev/pts/9', 5021, '$1', 1700000400, 'xterm-ghostty', 'ghostty 1.4.0'],
    ]);
    const { ctx, runner } = fakeContext([display, tmux(['list-clients', '-F', TMUX_CLIENT_FORMAT], { stdout: clients }), tmux(['…'], {}), ps], { platform: 'linux' });
    const r = await createTmuxAdapter().focusTarget!(target(ENV, { tty: '/dev/pts/3', emulatorPid: 99 }), ctx);
    expect(r).toMatchObject({ ok: true, precision: 'exact', stop: false, resolved: { kind: 'tmux', id: '%12' } });
    // The client already showing session $3 is used, so no switch-client.
    expect(runner.commands()).toContain(`tmux -S ${SOCK} select-window -t %12 ; select-pane -t %12`);
    const next = r.next as ChainTarget;
    expect(next.tty).toBe('/dev/pts/7');
    expect(next.env).toEqual({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 'abc_123', TERM: 'alacritty' });
    expect(next.emulatorPid).toBe(5000);
    expect(next.target).toBeUndefined();
  });

  it('hands on the processes above the client when no list knows its terminal', async () => {
    const clients = tmuxClients([['/dev/pts/7', 120, '$3', 1700000300, 'xterm-256color', '']]);
    const table: RunnerFixture = { match: ['ps', '-A', '-o', 'pid=,ppid=,comm='], result: { stdout: '1 0 systemd\n100 1 cool-retro-term\n110 100 bash\n120 110 tmux: client\n' } };
    const { ctx } = fakeContext([display, tmux(['list-clients', '-F', TMUX_CLIENT_FORMAT], { stdout: clients }), tmux(['…'], {}), table], { platform: 'linux' });
    const next = (await createTmuxAdapter().focusTarget!(target(ENV, { ancestorPids: [99] }), ctx)).next as ChainTarget;
    expect(next.emulatorPid).toBeUndefined();
    expect(next.ancestorPids).toEqual([110, 100]);
  });

  it('switches the most recently active client when none shows the session', async () => {
    const clients = tmuxClients([
      ['/dev/ttys003', 901, '$1', 1700000100, 'xterm-256color', 'iTerm2 3.6.1'],
      ['/dev/ttys005', 902, '$2', 1700000500, 'xterm-ghostty', 'ghostty 1.4.0'],
    ]);
    const { ctx, runner } = fakeContext([display, tmux(['list-clients', '-F', TMUX_CLIENT_FORMAT], { stdout: clients }), tmux(['…'], {})], { platform: 'darwin' });
    const r = await createTmuxAdapter().focusTarget!(target({ TMUX: `${SOCK},1,0`, TMUX_PANE: '%12' }), ctx);
    expect(runner.commands()).toContain(`tmux -S ${SOCK} select-window -t %12 ; select-pane -t %12 ; switch-client -c /dev/ttys005 -t %12`);
    expect((r.next as ChainTarget).env).toMatchObject({ TERM_PROGRAM: 'ghostty' });
    expect(r.detail).toContain('switched client /dev/ttys005');
  });

  it('fails when the pane is gone or no client is attached', async () => {
    const gone = fakeContext([tmux(['display-message', '-p', '-t', '%12', '#{session_id}'], { code: 1, stderr: "can't find pane: %12" })]);
    expect((await createTmuxAdapter().focusTarget!(target(ENV), gone.ctx)).detail).toBe('tmux pane %12 is gone');
    const detached = fakeContext([display, tmux(['list-clients', '-F', TMUX_CLIENT_FORMAT], { stdout: '' })]);
    expect((await createTmuxAdapter().focusTarget!(target(ENV), detached.ctx)).detail).toBe('no tmux client is attached');
  });

  it('only matches records with a valid pane id and an absolute socket', () => {
    const a = createTmuxAdapter();
    expect(a.matches!(target(ENV))).toBe(true);
    expect(a.matches!(target({ ...ENV, TMUX_PANE: '%12; kill-server' }))).toBe(false);
    expect(a.matches!(target({ ...ENV, TMUX: 'relative,1,0' }))).toBe(false);
    expect(tmuxSocket('-L evil,1,0')).toBeUndefined();
    expect(tmuxSocket(`${SOCK},1,0`)).toBe(SOCK);
  });

  it('parses list-clients and skips malformed lines', () => {
    const out = tmuxClients([['/dev/pts/1', 10, '$0', 5, 'tmux-256color', '']]) + 'garbage\n' + tmuxClients([['not-a-tty', 11, '$0', 5, '', '']]);
    expect(parseTmuxClients(out)).toEqual([{ tty: '/dev/pts/1', pid: 10, sessionId: '$0', activity: 5, termname: 'tmux-256color', termtype: '' }]);
  });
});
