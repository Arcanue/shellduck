// The engine, run in this thread against FAKE sinks only: a fake PCM player process, the recording
// clip sink, and a bridged sink whose samples the test reads. No sound is made.

import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

import { CUES } from '../cues.js';
import { MOODS, TRACK_MOODS } from '../moods.js';
import { fakePcmSpec, readLines, readPcmLog, sleep, until } from '../testing/fakes.js';
import { loadUnits } from './compose.js';
import type { Engine, EngineInit, EngineReply, EngineState } from './engine.js';

const units = loadUnits();
const dir = mkdtempSync(join(tmpdir(), 'sudocade-audio-engine-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const file = (name: string): string => join(dir, `${name}-${n++}`);

const STATE: EngineState = { volume: { master: 1, music: 0.5, effects: 1, alerts: 1 }, mode: 'full', musicSource: 'pack', quietUnfocused: true, focused: true, paused: false, duck: false, duckAlerts: true, track: null };
const engines: Engine[] = [];
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.close()));
});
const make = (state: Partial<EngineState> = {}, init: Partial<EngineInit> = {}): { engine: Engine; replies: EngineReply[]; samples(): Int16Array } => {
  const replies: EngineReply[] = [];
  const host = units.nodeHost(childProcess, fs, (reply) => replies.push(reply));
  const engine = units.engineFor(host).create({ cues: CUES, moods: MOODS, trackMoods: TRACK_MOODS, pack: null, cacheDir: null, hot: ['nav.move', 'ui.confirm'], state: { ...STATE, ...state }, ...init });
  engines.push(engine);
  return {
    engine,
    replies,
    samples() {
      const parts = replies.flatMap((r) => (r.op === 'bridge' && r.call === 'pcm' ? [r.samples] : []));
      const all = new Int16Array(parts.reduce((sum, p) => sum + p.length, 0));
      let at = 0;
      for (const p of parts) {
        all.set(p, at);
        at += p.length;
      }
      return all;
    },
  };
};
const loud = (pcm: Int16Array): number => pcm.reduce((peak, v) => Math.max(peak, Math.abs(v)), 0);
/** A tiny stereo WAV loop: a constant, so its samples are recognisable in a mix. */
const tinyLoop = (value: number, frames = 4800, rate = 48_000): Uint8Array => units.dsp.wav(new Int16Array(frames * 2).fill(value), rate, 2);

