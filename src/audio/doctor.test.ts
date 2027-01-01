// The Audio section of `sudocade doctor`: machines with and without a sink (fake PATHs and file
// systems), the environment rules, the settings and the music pack, and the test tone, which is
// played only when asked, through a recording sink or a fake player. Nothing here makes a sound.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { collectAudioSection, runDoctor, type DoctorDeps } from '../commands/doctor.js';
import * as report from '../engine/app/doctor.js';
import type { TermIO } from '../engine/index.js';
import { headlessBenchCaps } from '../engine/index.js';
import { collectAudioDoctor, formatAudioDoctor, type AudioDoctorReport } from './doctor.js';
import { writeWav } from './loopcut.js';
import { DEFAULT_AUDIO_SETTINGS } from './port.js';
import { bellSinkProvider, builtinSinkProviders, type BuiltinSinkProvider, type ProbeHost } from './providers.js';
import { fakePcmSpec, readLines } from './testing/fakes.js';

const dir = mkdtempSync(join(tmpdir(), 'sudocade-audio-doctor-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const machine = (platform: string, programs: readonly string[], files: readonly string[] = [], env: Record<string, string> = {}): ProbeHost => ({
  platform,
  env,
  tmpdir: '/tmp',
  which: (command) => (programs.includes(command) ? `/fake/bin/${command}` : undefined),
  exists: (path) => files.includes(path),
});
const on = (host: ProbeHost, more: Partial<Parameters<typeof collectAudioDoctor>[0]> = {}): Promise<AudioDoctorReport> =>
  collectAudioDoctor({ env: host.env, platform: host.platform, providers: builtinSinkProviders(host), ...more });
const text = (r: AudioDoctorReport): string => formatAudioDoctor(r).join('\n');

/** A folder with a one-track music pack (a generated tone, never a licensed track). */
function tinyPack(name: string): string {
  const where = join(dir, name);
  mkdirSync(where, { recursive: true });
  const rate = 8000;
  const pcm = new Int16Array(rate * 2);
  for (let i = 0; i < rate; i++) pcm[i * 2] = pcm[i * 2 + 1] = Math.round(Math.sin((i * 2 * Math.PI * 200) / rate) * 8000);
  writeFileSync(join(where, 'hub-theme.wav'), writeWav(pcm, rate));
  writeFileSync(join(where, 'loops.json'), JSON.stringify({ v: 1, rate, loops: [{ id: 'hub-theme', file: 'hub-theme.wav', loop: true, frames: 1, seconds: 1 }] }));
  return where;
}

