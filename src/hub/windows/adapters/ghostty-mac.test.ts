import { describe, expect, it } from 'vitest';
import { GHOSTTY_VERSIONS, OSASCRIPT } from '../fixtures/recorded.js';
import { appVersion, fakeContext, isScript, openSpec, pgrep, selfTarget, target, type RunnerFixture } from '../testing/harness.js';
import { createGhosttyMacAdapter, GHOSTTY_FOCUS_SCRIPT, GHOSTTY_ID_SCRIPT, GHOSTTY_OPEN_SCRIPT, isGhosttyTerminalId } from './ghostty-mac.js';

const GHOSTTY_ENV = { TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0' };
const running = (version: string = GHOSTTY_VERSIONS.current): RunnerFixture[] => [pgrep('ghostty', true, 812), ...appVersion(812, 'Ghostty.app', 'ghostty', version.trim())];
const script = (s: string, result: NonNullable<RunnerFixture['result']>): RunnerFixture => ({ match: isScript(s), result });

describe('ghostty-mac adapter', () => {
  it('focuses the terminal on the session tty and reports exact precision', async () => {
    const { ctx, runner } = fakeContext([...running(), script(GHOSTTY_FOCUS_SCRIPT, { stdout: 'ok 7A1F0C9E-4B6D-4D2A-9E55-0123456789AB\n' })]);
    const r = await createGhosttyMacAdapter().focusTarget!(target(GHOSTTY_ENV, { tty: '/dev/ttys004' }), ctx);
    expect(r).toMatchObject({ ok: true, precision: 'exact', resolved: { kind: 'ghostty-mac', id: '/dev/ttys004', adapter: 'ghostty-mac' } });
    const call = runner.calls.find((c) => c.argv[0] === 'osascript')!;
    // The script is a constant; the tty only arrives as an `on run argv` value after it.
    expect(call.argv).toEqual(['osascript', '-e', GHOSTTY_FOCUS_SCRIPT, '/dev/ttys004']);
    expect(call.options).toMatchObject({ timeoutMs: 5000, cleanEnv: true });
  });

  it('checks that Ghostty runs before telling it anything', async () => {
    const { ctx, runner } = fakeContext([pgrep('ghostty', false)]);
    const r = await createGhosttyMacAdapter().focusTarget!(target(GHOSTTY_ENV, { tty: '/dev/ttys004' }), ctx);
    expect(r).toMatchObject({ ok: false, precision: 'none', detail: 'Ghostty is not running' });
    expect(runner.commands().some((c) => c.startsWith('osascript'))).toBe(false);
  });

  // macOS pgrep leaves its own ancestors out unless -a is given. `sudocade open` run from a session
  // inside Ghostty has Ghostty as an ancestor: without -a the user's own Ghostty counted as "not
  // running", and the hub opened in a second Ghostty process (with that process's restored tabs)
  // instead of a new window. Seen on a real Mac; the fake runner could not show it.
  it('asks pgrep to include its own ancestors (-a), so the Ghostty it runs inside counts as running', async () => {
    const { ctx, runner } = fakeContext([...running(), script(GHOSTTY_OPEN_SCRIPT, { stdout: 'ok 7A1F0C9E-4B6D-4D2A-9E55-0123456789AB /dev/ttys009\n' })]);
    const r = await createGhosttyMacAdapter().openWindow!(openSpec(GHOSTTY_ENV), ctx);
    expect(r).toMatchObject({ ok: true, detail: 'new Ghostty window' });
    const probes = runner.calls.filter((c) => c.argv[0] === 'pgrep');
    expect(probes.length).toBeGreaterThan(0);
    for (const probe of probes) expect(probe.argv).toEqual(['pgrep', '-a', '-x', 'ghostty']);
    expect(runner.commands().some((c) => c.startsWith('open '))).toBe(false);
  });

  it('refuses Ghostty older than 1.4 without running a script', async () => {
    const { ctx, runner } = fakeContext(running(GHOSTTY_VERSIONS.old));
    const r = await createGhosttyMacAdapter().focusTarget!(target(GHOSTTY_ENV, { tty: '/dev/ttys004' }), ctx);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('needs 1.4');
    expect(runner.commands().some((c) => c.startsWith('osascript'))).toBe(false);
  });

  it('turns a TCC denial (-1743) into a permission hint naming the sender and target', async () => {
    const { ctx } = fakeContext([...running(), script(GHOSTTY_FOCUS_SCRIPT, { code: 1, stderr: OSASCRIPT.denied })], { env: { TERM_PROGRAM: 'iTerm.app' } });
    const r = await createGhosttyMacAdapter().focusTarget!(target(GHOSTTY_ENV, { tty: '/dev/ttys004' }), ctx);
    expect(r.ok).toBe(false);
    expect(r.permission?.app).toBe('iTerm2 → Ghostty');
    expect(r.permission?.fix).toContain('Privacy & Security › Automation › iTerm2');
  });

  it('reports a timed-out script as a pending consent prompt', async () => {
    const { ctx } = fakeContext([...running(), script(GHOSTTY_FOCUS_SCRIPT, { code: null, timedOut: true, signal: 'SIGKILL' })]);
    const r = await createGhosttyMacAdapter().focusTarget!(target(GHOSTTY_ENV, { tty: '/dev/ttys004' }), ctx);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('timed out');
    expect(r.permission?.fix).toContain('Answer the macOS prompt');
  });

  it('explains an unsupported dictionary (AppleScript disabled)', async () => {
    const { ctx } = fakeContext([...running(), script(GHOSTTY_FOCUS_SCRIPT, { code: 1, stderr: OSASCRIPT.noTtyProperty })]);
    const r = await createGhosttyMacAdapter().focusTarget!(target(GHOSTTY_ENV, { tty: '/dev/ttys004' }), ctx);
    expect(r).toMatchObject({ ok: false });
    expect(r.detail).toContain('AppleScript off or too old');
    expect(r.permission).toBeUndefined();
  });

  it('fails cleanly when no terminal has the tty, or the tty is unknown or unsafe', async () => {
    const { ctx } = fakeContext([...running(), script(GHOSTTY_FOCUS_SCRIPT, { stdout: 'missing\n' })]);
    const a = createGhosttyMacAdapter();
    expect((await a.focusTarget!(target(GHOSTTY_ENV, { tty: '/dev/ttys004' }), ctx)).detail).toContain('no Ghostty terminal');
    expect((await a.focusTarget!(target(GHOSTTY_ENV), ctx)).detail).toContain('no known tty');
    expect((await a.focusTarget!(target(GHOSTTY_ENV, { tty: '/dev/ttys004; rm -rf /' }), ctx)).ok).toBe(false);
  });

  it('focuses the hub by its registered terminal id', async () => {
    const { ctx, runner } = fakeContext([...running(), script(GHOSTTY_FOCUS_SCRIPT, { stdout: 'ok 7A1F0C9E\n' })]);
    const self = selfTarget(GHOSTTY_ENV, { tty: '/dev/ttys001', target: { kind: 'ghostty-mac-terminal', id: '7A1F0C9E-4B6D', precision: 'exact' } });
    expect((await createGhosttyMacAdapter().focusSelf!(self, ctx)).ok).toBe(true);
    expect(runner.calls.find((c) => c.argv[0] === 'osascript')!.argv.slice(3)).toEqual(['/dev/ttys001', '7A1F0C9E-4B6D']);
  });

  it('reuses the looked-up version for a minute', async () => {
    let now = 0;
    const { ctx, runner } = fakeContext([...running(), script(GHOSTTY_FOCUS_SCRIPT, { stdout: 'ok X1234567\n' })], { now: () => now });
    const a = createGhosttyMacAdapter();
    await a.focusTarget!(target(GHOSTTY_ENV, { tty: '/dev/ttys004' }), ctx);
    await a.focusTarget!(target(GHOSTTY_ENV, { tty: '/dev/ttys004' }), ctx);
    expect(runner.commands().filter((c) => c.startsWith('plutil')).length).toBe(1);
    now = 61_000;
    await a.focusTarget!(target(GHOSTTY_ENV, { tty: '/dev/ttys004' }), ctx);
    expect(runner.commands().filter((c) => c.startsWith('plutil')).length).toBe(2);
  });

  it('opens the hub window with a configuration and only argv-safe variables', async () => {
    const { ctx, runner } = fakeContext([...running(), script(GHOSTTY_OPEN_SCRIPT, { stdout: 'ok 11111111-2222 /dev/ttys009\n' })]);
    const r = await createGhosttyMacAdapter().openWindow!(openSpec(GHOSTTY_ENV), ctx);
    expect(r).toMatchObject({ ok: true });
    const args = runner.calls.find((c) => c.argv[0] === 'osascript')!.argv.slice(3);
    expect(args[0]).toBe("'/usr/local/bin/node' '/opt/sudocade/dist/main.js' 'hub'");
    expect(args.slice(1, 3)).toEqual(['/home/u', 'Sudocade']);
    expect(args).toContain('SUDOCADE_HOME=/home/u/.sudocade');
    expect(args).toContain('SUDOCADE_HUB=1');
    expect(args.join(' ')).not.toContain('sk-secret');
  });

  it('opens a separate Ghostty process when Ghostty is too old for the dictionary', async () => {
    const { ctx, runner } = fakeContext([...running(GHOSTTY_VERSIONS.old), { match: ['open', '…'], result: { code: 0 } }]);
    const r = await createGhosttyMacAdapter().openWindow!(openSpec(), ctx);
    expect(r).toMatchObject({ ok: true, detail: 'new Ghostty process (open -n)' });
    const open = runner.calls.find((c) => c.argv[0] === 'open')!.argv;
    expect(open.slice(0, 5)).toEqual(['open', '-n', '-b', 'com.mitchellh.ghostty', '--args']);
    expect(open).toContain('--title=Sudocade');
    const e = open.indexOf('-e');
    expect(open.slice(e + 1, e + 2)).toEqual(['/usr/bin/env']);
    expect(open.slice(-3)).toEqual(['/usr/local/bin/node', '/opt/sudocade/dist/main.js', 'hub']);
    expect(open.join(' ')).not.toContain('sk-secret');
  });

  it('falls back to open -n after a denial and keeps the hint', async () => {
    const { ctx } = fakeContext([...running(), script(GHOSTTY_OPEN_SCRIPT, { code: 1, stderr: OSASCRIPT.denied }), { match: ['open', '…'] }]);
    const r = await createGhosttyMacAdapter().openWindow!(openSpec(), ctx);
    expect(r.ok).toBe(true);
    expect(r.permission?.app).toContain('Ghostty');
  });

  it('reports both failures when nothing could open a window', async () => {
    const { ctx } = fakeContext([...running(), script(GHOSTTY_OPEN_SCRIPT, { code: 1, stderr: OSASCRIPT.unknownError }), { match: ['open', '…'], result: { code: 1 } }]);
    const r = await createGhosttyMacAdapter().openWindow!(openSpec(), ctx);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('osascript error -2700');
  });

  it('detects availability and version without Apple Events', async () => {
    const { ctx, runner } = fakeContext(running(), { programs: { osascript: '/usr/bin/osascript' } });
    expect(await createGhosttyMacAdapter().detect(ctx)).toEqual({ available: true, version: '1.4.0' });
    expect(runner.commands().some((c) => c.startsWith('osascript'))).toBe(false);
    const old = fakeContext(running(GHOSTTY_VERSIONS.old), { programs: { osascript: '/usr/bin/osascript' } });
    expect((await createGhosttyMacAdapter().detect(old.ctx)).reason).toContain('update to 1.4');
    const none = fakeContext([]);
    expect((await createGhosttyMacAdapter().detect(none.ctx)).available).toBe(false);
  });

  it('matches Ghostty sessions only, and validates terminal ids', () => {
    const a = createGhosttyMacAdapter();
    expect(a.matches!(target(GHOSTTY_ENV))).toBe(true);
    expect(a.matches!(target({ TERM_PROGRAM: 'iTerm.app' }))).toBe(false);
    expect(isGhosttyTerminalId('7A1F0C9E-4B6D-4D2A-9E55-0123456789AB')).toBe(true);
    expect(isGhosttyTerminalId('x" & do shell script "')).toBe(false);
    expect(GHOSTTY_ID_SCRIPT).toContain('on run argv');
  });
});