describe('driving a PCM stream', () => {
  it('opens the sink, writes nothing while silent, plays a cue, and goes quiet again', async () => {
    const log = file('stream');
    const { engine, replies } = make();
    engine.handle({ op: 'sink', spec: fakePcmSpec(log) });
    expect(replies).toContainEqual({ op: 'ready', backend: 'fake-pcm', kind: 'pcm' });
    await sleep(150);
    expect(readPcmLog(log).bytes).toBe(0);
    engine.handle({ op: 'cue', id: 'ui.confirm' });
    await until(() => readPcmLog(log).nonZero > 1000, 4000, 'the cue to reach the player');
    // A second and a half after the last sound the engine stops feeding the player.
    await sleep(2200);
    const idle = readPcmLog(log).bytes;
    await sleep(300);
    expect(readPcmLog(log).bytes).toBe(idle);
    // What was written is the cue, its tail and the idle time: a few seconds, paced, not a flood.
    expect(idle).toBeLessThan(48_000 * 4 * 4);
    engine.handle({ op: 'cue', id: 'nav.move' });
    await until(() => readPcmLog(log).bytes > idle, 4000, 'the stream to wake');
    expect(replies.filter((r) => r.op === 'sink-failed')).toEqual([]);
  }, 15_000);

  it('survives a sink that dies: it says so once, drops what it is asked, and plays again on the next sink', async () => {
    const { engine, replies } = make({ track: 'bgm.hub' });
    engine.handle({ op: 'sink', spec: fakePcmSpec(file('dies'), ['--die-after', '30000']) });
    await until(() => replies.some((r) => r.op === 'sink-failed'), 5000, 'the failure');
    expect(replies.filter((r) => r.op === 'sink-failed')).toEqual([{ op: 'sink-failed', backend: 'fake-pcm', reason: expect.stringMatching(/exited \(1\)|EPIPE/) }]);
    for (let i = 0; i < 20; i++) engine.handle({ op: 'cue', id: 'ui.confirm' });
    engine.handle({ op: 'state', state: { track: 'bgm.arcade' } });
    const log = file('second');
    engine.handle({ op: 'sink', spec: fakePcmSpec(log) });
    // The music that was asked for plays on the new sink without being asked again.
    await until(() => readPcmLog(log).nonZero > 5000, 5000, 'music on the second sink');
    expect(replies.filter((r) => r.op === 'ready')).toHaveLength(2);
    expect(replies.filter((r) => r.op === 'sink-failed')).toHaveLength(1);
  }, 15_000);

  it('survives a sink that stops reading: it is stopped and reported, and the engine holds nothing back for it', async () => {
    const { engine, replies } = make({ track: 'bgm.arcade' });
    engine.handle({ op: 'sink', spec: fakePcmSpec(file('stalls'), ['--stall-after', '8000'], { blockMs: 300 }) });
    await until(() => replies.some((r) => r.op === 'sink-failed'), 8000, 'the failure');
    expect(replies.find((r) => r.op === 'sink-failed')).toEqual({ op: 'sink-failed', backend: 'fake-pcm', reason: expect.stringMatching(/stopped reading/) });
    engine.handle({ op: 'cue', id: 'ui.confirm' });
  }, 15_000);

  it('a sink that cannot start is a failure reply, never an exception', async () => {
    const { engine, replies } = make();
    engine.handle({ op: 'sink', spec: { kind: 'process', id: 'missing', command: join(dir, 'nope'), args: [], rate: 48_000, channels: 2 } });
    engine.handle({ op: 'cue', id: 'ui.confirm' });
    await until(() => replies.some((r) => r.op === 'sink-failed'), 5000, 'the failure');
    expect(replies.find((r) => r.op === 'sink-failed')).toMatchObject({ backend: 'missing' });
  });

  it('mixes what it is asked: cues by mode, music by source, the pack before the procedural song', async () => {
    const loop = file('loop.wav');
    writeFileSync(loop, tinyLoop(6000));
    const wrongRate = file('loop44.wav');
    writeFileSync(wrongRate, tinyLoop(6000, 4410, 44_100));
    const { engine, samples, replies } = make({ mode: 'alerts' }, { pack: { 'bgm.hub': { file: loop, loop: true }, 'bgm.calm': { file: wrongRate, loop: true }, 'bgm.lobby': { file: join(dir, 'missing.wav'), loop: true } } });
    engine.handle({ op: 'sink', bridge: 'pcm', id: 'plug', rate: 48_000, channels: 2 });
    expect(replies).toContainEqual({ op: 'ready', backend: 'plug', kind: 'pcm' });
    // Alerts mode: an effect is not played, an alert is.
    engine.handle({ op: 'cue', id: 'ui.confirm' });
    await sleep(150);
    expect(samples().length).toBe(0);
    engine.handle({ op: 'cue', id: 'alert.done' });
    await until(() => loud(samples()) > 2000, 4000, 'the alert');
    // The pack loop: at music volume 0.5 the constant 6000 arrives as 3000.
    engine.handle({ op: 'state', state: { mode: 'full', track: 'bgm.hub' }, fadeMs: 0 });
    // (Once the duck under the alert has eased back.)
    await until(() => {
      const all = samples();
      const tail = all.subarray(Math.max(0, all.length - 200));
      return tail.length === 200 && tail.every((v) => Math.abs(v - 3000) <= 3);
    }, 5000, 'the pack loop at the music volume');
    // Procedural when asked for: no longer the constant.
    engine.handle({ op: 'state', state: { musicSource: 'procedural' }, fadeMs: 0 });
    await sleep(500);
    const procedural = samples();
    expect(new Set(procedural.subarray(procedural.length - 2000)).size).toBeGreaterThan(50);
    // A pack loop at another rate, or one that is missing, falls back to the procedural song.
    for (const track of ['bgm.calm', 'bgm.lobby']) {
      engine.handle({ op: 'state', state: { musicSource: 'pack', track }, fadeMs: 0 });
      await sleep(400);
      const tail = samples();
      expect(new Set(tail.subarray(tail.length - 2000)).size, track).toBeGreaterThan(50);
    }
    expect(replies.some((r) => r.op === 'log' && /music pack: cannot use/.test(r.message))).toBe(true);
    // Unfocused with "quiet while unfocused": the music fades out; focused again, it is back.
    engine.handle({ op: 'state', state: { focused: false }, fadeMs: 50 });
    await sleep(500);
    const quiet = samples();
    expect(loud(quiet.subarray(quiet.length - 2000))).toBe(0);
    engine.handle({ op: 'state', state: { focused: true }, fadeMs: 0 });
    await sleep(300);
    expect(loud(samples().subarray(samples().length - 2000))).toBeGreaterThan(100);
    // Off: silence, except the test tone, which is asked for by name.
    engine.handle({ op: 'state', state: { mode: 'off' }, fadeMs: 0 });
    await sleep(400);
    const before = samples().length;
    engine.handle({ op: 'cue', id: 'ui.confirm' });
    await sleep(200);
    expect(loud(samples().subarray(before))).toBe(0);
    engine.handle({ op: 'tone' });
    await until(() => loud(samples().subarray(before)) > 2000, 4000, 'the test tone');
  }, 20_000);

  it('feeds a mono sink mono samples', async () => {
    const log = file('mono');
    const { engine } = make();
    engine.handle({ op: 'sink', spec: fakePcmSpec(log, [], { channels: 1 }) });
    engine.handle({ op: 'cue', id: 'ui.confirm' });
    await until(() => readPcmLog(log).nonZero > 1000, 4000, 'the cue');
    // Blocks of 480 frames, one channel: every write is a multiple of 960 bytes.
    await until(() => readPcmLog(log).bytes % 960 === 0, 2000, 'a whole block');
  });

  it('a message that makes no sense is logged, not thrown', () => {
    const { engine, replies } = make();
    engine.handle({ op: 'sink', bridge: 'pcm', id: 'plug' });
    engine.handle({ op: 'cue', id: 'no-such-cue' });
    engine.handle({ op: 'jingle', track: 'no-such-track' });
    engine.handle({ op: 'state', state: { track: 'no-such-track' } });
    engine.handle({ op: 'bogus' } as never);
    engine.handle(null as never);
    expect(replies.filter((r) => r.op === 'log' && r.level === 'warn')).toHaveLength(1);
  });
});

