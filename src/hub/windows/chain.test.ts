import { describe, expect, it } from 'vitest';
import type { AdapterLayer, FocusResult, FocusTarget, OpenWindowResult, WindowAdapter } from '../contracts/index.js';
import { createWindowChain, MAX_EXITED_WINDOWS, preferInLayer, settleInWindowSteps, withTimeout, type WindowChainOptions } from './chain.js';
import { createFakeRunner, NOW, openSpec, selfTarget, target, type FakeRunner, type RunnerFixture } from './testing/harness.js';
import { identifyTerminal } from './identify.js';
import type { DuckyWindowAdapter } from './types.js';

interface Probe {
  readonly calls: string[];
}

/** A scripted adapter recording what it saw. */
function fake(id: string, layer: AdapterLayer, result: FocusResult | (() => Promise<FocusResult>), more: Partial<DuckyWindowAdapter> = {}, probe?: Probe): DuckyWindowAdapter {
  return {
    id,
    label: id,
    layer,
    async detect() {
      return { available: true };
    },
    async focusTarget(t: FocusTarget) {
      probe?.calls.push(`${id}:${t.tty ?? '-'}`);
      return typeof result === 'function' ? result() : result;
    },
    async focusSelf() {
      probe?.calls.push(`${id}:self`);
      return typeof result === 'function' ? result() : result;
    },
    ...more,
  };
}

function chain(adapters: WindowAdapter[], options: Partial<WindowChainOptions> & { fixtures?: RunnerFixture[] } = {}): { c: ReturnType<typeof createWindowChain>; runner: FakeRunner } {
  const runner = createFakeRunner(options.fixtures ?? [], { platform: options.platform ?? 'linux' });
  const c = createWindowChain({ platform: 'linux', env: {}, runner, now: () => NOW, builtins: false, ...options });
  for (const a of adapters) c.adapters.register(a);
  return { c, runner };
}

const OK = (precision: FocusResult['precision'], more: Partial<FocusResult> = {}): FocusResult => ({ ok: true, precision, ...more });
const NO = (detail: string, more: Partial<FocusResult> = {}): FocusResult => ({ ok: false, precision: 'none', detail, ...more });