describe('a machine with a sink', () => {
  it('macOS: names the sink, why, how late it sounds, and the sinks it did not need', async () => {
    const r = await on(machine('darwin', ['osascript', 'afplay']));
    expect(r).toMatchObject({ mode: 'full', sink: 'jxa', why: 'jxa (the first choice on darwin)', music: { source: 'procedural', pack: null } });
    expect(r.sinks).toEqual([
      { id: 'jxa', ok: true, latencyMs: 20 },
      { id: 'ffplay', ok: false, reason: 'ffplay not found on PATH' },
      { id: 'mpv', ok: false, reason: 'mpv not found on PATH' },
      { id: 'afplay', ok: true, latencyMs: 150 },
      { id: 'bell', ok: true },
    ]);
    expect(r.tone).toBeUndefined();
    expect(formatAudioDoctor(r)).toEqual([
      'Audio',
      '  Sound             on: music, effects and alerts',
      '  Sink              jxa (the first choice on darwin), about 20 ms',
      '  Other sinks       ffplay (ffplay not found on PATH), mpv (mpv not found on PATH), afplay (available)',
      '  Volume            master 80%, music 50%, effects 70%',
      '  Music             built-in chiptunes (no music pack installed)',
      '  Test tone         not played: `sudocade doctor audio-test` plays one',
    ]);
  });

  it('Linux: says which better sink was passed over and why', async () => {
    const r = await on(machine('linux', ['pw-cat', 'pacat', 'aplay'], ['/run/user/1000/pulse/native'], { XDG_RUNTIME_DIR: '/run/user/1000' }));
    expect(r.sink).toBe('pacat');
    expect(text(r)).toContain('  Sink              pacat (pw-cat: no PipeWire socket at /run/user/1000/pipewire-0), about 60 ms');
    expect(text(r)).toContain('pw-cat (no PipeWire socket at /run/user/1000/pipewire-0)');
  });

  it('Windows: the PowerShell helper', async () => {
    const r = await on(machine('win32', ['powershell.exe']));
    expect(r.sink).toBe('pwsh');
    expect(text(r)).toContain('  Sink              pwsh (the first choice on win32), about 90 ms');
  });

  it('says when sound is on but muted, and what the volumes are', async () => {
    const r = await on(machine('darwin', ['osascript']), { settings: { ...DEFAULT_AUDIO_SETTINGS, muted: true, master: 0.35, music: 0, effects: 1 } });
    expect(text(r)).toContain('  Sound             on, but muted in Settings (m in the hub unmutes): music, effects and alerts');
    expect(text(r)).toContain('  Volume            master 35%, music 0%, effects 100%, muted');
  });

  it('reports a capped mode', async () => {
    const r = await on(machine('darwin', ['osascript'], [], { SUDOCADE_AUDIO: 'sfx' }));
    expect(r.mode).toBe('sfx');
    expect(text(r)).toContain('  Sound             on: effects and alerts, no music (SUDOCADE_AUDIO=sfx)');
  });
});

describe('a machine without a sink', () => {
  it('says bell only, and what every probe answered', async () => {
    const r = await on(machine('linux', ['pw-cat', 'aplay'], [], { XDG_RUNTIME_DIR: '/run/user/1000' }));
    expect(r).toMatchObject({ mode: 'bell', sink: 'bell' });
    expect(formatAudioDoctor(r).slice(0, 3)).toEqual([
      'Audio',
      '  Sound             no audio player found, bell only (pw-cat: no PipeWire socket at /run/user/1000/pipewire-0; pacat: pacat not found on PATH; ffplay: ffplay not found on PATH; mpv: mpv not found on PATH; aplay: no ALSA sound card (/proc/asound/cards is missing))',
      '  Volume            master 80%, music 50%, effects 70%',
    ]);
    expect(text(r)).not.toContain('Sink  ');
    expect(text(r)).not.toContain('Other sinks');
  });

  it('over SSH: the bell, although a player is there', async () => {
    const r = await on(machine('darwin', ['osascript'], [], { SSH_CONNECTION: '10.0.0.2 50000 10.0.0.1 22' }));
    expect(r).toMatchObject({ mode: 'bell', sink: 'bell' });
    expect(text(r)).toContain('  Sound             over SSH: the terminal bell only (a player would sound on the remote machine)');
    expect(text(r)).toContain('  Other sinks       jxa (available)');
  });

  it('says why sound is off', async () => {
    const off = await on(machine('darwin', ['osascript'], [], { SUDOCADE_AUDIO: 'off' }));
    expect(off).toMatchObject({ mode: 'off', sink: null, sinks: [] });
    expect(text(off)).toContain('  Sound             off: turned off by SUDOCADE_AUDIO=off');
    expect(text(await on(machine('linux', ['pw-cat'], [], { CI: 'true' })))).toContain('  Sound             off: off in CI');
  });

  it('survives a probe that throws', async () => {
    const broken: BuiltinSinkProvider = { id: 'broken', priority: 500, probe: () => Promise.reject(new Error('boom')), open: () => Promise.reject(new Error('unused')) };
    const r = await collectAudioDoctor({ env: {}, platform: 'linux', providers: [broken, bellSinkProvider()] });
    expect(r.sink).toBe('bell');
    expect(r.sinks[0]).toEqual({ id: 'broken', ok: false, reason: 'the probe failed: boom' });
  });
});