describe('driving a clip sink', () => {
  type Line = { t: string; clip?: string | null; clips?: string[]; volume?: number; pan?: number; fadeMs?: number; path?: string };
  const open = (state: Partial<EngineState> = {}, init: Partial<EngineInit> = {}) => {
    const log = file('record');
    const made = make(state, init);
    made.engine.handle({ op: 'sink', spec: { kind: 'record', id: 'record', file: log } });
    return { ...made, log, lines: () => readLines<Line>(log) };
  };

  it('hands over the hot cues at once and every other cue soon after, as WAV clips', async () => {
    const { lines, replies } = open();
    expect(replies).toContainEqual({ op: 'ready', backend: 'record', kind: 'clip' });
    expect(lines().slice(0, 2)).toEqual([{ t: 'open', sink: 'record' }, { t: 'preload', clips: ['nav.move', 'ui.confirm'], bytes: expect.any(Number) }]);
    const all = await until(() => {
      const ids = lines().flatMap((l) => l.clips ?? []);
      return ids.length >= Object.keys(CUES).length ? ids : undefined;
    }, 5000, 'every cue to be handed over');
    expect([...all].sort()).toEqual(Object.keys(CUES).sort());
  });

  it('plays a cue at its bus volume, a pitched cue as its own clip, and nothing in a mode that excludes it', async () => {
    const { engine, lines } = open({ volume: { master: 0.5, music: 0.5, effects: 0.5, alerts: 1 } });
    engine.handle({ op: 'cue', id: 'ui.confirm', pan: -0.5 });
    engine.handle({ op: 'cue', id: 'sfx.coin', volume: 0.5 });
    engine.handle({ op: 'cue', id: 'alert.done' });
    engine.handle({ op: 'cue', id: 'sfx.jump', pitch: 3 });
    engine.handle({ op: 'state', state: { mode: 'alerts' } });
    engine.handle({ op: 'cue', id: 'ui.confirm' });
    engine.handle({ op: 'cue', id: 'alert.error' });
    engine.handle({ op: 'state', state: { mode: 'off' } });
    engine.handle({ op: 'cue', id: 'alert.error' });
    engine.handle({ op: 'tone' });
    const plays = lines().filter((l) => l.t === 'play');
    expect(plays).toEqual([
      { t: 'play', clip: 'ui.confirm', volume: 0.25, pan: -0.5 },
      { t: 'play', clip: 'sfx.coin', volume: 0.125, pan: 0 },
      { t: 'play', clip: 'alert.done', volume: 0.5, pan: 0 },
      { t: 'play', clip: 'sfx.jump@3', volume: 0.25, pan: 0 },
      { t: 'play', clip: 'alert.error', volume: 0.5, pan: 0 },
      { t: 'play', clip: 'alert.done', volume: 0.5, pan: 0 },
    ]);
    // Each clip was handed over before it was played.
    const order = lines();
    for (const play of plays) {
      const at = order.indexOf(order.find((l) => l === play)!);
      expect(order.slice(0, at).some((l) => (l.clips ?? []).includes(play.clip!)), play.clip!).toBe(true);
    }
  });

  it('renders the procedural loop once, keeps it in the cache, and loops it at the music volume', async () => {
    const cacheDir = join(dir, 'cache-a');
    const first = open({ track: 'bgm.calm' }, { cacheDir });
    const loop = await until(() => first.lines().find((l) => l.t === 'loop'), 8000, 'the loop to start');
    expect(loop).toEqual({ t: 'loop', clip: 'mood:puzzle', volume: 0.5, fadeMs: 0 });
    const preload = first.lines().find((l) => l.t === 'preload-file')!;
    expect(preload.path).toMatch(/cache-a\/puzzle-[0-9a-f]+\.wav$/);
    // A stereo 32 kHz WAV of exactly one pass of the song.
    const bytes = fs.readFileSync(preload.path!);
    const seq = units.music.createSequencer(MOODS.puzzle, { rate: 32_000 });
    expect(bytes.length).toBe(44 + seq.cycleFrames * 4);
    expect(bytes.readUInt32LE(24)).toBe(32_000);
    expect(bytes.readUInt16LE(22)).toBe(2);
    // It is the seamless loop of the music unit, sample for sample.
    const expected = units.dsp.toInt16(units.music.renderLoop(MOODS.puzzle, { rate: 32_000 }));
    expect(units.dsp.hash16(new Int16Array(bytes.buffer, bytes.byteOffset + 44, seq.cycleFrames * 2))).toBe(units.dsp.hash16(expected));
    // The next run finds the file and does not render again.
    const written = statSync(preload.path!).mtimeMs;
    await first.engine.close();
    const second = open({ track: 'bgm.calm' }, { cacheDir });
    expect(second.lines().filter((l) => l.t === 'loop' || l.t === 'preload-file')).toEqual([{ t: 'preload-file', clip: 'mood:puzzle', path: preload.path }, loop]);
    expect(statSync(preload.path!).mtimeMs).toBe(written);
  }, 20_000);

  it('prefers the pack loop when the pack has the track, and says which file', async () => {
    const loop = file('hub.wav');
    writeFileSync(loop, tinyLoop(1000));
    const { engine, lines } = open({ track: 'bgm.hub' }, { pack: { 'bgm.hub': { file: loop, loop: true }, 'bgm.arcade': { file: join(dir, 'missing.wav'), loop: true } }, cacheDir: join(dir, 'cache-b') });
    expect(lines().filter((l) => l.t === 'loop' || l.t === 'preload-file')).toEqual([{ t: 'preload-file', clip: 'pack:bgm.hub', path: loop }, { t: 'loop', clip: 'pack:bgm.hub', volume: 0.5, fadeMs: 0 }]);
    // Asked for procedural music: the pack is left alone.
    engine.handle({ op: 'state', state: { musicSource: 'procedural' }, fadeMs: 200 });
    await until(() => lines().find((l) => l.t === 'loop' && l.clip === 'mood:hub'), 8000, 'the procedural loop');
    // A track whose pack file is missing plays the procedural song; music "off" stops it.
    engine.handle({ op: 'state', state: { musicSource: 'pack', track: 'bgm.arcade' } });
    await until(() => lines().find((l) => l.t === 'loop' && l.clip === 'mood:arcade'), 8000, 'the fallback');
    engine.handle({ op: 'state', state: { musicSource: 'off' }, fadeMs: 250 });
    expect(lines().at(-1)).toEqual({ t: 'loop', clip: null, volume: 0, fadeMs: 250 });
  }, 20_000);

  it('ducks the music under an alert and a jingle, lowers it while paused, and stops it while unfocused', async () => {
    const loop = file('hub.wav');
    writeFileSync(loop, tinyLoop(1000));
    const { engine, lines } = open({ track: 'bgm.hub', volume: { master: 1, music: 1, effects: 1, alerts: 1 } }, { pack: { 'bgm.hub': { file: loop, loop: true } } });
    const volumes = (): Line[] => lines().filter((l) => l.t === 'music-volume');
    engine.handle({ op: 'cue', id: 'ui.confirm' });
    expect(volumes()).toEqual([]);
    engine.handle({ op: 'cue', id: 'alert.attention' });
    expect(volumes()).toEqual([{ t: 'music-volume', volume: 0.355, fadeMs: 30 }]);
    // Back up when the alert (390 ms) is over.
    await until(() => volumes().length === 2, 3000, 'the release');
    expect(volumes()[1]).toEqual({ t: 'music-volume', volume: 1, fadeMs: 400 });
    engine.handle({ op: 'state', state: { paused: true } });
    expect(volumes()[2]).toEqual({ t: 'music-volume', volume: 0.251, fadeMs: 150 });
    engine.handle({ op: 'state', state: { paused: false, duck: true } });
    expect(volumes()[3]).toEqual({ t: 'music-volume', volume: 0.355, fadeMs: 120 });
    engine.handle({ op: 'state', state: { duck: false, duckAlerts: false } });
    engine.handle({ op: 'cue', id: 'alert.error' });
    expect(volumes()).toHaveLength(5);
    engine.handle({ op: 'jingle', track: 'jingle/levelup' });
    expect(lines().filter((l) => l.t === 'play').at(-1)).toEqual({ t: 'play', clip: 'jingle:levelup', volume: 1, pan: 0 });
    expect(volumes().at(-1)).toEqual({ t: 'music-volume', volume: 0.22, fadeMs: 30 });
    engine.handle({ op: 'state', state: { focused: false }, fadeMs: 300 });
    expect(lines().at(-1)).toEqual({ t: 'loop', clip: null, volume: 0, fadeMs: 300 });
    engine.handle({ op: 'state', state: { focused: true }, fadeMs: 300 });
    expect(lines().at(-1)).toMatchObject({ t: 'loop', clip: 'pack:bgm.hub', fadeMs: 300 });
  });

  it('plays the pack jingle when the pack has it, ducks for its length, and falls back to the built-in one', async () => {
    const victory = file('victory.wav');
    // 0.75 s of stereo 48 kHz: the music is ducked for that long.
    writeFileSync(victory, tinyLoop(2000, 36_000));
    const notWav = file('defeat.wav');
    writeFileSync(notWav, new Uint8Array(100));
    const hub = file('hub.wav');
    writeFileSync(hub, tinyLoop(1000));
    const pack = { 'bgm.hub': { file: hub, loop: true }, 'jingle/victory': { file: victory, loop: false }, 'jingle/defeat': { file: notWav, loop: false }, 'jingle/levelup': { file: join(dir, 'missing.wav'), loop: false } };
    const { engine, lines, replies } = open({ track: 'bgm.hub', volume: { master: 1, music: 0.5, effects: 1, alerts: 1 } }, { pack });
    const volumes = (): Line[] => lines().filter((l) => l.t === 'music-volume');
    engine.handle({ op: 'jingle', track: 'jingle/victory' });
    expect(volumes()).toEqual([{ t: 'music-volume', volume: 0.11, fadeMs: 30 }]);
    await sleep(500);
    expect(volumes()).toHaveLength(1);
    await until(() => volumes().length === 2, 3000, 'the release after the pack jingle');
    expect(volumes()[1]).toEqual({ t: 'music-volume', volume: 0.5, fadeMs: 400 });
    engine.handle({ op: 'jingle', track: 'jingle/victory' });
    expect(lines().filter((l) => l.t === 'preload-file' && l.clip === 'jingle-pack:jingle/victory')).toEqual([{ t: 'preload-file', clip: 'jingle-pack:jingle/victory', path: victory }]);
    expect(lines().filter((l) => l.t === 'play' && /jingle/.test(l.clip!))).toEqual([
      { t: 'play', clip: 'jingle-pack:jingle/victory', volume: 0.5, pan: 0 },
      { t: 'play', clip: 'jingle-pack:jingle/victory', volume: 0.5, pan: 0 },
    ]);
    // A pack file that is not a WAV, or is missing, plays the built-in jingle, once logged.
    engine.handle({ op: 'jingle', track: 'jingle/defeat' });
    engine.handle({ op: 'jingle', track: 'jingle/levelup' });
    engine.handle({ op: 'jingle', track: 'jingle/levelup' });
    expect(lines().filter((l) => l.t === 'play').slice(2).map((l) => l.clip)).toEqual(['jingle:defeat', 'jingle:levelup', 'jingle:levelup']);
    expect(replies.filter((r) => r.op === 'log' && /music pack: cannot use/.test(r.message))).toHaveLength(2);
    // Procedural music asked for: the pack jingle is left alone.
    engine.handle({ op: 'state', state: { musicSource: 'procedural' } });
    engine.handle({ op: 'jingle', track: 'jingle/victory' });
    expect(lines().filter((l) => l.t === 'play').at(-1)!.clip).toBe('jingle:victory');
  }, 20_000);

  it('hands a pack jingle over as bytes to a clip sink that cannot read files', async () => {
    const victory = file('victory.wav');
    const bytes = tinyLoop(2000, 4800);
    writeFileSync(victory, bytes);
    const { engine, replies } = make({}, { pack: { 'jingle/victory': { file: victory, loop: false } } });
    engine.handle({ op: 'sink', bridge: 'clip', id: 'plug', extras: true });
    engine.handle({ op: 'jingle', track: 'jingle/victory' });
    const bridged = replies.flatMap((r) => (r.op === 'bridge' ? [r] : []));
    const preload = bridged.find((r) => r.call === 'preload' && r.clips.some(([id]) => id === 'jingle-pack:jingle/victory'));
    expect(preload).toBeDefined();
    expect(bridged.at(-1)).toMatchObject({ call: 'play', id: 'jingle-pack:jingle/victory' });
  });

  it('a recording sink that fails is reported like any other', async () => {
    const { engine, replies } = make();
    engine.handle({ op: 'sink', spec: { kind: 'record', id: 'record', file: join(dir, 'no', 'dir', 'x') } });
    expect(replies).toContainEqual({ op: 'sink-failed', backend: 'record', reason: expect.any(String) });
    engine.handle({ op: 'cue', id: 'ui.confirm' });
    expect(replies.filter((r) => r.op === 'ready')).toEqual([]);
  });

  it('stops cleanly: the sink is closed and the port is told', async () => {
    const { engine, replies, lines } = open();
    engine.handle({ op: 'stop' });
    await until(() => replies.some((r) => r.op === 'stopped'), 2000, 'stopped');
    expect(lines().at(-1)).toEqual({ t: 'close' });
    engine.handle({ op: 'cue', id: 'ui.confirm' });
    expect(lines().at(-1)).toEqual({ t: 'close' });
  });
});
