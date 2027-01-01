// The hub's sound director against a fake port: settings, music by context, cues from the bus,
// what a game may and may not do with the port, and the one bell gate. No sound, no worker.

import { describe, expect, it } from 'vitest';

import type { AudioSinkProvider, AudioStatus } from '../../engine/contracts/index.js';
import { createRegistry } from '../../engine/util/index.js';
import { DEFAULT_AUDIO_SETTINGS, type AudioSettings, type HubAudioPort } from '../../audio/port.js';
import { DEFAULT_SETTINGS, applySettingsPatch, createHubBus, type GameSlot, type HubSettings, type SettingsPatch } from '../contracts/index.js';
import { BELL_GAP_MS, commandCue, contextMusic, createHubAudio } from './index.js';

type Call = readonly [string, ...unknown[]];

function fakePort(initial: Partial<AudioStatus> = {}) {
  const calls: Call[] = [];
  let status: AudioStatus = { available: true, backend: 'fake', mode: 'full', ...initial };
  let settings: AudioSettings = DEFAULT_AUDIO_SETTINGS;
  const listeners = new Set<(s: AudioStatus) => void>();
  let ready: () => void = () => {};
  const whenReady = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const port: HubAudioPort = {
    cue: (id, options) => void calls.push(options !== undefined ? ['cue', id, options] : ['cue', id]),
    music: (track, options) => void calls.push(options !== undefined ? ['music', track, options] : ['music', track]),
    alert: (kind) => void calls.push(['alert', kind]),
    setVolume: (bus, v) => void calls.push(['setVolume', bus, v]),
    setMode: (m) => void calls.push(['setMode', m]),
    duck: (on) => void calls.push(['duck', on]),
    pause: (on) => void calls.push(['pause', on]),
    focus: (on) => void calls.push(['focus', on]),
    get status() {
      return status;
    },
    dispose: async () => void calls.push(['dispose']),
    configure: (patch) => {
      settings = { ...settings, ...patch };
      calls.push(['configure', patch]);
    },
    settings: () => settings,
    jingle: (name) => void calls.push(['jingle', name]),
    testTone: () => true,
    onStatus: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    whenReady: () => whenReady,
    selection: () => undefined,
  };
  return {
    port,
    calls,
    of: (name: string) => calls.filter((c) => c[0] === name).map((c) => c.slice(1)),
    ready,
    setStatus(next: Partial<AudioStatus>) {
      status = { ...status, ...next };
      for (const l of [...listeners]) l(status);
    },
  };
}

function setup(initial: Partial<AudioStatus> = {}) {
  const fake = fakePort(initial);
  const bus = createHubBus();
  let current: HubSettings = DEFAULT_SETTINGS;
  const subscribers = new Set<(next: HubSettings, previous: HubSettings) => void>();
  const settings = {
    get: () => current,
    subscribe: (l: (next: HubSettings, previous: HubSettings) => void) => {
      subscribers.add(l);
      return () => void subscribers.delete(l);
    },
    update(patch: SettingsPatch) {
      const previous = current;
      current = applySettingsPatch(current, patch).settings;
      for (const l of [...subscribers]) l(current, previous);
    },
  };
  const written: string[] = [];
  const clock = { now: 10_000 };
  const logs: string[] = [];
  const audio = createHubAudio({
    env: {},
    platform: 'linux',
    isTTY: true,
    providers: [],
    settings,
    bus,
    shelfOf: (id) => ({ snake: 'arcade', 'tic-tac-toe': 'board', hangman: 'quick' })[id],
    writeRaw: (bytes) => void written.push(bytes),
    now: () => clock.now,
    log: (m) => void logs.push(m),
    port: fake.port,
  });
  const slot = (gameId: string, status: 'running' | 'paused' = 'running', runtime: 'engine' | 'classic' = 'engine'): GameSlot => ({ status, gameId, runtime, viewport: { x: 0, y: 0, width: 80, height: 24 } }) as GameSlot;
  return { ...fake, audio, bus, settings, written, clock, logs, slot, subscribers };
}

