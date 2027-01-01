/**
 * The AudioPort the hub and the games use (contract: src/engine/contracts/audio.ts), on the main
 * thread. It decides nothing about sound itself: it picks the sink (select.ts), starts the audio
 * worker, and forwards requests to it as messages. What it does do here, because it is cheap and
 * keeps the worker's queue short: the audio mode, the per-cue rate limits (which are also the
 * de-duplication: a cue asked for again inside its gap is dropped), and the bell.
 *
 * **Nothing here can break or slow the hub.** Every call returns at once. A cue is one `postMessage`
 * (no rendering, no I/O on this thread). The worker is unref'd, started from source text
 * (units/compose.ts) and watched: if it dies it is started again, with the state it had, twice at
 * most; after that the port is silent (alerts still ring the bell). A sink that fails is replaced by
 * the next candidate. `dispose()` stops the worker and never rejects.
 */

import { Worker } from 'node:worker_threads';

import type { AlertKind, AudioBus, AudioMode, AudioPort, AudioSink, AudioSinkProvider, AudioStatus, CueId, CueOptions, MusicTrackId } from '../engine/contracts/index.js';
import { ALERT_CUES, CUES, resolveCue } from './cues.js';
import { JINGLES, MOODS, TRACK_MOODS } from './moods.js';
import type { BuiltinSinkProvider } from './providers.js';
import { selectSinks, type AudioEnvironment, type SinkCandidate, type SinkSelection } from './select.js';
import { workerSource } from './units/compose.js';
import type { EngineInit, EngineMessage, EngineReply, EngineState, PackTrack } from './units/engine.js';
import type { OpenClipSink } from './units/sinks.js';

