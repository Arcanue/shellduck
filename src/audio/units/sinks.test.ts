// The sinks, against FAKE players only (child processes that take the bytes and play nothing): the
// pacing clock, a player that dies, one that closes its stdin, one that stops reading, one that never
// starts, the clip helper's wire protocol, and the recording sink.

import { mkdtempSync, rmSync } from 'node:fs';
import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { FAKE_CLIP_PLAYER, fakeHelperSpec, fakePcmSpec, readLines, readPcmLog, sleep, until } from '../testing/fakes.js';
import { loadUnits } from './compose.js';
import type { OpenClipSink, OpenPcmSink } from './sinks.js';

const units = loadUnits();
const host = units.nodeHost(childProcess, fs, () => {});
const sinks = units.sinksFor(host);
const dir = mkdtempSync(join(tmpdir(), 'sudocade-audio-sinks-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const file = (name: string): string => join(dir, `${name}-${n++}`);
const BLOCK = new Int16Array(960).fill(1000);

/** Writes blocks the way the engine does: as long as the sink takes them, then again on every drain. */
const feed = (sink: OpenPcmSink): { blocks: number; stop(): void } => {
  const state = { blocks: 0, stopped: false, stop: () => void (state.stopped = true) };
  const pump = (): void => {
    for (let i = 0; i < 64 && !state.stopped; i++) {
      state.blocks++;
      if (!sink.write(BLOCK.slice())) return;
    }
    if (!state.stopped) setTimeout(pump, 5);
  };
  sink.onDrain(pump);
  pump();
  return state;
};

describe('the pacing clock', () => {
  const pacer = () => sinks.createPacer({ rate: 48_000, highFrames: 2880, lowFrames: 1920 });

  it('counts what is written and not yet played', () => {
    const p = pacer();
    p.wrote(480, 1000);
    expect(p.lead(1000)).toBe(480);
    expect(p.full(1000)).toBe(false);
    for (let i = 0; i < 5; i++) p.wrote(480, 1000);
    expect(p.lead(1000)).toBe(2880);
    expect(p.full(1000)).toBe(true);
    // 20 ms later 960 frames have played.
    expect(p.lead(1020)).toBe(1920);
    expect(p.msUntilLow(1000)).toBeCloseTo(20, 6);
    expect(p.msUntilLow(1020)).toBe(0);
    expect(p.written()).toBe(2880);
  });

  it('does not catch up after an underrun: the lead starts again at zero', () => {
    const p = pacer();
    p.wrote(480, 0);
    expect(p.lead(500)).toBe(0);
    p.wrote(480, 500);
    expect(p.lead(500)).toBe(480);
    expect(p.lead(505)).toBe(240);
  });

  it('follows the position a player reports, and ignores an impossible one', () => {
    const p = pacer();
    p.wrote(4800, 0);
    // By the clock 1920 frames have played after 40 ms; the player says 480.
    p.position(480, 40);
    expect(p.lead(40)).toBe(4320);
    expect(p.lead(50)).toBe(3840);
    p.position(999_999, 60);
    p.position(Number.NaN, 60);
    expect(p.lead(60)).toBe(3360);
    // "Started now": at most the high mark is queued.
    p.started(100);
    expect(p.lead(100)).toBe(2880);
  });

  it('reads what the players print', () => {
    expect(sinks.parsePosition('ffplay', '   1.23 M-A:  0.000 fd=   0 aq=   12KB vq=    0KB sq=    0B ')).toEqual({ seconds: 1.23 });
    expect(sinks.parsePosition('ffplay', '    nan M-A:  0.000 fd=   0')).toEqual({});
    expect(sinks.parsePosition('ffplay', 'Input #0, s16le, from pipe:0:')).toEqual({});
    expect(sinks.parsePosition('pw-cat', 'stream state changed paused -> streaming')).toEqual({ started: true });
    expect(sinks.parsePosition('pw-cat', 'stream state changed connecting -> paused')).toEqual({});
    expect(sinks.parsePosition('none', '   1.23 M-A:  0.000')).toEqual({});
  });
});

describe('a PCM player process', () => {
  it('is fed at the speed of playback, a lead ahead and no more', async () => {
    const log = file('paced');
    let failed: string | undefined;
    const sink = sinks.open(fakePcmSpec(log, [], { leadMs: 60 }), { onFail: (reason) => void (failed = reason) }) as OpenPcmSink;
    expect(sink.kind).toBe('pcm');
    expect(sink.format).toEqual({ sampleRate: 48_000, channels: 2 });
    const start = performance.now();
    const feeder = feed(sink);
    await sleep(400);
    feeder.stop();
    const elapsed = performance.now() - start;
    const ms = feeder.blocks * 10;
    // What real time took, plus the lead (and one block of slack either way; timers are late, never early).
    expect(ms).toBeGreaterThan(elapsed * 0.7);
    expect(ms).toBeLessThanOrEqual(elapsed + 60 + 30);
    await sink.close();
    const got = await until(() => (readPcmLog(log).ended ? readPcmLog(log) : undefined), 4000, 'the fake player to end');
    expect(got.bytes).toBe(feeder.blocks * BLOCK.byteLength);
    expect(got.nonZero).toBe(feeder.blocks * BLOCK.length);
    expect(failed).toBeUndefined();
  });

  it('follows a player that reports its position (ffplay)', async () => {
    const sink = sinks.open(fakePcmSpec(file('ffplay'), ['--ffplay'], { leadMs: 60, position: 'ffplay' }), { onFail: () => {} }) as OpenPcmSink;
    const start = performance.now();
    const feeder = feed(sink);
    await sleep(400);
    feeder.stop();
    const elapsed = performance.now() - start;
    expect(feeder.blocks * 10).toBeGreaterThan(elapsed * 0.6);
    expect(feeder.blocks * 10).toBeLessThanOrEqual(elapsed + 60 + 60);
    await sink.close();
  });

  it('a player that dies is reported once and then takes everything silently', async () => {
    const failures: string[] = [];
    const sink = sinks.open(fakePcmSpec(file('dies'), ['--die-after', '20000']), { onFail: (reason) => failures.push(reason) }) as OpenPcmSink;
    const feeder = feed(sink);
    await until(() => failures.length > 0, 4000, 'the failure');
    feeder.stop();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/exited \(1\)|EPIPE/);
    for (let i = 0; i < 50; i++) expect(sink.write(BLOCK.slice())).toBe(true);
    await sleep(50);
    expect(failures).toHaveLength(1);
    await sink.close();
  });

  it('a player that closes its stdin (EPIPE) does not bring the process down', async () => {
    const failures: string[] = [];
    const sink = sinks.open(fakePcmSpec(file('epipe'), ['--close-after', '10000'], { blockMs: 400 }), { onFail: (reason) => failures.push(reason) }) as OpenPcmSink;
    const feeder = feed(sink);
    await until(() => failures.length > 0, 5000, 'the failure');
    feeder.stop();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/EPIPE|stopped reading|exited|ERR_STREAM/);
    await sink.close();
  });

  it('a player that stops reading is stopped, and nothing piles up meanwhile', async () => {
    const failures: string[] = [];
    const sink = sinks.open(fakePcmSpec(file('stalls'), ['--stall-after', '4000'], { blockMs: 300 }), { onFail: (reason) => failures.push(reason) }) as OpenPcmSink;
    const feeder = feed(sink);
    await until(() => failures.length > 0, 6000, 'the failure');
    feeder.stop();
    expect(failures).toEqual([expect.stringMatching(/stopped reading/)]);
    // The pipe took what it holds (64 KiB to a few hundred, by platform) and the sink then said "full":
    // about a second of sound at the very most, not the minutes an unpaced writer would have queued.
    expect(feeder.blocks * BLOCK.byteLength).toBeLessThan(1_500_000);
    await sink.close();
  });

  it('a player that cannot start is reported, not thrown', async () => {
    const failures: string[] = [];
    const sink = sinks.open({ kind: 'process', id: 'missing', command: join(dir, 'no-such-player'), args: [], rate: 48_000, channels: 2 }, { onFail: (reason) => failures.push(reason) }) as OpenPcmSink;
    expect(sink.write(BLOCK.slice())).toBeTypeOf('boolean');
    await until(() => failures.length > 0, 4000, 'the failure');
    expect(failures[0]).toMatch(/ENOENT|EPIPE|exited/);
    expect(failures).toHaveLength(1);
    const quick = sinks.open(fakePcmSpec(file('exits'), ['--exit', '3']), { onFail: (reason) => failures.push(reason) }) as OpenPcmSink;
    await until(() => failures.length > 1, 4000, 'the second failure');
    expect(failures[1]).toMatch(/exited \(3\)|EPIPE/);
    await sink.close();
    await quick.close();
  });

  it('waits for a player that says when it is ready', async () => {
    const log = file('ready');
    const sink = sinks.open(fakePcmSpec(log, ['--ready-after', '200'], { ready: 'ready' }), { onFail: () => {} }) as OpenPcmSink;
    let drained = 0;
    sink.onDrain(() => drained++);
    expect(sink.write(BLOCK.slice())).toBe(false);
    await sleep(80);
    expect(drained).toBe(0);
    await until(() => drained > 0, 4000, 'the drain');
    // (A Windows pipe holds every block for an instant, so there the sink asks for a pause after it.)
    expect(sink.write(BLOCK.slice())).toBe(process.platform !== 'win32');
    await sink.close();
    // The block refused before it was ready was never sent: one block arrived.
    const got = await until(() => (readPcmLog(log).ended ? readPcmLog(log) : undefined), 4000, 'the fake player to end');
    expect(got.bytes).toBe(BLOCK.byteLength);
  });

  it('closing does not report a failure, and a closed sink stays quiet', async () => {
    const failures: string[] = [];
    const sink = sinks.open(fakePcmSpec(file('close')), { onFail: (reason) => failures.push(reason) }) as OpenPcmSink;
    sink.write(BLOCK.slice());
    await sink.close();
    expect(sink.write(BLOCK.slice())).toBe(true);
    await sleep(50);
    expect(failures).toEqual([]);
  });
});

