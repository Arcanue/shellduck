// Sink selection per platform, against fake machines (a fake PATH and file system): macOS, Linux and
// Windows, the environment rules, and the bell as the last fallback. Nothing is started.

import { describe, expect, it } from 'vitest';

import type { AudioSinkProvider } from '../engine/contracts/index.js';
import { builtinSinkProviders, type BuiltinSinkProvider, type ProbeHost } from './providers.js';
import { selectSinks } from './select.js';

const machine = (platform: string, programs: readonly string[], files: readonly string[] = [], env: Record<string, string> = {}): ProbeHost => ({
  platform,
  env,
  tmpdir: '/tmp',
  which: (command) => (programs.includes(command) ? `/fake/bin/${command}` : undefined),
  exists: (path) => files.includes(path),
});
const choose = async (host: ProbeHost, env: Record<string, string> = {}, isTTY = true, extra: readonly AudioSinkProvider[] = []) =>
  selectSinks([...builtinSinkProviders(host), ...extra], { env: { ...host.env, ...env }, platform: host.platform, isTTY });
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a spec of whatever kind the test then checks.
const specOf = (provider: AudioSinkProvider | undefined): any => (provider as BuiltinSinkProvider).spec!();

describe('macOS', () => {
  it('uses the osascript clip helper', async () => {
    const result = await choose(machine('darwin', ['osascript', 'afplay', 'ffplay']));
    expect(result.ceiling).toBe('full');
    expect(result.chosen?.id).toBe('jxa');
    expect(result.why).toBe('jxa (the first choice on darwin)');
    expect(result.candidates.map((c) => c.id)).toEqual(['jxa', 'ffplay', 'mpv', 'afplay', 'bell']);
    const spec = specOf(result.chosen?.provider);
    expect(spec).toMatchObject({ kind: 'clip-helper', id: 'jxa', command: '/fake/bin/osascript' });
    expect(spec.args.slice(0, 3)).toEqual(['-l', 'JavaScript', '-e']);
    expect(spec.args[3]).toContain('AVAudioPlayer');
  });

  it('falls back to ffplay, then mpv, then afplay, then the bell', async () => {
    const ffplay = await choose(machine('darwin', ['afplay', 'ffplay', 'mpv']));
    expect(ffplay.chosen?.id).toBe('ffplay');
    expect(ffplay.why).toBe('ffplay (jxa: osascript not found on PATH)');
    expect(specOf(ffplay.chosen?.provider)).toMatchObject({ kind: 'process', position: 'ffplay', rate: 48_000, channels: 2 });
    expect((await choose(machine('darwin', ['afplay', 'mpv']))).chosen?.id).toBe('mpv');
    const afplay = await choose(machine('darwin', ['afplay']));
    expect(afplay.chosen?.id).toBe('afplay');
    expect(specOf(afplay.chosen?.provider)).toMatchObject({ kind: 'clip-spawn', args: ['-v', '{volume}', '{file}'] });
    const none = await choose(machine('darwin', []));
    expect(none.chosen).toBeUndefined();
    expect(none.ceiling).toBe('bell');
    expect(none.why).toBe('no audio player found, bell only (jxa: osascript not found on PATH; ffplay: ffplay not found on PATH; mpv: mpv not found on PATH; afplay: afplay not found on PATH)');
    expect(none.candidates.at(-1)).toMatchObject({ id: 'bell', ok: true, priority: 0 });
  });
});