describe('the music line', () => {
  const mac = machine('darwin', ['osascript']);

  it('names the pack when its loops are installed, wherever they are', async () => {
    const pack = tinyPack('pack');
    const byEnv = await on({ ...mac, env: { SUDOCADE_MUSIC_DIR: pack } });
    expect(byEnv.music).toEqual({ source: 'pack', pack: { dir: pack, tracks: 1 } });
    expect(text(byEnv)).toContain(`  Music             music pack: 1 track in ${pack}`);
    const home = join(dir, 'home');
    mkdirSync(join(home, 'music'), { recursive: true });
    const inHome = tinyPack(join('home', 'music', 'loops'));
    expect((await on(mac, { sudocadeHome: home })).music.pack).toEqual({ dir: inHome, tracks: 1 });
    const root = join(dir, 'root');
    const inPackage = tinyPack(join('root', 'assets', 'music', 'loops'));
    expect((await on(mac, { packageRoot: root })).music.pack).toEqual({ dir: inPackage, tracks: 1 });
  });

  it('says when the built-in music or none was chosen although a pack is there', async () => {
    const pack = tinyPack('pack2');
    const host = { ...mac, env: { SUDOCADE_MUSIC_DIR: pack } };
    const builtin = await on(host, { settings: { ...DEFAULT_AUDIO_SETTINGS, musicSource: 'procedural' } });
    expect(builtin.music.source).toBe('procedural');
    expect(text(builtin)).toContain(`  Music             built-in chiptunes, chosen in Settings (music pack: 1 track in ${pack})`);
    const none = await on(host, { settings: { ...DEFAULT_AUDIO_SETTINGS, musicSource: 'off' } });
    expect(text(none)).toContain(`  Music             off in Settings (music pack: 1 track in ${pack})`);
    expect(text(await on(mac, { settings: { ...DEFAULT_AUDIO_SETTINGS, musicSource: 'off' } }))).toContain('  Music             off in Settings (no music pack installed)');
  });
});