describe('the clip helper', () => {
  it('sends clips and commands in 64-byte frames', async () => {
    const log = file('helper');
    const sink = sinks.open(fakeHelperSpec(log), { onFail: () => {} }) as OpenClipSink;
    expect(sink.kind).toBe('clip');
    const wav = units.dsp.wav(new Int16Array(100), 48_000, 1);
    await sink.preload(new Map([['nav.move', wav], ['cloud-hopper/hop', wav]]));
    sink.preloadFile!('pack:bgm.hub', '/tmp/dücky loops/hub.wav');
    sink.play('nav.move', { volume: 0.5, pan: -1 });
    sink.play('cloud-hopper/hop');
    sink.play('never-loaded');
    sink.loopAt!('pack:bgm.hub', 0.4, 300);
    sink.musicVolume!(0.1, 30);
    sink.loop(null);
    sink.hush!();
    await sink.close();
    const lines = await until(() => (readLines(log).some((l) => l.op === 'eof') ? readLines(log) : undefined), 4000, 'the helper to end');
    expect(lines).toEqual([
      { op: 'L', id: 'nav.move', a: 0, b: 0, c: 0, bytes: wav.length, riff: 'RIFF' },
      { op: 'L', id: 'cloud-hopper/hop', a: 0, b: 0, c: 0, bytes: wav.length, riff: 'RIFF' },
      { op: 'F', id: 'pack:bgm.hub'.replace(':', '_'), a: 0, b: 0, c: 0, bytes: Buffer.byteLength('/tmp/dücky loops/hub.wav'), path: '/tmp/dücky loops/hub.wav' },
      { op: 'P', id: 'nav.move', a: 500, b: 0, c: 0, bytes: 0 },
      { op: 'P', id: 'cloud-hopper/hop', a: 1000, b: 1000, c: 0, bytes: 0 },
      { op: 'M', id: 'pack_bgm.hub', a: 400, b: 300, c: 0, bytes: 0 },
      { op: 'V', id: '-', a: 100, b: 30, c: 0, bytes: 0 },
      { op: 'M', id: '-', a: 1000, b: 300, c: 0, bytes: 0 },
      { op: 'S', id: '-', a: 0, b: 0, c: 0, bytes: 0 },
      { op: 'eof' },
    ]);
    expect(Array.from(sinks.helperHeader('P', 'x', 1, 2, 3, 4)).length).toBe(64);
  });

  it('a helper that dies or cannot start is reported once; later calls do nothing', async () => {
    const failures: string[] = [];
    const sink = sinks.open(fakeHelperSpec(file('helper-dies'), ['--die-after', '2']), { onFail: (reason) => failures.push(reason) }) as OpenClipSink;
    await sink.preload(new Map([['a', new Uint8Array(8)], ['b', new Uint8Array(8)]]));
    await until(() => failures.length > 0, 4000, 'the failure');
    for (let i = 0; i < 20; i++) sink.play('a');
    await sleep(50);
    expect(failures).toHaveLength(1);
    const missing = sinks.open({ kind: 'clip-helper', id: 'missing', command: join(dir, 'no-such-helper'), args: [] }, { onFail: (reason) => failures.push(reason) }) as OpenClipSink;
    await until(() => failures.length > 1, 4000, 'the second failure');
    missing.play('a');
    await sink.close();
    await missing.close();
    expect(failures).toHaveLength(2);
  });
});