describe('music by context', () => {
  it('plays the hub theme from the start and says hello once the sound is there', async () => {
    const s = setup();
    expect(s.of('music')).toEqual([['bgm.hub', { fadeMs: 0 }]]);
    expect(s.audio.shell.status()).toMatchObject({ starting: true });
    let told = 0;
    s.audio.shell.onStatus(() => told++);
    s.ready();
    await Promise.resolve();
    await Promise.resolve();
    expect(s.audio.shell.status()).toEqual({ available: true, backend: 'fake', mode: 'full' });
    expect(told).toBe(1);
    expect(s.of('cue')).toEqual([['duck.quack']]);
  });

  it("a game gets its shelf's music, then the track it asks for; stopping it gives the shelf's back; the hub theme returns after the game", () => {
    const s = setup();
    s.bus.notify({ type: 'game.changed', slot: s.slot('tic-tac-toe') });
    expect(s.of('music').at(-1)).toEqual(['bgm.calm']);
    s.audio.game.music('bgm.action');
    expect(s.of('music').at(-1)).toEqual(['bgm.action']);
    // Paused and resumed: the same game, nothing changes.
    const before = s.of('music').length;
    s.bus.notify({ type: 'game.changed', slot: s.slot('tic-tac-toe', 'paused') });
    s.bus.notify({ type: 'game.changed', slot: s.slot('tic-tac-toe') });
    expect(s.of('music')).toHaveLength(before);
    s.audio.game.music(null, { fadeMs: 200 });
    expect(s.of('music').at(-1)).toEqual(['bgm.calm', { fadeMs: 200 }]);
    // Another game: what the last one asked for is forgotten.
    s.audio.game.music('bgm.action');
    s.bus.notify({ type: 'game.changed', slot: s.slot('snake') });
    expect(s.of('music').at(-1)).toEqual(['bgm.arcade']);
    s.bus.notify({ type: 'game.changed', slot: { status: 'idle' } });
    expect(s.of('music').at(-1)).toEqual(['bgm.hub']);
    expect(s.of('pause').at(-1)).toEqual([false]);
  });

  it('knows the track of every context', () => {
    const shelfOf = (id: string): string | undefined => ({ a: 'arcade', b: 'board', p: 'puzzle', q: 'party', x: 'action' })[id];
    const slot = (gameId: string): GameSlot => ({ status: 'running', gameId, runtime: 'classic' }) as GameSlot;
    expect(contextMusic({ status: 'idle' }, 'bgm.action', shelfOf)).toBe('bgm.hub');
    expect(contextMusic(slot('a'), undefined, shelfOf)).toBe('bgm.arcade');
    expect(contextMusic(slot('b'), null, shelfOf)).toBe('bgm.calm');
    expect(contextMusic(slot('p'), undefined, shelfOf)).toBe('bgm.calm');
    expect(contextMusic(slot('q'), undefined, shelfOf)).toBe('bgm.party');
    expect(contextMusic(slot('x'), undefined, shelfOf)).toBe('bgm.action');
    expect(contextMusic(slot('unknown'), undefined, shelfOf)).toBe('bgm.arcade');
    expect(contextMusic(slot('a'), 'snake/boss', shelfOf)).toBe('snake/boss');
  });

  it('a win and a loss play their jingle; a finished solo run does not', () => {
    const s = setup();
    s.bus.notify({ type: 'game.result', gameId: 'tic-tac-toe', summary: 'Tic-Tac-Toe: you won', outcome: 'win' });
    s.bus.notify({ type: 'game.result', gameId: 'tic-tac-toe', summary: 'Tic-Tac-Toe: you lost' });
    s.bus.notify({ type: 'game.result', gameId: 'snake', summary: 'Snake: 120 points', outcome: 'complete' });
    s.bus.notify({ type: 'game.result', gameId: 'tic-tac-toe', summary: 'Tic-Tac-Toe: a draw' });
    expect(s.of('jingle')).toEqual([['victory'], ['defeat']]);
  });

  it('follows the window focus and fades out when the hub closes', () => {
    const s = setup();
    s.bus.notify({ type: 'focus', focused: false });
    s.bus.notify({ type: 'focus', focused: true });
    expect(s.of('focus')).toEqual([[false], [true]]);
    s.bus.notify({ type: 'hub.closing', reason: 'quit' });
    expect(s.of('music').at(-1)).toEqual([null, { fadeMs: 150 }]);
  });

  it('the level-up is the jingle with music on, the short cue without', () => {
    const s = setup();
    s.audio.levelUp();
    s.settings.update({ audio: { musicSource: 'off' } });
    s.audio.levelUp();
    s.setStatus({ mode: 'sfx' });
    s.settings.update({ audio: { musicSource: 'pack' } });
    s.audio.levelUp();
    expect(s.of('jingle')).toEqual([['levelup']]);
    expect(s.of('cue')).toEqual([['progress.levelup'], ['progress.levelup']]);
  });
});

