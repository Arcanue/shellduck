/**
 * The audio engine: it owns the sink and turns the port's messages into sound. It runs on the audio
 * worker thread (worker.ts); nothing here touches the terminal.
 *
 * Two ways to drive a sink, by its kind:
 *
 * - **A PCM stream** (pw-cat, pacat, aplay, ffplay, mpv, the Windows helper): the mixer renders 10 ms
 *   blocks and the engine writes them for as long as the sink takes them, then waits for its drain
 *   (the sink paces by its playback clock, so the engine never renders more than the lead ahead).
 *   After a second and a half of silence it stops writing; the next sound starts it again.
 * - **Clips** (the macOS helper, afplay, the recording sink of the tests): every cue is rendered to a
 *   WAV once and handed over; music is one rendered loop (or the pack's loop file) that the sink
 *   repeats, and ducking, the pause level and the bus volumes are volume changes sent to it.
 *
 * Everything fails silent: a sink that dies is reported to the port (`sink-failed`), which opens the
 * next one; until then requests are dropped. A message that throws is logged and forgotten.
 *
 * A unit (see units/compose.ts): self-contained, built on the other units; Node comes in through `host`.
 */

import type { DspLib, Patch } from './dsp.js';
import type { MixerLib, MusicSource } from './mixer.js';
import type { MoodSpec, MusicLib } from './music.js';
import type { ClipPlayOptions, OpenClipSink, OpenPcmSink, OpenSink, SinkHost, SinksLib, SinkSpec } from './sinks.js';

/** A cue as the engine needs it (src/audio/cues.ts CueSpec, as data). */
export interface EngineCue {
  readonly patch: Patch;
  readonly bus: 'effects' | 'alerts';
  readonly priority: number;
  readonly duck?: boolean;
}

/** A loop of the music pack (src/audio/pack.ts). */
export interface PackTrack {
  /** Absolute path of a 16-bit PCM WAV file. */
  readonly file: string;
  readonly loop: boolean;
  readonly gain?: number;
}

/** What the port can change while the engine runs. */
export interface EngineState {
  readonly volume: { readonly master: number; readonly music: number; readonly effects: number; readonly alerts: number };
  readonly mode: 'full' | 'sfx' | 'alerts' | 'bell' | 'off';
  /** Where music comes from: the pack when it has the track (else procedural), procedural only, or none. */
  readonly musicSource: 'pack' | 'procedural' | 'off';
  /** Music stops while the hub window is not focused. */
  readonly quietUnfocused: boolean;
  readonly focused: boolean;
  readonly paused: boolean;
  readonly duck: boolean;
  /** Music steps back under an alert sound. */
  readonly duckAlerts: boolean;
  /** The music track asked for, or null. */
  readonly track: string | null;
}

export interface EngineInit {
  readonly cues: Readonly<Record<string, EngineCue>>;
  readonly moods: Readonly<Record<string, MoodSpec>>;
  /** Music track id to mood id. */
  readonly trackMoods: Readonly<Record<string, string>>;
  /** Music track id to pack loop, when the pack is installed. */
  readonly pack: Readonly<Record<string, PackTrack>> | null;
  /** Where rendered music loops are kept between runs, or null (they are then handed over as bytes). */
  readonly cacheDir: string | null;
  /** Cues to prepare first (the ones a user hears in the first second). */
  readonly hot: readonly string[];
  readonly state: EngineState;
}

/** Port to engine. */
export type EngineMessage =
  | { readonly op: 'sink'; readonly spec: SinkSpec }
  | { readonly op: 'sink'; readonly bridge: 'clip' | 'pcm'; readonly id: string; readonly rate?: 44_100 | 48_000; readonly channels?: 1 | 2; readonly extras?: boolean }
  | { readonly op: 'cue'; readonly id: string; readonly volume?: number; readonly pan?: number; readonly pitch?: number }
  | { readonly op: 'jingle'; readonly track: string }
  | { readonly op: 'state'; readonly state: Partial<EngineState>; readonly fadeMs?: number }
  | { readonly op: 'tone' }
  | { readonly op: 'stop' }
  /** Test hook: fail the way a bug would (an exception outside any handler). */
  | { readonly op: 'crash' };