describe('one process per clip', () => {
  it('writes the clips to files and starts the player with the file and the volume', async () => {
    const log = file('player');
    process.env.SUDOCADE_FAKE_PLAYER_LOG = log;
    try {
      const failures: string[] = [];
      const sink = sinks.open({ kind: 'clip-spawn', id: 'fake-afplay', command: process.execPath, args: [FAKE_CLIP_PLAYER, '-v', '{volume}', '{file}'], dir: join(dir, 'clips') }, { onFail: (reason) => failures.push(reason) }) as OpenClipSink;
      await sink.preload(new Map([['ui.confirm', units.dsp.wav(new Int16Array(10), 48_000, 1)]]));
      sink.play('ui.confirm', { volume: 0.25 });
      sink.play('unknown');
      sink.loop('ui.confirm');
      const lines = await until(() => (readLines<{ args: string[]; exists: boolean }>(log).length > 0 ? readLines<{ args: string[]; exists: boolean }>(log) : undefined), 4000, 'the player');
      expect(lines).toHaveLength(1);
      expect(lines[0]!.args.slice(0, 2)).toEqual(['-v', '0.25']);
      expect(lines[0]!.args[2]).toMatch(/clips\/ui\.confirm-0\.wav$/);
      expect(lines[0]!.exists).toBe(true);
      await sleep(100);
      expect(failures).toEqual([]);
      await sink.close();
    } finally {
      delete process.env.SUDOCADE_FAKE_PLAYER_LOG;
    }
  });
});