describe('settings', () => {
  it('gives the port the sound settings when they change, and only then', () => {
    const s = setup();
    s.settings.update({ audio: { muted: true } });
    expect(s.of('configure')).toEqual([[{ ...DEFAULT_SETTINGS.audio, muted: true }]]);
    s.settings.update({ theme: 'codex' });
    s.settings.update({ audio: { master: 0.4, musicSource: 'procedural' } });
    expect(s.of('configure')).toHaveLength(2);
    expect(s.of('configure')[1]![0]).toMatchObject({ master: 0.4, musicSource: 'procedural', muted: true });
  });

  it("the hub's defaults are the port's", () => {
    expect(DEFAULT_SETTINGS.audio).toEqual(DEFAULT_AUDIO_SETTINGS);
  });
});

describe('cues from the bus', () => {
  it('maps what the player does to its cue', () => {
    expect(commandCue({ type: 'game.favorite', gameId: 'snake', on: true })).toBe('ui.favorite');
    expect(commandCue({ type: 'game.favorite', gameId: 'snake', on: false })).toBe('ui.unfavorite');
    expect(commandCue({ type: 'game.launch', gameId: 'snake' })).toBe('game.launch');
    expect(commandCue({ type: 'session.jump', key: 'k' })).toBe('ui.confirm');
    expect(commandCue({ type: 'sidebar.cycle' })).toBe('ui.toggle');
    expect(commandCue({ type: 'settings.update', patch: { mouse: { hover: false } } })).toBe('ui.toggle');
    expect(commandCue({ type: 'settings.update', patch: { theme: 'codex' } })).toBe('nav.move');
    // What the shell saves by itself, and what has no sound of its own.
    expect(commandCue({ type: 'settings.update', patch: { hub: { lastSection: 'games' } } })).toBeUndefined();
    expect(commandCue({ type: 'settings.update', patch: {} })).toBeUndefined();
    expect(commandCue({ type: 'preview.set', gameId: 'snake' })).toBeUndefined();
    expect(commandCue({ type: 'game.pause' })).toBeUndefined();
    expect(commandCue({ type: 'hub.quit', confirmed: true })).toBeUndefined();
  });

  it('plays them as the commands go by, and a previewed game plays nothing', () => {
    const s = setup();
    s.bus.command({ type: 'preview.set', gameId: 'snake' });
    s.bus.command({ type: 'preview.set', gameId: undefined });
    expect(s.of('cue')).toEqual([]);
    s.bus.command({ type: 'game.favorite', gameId: 'snake', on: true });
    s.bus.command({ type: 'game.launch', gameId: 'snake' });
    expect(s.of('cue')).toEqual([['ui.favorite'], ['game.launch']]);
  });
});

describe('the port a game gets', () => {
  it('passes cues, alerts, ducking and pauses through', () => {
    const s = setup();
    s.audio.game.cue('snake/eat', { pitch: 4, fallback: 'sfx.coin' });
    s.audio.game.alert('done');
    s.audio.game.duck(true);
    s.audio.game.pause(true);
    s.audio.game.music('jingle/victory');
    expect(s.calls.slice(1)).toEqual([['cue', 'snake/eat', { pitch: 4, fallback: 'sfx.coin' }], ['alert', 'done'], ['duck', true], ['pause', true], ['music', 'jingle/victory']]);
    expect(s.audio.game.status).toBe(s.port.status);
  });

  it("cannot change the user's volumes or mode, report focus, or stop the hub's sound", async () => {
    const s = setup();
    const before = s.calls.length;
    s.audio.game.setVolume('master', 1);
    s.audio.game.setMode('off');
    s.audio.game.focus(false);
    await s.audio.game.dispose();
    expect(s.calls).toHaveLength(before);
  });
});

describe('the bell', () => {
  const BEL = '\x07';

  it('rings for the session alerts when no sound covers it, once a second at most', () => {
    const s = setup({ available: false, backend: 'bell', mode: 'bell' });
    s.audio.bell();
    s.audio.bell();
    expect(s.written).toEqual([BEL]);
    s.clock.now += BELL_GAP_MS - 1;
    s.audio.bell();
    expect(s.written).toEqual([BEL]);
    s.clock.now += 2;
    s.audio.bell();
    expect(s.written).toEqual([BEL, BEL]);
  });

  it('stays quiet under an alert sound the player hears, and rings when the window is in the background', () => {
    const s = setup();
    s.audio.bell();
    expect(s.written).toEqual([]);
    s.bus.notify({ type: 'focus', focused: false });
    s.audio.bell();
    expect(s.written).toEqual([BEL]);
    // Muted (mode off): the sound covers nothing, the bell is the notification settings' business again.
    s.bus.notify({ type: 'focus', focused: true });
    s.setStatus({ mode: 'off' });
    s.clock.now += 5000;
    s.audio.bell();
    expect(s.written).toEqual([BEL, BEL]);
  });

  it('a terminal that cannot take the bell does not break anything', () => {
    const fake = fakePort({ available: false, mode: 'bell' });
    const bus = createHubBus();
    const audio = createHubAudio({
      env: {},
      platform: 'linux',
      isTTY: true,
      providers: [],
      settings: { get: () => DEFAULT_SETTINGS, subscribe: () => () => {} },
      bus,
      shelfOf: () => undefined,
      writeRaw: () => {
        throw new Error('EIO');
      },
      log: () => {},
      port: fake.port,
    });
    expect(() => audio.bell()).not.toThrow();
  });
});