/** What the user sets (hub settings `audio`). Volumes are slider positions, 0..1. */
export interface AudioSettings {
  readonly master: number;
  readonly music: number;
  readonly effects: number;
  readonly muted: boolean;
  /** The pack when it is installed and has the track (else procedural), procedural only, or no music. */
  readonly musicSource: 'pack' | 'procedural' | 'off';
  /** Music stops while the hub window is not focused. */
  readonly quietUnfocused: boolean;
  /** Music steps back under a session alert. */
  readonly duckOnAlert: boolean;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = Object.freeze({ master: 0.8, music: 0.5, effects: 0.7, muted: false, musicSource: 'pack', quietUnfocused: true, duckOnAlert: true });

/** As much of a worker as the port uses (the tests pass their own). */
export interface AudioWorker {
  postMessage(message: EngineMessage): void;
  on(event: 'message', listener: (reply: EngineReply) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  terminate(): Promise<number>;
}

export interface AudioPortOptions {
  /** The audio sink registry's providers. */
  readonly providers: readonly AudioSinkProvider[];
  readonly environment: AudioEnvironment;
  readonly settings?: AudioSettings;
  /** Rings the terminal bell (the hub's raw channel). Absent: no bell. */
  readonly bell?: () => void;
  /** Where rendered music loops are kept between runs. */
  readonly cacheDir?: string;
  /** The installed music pack's loops by track id (pack.ts), or null. */
  readonly pack?: Readonly<Record<string, PackTrack>> | null;
  readonly log?: (message: string) => void;
  /** Milliseconds, for the rate limits (default `performance.now`). */
  readonly now?: () => number;
  /** Starts the audio worker (default: a worker thread running the engine). */
  readonly startWorker?: (init: EngineInit) => AudioWorker;
  /** Windows: how long after the last player failed to start over (default 30 s). */
  readonly startOverMs?: number;
}

/** The hub's audio port: the contract, plus what only the hub needs. */
export interface HubAudioPort extends AudioPort {
  /** Applies changed settings. */
  configure(settings: Partial<AudioSettings>): void;
  settings(): AudioSettings;
  /** Plays a jingle once over the music. */
  jingle(name: keyof typeof JINGLES): void;
  /** Plays the test tone, whatever the mode (`sudocade doctor audio-test`). False when there is no sink to play it. */
  testTone(): boolean;
  /** Called on every status change. */
  onStatus(listener: (status: AudioStatus) => void): () => void;
  /** Resolves once the sink is chosen and running, or it is settled that there is none. Never rejects. */
  whenReady(): Promise<void>;
  /** What was decided and why, once known. */
  selection(): SinkSelection | undefined;
}

const RANK: Readonly<Record<AudioMode, number>> = { off: 0, bell: 1, alerts: 2, sfx: 3, full: 4 };
const BELL_GAP_MS = 2000;
const MAX_RESTARTS = 2;
const MAX_ATTEMPTS = 2;
/**
 * Windows starts its player through PowerShell, which on a busy machine can take longer than a player
 * may: sound would then stay off until the hub is closed. So when none is left, start over this much
 * later, at most this often.
 */
const LATER_MS = 30_000;
const MAX_LATER = 10;
/** Cues prepared before any other: what a user hears in the first second. */
const HOT_CUES = ['nav.move', 'nav.page', 'nav.category', 'nav.section', 'ui.confirm', 'ui.back', 'ui.toggle'];

/** A slider position as a gain: squared, so the middle of the slider sounds like half. */
const gain = (position: number): number => {
  const v = position !== position ? 0 : Math.min(1, Math.max(0, position));
  return v * v;
};

/** Starts the engine on a worker thread (the default `startWorker`). */
export function startAudioThread(init: EngineInit): AudioWorker {
  const worker = new Worker(workerSource(), { eval: true, workerData: init, stdout: true, stderr: true });
  // Whatever the thread prints must never reach the terminal the hub draws on.
  worker.stdout.resume();
  worker.stderr.resume();
  // A hub that forgets dispose() still exits.
  worker.unref();
  return worker as unknown as AudioWorker;
}

/** Starts the audio port. Returns at once; the sink is chosen and opened in the background. */
export function createAudioPort(options: AudioPortOptions): HubAudioPort {
  const now = options.now ?? (() => performance.now());
  const log = (message: string): void => {
    try {
      options.log?.(message);
    } catch {
      // A broken logger is not audio's problem.
    }
  };
  let settings: AudioSettings = { ...DEFAULT_AUDIO_SETTINGS, ...(options.settings ?? {}) };
  let requested: AudioMode = 'full';
  let alertsVolume = 0.9;
  let focused = true;
  let paused = false;
  let ducked = false;
  let track: string | null = null;
  let selection: SinkSelection | undefined;
  let worker: AudioWorker | undefined;
  let backend = 'none';
  let available = false;
  let disposed = false;
  let restarts = 0;
  let current: SinkCandidate | undefined;
  let mainSink: AudioSink | undefined;
  let bellSink: AudioSink | undefined;
  let lastBell = -Infinity;
  let stopped: (() => void) | undefined;
  const attempts = new Map<string, number>();
  let startedOver = 0;
  const lastAt = new Map<string, number>();
  const listeners = new Set<(status: AudioStatus) => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let settle: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    settle = resolve;
  });