describe('the recording sink', () => {
  it('writes what it is asked as lines of JSON', async () => {
    const log = file('record');
    const sink = sinks.open({ kind: 'record', id: 'record', file: log }, { onFail: () => {} }) as OpenClipSink;
    await sink.preload(new Map([['a', new Uint8Array(10)], ['b', new Uint8Array(5)]]));
    sink.play('a', { volume: 0.5, pan: 0.25 });
    sink.loopAt!('m', 0.4, 300);
    sink.musicVolume!(0.14192, 30);
    sink.loop(null);
    await sink.close();
    sink.play('a');
    expect(readLines(log)).toEqual([
      { t: 'open', sink: 'record' },
      { t: 'preload', clips: ['a', 'b'], bytes: 15 },
      { t: 'play', clip: 'a', volume: 0.5, pan: 0.25 },
      { t: 'loop', clip: 'm', volume: 0.4, fadeMs: 300 },
      { t: 'music-volume', volume: 0.142, fadeMs: 30 },
      { t: 'loop', clip: null },
      { t: 'close' },
    ]);
  });

  it('a file it cannot write is a failure, not an exception', () => {
    const failures: string[] = [];
    const sink = sinks.open({ kind: 'record', id: 'record', file: join(dir, 'no', 'such', 'dir', 'x') }, { onFail: (reason) => failures.push(reason) }) as OpenClipSink;
    sink.play('a');
    expect(failures).toHaveLength(1);
  });
});
