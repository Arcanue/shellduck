import { describe, expect, it } from 'vitest';
import { HYPR_ACTIVE, HYPR_CLIENTS, HYPR_VERSION_050, HYPR_VERSION_055 } from '../fixtures/recorded.js';
import { fakeContext, selfTarget, target, type RunnerFixture } from '../testing/harness.js';
import { chooseSessionWindow } from './compositor-common.js';
import { createHyprlandAdapter, isHyprAddress, parseHyprClients } from './hyprland.js';

const SIG = { HYPRLAND_INSTANCE_SIGNATURE: 'abc_123_456' };
const base = (version: string): RunnerFixture[] => [
  { match: ['hyprctl', '-j', 'version'], result: { stdout: version } },
  { match: ['hyprctl', '-j', 'clients'], result: { stdout: HYPR_CLIENTS } },
];
const ok: RunnerFixture['result'] = { stdout: 'ok\n' };

describe('hyprland adapter', () => {
  it('focuses the single window of the terminal process by address (Lua dispatch on 0.55)', async () => {
    const { ctx, runner } = fakeContext([...base(HYPR_VERSION_055), { match: ['hyprctl', 'dispatch', 'hl.dsp.focus({ window = "address:0x55d0c5d8a0b0" })'], result: ok }], {
      platform: 'linux',
      env: SIG,
    });
    const r = await createHyprlandAdapter().focusTarget!(target({ ...SIG, TERM_PROGRAM: 'ghostty' }, { emulatorPid: 4242 }), ctx);
    expect(r).toMatchObject({ ok: true, precision: 'window', resolved: { kind: 'hyprland', id: '0x55d0c5d8a0b0' } });
    expect(runner.commands().filter((c) => c.includes('dispatch'))).toHaveLength(1);
  });

  it('uses hyprlang first before 0.55 and falls back to the other syntax', async () => {
    const { ctx, runner } = fakeContext(
      [
        ...base(HYPR_VERSION_050),
        { match: ['hyprctl', 'dispatch', 'focuswindow', 'address:0x55d0c5d8a0b0'], result: { stdout: 'Invalid dispatcher\n' } },
        { match: ['hyprctl', 'dispatch', 'hl.dsp.focus({ window = "address:0x55d0c5d8a0b0" })'], result: ok },
      ],
      { platform: 'linux', env: SIG },
    );
    expect((await createHyprlandAdapter().focusTarget!(target(SIG, { emulatorPid: 4242 }), ctx)).ok).toBe(true);
    expect(runner.commands().filter((c) => c.includes('dispatch'))).toEqual([
      'hyprctl dispatch focuswindow address:0x55d0c5d8a0b0',
      'hyprctl dispatch hl.dsp.focus({ window = "address:0x55d0c5d8a0b0" })',
    ]);
  });

  it('picks among several windows by the session title, else focuses the urgent window after a present', async () => {
    const byTitle = fakeContext([...base(HYPR_VERSION_055), { match: ['hyprctl', 'dispatch', '…'], result: ok }], { platform: 'linux', env: SIG });
    const r = await createHyprlandAdapter().focusTarget!(target(SIG, { emulatorPid: 5000, title: 'notes' }), byTitle.ctx);
    expect(r.resolved?.id).toBe('0x55d0c5e00020');

    const urgent = fakeContext([...base(HYPR_VERSION_055), { match: ['hyprctl', '-j', 'activewindow'], result: { stdout: HYPR_ACTIVE } }, { match: ['hyprctl', 'dispatch', '…'], result: ok }], {
      platform: 'linux',
      env: SIG,
    });
    const u = await createHyprlandAdapter().focusTarget!(target(SIG, { emulatorPid: 5000, title: 'zzzz', urgent: true }), urgent.ctx);
    expect(u).toMatchObject({ ok: true, precision: 'window' });
    expect(urgent.runner.commands()).toContain('hyprctl dispatch hl.dsp.focus({ urgent_or_last = true })');
  });

  it('accepts an already-active window without dispatching', async () => {
    const active = JSON.stringify({ address: '0x55d0c5e00010', pid: 5000 });
    const { ctx, runner } = fakeContext([...base(HYPR_VERSION_055), { match: ['hyprctl', '-j', 'activewindow'], result: { stdout: active } }], { platform: 'linux', env: SIG });
    const r = await createHyprlandAdapter().focusTarget!(target(SIG, { emulatorPid: 5000, title: 'zzzz', urgent: true }), ctx);
    expect(r.ok).toBe(true);
    expect(runner.commands().some((c) => c.includes('dispatch'))).toBe(false);
  });

  it('fails without guessing when the terminal has several windows and nothing tells them apart', async () => {
    const { ctx, runner } = fakeContext(base(HYPR_VERSION_055), { platform: 'linux', env: SIG });
    const r = await createHyprlandAdapter().focusTarget!(target(SIG, { emulatorPid: 5000, title: 'zzzz' }), ctx);
    expect(r).toMatchObject({ ok: false, detail: 'the terminal has 2 windows' });
    expect(runner.commands().some((c) => c.includes('dispatch'))).toBe(false);
  });

  it('refuses sessions of another Hyprland instance and reports a refused dispatch', async () => {
    const { ctx } = fakeContext([...base(HYPR_VERSION_055), { match: ['hyprctl', 'dispatch', '…'], result: { stdout: 'error\n' } }], { platform: 'linux', env: SIG });
    expect((await createHyprlandAdapter().focusTarget!(target({ HYPRLAND_INSTANCE_SIGNATURE: 'other' }, { emulatorPid: 4242 }), ctx)).ok).toBe(false);
    expect((await createHyprlandAdapter().focusTarget!(target(SIG, { emulatorPid: 4242 }), ctx)).detail).toBe('hyprctl dispatch was refused');
  });

  it('raises the hub window by its class', async () => {
    const { ctx, runner } = fakeContext([...base(HYPR_VERSION_055), { match: ['hyprctl', 'dispatch', '…'], result: ok }], { platform: 'linux', env: SIG });
    expect((await createHyprlandAdapter().focusSelf!(selfTarget(SIG), ctx)).resolved?.id).toBe('0x55d0c5f00030');
    expect(runner.commands()).toContain('hyprctl dispatch hl.dsp.focus({ window = "address:0x55d0c5f00030" })');
  });

  it('detects Hyprland by its instance signature', async () => {
    const off = fakeContext([], { platform: 'linux' });
    expect((await createHyprlandAdapter().detect(off.ctx)).available).toBe(false);
    const on = fakeContext(base(HYPR_VERSION_055), { platform: 'linux', env: SIG, programs: { hyprctl: '/usr/bin/hyprctl' } });
    expect(await createHyprlandAdapter().detect(on.ctx)).toEqual({ available: true, version: '0.55.0' });
  });

  it('parses only valid addresses', () => {
    expect(isHyprAddress('0x55d0c5d8a0b0')).toBe(true);
    expect(isHyprAddress('0x1 ; exec rm')).toBe(false);
    expect(parseHyprClients(JSON.stringify([{ address: 'evil', pid: 1 }, { address: '0xabc', pid: 2, mapped: false }]))).toEqual([]);
    expect(parseHyprClients('not json')).toEqual([]);
  });
});

describe('chooseSessionWindow', () => {
  const windows = parseHyprClients(HYPR_CLIENTS);
  it('prefers a cached handle that still belongs to the terminal', () => {
    const t = target({}, { emulatorPid: 5000, target: { kind: 'hyprland', id: '0x55d0c5e00010', precision: 'window', adapter: 'hyprland' } });
    expect(chooseSessionWindow(windows, t, 'hyprland')).toMatchObject({ window: { id: '0x55d0c5e00010' }, why: 'cached window' });
  });
  it('matches the reported window title exactly, never as a pattern', () => {
    const t = target({}, { emulatorPid: 5000, windowTitle: '~/notes' });
    expect(chooseSessionWindow(windows, t, 'hyprland').window?.id).toBe('0x55d0c5e00020');
    expect(chooseSessionWindow(windows, target({}, { emulatorPid: 5000, windowTitle: '.*' }), 'hyprland').window).toBeUndefined();
  });
  it('says so when the process owns no window', () => {
    expect(chooseSessionWindow(windows, target({}, { emulatorPid: 1 }), 'hyprland').why).toBe('no window belongs to the terminal process');
  });
});