  const later = (fn: () => void, ms: number): void => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!disposed) fn();
    }, ms);
    timer.unref?.();
    timers.add(timer);
  };

  /** The mode asked for: what the hub set, capped by the environment and by mute. This is what the engine is told. */
  const wanted = (): AudioMode => {
    if (disposed || selection === undefined || settings.muted) return 'off';
    return RANK[requested] < RANK[selection.ceiling] ? requested : selection.ceiling;
  };
  /** The mode in force: the mode asked for, or the bell while there is no sink to play anything. */
  const mode = (): AudioMode => {
    const m = wanted();
    return m !== 'off' && !available ? 'bell' : m;
  };
  let status: AudioStatus = Object.freeze({ available: false, backend: 'none', mode: 'off' });
  const publish = (): void => {
    const m = mode();
    const latency = available ? current?.latencyMs : undefined;
    const next: AudioStatus = Object.freeze({ available, backend: available ? backend : m === 'bell' && (options.bell !== undefined || bellSink !== undefined) ? 'bell' : 'none', mode: m, ...(latency !== undefined ? { latencyMs: latency } : {}) });
    if (next.available === status.available && next.backend === status.backend && next.mode === status.mode && next.latencyMs === status.latencyMs) return;
    status = next;
    for (const listener of [...listeners]) {
      try {
        listener(status);
      } catch (error) {
        log(`audio: a status listener threw: ${String(error)}`);
      }
    }
  };

  const engineState = (): EngineState => ({
    volume: { master: gain(settings.master), music: gain(settings.music), effects: gain(settings.effects), alerts: alertsVolume },
    mode: wanted(),
    musicSource: settings.musicSource,
    quietUnfocused: settings.quietUnfocused,
    focused,
    paused,
    duck: ducked,
    duckAlerts: settings.duckOnAlert,
    track,
  });
  const send = (message: EngineMessage): void => {
    if (worker === undefined) return;
    try {
      worker.postMessage(message);
    } catch (error) {
      log(`audio: could not reach the worker: ${String(error)}`);
    }
  };
  const sync = (fadeMs?: number): void => {
    send({ op: 'state', state: engineState(), ...(fadeMs !== undefined ? { fadeMs } : {}) });
    publish();
  };

  const ring = (): void => {
    const t = now();
    if (t - lastBell < BELL_GAP_MS) return;
    lastBell = t;
    try {
      if (bellSink !== undefined && bellSink.kind === 'bell') bellSink.ring();
      else options.bell?.();
    } catch (error) {
      log(`audio: the bell failed: ${String(error)}`);
    }
  };

  /** Calls from the engine to a sink that lives on this thread (a plug-in provider's). */
  const bridge = (reply: Extract<EngineReply, { op: 'bridge' }>): void => {
    const sink = mainSink;
    if (sink === undefined) return;
    try {
      if (reply.call === 'close') {
        mainSink = undefined;
        void sink.close().catch(() => {});
      } else if (sink.kind === 'pcm') {
        if (reply.call === 'pcm') sink.write(reply.samples);
      } else if (sink.kind === 'clip') {
        const extras = sink as unknown as OpenClipSink;
        if (reply.call === 'preload') void sink.preload(new Map(reply.clips)).catch(() => {});
        else if (reply.call === 'play') sink.play(reply.id, reply.options);
        else if (reply.call === 'loop') {
          if (reply.volume !== undefined && typeof extras.loopAt === 'function') extras.loopAt(reply.id, reply.volume, reply.fadeMs ?? 300);
          else sink.loop(reply.id);
        } else if (reply.call === 'music-volume') extras.musicVolume?.(reply.volume, reply.fadeMs);
      }
    } catch (error) {
      log(`audio: sink ${current?.id ?? '?'} threw: ${String(error)}`);
      sinkFailed(current?.id ?? '?', String(error));
    }
  };

  const noSink = (): void => {
    available = false;
    backend = 'none';
    current = undefined;
    publish();
    settle();
  };

  const openSink = (candidate: SinkCandidate): void => {
    current = candidate;
    attempts.set(candidate.id, (attempts.get(candidate.id) ?? 0) + 1);
    const builtin = candidate.provider as BuiltinSinkProvider;
    if (typeof builtin.spec === 'function') {
      send({ op: 'sink', spec: builtin.spec() });
      return;
    }
    // A plug-in's sink is an object on this thread: the engine reaches it through messages.
    void Promise.resolve()
      .then(() => candidate.provider.open())
      .then(
        (sink) => {
          if (disposed || current !== candidate) {
            void sink.close().catch(() => {});
            return;
          }
          if (sink.kind === 'bell') {
            bellSink = sink;
            noSink();
            return;
          }
          mainSink = sink;
          if (sink.kind === 'pcm') send({ op: 'sink', bridge: 'pcm', id: candidate.id, rate: sink.format.sampleRate, channels: sink.format.channels });
          else send({ op: 'sink', bridge: 'clip', id: candidate.id, extras: typeof (sink as unknown as OpenClipSink).loopAt === 'function' });
        },
        (error: unknown) => sinkFailed(candidate.id, `could not open: ${error instanceof Error ? error.message : String(error)}`),
      );
  };

  const sinkFailed = (id: string, reason: string): void => {
    if (disposed) return;
    log(`audio: sink ${id} failed: ${reason}`);
    available = false;
    backend = 'none';
    const old = mainSink;
    mainSink = undefined;
    if (old !== undefined) void old.close().catch(() => {});
    publish();
    const candidates = selection?.candidates.filter((c) => c.ok && c.priority > 0 && c.id !== 'bell') ?? [];
    const pinned = (options.environment.env.SUDOCADE_AUDIO_BACKEND ?? '').trim();
    const pool = pinned === '' ? candidates : candidates.filter((c) => c.id === pinned);
    const at = pool.findIndex((c) => c.id === id);
    const again = at >= 0 && (attempts.get(id) ?? 0) < MAX_ATTEMPTS ? pool[at] : undefined;
    const next = again ?? pool.slice(at + 1).find((c) => (attempts.get(c.id) ?? 0) < MAX_ATTEMPTS);
    if (next === undefined) {
      log('audio: no sink left; alerts ring the bell');
      noSink();
      const first = pool[0];
      if (options.environment.platform === 'win32' && first !== undefined && startedOver < MAX_LATER) {
        startedOver++;
        later(() => {
          attempts.clear();
          openSink(first);
        }, options.startOverMs ?? LATER_MS);
      }
      return;
    }
    // A moment between tries: a player that dies at once is not started in a tight loop.
    later(() => openSink(next), again !== undefined ? 500 : 50);
  };

  const onReply = (from: AudioWorker, reply: EngineReply): void => {
    if (from !== worker) return;
    if (reply.op === 'ready') {
      available = true;
      backend = reply.backend;
      publish();
      settle();
    } else if (reply.op === 'sink-failed') sinkFailed(reply.backend, reply.reason);
    else if (reply.op === 'log') log(reply.message);
    else if (reply.op === 'bridge') bridge(reply);
    else if (reply.op === 'stopped') stopped?.();
  };

  const workerGone = (from: AudioWorker, why: string): void => {
    if (from !== worker || disposed) return;
    worker = undefined;
    available = false;
    backend = 'none';
    const old = mainSink;
    mainSink = undefined;
    if (old !== undefined) void old.close().catch(() => {});
    publish();
    log(`audio: the worker stopped (${why})`);
    void from.terminate().catch(() => {});
    if (restarts >= MAX_RESTARTS) {
      log('audio: giving up on sound for this run');
      current = undefined;
      settle();
      return;
    }
    restarts++;
    const candidate = current;
    later(() => {
      if (candidate !== undefined) startEngine(candidate);
    }, 200);
  };

  const startEngine = (candidate: SinkCandidate): void => {
    const init: EngineInit = { cues: CUES, moods: MOODS, trackMoods: TRACK_MOODS, pack: options.pack ?? null, cacheDir: options.cacheDir ?? null, hot: HOT_CUES, state: engineState() };
    let started: AudioWorker;
    try {
      started = (options.startWorker ?? startAudioThread)(init);
    } catch (error) {
      log(`audio: could not start the worker: ${String(error)}`);
      noSink();
      return;
    }
    worker = started;
    started.on('message', (reply) => onReply(started, reply));
    started.on('error', (error) => workerGone(started, error.message));
    started.on('exit', (code) => workerGone(started, `exit ${code}`));
    openSink(candidate);
  };

  void selectSinks(options.providers, options.environment).then(
    (result) => {
      if (disposed) return;
      selection = result;
      if (result.chosen === undefined) {
        // No sink: maybe a plug-in's bell.
        const bell = result.candidates.find((c) => c.ok && (c.priority <= 0 || c.id === 'bell') && typeof (c.provider as BuiltinSinkProvider).spec !== 'function' && c.provider.id !== 'bell');
        if (bell !== undefined) {
          void bell.provider.open().then(
            (sink) => {
              if (sink.kind === 'bell' && !disposed) bellSink = sink;
              else void sink.close().catch(() => {});
            },
            () => {},
          );
        }
        noSink();
        return;
      }
      startEngine(result.chosen);
    },
    (error: unknown) => {
      log(`audio: selection failed: ${String(error)}`);
      selection = { ceiling: 'off', why: 'selection failed', candidates: [] };
      noSink();
    },
  );

  const port: HubAudioPort = {
    cue(id: CueId, cueOptions?: CueOptions) {
      const m = mode();
      if (m === 'off' || m === 'bell') return;
      const played = resolveCue(id, cueOptions?.fallback);
      if (played === undefined) return;
      const spec = CUES[played]!;
      if (m === 'alerts' && spec.bus !== 'alerts') return;
      const t = now();
      const last = lastAt.get(played);
      if (last !== undefined && t - last < spec.gapMs) return;
      lastAt.set(played, t);
      send({ op: 'cue', id: played, ...(cueOptions?.volume !== undefined ? { volume: cueOptions.volume } : {}), ...(cueOptions?.pan !== undefined ? { pan: cueOptions.pan } : {}), ...(cueOptions?.pitch !== undefined ? { pitch: cueOptions.pitch } : {}) });
    },
    music(next: MusicTrackId | null, musicOptions?: { readonly fadeMs?: number }) {
      if (next !== null && (Object.values(JINGLES) as string[]).includes(next)) {
        send({ op: 'jingle', track: next });
        return;
      }
      if (next === track) return;
      track = next;
      sync(musicOptions?.fadeMs);
    },
    alert(kind: AlertKind) {
      const m = mode();
      if (m === 'off') return;
      if (m === 'bell') ring();
      else port.cue(ALERT_CUES[kind]);
    },
    setVolume(bus: AudioBus, volume: number) {
      const v = volume !== volume ? 0 : Math.min(1, Math.max(0, volume));
      if (bus === 'alerts') alertsVolume = v;
      else settings = { ...settings, [bus]: v };
      sync();
    },
    setMode(next: AudioMode) {
      requested = next;
      sync();
    },
    duck(active: boolean) {
      if (ducked === active) return;
      ducked = active;
      sync();
    },
    pause(value: boolean) {
      if (paused === value) return;
      paused = value;
      sync();
    },
    focus(value: boolean) {
      if (focused === value) return;
      focused = value;
      sync();
    },
    get status() {
      return status;
    },
    configure(patch) {
      settings = { ...settings, ...patch };
      sync();
    },
    settings: () => settings,
    jingle(name) {
      if (mode() !== 'full') return;
      const t = now();
      const last = lastAt.get(JINGLES[name]);
      if (last !== undefined && t - last < 1000) return;
      lastAt.set(JINGLES[name], t);
      send({ op: 'jingle', track: JINGLES[name] });
    },
    testTone() {
      if (!available) return false;
      send({ op: 'tone' });
      return true;
    },
    onStatus(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    whenReady: () => ready,
    selection: () => selection,
    async dispose() {
      if (disposed) return;
      const last = worker;
      const sink = mainSink;
      const bell = bellSink;
      if (last !== undefined) {
        const done = new Promise<void>((resolve) => {
          stopped = resolve;
          const timer = setTimeout(resolve, 600);
          timer.unref?.();
        });
        send({ op: 'stop' });
        await done;
      }
      disposed = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      worker = undefined;
      mainSink = undefined;
      bellSink = undefined;
      available = false;
      listeners.clear();
      settle();
      status = Object.freeze({ available: false, backend: 'none', mode: 'off' });
      try {
        await last?.terminate();
      } catch {
        // Already gone.
      }
      await sink?.close().catch(() => {});
      await bell?.close().catch(() => {});
    },
  };
  return port;
}