describe('the sink registry', () => {
  it('gets the built-in sinks when the sound starts, keeps what a plugin registered, and the choice is among all of them', async () => {
    const sinks = createRegistry<AudioSinkProvider>('audio sink', (p) => p.id);
    let probed = 0;
    const plugin: AudioSinkProvider = { id: 'plugin.speaker', priority: 500, probe: async () => (probed++, { ok: true }), open: () => Promise.reject(new Error('never opened here')) };
    const ownFfplay: AudioSinkProvider = { id: 'ffplay', priority: 60, probe: async () => ({ ok: false, reason: "the plugin's own" }), open: () => Promise.reject(new Error('never opened here')) };
    sinks.register(plugin);
    sinks.register(ownFfplay);
    const s = setup();
    const bells: string[] = [];
    // Bell only: every sink is probed and none is opened, so nothing can sound.
    const audio = createHubAudio({ env: { SUDOCADE_AUDIO: 'bell' }, platform: 'linux', isTTY: true, sinks, settings: s.settings, bus: s.bus, shelfOf: () => undefined, writeRaw: (b) => void bells.push(b), log: () => {} });
    try {
      expect(sinks.list().map((p) => p.id)).toEqual(['plugin.speaker', 'ffplay', 'jxa', 'pw-cat', 'pacat', 'pwsh', 'mpv', 'aplay', 'afplay', 'bell']);
      expect(sinks.get('ffplay')).toBe(ownFfplay);
      await audio.port.whenReady();
      expect(probed).toBe(1);
      const selection = audio.port.selection()!;
      expect(selection.ceiling).toBe('bell');
      expect(selection.candidates.map((c) => c.id)).toEqual(['plugin.speaker', 'pw-cat', 'pacat', 'ffplay', 'mpv', 'aplay', 'bell']);
      expect(selection.candidates.find((c) => c.id === 'ffplay')?.reason).toBe("the plugin's own");
      expect(audio.port.status).toMatchObject({ available: false, mode: 'bell' });
    } finally {
      await audio.dispose();
    }
    // A second hub in the same process (the tests) finds them there and does not register twice.
    const again = createHubAudio({ env: { SUDOCADE_AUDIO: 'off' }, platform: 'linux', isTTY: true, sinks, settings: s.settings, bus: s.bus, shelfOf: () => undefined, writeRaw: () => {}, log: () => {} });
    expect(sinks.list()).toHaveLength(10);
    await again.dispose();
  });
});

describe('robustness', () => {
  it('a port that throws is logged and never reaches the bus', () => {
    const s = setup();
    s.port.cue = () => {
      throw new Error('boom');
    };
    s.port.configure = () => {
      throw new Error('bang');
    };
    expect(() => s.bus.command({ type: 'game.favorite', gameId: 'snake', on: true })).not.toThrow();
    expect(() => s.settings.update({ audio: { muted: true } })).not.toThrow();
    expect(() => s.audio.shell.cue('nav.move')).not.toThrow();
    expect(s.logs).toEqual(['audio: a cue failed: boom', 'audio: settings failed: bang', 'audio: a cue failed: boom']);
  });

  it('dispose stops listening, disposes the port once, and can be called twice', async () => {
    const s = setup();
    const first = s.audio.dispose();
    expect(s.audio.dispose()).toBe(first);
    await first;
    expect(s.of('dispose')).toHaveLength(1);
    const before = s.calls.length;
    s.bus.command({ type: 'game.favorite', gameId: 'snake', on: true });
    s.bus.notify({ type: 'focus', focused: false });
    s.settings.update({ audio: { muted: true } });
    expect(s.calls).toHaveLength(before);
    expect(s.subscribers.size).toBe(0);
  });
});