/** Engine to port. */
export type EngineReply =
  | { readonly op: 'ready'; readonly backend: string; readonly kind: 'pcm' | 'clip' }
  | { readonly op: 'sink-failed'; readonly backend: string; readonly reason: string }
  | { readonly op: 'log'; readonly level: 'warn' | 'debug'; readonly message: string }
  | { readonly op: 'stopped' }
  /** To a sink that lives on the main thread (a plug-in provider's). */
  | { readonly op: 'bridge'; readonly call: 'preload'; readonly clips: readonly (readonly [string, Uint8Array])[] }
  | { readonly op: 'bridge'; readonly call: 'play'; readonly id: string; readonly options: ClipPlayOptions }
  | { readonly op: 'bridge'; readonly call: 'loop'; readonly id: string | null; readonly volume?: number; readonly fadeMs?: number }
  | { readonly op: 'bridge'; readonly call: 'music-volume'; readonly volume: number; readonly fadeMs: number }
  | { readonly op: 'bridge'; readonly call: 'pcm'; readonly samples: Int16Array }
  | { readonly op: 'bridge'; readonly call: 'close' };

export interface EngineHost extends SinkHost {
  post(reply: EngineReply): void;
  setImmediate(fn: () => void): void;
  /** The bytes of a file, or null. */
  readFile(path: string): Uint8Array | null;
  exists(path: string): boolean;
}

export interface Engine {
  handle(message: EngineMessage): void;
  close(): Promise<void>;
}

export interface EngineLib {
  create(init: EngineInit): Engine;
}