describe('Linux', () => {
  const RUNTIME = { XDG_RUNTIME_DIR: '/run/user/1000' };

  it('uses pw-cat when PipeWire is running', async () => {
    const result = await choose(machine('linux', ['pw-cat', 'pacat', 'aplay'], ['/run/user/1000/pipewire-0', '/run/user/1000/pulse/native', '/proc/asound/cards'], RUNTIME));
    expect(result.chosen?.id).toBe('pw-cat');
    expect(result.candidates.map((c) => c.id)).toEqual(['pw-cat', 'pacat', 'ffplay', 'mpv', 'aplay', 'bell']);
    const spec = specOf(result.chosen?.provider);
    expect(spec.args).toEqual(['--playback', '--raw', '--format=s16', '--rate=48000', '--channels=2', '--latency=20ms', '-v', '-']);
    expect(spec).toMatchObject({ kind: 'process', position: 'pw-cat', leadMs: 40 });
  });

  it('falls back to pacat, ffplay, aplay, then the bell, and says why', async () => {
    const pacat = await choose(machine('linux', ['pw-cat', 'pacat', 'aplay'], ['/run/user/1000/pulse/native'], RUNTIME));
    expect(pacat.chosen?.id).toBe('pacat');
    expect(pacat.why).toBe('pacat (pw-cat: no PipeWire socket at /run/user/1000/pipewire-0)');
    expect((await choose(machine('linux', ['pacat'], [], { PULSE_SERVER: 'unix:/tmp/pulse' }))).chosen?.id).toBe('pacat');
    expect((await choose(machine('linux', ['pw-cat', 'pacat', 'ffplay', 'aplay'], ['/proc/asound/cards']))).chosen?.id).toBe('ffplay');
    const aplay = await choose(machine('linux', ['pw-cat', 'aplay'], ['/proc/asound/cards']));
    expect(aplay.chosen?.id).toBe('aplay');
    expect(aplay.candidates.find((c) => c.id === 'pw-cat')?.reason).toBe('no PipeWire socket (XDG_RUNTIME_DIR is not set)');
    expect(specOf(aplay.chosen?.provider).args).toEqual(['-q', '-t', 'raw', '-f', 'S16_LE', '-r', '48000', '-c', '2', '--buffer-time=40000', '--period-time=10000', '-']);
    // A machine with players but no sound server or card: the bell.
    const silent = await choose(machine('linux', ['pw-cat', 'pacat', 'aplay'], [], RUNTIME));
    expect(silent.chosen).toBeUndefined();
    expect(silent.ceiling).toBe('bell');
    expect(silent.why).toContain('aplay: no ALSA sound card');
  });
});

describe('Windows', () => {
  it('uses the PowerShell waveOut helper, then ffplay, then the bell', async () => {
    const result = await choose(machine('win32', ['powershell.exe', 'ffplay']));
    expect(result.chosen?.id).toBe('pwsh');
    expect(result.candidates.map((c) => c.id)).toEqual(['pwsh', 'ffplay', 'mpv', 'bell']);
    const spec = specOf(result.chosen?.provider);
    expect(spec).toMatchObject({ kind: 'process', command: '/fake/bin/powershell.exe', ready: 'ready', rate: 48_000, channels: 2 });
    expect(spec.args.slice(0, 5)).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand']);
    const script = Buffer.from(spec.args[5] as string, 'base64').toString('utf16le');
    expect(script).toContain('waveOutOpen');
    expect(script).toContain('[SudocadeWave]::Run(48000, 2, 20, 4)');
    expect((await choose(machine('win32', ['ffplay']))).chosen?.id).toBe('ffplay');
    expect((await choose(machine('win32', []))).ceiling).toBe('bell');
  });
});