describe('the test tone', () => {
  it('is not played unless asked: no worker is started for a report', async () => {
    let started = 0;
    const r = await on(machine('darwin', ['osascript']), {
      startWorker: () => {
        started++;
        throw new Error('a report must not start the engine');
      },
    });
    expect(r.tone).toBeUndefined();
    expect(started).toBe(0);
  });

  it('plays one chime through the sink the hub would use, also when sound is muted in Settings', async () => {
    const record = join(dir, 'tone.ndjson');
    const r = await collectAudioDoctor({ env: { SUDOCADE_FAKE_AUDIO: record }, platform: 'darwin', providers: builtinSinkProviders(machine('darwin', ['osascript'])), settings: { ...DEFAULT_AUDIO_SETTINGS, muted: true }, tone: true, toneMs: 300 });
    expect(r.sink).toBe('record');
    expect(r.tone).toEqual({ played: true, through: 'record', detail: 'played a short chime through record' });
    expect(text(r)).toContain('  Test tone         played a short chime through record');
    const played = readLines<{ t: string; clip?: string }>(record).filter((l) => l.t === 'play' || l.t === 'loop');
    // The chime, once, and no music.
    expect(played.map((l) => `${l.t} ${l.clip}`)).toEqual(['play alert.done']);
  });

  it('says so when the volume is at zero', async () => {
    const record = join(dir, 'tone-quiet.ndjson');
    const r = await collectAudioDoctor({ env: { SUDOCADE_FAKE_AUDIO: record }, platform: 'linux', providers: [], settings: { ...DEFAULT_AUDIO_SETTINGS, master: 0 }, tone: true, toneMs: 100 });
    expect(r.tone?.detail).toBe('played a short chime through record (the volume in Settings is 0: nothing to hear)');
  });

  it('feeds a stream player the chime', async () => {
    const log = join(dir, 'tone-pcm.json');
    const player: BuiltinSinkProvider = { id: 'fake-pcm', priority: 100, probe: () => Promise.resolve({ ok: true, latencyMs: 40 }), open: () => Promise.reject(new Error('unused')), spec: () => fakePcmSpec(log) };
    const r = await collectAudioDoctor({ env: {}, platform: process.platform, providers: [player, bellSinkProvider()], tone: true, toneMs: 700 });
    expect(r.tone).toEqual({ played: true, through: 'fake-pcm', detail: 'played a short chime through fake-pcm' });
    const got = JSON.parse(readFileSync(log, 'utf8')) as { nonZero: number; ended: boolean };
    expect(got.nonZero).toBeGreaterThan(1000);
    // The player was closed: doctor leaves no process behind.
    expect(got.ended).toBe(true);
  });

  it('rings the bell on a machine without a player, and says so', async () => {
    let rings = 0;
    const r = await on(machine('linux', []), { tone: true, bell: () => void rings++ });
    expect(rings).toBe(1);
    expect(r.tone).toEqual({ played: true, through: 'bell', detail: 'rang the terminal bell (there is no audio player to play a tone)' });
    const piped = await on(machine('linux', []), { tone: true });
    expect(piped.tone).toEqual({ played: false, detail: 'not played: there is no audio player, and no terminal to ring' });
  });

  it('plays nothing where sound is off, and says why', async () => {
    let rings = 0;
    let started = 0;
    const r = await on(machine('darwin', ['osascript'], [], { VITEST: 'true' }), { tone: true, bell: () => void rings++, startWorker: () => (started++, undefined as never) });
    expect(r.tone).toEqual({ played: false, detail: 'not played: sound is off under a test runner (set SUDOCADE_FAKE_AUDIO=<file> to record instead)' });
    expect([rings, started]).toEqual([0, 0]);
  });

  it('does not claim a tone from a player that dies at once', async () => {
    let rings = 0;
    const dead: BuiltinSinkProvider = { id: 'dead', priority: 100, probe: () => Promise.resolve({ ok: true }), open: () => Promise.reject(new Error('unused')), spec: () => fakePcmSpec(join(dir, 'dead.json'), ['--exit', '1']) };
    const r = await collectAudioDoctor({ env: {}, platform: process.platform, providers: [dead, bellSinkProvider()], tone: true, toneMs: 600, bell: () => void rings++ });
    expect(r.sink).toBe('dead');
    expect(r.tone?.through === 'bell' || r.tone?.played === false, JSON.stringify(r.tone)).toBe(true);
    expect(r.tone?.detail).not.toContain('played a short chime');
  });
});