/** Builds the engine library. Self-contained: see the file comment. */
export function engineUnit(dsp: DspLib, music: MusicLib, mixerLib: MixerLib, sinks: SinksLib, host: EngineHost): EngineLib {
  const BLOCK = 480;
  const CLIP_RATE = 48_000;
  const LOOP_RATE = 32_000;
  const DUCK = 0.3548;
  const PAUSED = 0.2512;
  const JINGLE_DUCK = 0.22;
  const IDLE_MS = 1500;

  /** Finds the samples of a 16-bit PCM WAV file. */
  const parseWav = (bytes: Uint8Array): { readonly rate: number; readonly channels: number; readonly data: Int16Array } | null => {
    if (bytes.length < 44) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (at: number): string => String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
    if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
    let at = 12;
    let rate = 0;
    let channels = 0;
    while (at + 8 <= bytes.length) {
      const id = tag(at);
      const size = view.getUint32(at + 4, true);
      if (id === 'fmt ') {
        if (view.getUint16(at + 8, true) !== 1 || view.getUint16(at + 22, true) !== 16) return null;
        channels = view.getUint16(at + 10, true);
        rate = view.getUint32(at + 12, true);
      } else if (id === 'data') {
        if (rate === 0 || channels < 1 || channels > 2) return null;
        const length = Math.min(size, bytes.length - at - 8) & ~1;
        // A copy: the samples must start on an even address.
        const data = new Int16Array(length / 2);
        for (let i = 0; i < data.length; i++) data[i] = view.getInt16(at + 8 + i * 2, true);
        return { rate, channels, data };
      }
      at += 8 + size + (size & 1);
    }
    return null;
  };

  const textHash = (text: string): string => {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(16);
  };

  const create = (init: EngineInit): Engine => {
    let st: EngineState = init.state;
    let backend = 'none';
    let driver: { apply(fadeMs: number): void; cue(id: string, options: ClipPlayOptions, force: boolean): void; jingle(track: string): void; close(): Promise<void> } | null = null;
    let generation = 0;

    const log = (message: string, level: 'warn' | 'debug' = 'warn'): void => host.post({ op: 'log', level, message });
    const musicWanted = (): boolean => st.mode === 'full' && st.musicSource !== 'off' && st.track !== null && !(st.quietUnfocused && !st.focused);
    const effectsOn = (): boolean => st.mode === 'full' || st.mode === 'sfx';
    const alertsOn = (): boolean => st.mode === 'full' || st.mode === 'sfx' || st.mode === 'alerts';
    const busOn = (bus: 'effects' | 'alerts'): boolean => (bus === 'alerts' ? alertsOn() : effectsOn());
    const moodOf = (track: string): MoodSpec | undefined => {
      const id = Object.prototype.hasOwnProperty.call(init.trackMoods, track) ? init.trackMoods[track] : undefined;
      return id !== undefined && Object.prototype.hasOwnProperty.call(init.moods, id) ? init.moods[id] : undefined;
    };
    const packOf = (track: string): PackTrack | undefined => (st.musicSource === 'pack' && init.pack !== null && Object.prototype.hasOwnProperty.call(init.pack, track) ? init.pack[track] : undefined);
    const cueOf = (id: string): EngineCue | undefined => (Object.prototype.hasOwnProperty.call(init.cues, id) ? init.cues[id] : undefined);

    // ---- a PCM stream ------------------------------------------------------------------------------

    const streamDriver = (sink: OpenPcmSink, mine: number): NonNullable<typeof driver> => {
      const rate = sink.format.sampleRate;
      const channels = sink.format.channels;
      const mixer = mixerLib.createMixer({ rate });
      const float = new Float32Array(BLOCK * 2);
      const packData = new Map<string, MusicSource | null>();
      let playing: string | null = null;
      let suspended = true;
      let silentSince = -1;
      let closed = false;
      let pumping = false;
      const warm = Object.keys(init.cues);

      const ensure = (id: string): boolean => {
        if (mixer.hasClip(id)) return true;
        const spec = cueOf(id);
        if (spec === undefined) return false;
        mixer.setClip(id, dsp.renderPatch(spec.patch, rate), { bus: spec.bus, priority: spec.priority, duck: spec.duck === true });
        return true;
      };
      // The rest of the cue table is rendered in the background, one cue a turn.
      const warmNext = (): void => {
        if (closed || generation !== mine) return;
        const id = warm.pop();
        if (id === undefined) return;
        ensure(id);
        host.setTimeout(warmNext, 5);
      };
      for (const id of init.hot) ensure(id);
      host.setTimeout(warmNext, 50);

      const sourceOf = (track: string): { readonly key: string; readonly source: MusicSource } | null => {
        const pack = packOf(track);
        if (pack !== undefined) {
          let source = packData.get(pack.file);
          if (source === undefined) {
            const bytes = host.readFile(pack.file);
            const wav = bytes === null ? null : parseWav(bytes);
            // A loop at another rate than the stream is not resampled here: the procedural song plays.
            source = wav !== null && wav.rate === rate ? { kind: 'pcm', data: wav.data, channels: wav.channels, loop: pack.loop, ...(pack.gain !== undefined ? { gain: pack.gain } : {}) } : null;
            if (source === null) log(`music pack: cannot use ${pack.file}`);
            packData.clear();
            packData.set(pack.file, source);
          }
          if (source !== null) return { key: `pack:${pack.file}`, source };
        }
        const mood = moodOf(track);
        return mood === undefined ? null : { key: `mood:${mood.id}`, source: { kind: 'mood', mood } };
      };

      const pump = (): void => {
        if (closed || suspended || pumping) return;
        pumping = true;
        try {
          for (let n = 0; n < 24; n++) {
            const now = host.now();
            if (mixer.silent()) {
              if (silentSince < 0) silentSince = now;
              else if (now - silentSince > IDLE_MS) {
                suspended = true;
                return;
              }
            } else silentSince = -1;
            mixer.render(float, BLOCK);
            const pcm = new Int16Array(BLOCK * channels);
            if (channels === 2) dsp.toInt16(float, pcm);
            else {
              for (let i = 0; i < BLOCK; i++) {
                const v = (float[i * 2]! + float[i * 2 + 1]!) * 0.5 * 32767;
                const q = v < 0 ? -Math.floor(0.5 - v) : Math.floor(v + 0.5);
                pcm[i] = q > 32767 ? 32767 : q < -32767 ? -32767 : q;
              }
            }
            if (!sink.write(pcm)) return;
          }
          // Still room after two dozen blocks (a sink that takes all it is given): breathe.
          host.setTimeout(pump, 5);
        } finally {
          pumping = false;
        }
      };
      const wake = (): void => {
        if (!suspended) return;
        suspended = false;
        silentSince = -1;
        pump();
      };
      sink.onDrain(pump);

      const apply = (fadeMs: number): void => {
        mixer.setVolume('master', st.volume.master);
        mixer.setVolume('music', st.volume.music);
        mixer.setVolume('effects', st.volume.effects);
        mixer.setVolume('alerts', st.volume.alerts);
        mixer.setEnabled('effects', effectsOn());
        mixer.setEnabled('alerts', alertsOn());
        mixer.setEnabled('music', st.mode === 'full');
        mixer.pause(st.paused);
        mixer.duck(st.duck);
        const want = musicWanted() ? sourceOf(st.track!) : null;
        const key = want === null ? null : want.key;
        if (key !== playing) {
          playing = key;
          mixer.music(want === null ? null : want.source, fadeMs);
        }
        if (!mixer.silent()) wake();
      };

      return {
        apply,
        cue(id, options, force) {
          const spec = cueOf(id);
          if (spec === undefined || (!force && !busOn(spec.bus))) return;
          if (!ensure(id)) return;
          // The test tone is heard in any mode: its bus is opened for as long as it lasts.
          if (force) {
            mixer.setEnabled(spec.bus, true);
            host.setTimeout(() => {
              if (!closed) mixer.setEnabled(spec.bus, busOn(spec.bus));
            }, (dsp.patchFrames(spec.patch, rate) * 1000) / rate + 100);
          }
          mixer.play(id, { ...options, duck: spec.duck === true && (spec.bus !== 'alerts' || st.duckAlerts) });
          wake();
        },
        jingle(track) {
          if (st.mode !== 'full' || st.musicSource === 'off') return;
          const want = sourceOf(track);
          if (want === null) return;
          mixer.jingle(want.source);
          wake();
        },
        close() {
          closed = true;
          mixer.stop();
          return sink.close();
        },
      };
    };

    // ---- clips ---------------------------------------------------------------------------------------

    const clipDriver = (sink: OpenClipSink, mine: number): NonNullable<typeof driver> => {
      const loaded = new Map<string, number>();
      const pending = Object.keys(init.cues).filter((id) => !init.hot.includes(id));
      const loops = new Set<string>();
      /** Pack files that are missing or not a WAV: the procedural jingle plays instead, without asking again. */
      const badPack = new Set<string>();
      let playing: string | null = null;
      let wanted: string | null = null;
      let musicLevel = -1;
      let duckUntil = 0;
      let duckLevel = 1;
      let duckTimer: unknown;
      let closed = false;
      let job = 0;

      const alive = (): boolean => !closed && generation === mine;
      const wavOf = (patch: Patch, pitch: number): { readonly bytes: Uint8Array; readonly ms: number } => {
        const pcm = dsp.renderPatch(patch, CLIP_RATE, pitch);
        return { bytes: dsp.wav(dsp.toInt16(pcm), CLIP_RATE, 1), ms: (pcm.length * 1000) / CLIP_RATE };
      };
      const load = (ids: readonly string[]): void => {
        const batch = new Map<string, Uint8Array>();
        for (const id of ids) {
          const spec = cueOf(id);
          if (spec === undefined || loaded.has(id)) continue;
          const wav = wavOf(spec.patch, 0);
          batch.set(id, wav.bytes);
          loaded.set(id, wav.ms);
        }
        if (batch.size > 0) void sink.preload(batch);
      };
      const loadMore = (): void => {
        if (!alive() || pending.length === 0) return;
        load(pending.splice(0, 6));
        host.setTimeout(loadMore, 10);
      };
      load(init.hot);
      host.setTimeout(loadMore, 60);

      const level = (): number => st.volume.music * st.volume.master * (st.paused ? PAUSED : 1) * (st.duck ? DUCK : 1) * duckLevel;
      const sendLevel = (fadeMs: number): void => {
        const next = level();
        if (next === musicLevel) return;
        musicLevel = next;
        sink.musicVolume?.(next, fadeMs);
      };
      const duckFor = (ms: number, to: number): void => {
        if (playing === null) return;
        const until = host.now() + ms;
        if (until < duckUntil && to >= duckLevel) return;
        duckUntil = until;
        duckLevel = to;
        sendLevel(30);
        if (duckTimer !== undefined) host.clearTimeout(duckTimer);
        duckTimer = host.setTimeout(() => {
          duckTimer = undefined;
          duckLevel = 1;
          if (alive()) sendLevel(400);
        }, ms);
      };

      const start = (clip: string, fadeMs: number): void => {
        playing = clip;
        musicLevel = level();
        if (sink.loopAt !== undefined) sink.loopAt(clip, musicLevel, fadeMs);
        else sink.loop(clip);
      };
      /** The looping clip that plays `track` with the settings in force: the pack's file, else the mood's song. */
      const clipOf = (track: string): { readonly clip: string; readonly pack?: PackTrack; readonly mood?: MoodSpec } | null => {
        const pack = packOf(track);
        if (pack !== undefined && sink.preloadFile !== undefined && host.exists(pack.file)) return { clip: `pack:${track}`, pack };
        const mood = moodOf(track);
        return mood === undefined ? null : { clip: `mood:${mood.id}`, mood };
      };
      /** Makes a looping clip known to the sink, then calls `then` (at once when it already is). */
      const prepare = (want: NonNullable<ReturnType<typeof clipOf>>, then: () => void): void => {
        const clip = want.clip;
        if (loops.has(clip)) {
          then();
          return;
        }
        if (want.pack !== undefined) {
          sink.preloadFile!(clip, want.pack.file);
          loops.add(clip);
          then();
          return;
        }
        const mood = want.mood!;
        const file = init.cacheDir !== null && sink.preloadFile !== undefined ? `${init.cacheDir}/${mood.id}-${textHash(`3|${LOOP_RATE}|${JSON.stringify(mood)}`)}.wav` : null;
        if (file !== null && host.exists(file)) {
          sink.preloadFile!(clip, file);
          loops.add(clip);
          then();
          return;
        }
        // Rendered apart from the message loop, a second of song a turn, so a cue is never kept waiting.
        const mine2 = ++job;
        const seq = music.loopJob(mood, { rate: LOOP_RATE, period: 1 });
        const step = (): void => {
          if (!alive() || job !== mine2) return;
          if (!seq.step(LOOP_RATE)) {
            host.setTimeout(step, 1);
            return;
          }
          const bytes = dsp.wav(dsp.toInt16(seq.result()), LOOP_RATE, 2);
          let stored = false;
          if (file !== null) {
            try {
              host.mkdir(init.cacheDir!);
              host.writeFile(file, bytes);
              stored = true;
            } catch (error) {
              log(`music cache: ${String((error as Error).message)}`, 'debug');
            }
          }
          if (stored) sink.preloadFile!(clip, file!);
          else void sink.preload(new Map([[clip, bytes]]));
          loops.add(clip);
          then();
        };
        host.setTimeout(step, 1);
      };
      const silence = (fadeMs: number): void => {
        if (playing === null) return;
        playing = null;
        if (sink.loopAt !== undefined) sink.loopAt(null, 0, fadeMs);
        else sink.loop(null);
      };

      const apply = (fadeMs: number): void => {
        const want = musicWanted() ? clipOf(st.track!) : null;
        const key = want === null ? null : want.clip;
        if (key !== wanted) {
          wanted = key;
          job++;
          if (want === null) silence(fadeMs);
          else {
            prepare(want, () => {
              if (alive() && wanted === key && key !== playing) start(want.clip, fadeMs);
            });
          }
        }
        if (playing !== null) sendLevel(st.paused ? 150 : 120);
      };

      return {
        apply,
        cue(id, options, force) {
          const spec = cueOf(id);
          if (spec === undefined || (!force && !busOn(spec.bus))) return;
          let clip = id;
          const pitch = Math.max(-12, Math.min(12, Math.round(options.pitch ?? 0)));
          if (pitch !== 0) {
            // A pitched cue is its own clip, rendered when first asked for.
            clip = `${id}@${pitch}`;
            if (!loaded.has(clip)) {
              const wav = wavOf(spec.patch, pitch);
              loaded.set(clip, wav.ms);
              void sink.preload(new Map([[clip, wav.bytes]]));
            }
          } else if (!loaded.has(id)) load([id]);
          const volume = Math.min(1, Math.max(0, options.volume ?? 1)) * st.volume[spec.bus] * st.volume.master;
          sink.play(clip, { volume, ...(options.pan !== undefined ? { pan: options.pan } : {}) });
          if (spec.duck === true && (spec.bus !== 'alerts' || st.duckAlerts)) duckFor(loaded.get(clip) ?? 300, DUCK);
        },
        jingle(track) {
          if (st.mode !== 'full' || st.musicSource === 'off') return;
          // The pack's own jingle when it has the track and the file is a WAV this sink can take.
          const pack = packOf(track);
          if (pack !== undefined && !badPack.has(pack.file)) {
            const clip = `jingle-pack:${track}`;
            if (!loaded.has(clip)) {
              const bytes = host.exists(pack.file) ? host.readFile(pack.file) : null;
              const wav = bytes === null ? null : parseWav(bytes);
              if (bytes === null || wav === null || wav.data.length === 0) {
                badPack.add(pack.file);
                log(`music pack: cannot use ${pack.file}`);
              } else {
                loaded.set(clip, (wav.data.length / wav.channels) * 1000 / wav.rate);
                // A file the sink reads itself is not copied through a pipe; else the bytes are handed over.
                if (sink.preloadFile !== undefined) sink.preloadFile(clip, pack.file);
                else void sink.preload(new Map([[clip, bytes]]));
              }
            }
            if (loaded.has(clip)) {
              sink.play(clip, { volume: Math.min(1, st.volume.music * st.volume.master * (pack.gain ?? 1)) });
              duckFor(loaded.get(clip)!, JINGLE_DUCK);
              return;
            }
          }
          const mood = moodOf(track);
          if (mood === undefined) return;
          const clip = `jingle:${mood.id}`;
          if (!loaded.has(clip)) {
            const pcm = music.renderLoop({ ...mood, loop: false }, { rate: LOOP_RATE });
            loaded.set(clip, (pcm.length * 500) / LOOP_RATE);
            void sink.preload(new Map([[clip, dsp.wav(dsp.toInt16(pcm), LOOP_RATE, 2)]]));
          }
          sink.play(clip, { volume: st.volume.music * st.volume.master });
          duckFor(loaded.get(clip) ?? 3000, JINGLE_DUCK);
        },
        close() {
          closed = true;
          if (duckTimer !== undefined) host.clearTimeout(duckTimer);
          return sink.close();
        },
      };
    };

    // ---- a sink on the main thread (a plug-in provider's), reached by messages -------------------------

    const bridgeClip = (extras: boolean): OpenClipSink => ({
      kind: 'clip',
      preload(clips) {
        host.post({ op: 'bridge', call: 'preload', clips: [...clips] });
        return Promise.resolve();
      },
      play: (id, options) => host.post({ op: 'bridge', call: 'play', id, options: options ?? {} }),
      loop: (id) => host.post({ op: 'bridge', call: 'loop', id }),
      ...(extras
        ? {
            loopAt: (id: string | null, volume: number, fadeMs: number) => host.post({ op: 'bridge', call: 'loop', id, volume, fadeMs }),
            musicVolume: (volume: number, fadeMs: number) => host.post({ op: 'bridge', call: 'music-volume', volume, fadeMs }),
          }
        : {}),
      close() {
        host.post({ op: 'bridge', call: 'close' });
        return Promise.resolve();
      },
    });
    const bridgePcm = (rate: 44_100 | 48_000, channels: 1 | 2): OpenPcmSink => {
      // The real sink's own back-pressure is on the other thread: this side paces by the clock.
      const pacer = sinks.createPacer({ rate, highFrames: Math.floor(rate * 0.08), lowFrames: Math.floor(rate * 0.05) });
      const listeners = new Set<() => void>();
      let timer: unknown;
      let closed = false;
      return {
        kind: 'pcm',
        format: { sampleRate: rate, channels },
        write(samples) {
          if (closed) return true;
          const now = host.now();
          host.post({ op: 'bridge', call: 'pcm', samples });
          pacer.wrote(samples.length / channels, now);
          if (!pacer.full(now)) return true;
          if (timer === undefined) {
            timer = host.setTimeout(() => {
              timer = undefined;
              if (!closed) for (const listener of [...listeners]) listener();
            }, Math.max(2, pacer.msUntilLow(now)));
          }
          return false;
        },
        onDrain(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        close() {
          closed = true;
          if (timer !== undefined) host.clearTimeout(timer);
          host.post({ op: 'bridge', call: 'close' });
          return Promise.resolve();
        },
      };
    };

    const openSink = (message: Extract<EngineMessage, { op: 'sink' }>): void => {
      const mine = ++generation;
      const old = driver;
      driver = null;
      if (old !== null) void old.close();
      const id = 'spec' in message ? message.spec.id : message.id;
      let failed = false;
      const onFail = (reason: string): void => {
        if (failed) return;
        failed = true;
        if (generation !== mine) return;
        const dead = driver;
        driver = null;
        backend = 'none';
        if (dead !== null) void dead.close();
        host.post({ op: 'sink-failed', backend: id, reason });
      };
      let sink: OpenSink;
      try {
        if ('spec' in message) sink = sinks.open(message.spec, { onFail });
        else if (message.bridge === 'clip') sink = bridgeClip(message.extras === true);
        else sink = bridgePcm(message.rate ?? 48_000, message.channels ?? 2);
      } catch (error) {
        onFail(String((error as Error).message));
        return;
      }
      if (failed) return;
      driver = sink.kind === 'pcm' ? streamDriver(sink, mine) : clipDriver(sink, mine);
      backend = id;
      driver.apply(0);
      host.post({ op: 'ready', backend, kind: sink.kind });
    };

    return {
      handle(message) {
        try {
          if (message.op === 'sink') openSink(message);
          else if (message.op === 'state') {
            st = { ...st, ...message.state, volume: { ...st.volume, ...(message.state.volume ?? {}) } };
            driver?.apply(message.fadeMs ?? 400);
          } else if (message.op === 'cue') {
            driver?.cue(message.id, { ...(message.volume !== undefined ? { volume: message.volume } : {}), ...(message.pan !== undefined ? { pan: message.pan } : {}), ...(message.pitch !== undefined ? { pitch: message.pitch } : {}) }, false);
          } else if (message.op === 'jingle') driver?.jingle(message.track);
          else if (message.op === 'tone') driver?.cue('alert.done', {}, true);
          else if (message.op === 'crash') {
            host.setImmediate(() => {
              throw new Error('audio engine: crash requested');
            });
          } else if (message.op === 'stop') {
            const old = driver;
            driver = null;
            generation++;
            void (old === null ? Promise.resolve() : old.close()).then(
              () => host.post({ op: 'stopped' }),
              () => host.post({ op: 'stopped' }),
            );
          }
        } catch (error) {
          log(`audio engine: ${String((message as { op?: unknown } | null)?.op)}: ${String((error as Error).stack ?? error)}`);
        }
      },
      close() {
        const old = driver;
        driver = null;
        generation++;
        return old === null ? Promise.resolve() : old.close();
      },
    };
  };

  return { create };
}
