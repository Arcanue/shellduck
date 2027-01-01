// The audio port with its real worker thread, against FAKE sinks only (the recording sink, fake
// player processes, plug-in sinks that collect what they get). No sound is made: under the test
// runner the port is off unless a fake sink is named.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

import type { AudioSink, AudioSinkProvider, AudioStatus, CueOptions } from '../engine/contracts/index.js';
import { createAudioPort, startAudioThread, type AudioPortOptions, type AudioWorker, type HubAudioPort } from './port.js';
import type { BuiltinSinkProvider } from './providers.js';
import { fakeHelperSpec, readLines, sleep, until } from './testing/fakes.js';

const dir = mkdtempSync(join(tmpdir(), 'sudocade-audio-port-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const file = (name: string): string => join(dir, `${name}-${n++}`);
const ports: HubAudioPort[] = [];
afterEach(async () => {
  await Promise.all(ports.splice(0).map((p) => p.dispose()));
});

type Line = { t: string; clip?: string | null; volume?: number; clips?: string[] };
const open = (options: Partial<AudioPortOptions> = {}, env: Record<string, string> = {}) => {
  const log = file('record');
  const messages: string[] = [];
  const clock = { now: 1000 };
  const port = createAudioPort({ providers: [], environment: { env: { SUDOCADE_FAKE_AUDIO: log, ...env }, platform: 'linux', isTTY: true }, now: () => clock.now, log: (m) => messages.push(m), ...options });
  ports.push(port);
  const lines = (): Line[] => readLines<Line>(log);
  return { port, log, lines, plays: () => lines().filter((l) => l.t === 'play').map((l) => l.clip), messages, clock };
};

describe('the audio port', () => {
  it('starts the worker and the sink, plays a cue, and stops', async () => {
    const { port, lines, plays } = open();
    expect(port.status).toEqual({ available: false, backend: 'none', mode: 'off' });
    const seen: AudioStatus[] = [];
    port.onStatus((s) => seen.push(s));
    await port.whenReady();
    expect(port.status).toEqual({ available: true, backend: 'record', mode: 'full', latencyMs: 0 });
    expect(seen.at(-1)).toBe(port.status);
    expect(port.selection()).toMatchObject({ ceiling: 'full', chosen: { id: 'record' } });
    port.cue('ui.confirm');
    await until(() => plays().length === 1, 3000, 'the cue');
    expect(plays()).toEqual(['ui.confirm']);
    await port.dispose();
    expect(lines().at(-1)).toEqual({ t: 'close' });
    expect(port.status).toEqual({ available: false, backend: 'none', mode: 'off' });
    // After dispose every call is a no-op, and dispose again is fine.
    port.cue('ui.confirm');
    port.alert('done');
    port.music('bgm.hub');
    await port.dispose();
    expect(lines().at(-1)).toEqual({ t: 'close' });
  });

  it('limits each cue to its own rate, which also removes duplicates', async () => {
    const { port, plays, clock } = open();
    await port.whenReady();
    for (let i = 0; i < 5; i++) port.cue('nav.move');
    port.cue('ui.confirm');
    port.cue('ui.confirm');
    clock.now += 39;
    port.cue('nav.move');
    clock.now += 2;
    port.cue('nav.move');
    clock.now += 60;
    port.cue('ui.confirm');
    await until(() => plays().length >= 4, 3000, 'the cues');
    await sleep(100);
    expect(plays()).toEqual(['nav.move', 'ui.confirm', 'nav.move', 'ui.confirm']);
  });

  it("plays a game's own cue, its fallback when it has no sound of its own, and nothing for a cue nobody knows", async () => {
    const { port, plays } = open();
    await port.whenReady();
    port.cue('cloud-hopper/hop', { fallback: 'sfx.jump' });
    port.cue('my-game/zap', { fallback: 'sfx.laser' });
    port.cue('my-game/unknown');
    port.cue('my-game/odd', { fallback: 'nope' } as unknown as CueOptions);
    await until(() => plays().length >= 2, 3000, 'the cues');
    await sleep(100);
    expect(plays()).toEqual(['cloud-hopper/hop', 'sfx.laser']);
  });

  it('mute, volumes and the music source are settings; the status says what is in force', async () => {
    const { port, lines, plays, clock } = open({ settings: { master: 1, music: 0.5, effects: 0.5, muted: true, musicSource: 'procedural', quietUnfocused: true, duckOnAlert: true } });
    await port.whenReady();
    expect(port.status).toMatchObject({ available: true, mode: 'off' });
    port.cue('ui.confirm');
    port.alert('attention');
    port.music('bgm.calm');
    await sleep(150);
    expect(plays()).toEqual([]);
    expect(lines().some((l) => l.t === 'loop')).toBe(false);
    port.configure({ muted: false });
    expect(port.status.mode).toBe('full');
    expect(port.settings().muted).toBe(false);
    // The music that was asked for while muted starts now, at the music slider's gain (0.5 squared).
    const loop = await until(() => lines().find((l) => l.t === 'loop'), 8000, 'the music');
    expect(loop).toMatchObject({ clip: 'mood:puzzle', volume: 0.25 });
    clock.now += 500;
    port.cue('ui.confirm');
    await until(() => plays().length === 1, 3000, 'the cue');
    expect(lines().find((l) => l.t === 'play')).toMatchObject({ clip: 'ui.confirm', volume: 0.25 });
    port.setVolume('effects', 1);
    port.setVolume('master', 0.5);
    clock.now += 500;
    port.cue('ui.confirm');
    await until(() => plays().length === 2, 3000, 'the second cue');
    expect(lines().filter((l) => l.t === 'play')[1]).toMatchObject({ volume: 0.25 });
    expect(port.settings()).toMatchObject({ master: 0.5, effects: 1 });
    port.configure({ musicSource: 'off' });
    await until(() => lines().at(-1)?.t === 'loop' && lines().at(-1)?.clip === null, 3000, 'the music to stop');
  }, 15_000);

  it('follows the audio mode: effects only in full and sfx, alerts down to "alerts", the bell in "bell"', async () => {
    let bells = 0;
    const { port, plays, clock } = open({ bell: () => bells++ });
    await port.whenReady();
    port.setMode('alerts');
    expect(port.status.mode).toBe('alerts');
    port.cue('ui.confirm');
    port.alert('done');
    await until(() => plays().length === 1, 3000, 'the alert');
    expect(plays()).toEqual(['alert.done']);
    port.setMode('bell');
    expect(port.status).toMatchObject({ mode: 'bell' });
    port.alert('error');
    port.alert('error');
    clock.now += 2001;
    port.alert('attention');
    port.cue('alert.done');
    expect(bells).toBe(2);
    port.setMode('off');
    clock.now += 5000;
    port.alert('error');
    expect(bells).toBe(2);
    await sleep(100);
    expect(plays()).toEqual(['alert.done']);
  });

  it('plays music by track, a jingle over it, and forwards pause, duck and focus', async () => {
    const { port, lines } = open({ settings: { master: 1, music: 1, effects: 1, muted: false, musicSource: 'procedural', quietUnfocused: true, duckOnAlert: true } });
    await port.whenReady();
    port.music('bgm.calm', { fadeMs: 0 });
    await until(() => lines().some((l) => l.t === 'loop'), 8000, 'the music');
    port.music('jingle/levelup');
    await until(() => lines().some((l) => l.t === 'play' && l.clip === 'jingle:levelup'), 3000, 'the jingle');
    port.jingle('victory');
    port.jingle('victory');
    await until(() => lines().some((l) => l.t === 'play' && l.clip === 'jingle:victory'), 3000, 'the second jingle');
    port.pause(true);
    await until(() => lines().some((l) => l.t === 'music-volume' && l.volume === 0.055), 3000, 'the pause level under the jingle duck');
    port.pause(false);
    port.focus(false);
    await until(() => lines().at(-1)?.t === 'loop' && lines().at(-1)?.clip === null, 3000, 'the music to stop when unfocused');
    port.focus(true);
    await until(() => lines().at(-1)?.t === 'loop' && lines().at(-1)?.clip === 'mood:puzzle', 3000, 'the music to return');
    port.music(null);
    await until(() => lines().at(-1)?.t === 'loop' && lines().at(-1)?.clip === null, 3000, 'the music to stop');
    expect(lines().filter((l) => l.t === 'play' && l.clip === 'jingle:victory')).toHaveLength(1);
  }, 15_000);

  it('plays the test tone only when asked, and in any mode', async () => {
    const { port, plays } = open();
    expect(port.testTone()).toBe(false);
    await port.whenReady();
    port.configure({ muted: true });
    expect(port.testTone()).toBe(true);
    await until(() => plays().length === 1, 3000, 'the tone');
    expect(plays()).toEqual(['alert.done']);
  });
});

describe('when things go wrong', () => {
  it('a crashed worker is started again with the state it had, twice; then the port is silent and the hub carries on', async () => {
    const workers: AudioWorker[] = [];
    let bells = 0;
    const { port, lines, plays, messages, clock } = open({ startWorker: (init) => (workers.push(startAudioThread(init)), workers.at(-1)!), bell: () => bells++, settings: { master: 1, music: 1, effects: 1, muted: false, musicSource: 'procedural', quietUnfocused: true, duckOnAlert: true } });
    await port.whenReady();
    port.music('bgm.calm');
    await until(() => lines().filter((l) => l.t === 'loop').length === 1, 8000, 'the music');
    for (let crash = 1; crash <= 2; crash++) {
      workers.at(-1)!.postMessage({ op: 'crash' });
      await until(() => workers.length === crash + 1 && port.status.available, 5000, `restart ${crash}`);
      // The new engine was told the track: the music is back without being asked for again.
      await until(() => lines().filter((l) => l.t === 'loop').length === crash + 1, 8000, `music after restart ${crash}`);
      clock.now += 1000;
      port.cue('ui.confirm');
      await until(() => plays().filter((p) => p === 'ui.confirm').length === crash, 3000, `a cue after restart ${crash}`);
    }
    expect(port.status).toMatchObject({ available: true, backend: 'record', mode: 'full' });
    workers.at(-1)!.postMessage({ op: 'crash' });
    await until(() => !port.status.available, 5000, 'the port to give up');
    await sleep(400);
    expect(workers).toHaveLength(3);
    expect(port.status).toEqual({ available: false, backend: 'bell', mode: 'bell' });
    expect(messages.filter((m) => /the worker stopped/.test(m))).toHaveLength(3);
    expect(messages).toContain('audio: giving up on sound for this run');
    // Still safe to call, and an alert still reaches the user.
    clock.now += 5000;
    port.cue('ui.confirm');
    port.music('bgm.hub');
    port.alert('attention');
    expect(bells).toBe(1);
  }, 40_000);

  it('a worker that cannot be started, or never answers, leaves a silent port that still disposes', async () => {
    const broken = open({
      startWorker: () => {
        throw new Error('no threads today');
      },
    });
    await broken.port.whenReady();
    expect(broken.port.status).toMatchObject({ available: false, mode: 'bell' });
    expect(broken.messages.join('\n')).toContain('could not start the worker');
    broken.port.cue('ui.confirm');

    const mute: AudioWorker = { postMessage: () => {}, on: () => mute, terminate: () => Promise.resolve(0) };
    const stuck = open({ startWorker: () => mute });
    await sleep(100);
    expect(stuck.port.status.available).toBe(false);
    const start = performance.now();
    await stuck.port.dispose();
    expect(performance.now() - start).toBeLessThan(1500);
  });

  it('a sink that fails is tried once more, then the next one is opened: plug-in sinks included', async () => {
    const played: string[] = [];
    const preloaded: string[] = [];
    const opened: string[] = [];
    const failing: AudioSinkProvider = { id: 'broken-plugin', priority: 300, probe: async () => ({ ok: true }), open: () => (opened.push('broken-plugin'), Promise.reject(new Error('device busy'))) };
    const dying: BuiltinSinkProvider = { id: 'dying-helper', priority: 200, probe: async () => ({ ok: true }), open: () => Promise.reject(new Error('unused')), spec: () => (opened.push('dying-helper'), fakeHelperSpec(file('dying'), ['--exit', '3'])) };
    const sink: AudioSink = {
      kind: 'clip',
      preload: async (clips) => void preloaded.push(...clips.keys()),
      play: (id) => void played.push(id),
      loop: () => {},
      close: async () => void played.push('closed'),
    };
    const plugin: AudioSinkProvider = { id: 'plugin-clips', priority: 100, probe: async () => ({ ok: true, latencyMs: 12 }), open: () => (opened.push('plugin-clips'), Promise.resolve(sink)) };
    const messages: string[] = [];
    const port = createAudioPort({ providers: [plugin, dying, failing], environment: { env: {}, platform: 'linux', isTTY: true }, log: (m) => messages.push(m) });
    ports.push(port);
    // (A helper process counts as open until it dies, so "ready" can come before the last word.)
    await until(() => port.status.backend === 'plugin-clips', 8000, 'the third sink');
    expect(opened).toEqual(['broken-plugin', 'broken-plugin', 'dying-helper', 'dying-helper', 'plugin-clips']);
    expect(port.status).toEqual({ available: true, backend: 'plugin-clips', mode: 'full', latencyMs: 12 });
    expect(messages.filter((m) => /sink .* failed/.test(m))).toHaveLength(4);
    port.cue('ui.confirm');
    await until(() => played.includes('ui.confirm'), 3000, 'the cue on the plug-in sink');
    expect(preloaded).toContain('ui.confirm');
    await port.dispose();
    expect(played.at(-1)).toBe('closed');
  }, 20_000);

  it('Windows: a player that was too slow to start gets another chance later; elsewhere the bell stays', async () => {
    const run = (platform: string) => {
      let opened = 0;
      const sink: AudioSink = { kind: 'clip', preload: async () => {}, play: () => {}, loop: () => {}, close: async () => {} };
      const slow: AudioSinkProvider = { id: 'slow', priority: 100, probe: async () => ({ ok: true }), open: () => (++opened <= 2 ? Promise.reject(new Error('never became ready')) : Promise.resolve(sink)) };
      const messages: string[] = [];
      const port = createAudioPort({ providers: [slow], environment: { env: {}, platform, isTTY: true }, log: (m) => messages.push(m), startOverMs: 100 });
      ports.push(port);
      return { port, messages, opened: () => opened };
    };
    const [win, linux] = [run('win32'), run('linux')];
    await until(() => win.port.status.available && win.port.status.backend === 'slow', 8000, 'sound to come back');
    expect(win.opened()).toBe(3);
    expect(win.messages.filter((m) => m.includes('no sink left'))).toHaveLength(1);
    await until(() => linux.messages.some((m) => m.includes('no sink left')), 8000, 'the bell');
    await sleep(400);
    expect(linux.opened()).toBe(2);
    expect(linux.port.status.available).toBe(false);
  }, 20_000);

  it('a plug-in PCM sink gets the mixed samples; when every sink has failed the bell is left', async () => {
    const blocks: Int16Array[] = [];
    let fail = false;
    const sink: AudioSink = {
      kind: 'pcm',
      format: { sampleRate: 48_000, channels: 2 },
      write(samples) {
        if (fail) throw new Error('unplugged');
        blocks.push(samples);
        return true;
      },
      onDrain: () => () => {},
      close: async () => {},
    };
    let bells = 0;
    const port = createAudioPort({ providers: [{ id: 'plugin-pcm', priority: 100, probe: async () => ({ ok: true }), open: async () => sink }], environment: { env: {}, platform: 'linux', isTTY: true }, bell: () => bells++ });
    ports.push(port);
    await port.whenReady();
    expect(port.status).toMatchObject({ available: true, backend: 'plugin-pcm' });
    port.cue('ui.confirm');
    await until(() => blocks.some((b) => b.some((v) => v !== 0)), 4000, 'samples on the plug-in sink');
    expect(blocks[0]!.length).toBe(960);
    fail = true;
    port.cue('alert.done');
    await until(() => !port.status.available && port.status.mode === 'bell', 6000, 'the port to fall back to the bell');
    port.alert('attention');
    expect(bells).toBe(1);
  }, 20_000);

  it('makes no sound and starts no worker under a test runner, in CI, or when turned off', async () => {
    for (const env of [{ VITEST: 'true' }, { CI: 'true' }, { SUDOCADE_AUDIO: 'off' }]) {
      let started = 0;
      const port = createAudioPort({ providers: [{ id: 'real', priority: 100, probe: async () => ({ ok: true }), open: () => Promise.reject(new Error('must not open')) }], environment: { env, platform: 'darwin', isTTY: true }, startWorker: (init) => (started++, startAudioThread(init)) });
      ports.push(port);
      await port.whenReady();
      expect(port.status).toEqual({ available: false, backend: 'none', mode: 'off' });
      port.cue('ui.confirm');
      port.alert('done');
      expect(started).toBe(0);
    }
  });

  it('a cue costs the caller next to nothing', async () => {
    const { port } = open();
    await port.whenReady();
    const start = performance.now();
    for (let i = 0; i < 20_000; i++) port.cue(i % 2 === 0 ? 'nav.move' : 'ui.confirm');
    // Twenty thousand calls (all but two rate-limited away) in well under a frame's worth of time each.
    expect(performance.now() - start).toBeLessThan(400);
  });
});