describe('window chain: focus', () => {
  it('runs layers in order and stops at the first success outside the multiplexer layer', async () => {
    const probe: Probe = { calls: [] };
    const { c } = chain([
      fake('app', 'app', OK('app'), {}, probe),
      fake('term-b', 'terminal', OK('exact'), { order: 20 }, probe),
      fake('term-a', 'terminal', NO('nope'), { order: 10 }, probe),
      fake('mux', 'multiplexer', OK('exact', { stop: false, next: target({}, { tty: '/dev/pts/9' }) }), {}, probe),
    ]);
    const r = await c.focus(target({}, { tty: '/dev/pts/1' }));
    expect(probe.calls).toEqual(['mux:/dev/pts/1', 'term-a:/dev/pts/9', 'term-b:/dev/pts/9']);
    expect(r).toMatchObject({ ok: true, precision: 'exact' });
    expect(r.attempts.map((a) => [a.adapter, a.ok])).toEqual([
      ['mux', true],
      ['term-a', false],
      ['term-b', true],
    ]);
    expect(r.directions).toBeUndefined();
    expect(r.resolved).toMatchObject({ kind: 'term-b', adapter: 'term-b', precision: 'exact', resolvedAt: NOW });
  });

  it('skips adapters that do not match, and records unavailable ones that did', async () => {
    const { c } = chain([
      fake('other', 'terminal', OK('exact'), { matches: () => false }),
      { ...fake('missing', 'terminal', OK('exact'), { matches: () => true }), detect: async () => ({ available: false, reason: 'not installed' }) },
      fake('app', 'app', OK('app')),
    ]);
    const r = await c.focus(target({}));
    expect(r.attempts.map((a) => `${a.adapter}:${a.detail ?? ''}`)).toEqual(['missing:unavailable: not installed', 'app:']);
    expect(r.precision).toBe('app');
  });

  it('lowers an in-window step that no window raise followed', async () => {
    const { c } = chain([fake('mux', 'multiplexer', OK('exact', { stop: false })), fake('app', 'app', OK('app', { stop: false })), fake('dir', 'directions', NO('x'), { directions: () => 'Go there.' })]);
    const r = await c.focus(target({}));
    expect(r.precision).toBe('app');
    expect(r.attempts[0]).toMatchObject({ adapter: 'mux', ok: true, precision: 'app' });
    expect(r.attempts[0]!.detail).toContain('its window was not raised');
    expect(r.directions).toBe('Go there.');
  });

  it('never caches a target at more precision than the step was credited with', async () => {
    const { c } = chain([
      fake('wez', 'terminal', OK('exact', { stop: false, resolved: { kind: 'wezterm', id: '7', precision: 'exact', adapter: 'wez' } })),
      fake('app', 'app', OK('app', { stop: false })),
    ]);
    const r = await c.focus(target({}));
    expect(r.precision).toBe('app');
    expect(r.resolved).toMatchObject({ kind: 'wezterm', id: '7', precision: 'app' });
  });

  it('keeps an in-window step when the compositor raised its window', async () => {
    const { c } = chain([fake('wez', 'terminal', OK('exact', { stop: false })), fake('wm', 'compositor', OK('window'))]);
    expect(await c.focus(target({}))).toMatchObject({ precision: 'exact', ok: true });
  });

  it('reports no precision at all when nothing raised the window', async () => {
    const { c } = chain([fake('mux', 'multiplexer', OK('exact', { stop: false })), fake('wm', 'compositor', NO('no window')), fake('dir', 'directions', NO('x'), { directions: () => 'Look in tmux.' })]);
    const r = await c.focus(target({}));
    expect(r).toMatchObject({ ok: true, precision: 'none', directions: 'Look in tmux.' });
  });

  it('carries the first permission hint and the notified flag', async () => {
    const hint = { app: 'Ghostty → Ghostty', message: 'm', fix: 'f' };
    const { c } = chain([
      fake('t1', 'terminal', NO('denied', { permission: hint })),
      fake('t2', 'terminal', NO('denied too', { permission: { ...hint, app: 'other' } })),
      fake('notify', 'session', OK('none', { notified: true, stop: false })),
    ]);
    const r = await c.focus(target({}));
    expect(r).toMatchObject({ ok: true, precision: 'none', permission: hint, notified: true });
    expect(r.resolved).toBeUndefined();
  });

  // SE-14 / IF-9: the usual macOS case: AppleScript is denied (no Automation permission), then the
  // app layer activates the terminal. The jump worked, and the hint must still reach the user.
  it('keeps the first permission hint when a later layer succeeds', async () => {
    const hint = { app: 'Ghostty → Ghostty', message: 'macOS does not let Ghostty switch Ghostty windows for Shellduck.', fix: 'Open System Settings › Privacy & Security › Automation.' };
    const { c } = chain([fake('ghostty-mac', 'terminal', NO('denied', { permission: hint })), fake('mac-activate', 'app', OK('app'))]);
    const r = await c.focus(target({}));
    expect(r).toMatchObject({ ok: true, precision: 'app', permission: hint });
    expect(r.attempts.map((a) => [a.adapter, a.ok])).toEqual([
      ['ghostty-mac', false],
      ['mac-activate', true],
    ]);
  });

  it('records a throwing adapter and goes on', async () => {
    const { c } = chain([fake('boom', 'terminal', async () => Promise.reject(new Error('kaput\nline two'))), fake('app', 'app', OK('app'))]);
    const r = await c.focus(target({}));
    expect(r.attempts[0]).toMatchObject({ adapter: 'boom', ok: false, detail: 'kaput line two' });
    expect(r.precision).toBe('app');
  });

  it('keeps the whole run inside the budget', async () => {
    const slow = () => new Promise<FocusResult>((resolve) => setTimeout(() => resolve(OK('app')), 200));
    const { c } = chain([fake('stuck', 'terminal', () => new Promise<FocusResult>(() => {})), fake('app', 'app', slow)], { budgetMs: 30 });
    const t0 = Date.now();
    const r = await c.focus(target({}));
    expect(Date.now() - t0).toBeLessThan(150);
    expect(r.attempts[0]!.detail).toBe('timed out');
    // Timers may fire a hair early: the next adapter is either skipped or cut off.
    expect(['skipped: out of time', 'timed out']).toContain(r.attempts[1]!.detail);
    expect(r.ok).toBe(false);
  });

  it('caps every command an adapter runs to the remaining budget', async () => {
    let seen = 0;
    const runs: WindowAdapter = {
      ...fake('runs', 'terminal', OK('exact')),
      async focusTarget(_t, ctx) {
        await ctx.runner.run(['true'], { timeoutMs: 60_000 });
        return OK('exact');
      },
    };
    const { c, runner } = chain([runs], { budgetMs: 500, fixtures: [{ match: ['true'] }] });
    await c.focus(target({}));
    seen = (runner.calls[0]!.options as { timeoutMs: number }).timeoutMs;
    expect(seen).toBeGreaterThan(0);
    expect(seen).toBeLessThanOrEqual(500);
  });

  it('tries the cached adapter first within its own layer, and drops a stale tty target', async () => {
    const probe: Probe = { calls: [] };
    const { c } = chain([
      fake('mux', 'multiplexer', NO('no tmux'), {}, probe),
      fake('t1', 'terminal', OK('exact'), { order: 1 }, probe),
      fake('ghostty-mac', 'terminal', OK('exact'), { order: 2 }, probe),
    ]);
    await c.focus(target({}, { tty: '/dev/ttys004', target: { kind: 'ghostty-mac', id: '/dev/ttys004', precision: 'exact', adapter: 'ghostty-mac' } }));
    expect(probe.calls).toEqual(['mux:/dev/ttys004', 'ghostty-mac:/dev/ttys004']);
    probe.calls.length = 0;
    await c.focus(target({}, { tty: '/dev/ttys005', target: { kind: 'ghostty-mac', id: '/dev/ttys004', precision: 'exact', adapter: 'ghostty-mac' } }));
    expect(probe.calls).toEqual(['mux:/dev/ttys005', 't1:/dev/ttys005']);
    probe.calls.length = 0;
    await c.focus(target({}, { tty: '/dev/ttys004', target: { kind: 'ghostty-mac', id: '/dev/ttys004', precision: 'exact', adapter: 'ghostty-mac' } }), { fresh: true });
    expect(probe.calls).toEqual(['mux:/dev/ttys004', 't1:/dev/ttys004']);
  });

  it('fills a missing tty and the emulator pid through ps before the run', async () => {
    const probe: Probe = { calls: [] };
    const fixtures: RunnerFixture[] = [
      { match: ['ps', '-o', 'tty=', '-p', '4321'], result: { stdout: 'pts/4\n' } },
      { match: ['ps', '-A', '-o', 'pid=,ppid=,comm='], result: { stdout: '4242 1 ghostty\n4300 4242 zsh\n4321 4300 claude\n' } },
    ];
    let pid: number | undefined;
    const t1: WindowAdapter = {
      ...fake('t1', 'terminal', OK('exact'), {}, probe),
      async focusTarget(t) {
        pid = t.emulatorPid;
        probe.calls.push(`t1:${t.tty}`);
        return OK('exact');
      },
    };
    const { c } = chain([t1], { fixtures });
    await c.focus(target({}, { agentPid: 4321 }));
    expect(probe.calls).toEqual(['t1:/dev/pts/4']);
    expect(pid).toBe(4242);
  });

  // A session the hub found through the agent's own list has a record with no terminal variables.
  // Before, no terminal adapter matched it and the jump made no attempt (seen on a real Mac: all
  // five sessions). The emulator above the agent in the process tree names the terminal.
  it('names the terminal from the process tree when the record has no terminal variables', async () => {
    const probe: Probe = { calls: [] };
    const ps = '1260 1 /Applications/Ghostty.app/Contents/MacOS/ghostty\n700 1260 login\n701 700 -zsh\n64804 701 claude\n';
    const fixtures: RunnerFixture[] = [{ match: ['ps', '-A', '-o', 'pid=,ppid=,comm='], result: { stdout: ps } }];
    let seen: FocusTarget | undefined;
    const ghostty: WindowAdapter = {
      ...fake('ghostty-like', 'terminal', OK('exact'), {}, probe),
      matches: (t) => identifyTerminal(t.env) === 'ghostty',
      async focusTarget(t) {
        seen = t;
        probe.calls.push(`ghostty-like:${t.tty}`);
        return OK('exact');
      },
    };
    const iterm: WindowAdapter = { ...fake('iterm-like', 'terminal', OK('exact'), {}, probe), matches: (t) => identifyTerminal(t.env) === 'iterm2' };
    const { c } = chain([ghostty, iterm], { fixtures, platform: 'darwin' });
    const r = await c.focus(target({}, { agentPid: 64804, tty: '/dev/ttys000' }));
    expect(r).toMatchObject({ ok: true, precision: 'exact' });
    expect(probe.calls).toEqual(['ghostty-like:/dev/ttys000']);
    expect(seen?.env.TERM_PROGRAM).toBe('ghostty');
    // macOS adapters never needed the emulator pid; it stays unset there.
    expect(seen?.emulatorPid).toBeUndefined();
  });

  it('leaves a record that names its terminal alone, and one inside tmux to the tmux adapter', async () => {
    const fixtures: RunnerFixture[] = [{ match: ['ps', '-A', '-o', 'pid=,ppid=,comm='], result: { stdout: '1260 1 ghostty\n64804 1260 claude\n' } }];
    const seen: FocusTarget[] = [];
    const any: WindowAdapter = {
      ...fake('any', 'terminal', OK('exact')),
      async focusTarget(t) {
        seen.push(t);
        return OK('exact');
      },
    };
    const { c, runner } = chain([any], { fixtures, platform: 'darwin' });
    await c.focus(target({ TERM_PROGRAM: 'iTerm.app' }, { agentPid: 64804, tty: '/dev/ttys000' }));
    await c.focus(target({ TMUX: '/tmp/tmux-501/default,1,0' }, { agentPid: 64804, tty: '/dev/ttys000' }));
    expect(seen.map((t) => t.env.TERM_PROGRAM)).toEqual(['iTerm.app', undefined]);
    expect(runner.calls.some((call) => call.argv[0] === 'ps')).toBe(false);
  });

  it('runs one jump at a time', async () => {
    let active = 0;
    let most = 0;
    const slow: WindowAdapter = {
      ...fake('slow', 'terminal', OK('exact')),
      async focusTarget() {
        active++;
        most = Math.max(most, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return OK('exact');
      },
    };
    const { c } = chain([slow]);
    await Promise.all([c.focus(target({})), c.focus(target({})), c.focusSelf(selfTarget({}))]);
    expect(most).toBe(1);
  });

  it('raises the hub through the window layers only', async () => {
    const probe: Probe = { calls: [] };
    const { c } = chain([fake('t', 'terminal', NO('x'), {}, probe), fake('wm', 'compositor', OK('window'), {}, probe), fake('notify', 'session', OK('none', { notified: true }), {}, probe)]);
    const r = await c.focusSelf(selfTarget({}));
    expect(probe.calls).toEqual(['t:self', 'wm:self']);
    expect(r.precision).toBe('window');
    expect(r.directions).toBeUndefined();
  });
});

describe('window chain: detection and expectations', () => {
  it('caches detection per adapter until asked for fresh results', async () => {
    let n = 0;
    const a: WindowAdapter = { ...fake('a', 'terminal', OK('exact')), detect: async () => ({ available: true, version: String(++n) }) };
    const { c } = chain([a, fake('linux-only', 'app', OK('app'), { platforms: ['win32'] })]);
    expect((await c.detectAll()).map((d) => [d.adapter.id, d.detection.version])).toEqual([['a', '1']]);
    await c.detectAll();
    expect(n).toBe(1);
    expect((await c.detectAll({ fresh: true }))[0]!.detection.version).toBe('2');
  });

  it('turns a throwing or hanging detect into unavailable', async () => {
    const a: WindowAdapter = { ...fake('a', 'terminal', OK('exact')), detect: async () => Promise.reject(new Error('no')) };
    const { c } = chain([a]);
    expect((await c.detectAll())[0]!.detection).toEqual({ available: false, reason: 'no' });
  });

  // SE-13: one precision predictor (sessions/precision.ts); the chain only runs jumps.
  it('has no second precision predictor', async () => {
    const { c } = chain([fake('a', 'terminal', OK('exact'), { promises: 'exact', raises: true })]);
    expect('expectPrecision' in c).toBe(false);
  });
});

describe('window chain: openWindow', () => {
  const opener = (id: string, result: OpenWindowResult, more: Partial<DuckyWindowAdapter> = {}, seen?: string[]): DuckyWindowAdapter => ({
    id,
    label: id,
    layer: 'terminal',
    async detect() {
      return { available: true };
    },
    async openWindow() {
      seen?.push(id);
      return result;
    },
    ...more,
  });

  it('runs an argv template detached with the hub window environment', async () => {
    const { c, runner } = chain([], { fixtures: [{ match: ['/usr/bin/foot', '…'], detached: { ok: true, pid: 77 } }] });
    const r = await c.openWindow(openSpec(), { kind: 'argv', argv: ['/usr/bin/foot', '--app-id', 'dev.ducky.hub', '{}'] });
    expect(r).toMatchObject({ ok: true, adapter: 'argv' });
    expect(runner.calls[0]).toMatchObject({ kind: 'detached', argv: ['/usr/bin/foot', '--app-id', 'dev.ducky.hub', '/usr/local/bin/node', '/opt/ducky/dist/main.js', 'hub'], options: { cleanEnv: true, cwd: '/home/u' } });
  });

  it('uses the chosen adapter, then falls back to auto when it fails', async () => {
    const seen: string[] = [];
    const { c } = chain([
      opener('chosen', { ok: false, detail: 'broken', permission: { app: 'x', message: 'm', fix: 'f' } }, {}, seen),
      opener('invoking', { ok: true }, { matches: (t) => t.env.TERM === 'foot' }, seen),
    ]);
    const r = await c.openWindow(openSpec({ TERM: 'foot' }), { kind: 'adapter', id: 'chosen' });
    expect(seen).toEqual(['chosen', 'invoking']);
    expect(r).toMatchObject({ ok: true, adapter: 'invoking', permission: { app: 'x' } });
  });

  it('auto: the invoking terminal first, then usable platform defaults by order', async () => {
    const seen: string[] = [];
    const { c } = chain([
      opener('d-late', { ok: true }, { defaultOpen: { order: 50, usable: async () => true } }, seen),
      opener('d-unusable', { ok: true }, { defaultOpen: { order: 5, usable: async () => false } }, seen),
      opener('d-early', { ok: false, detail: 'no' }, { defaultOpen: { order: 10, usable: async () => true } }, seen),
      opener('invoking', { ok: false, detail: 'no' }, { matches: (t) => t.env.TERM === 'xterm-kitty' }, seen),
    ]);
    const r = await c.openWindow(openSpec({ TERM: 'xterm-kitty' }), { kind: 'auto' });
    expect(seen).toEqual(['invoking', 'd-early', 'd-late']);
    expect(r).toMatchObject({ ok: true, adapter: 'd-late' });
  });

  it('tries the next terminal after one that ended at once, but not without end', async () => {
    const seen: string[] = [];
    const byOrder = (order: number) => ({ defaultOpen: { order, usable: async () => true } });
    const gone: OpenWindowResult = { ok: false, detail: 'exited (exit code 2)', exited: true };
    expect(await chain([opener('warp', gone, byOrder(1), seen), opener('kitty', { ok: true }, byOrder(2), seen)]).c.openWindow(openSpec(), { kind: 'auto' })).toMatchObject({ ok: true, adapter: 'kitty' });
    expect(seen).toEqual(['warp', 'kitty']);
    // When all of them end, it is the hub that does not start.
    seen.length = 0;
    const many = Array.from({ length: 6 }, (_, i) => opener(`t${i}`, gone, byOrder(i), seen));
    expect((await chain(many).c.openWindow(openSpec(), { kind: 'auto' })).ok).toBe(false);
    expect(seen).toHaveLength(MAX_EXITED_WINDOWS);
  });

  it('explains every failure when nothing opens', async () => {
    const { c } = chain([opener('only', { ok: false, detail: 'not installed' }, { defaultOpen: { order: 1, usable: async () => true } })]);
    const r = await c.openWindow(openSpec(), { kind: 'adapter', id: 'nope' });
    expect(r.ok).toBe(false);
    expect(r.detail).toBe('nope: not available on linux; only: not installed');
    expect((await c.openWindow(openSpec(), { kind: 'argv', argv: [] })).detail).toContain('template is empty');
  });
});

describe('chain helpers', () => {
  it('preferInLayer moves an adapter to the front of its layer only', () => {
    const list = [{ id: 'm', layer: 'multiplexer' }, { id: 'a', layer: 'terminal' }, { id: 'b', layer: 'terminal' }, { id: 'x', layer: 'app' }] as WindowAdapter[];
    expect(preferInLayer(list, 'b').map((a) => a.id)).toEqual(['m', 'b', 'a', 'x']);
    expect(preferInLayer(list, 'zzz').map((a) => a.id)).toEqual(['m', 'a', 'b', 'x']);
  });

  it('settleInWindowSteps leaves chains without in-window steps alone', () => {
    const steps = [{ adapter: {} as WindowAdapter, layer: 'terminal' as const, result: OK('exact'), ms: 1, precision: 'exact' as const, detail: undefined }];
    settleInWindowSteps(steps);
    expect(steps[0]!.precision).toBe('exact');
  });

  it('withTimeout resolves undefined after the time and passes rejections on', async () => {
    expect(await withTimeout(new Promise(() => {}), 5)).toBeUndefined();
    await expect(withTimeout(Promise.reject(new Error('x')), 50)).rejects.toThrow('x');
  });
});