describe('sudocade doctor', () => {
  const caps = headlessBenchCaps('darwin');
  const SECTION: AudioDoctorReport = { mode: 'full', sink: 'jxa', why: 'jxa (the first choice on darwin)', sinks: [{ id: 'jxa', ok: true, latencyMs: 20 }], settings: DEFAULT_AUDIO_SETTINGS, music: { source: 'procedural', pack: null } };
  function harness(audio = true) {
    const out: string[] = [];
    const err: string[] = [];
    const asked: boolean[] = [];
    const deps: DoctorDeps = {
      version: '9.9.9',
      termIO: () => ({ isTTY: false }) as TermIO,
      openTerminal: () => Promise.reject(new Error('unused')),
      capsFromEnvironment: () => caps,
      loadGame: () => Promise.reject(new Error('unused')),
      play: async () => ({ exitCode: 0 }),
      headlessBench: () => Promise.reject(new Error('unused')),
      liveBench: () => Promise.reject(new Error('unused')),
      report,
      ...(audio ? { audio: async (o: { tone: boolean }) => (asked.push(o.tone), o.tone ? { ...SECTION, tone: { played: true, through: 'jxa', detail: 'played a short chime through jxa' } } : SECTION) } : {}),
    };
    return { deps, out, err, asked, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
  }

  it('`doctor audio` prints the section alone and plays nothing', async () => {
    const h = harness();
    expect(await runDoctor({ json: false, bench: false, topic: 'audio' }, h.io, '9.9.9', h.deps)).toBe(0);
    expect(h.asked).toEqual([false]);
    expect(h.out).toEqual(['Sudocade 9.9.9 doctor', '', ...formatAudioDoctor(SECTION)]);
    expect(h.out.at(-1)).toBe('  Test tone         not played: `sudocade doctor audio-test` plays one');
  });

  it('`doctor audio-test` asks for the tone, and only it does', async () => {
    const h = harness();
    expect(await runDoctor({ json: false, bench: false, topic: 'audio-test' }, h.io, '9.9.9', h.deps)).toBe(0);
    expect(h.asked).toEqual([true]);
    expect(h.out.at(-1)).toBe('  Test tone         played a short chime through jxa');
    const j = harness();
    expect(await runDoctor({ json: true, bench: false, topic: 'audio-test' }, j.io, '9.9.9', j.deps)).toBe(0);
    expect(JSON.parse(j.out.join('\n'))).toMatchObject({ sudocadeVersion: '9.9.9', audio: { sink: 'jxa', tone: { played: true } } });
  });

  it('the whole report carries the Audio section before the tips, without a tone', async () => {
    const h = harness();
    expect(await runDoctor({ json: false, bench: false }, h.io, '9.9.9', h.deps)).toBe(0);
    expect(h.asked).toEqual([false]);
    const at = h.out.indexOf('Audio');
    expect(at).toBeGreaterThan(0);
    expect(h.out[at - 1]).toBe('');
    expect(h.out.slice(at, at + formatAudioDoctor(SECTION).length)).toEqual(formatAudioDoctor(SECTION));
    const tips = h.out.lastIndexOf('Tips');
    if (tips >= 0) expect(at).toBeLessThan(tips);
    const j = harness();
    await runDoctor({ json: true, bench: false }, j.io, '9.9.9', j.deps);
    expect(JSON.parse(j.out.join('\n')).audio).toMatchObject({ mode: 'full', sink: 'jxa' });
    // The terminal topic alone stays the terminal alone.
    const t = harness();
    await runDoctor({ json: false, bench: false, topic: 'terminal' }, t.io, '9.9.9', t.deps);
    expect(t.asked).toEqual([]);
    expect(t.out).not.toContain('Audio');
  });

  it('a build that cannot report on sound has no audio topic', async () => {
    const h = harness(false);
    expect(await runDoctor({ json: false, bench: false, topic: 'audio' }, h.io, '9.9.9', h.deps)).toBe(2);
    expect(h.err).toEqual(['Unknown doctor topic "audio". Topics: terminal, hub, network.']);
    expect(await runDoctor({ json: false, bench: false, topic: 'sound' }, h.io, '9.9.9', h.deps)).toBe(2);
    expect(h.err[1]).toBe('Unknown doctor topic "sound". Topics: terminal, hub, audio, audio-test, providers, network.');
    const whole = harness(false);
    await runDoctor({ json: false, bench: false }, whole.io, '9.9.9', whole.deps);
    expect(whole.out).not.toContain('Audio');
  });

  it('reads the sound settings and the pack of the home it is given, and changes nothing there', async () => {
    const home = join(dir, 'sudocade-home');
    mkdirSync(join(home, 'music'), { recursive: true, mode: 0o700 });
    const config = JSON.stringify({ v: 1, audio: { muted: true, master: 0.3, musicSource: 'pack' } });
    writeFileSync(join(home, 'config.json'), config);
    const pack = tinyPack(join('sudocade-home', 'music', 'loops'));
    // No PATH in this environment: no player is found, whatever this machine has.
    const r = await collectAudioSection({ env: { SUDOCADE_HOME: home, HOME: dir }, platform: process.platform === 'win32' ? 'win32' : 'linux', tone: false, homedir: dir });
    expect(r.settings).toMatchObject({ muted: true, master: 0.3, music: 0.5, effects: 0.7, musicSource: 'pack' });
    expect(r.music).toEqual({ source: 'pack', pack: { dir: pack, tracks: 1 } });
    expect(r).toMatchObject({ mode: 'bell', sink: 'bell' });
    expect(r.tone).toBeUndefined();
    expect(readFileSync(join(home, 'config.json'), 'utf8')).toBe(config);
  });
});