describe('the environment', () => {
  const mac = machine('darwin', ['osascript']);

  it('turns sound off when asked, under a test runner, in CI and without a terminal', async () => {
    expect(await choose(mac, { SUDOCADE_AUDIO: 'off' })).toEqual({ ceiling: 'off', why: 'turned off by SUDOCADE_AUDIO=off', candidates: [] });
    expect(await choose(mac, { SUDOCADE_NO_AUDIO: '1' })).toMatchObject({ ceiling: 'off', why: 'turned off by SUDOCADE_NO_AUDIO' });
    expect(await choose(mac, { VITEST: 'true' })).toMatchObject({ ceiling: 'off', candidates: [] });
    expect(await choose(mac, { CI: 'true' })).toMatchObject({ ceiling: 'off', why: 'off in CI' });
    expect(await choose(mac, {}, false)).toMatchObject({ ceiling: 'off', why: 'off: not running in a terminal' });
    // The hub harness and the gate scripts run the real hub in a real pty: they are silent too.
    expect(await choose(mac, { SUDOCADE_NO_WINDOWS: '1' })).toEqual({ ceiling: 'off', why: 'off in an automated run (SUDOCADE_NO_WINDOWS)', candidates: [] });
    expect((await choose(mac, { SUDOCADE_NO_WINDOWS: '1', SUDOCADE_FAKE_AUDIO: '/tmp/x.ndjson' })).chosen?.id).toBe('record');
    expect((await choose(mac, { CI: 'false', SUDOCADE_NO_AUDIO: '0' })).chosen?.id).toBe('jxa');
  });

  it('over SSH only the bell', async () => {
    for (const name of ['SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) {
      const result = await choose(mac, { [name]: 'x' });
      expect(result.ceiling, name).toBe('bell');
      expect(result.chosen, name).toBeUndefined();
      expect(result.why).toContain('SSH');
      // The doctor can still show what would have been there.
      expect(result.candidates.find((c) => c.id === 'jxa')?.ok).toBe(true);
    }
    expect(await choose(mac, { SUDOCADE_AUDIO: 'bell' })).toMatchObject({ ceiling: 'bell', why: 'bell only by SUDOCADE_AUDIO=bell' });
  });

  it('caps the mode and pins the backend when asked', async () => {
    expect(await choose(mac, { SUDOCADE_AUDIO: 'sfx' })).toMatchObject({ ceiling: 'sfx', chosen: { id: 'jxa' } });
    expect(await choose(mac, { SUDOCADE_AUDIO: 'ALERTS' })).toMatchObject({ ceiling: 'alerts' });
    expect(await choose(mac, { SUDOCADE_AUDIO: 'loud' })).toMatchObject({ ceiling: 'full' });
    const both = machine('darwin', ['osascript', 'mpv']);
    expect(await choose(both, { SUDOCADE_AUDIO_BACKEND: 'mpv' })).toMatchObject({ chosen: { id: 'mpv' }, why: 'mpv (asked for by SUDOCADE_AUDIO_BACKEND=mpv)' });
    expect(await choose(mac, { SUDOCADE_AUDIO_BACKEND: 'mpv' })).toMatchObject({ ceiling: 'bell', why: 'SUDOCADE_AUDIO_BACKEND=mpv: mpv not found on PATH; bell only' });
    expect(await choose(mac, { SUDOCADE_AUDIO_BACKEND: 'pw-cat' })).toMatchObject({ ceiling: 'bell', why: 'SUDOCADE_AUDIO_BACKEND=pw-cat: no such sink on darwin; bell only' });
  });

  it('SUDOCADE_FAKE_AUDIO records instead of playing, even under a test runner', async () => {
    const result = await choose(mac, { SUDOCADE_FAKE_AUDIO: '/tmp/x.ndjson', VITEST: 'true', CI: '1' }, false);
    expect(result.ceiling).toBe('full');
    expect(result.chosen?.id).toBe('record');
    expect(specOf(result.chosen?.provider)).toEqual({ kind: 'record', id: 'record', file: '/tmp/x.ndjson' });
  });
});

describe('plug-in providers', () => {
  const plugin = (id: string, priority: number, probe: AudioSinkProvider['probe'], platforms?: readonly string[]): AudioSinkProvider => ({ id, priority, probe, ...(platforms !== undefined ? { platforms } : {}), open: () => Promise.reject(new Error('not opened in this test')) });

  it('a provider with a higher priority wins; one for another platform is not considered', async () => {
    const mac = machine('darwin', ['osascript']);
    const result = await choose(mac, {}, true, [plugin('native', 200, async () => ({ ok: true, latencyMs: 8 })), plugin('other-os', 300, async () => ({ ok: true }), ['plan9'])]);
    expect(result.chosen).toMatchObject({ id: 'native', latencyMs: 8 });
    expect(result.candidates.map((c) => c.id)).not.toContain('other-os');
  });

  it('a probe that throws, rejects or never answers counts as unavailable', async () => {
    const mac = machine('darwin', ['osascript']);
    const result = await choose(mac, {}, true, [
      plugin('throws', 500, () => {
        throw new Error('boom');
      }),
      plugin('rejects', 400, () => Promise.reject(new Error('nope'))),
      plugin('hangs', 300, () => new Promise(() => {})),
    ]);
    expect(result.chosen?.id).toBe('jxa');
    expect(result.candidates.slice(0, 3)).toMatchObject([
      { id: 'throws', ok: false, reason: 'the probe failed: boom' },
      { id: 'rejects', ok: false, reason: 'the probe failed: nope' },
      { id: 'hangs', ok: false, reason: 'the probe did not answer' },
    ]);
  });
});
