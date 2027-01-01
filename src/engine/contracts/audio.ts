/**
 * Audio: the port the hub uses to make sound, and the sinks it plays through. Implemented in Phase 2
 * (report 08): a `worker_threads` engine (synth, mixer, 16 voices, limiter) feeding one long-lived OS
 * sink (a JXA AVAudioPlayer helper on macOS, `pw-cat` on Linux, PowerShell on Windows), falling back
 * to the bell.
 *
 * Games never hold an AudioPort: they emit `cue` and `music` GameEvents from `step`, and the game
 * host forwards them here (muted in previews, deduplicated under rollback). Callers emit **semantic**
 * cues and never block: every method is fire-and-forget and must cost nothing on the render path.
 * Until Phase 2 lands, `silentAudio()` stands in.
 */

/** Hub and UI cues (report 03 §4.6). */
export type HubCueId =
  | 'nav.move'
  | 'nav.page'
  | 'nav.category'
  | 'nav.section'
  | 'ui.confirm'
  | 'ui.back'
  | 'ui.error'
  | 'ui.favorite'
  | 'ui.unfavorite'
  | 'ui.toggle'
  | 'game.launch'
  | 'game.pause'
  | 'game.resume'
  | 'game.random'
  | 'alert.toast'
  | 'alert.done'
  | 'alert.attention'
  | 'alert.error'
  | 'progress.unlock'
  | 'progress.levelup'
  | 'mp.invite'
  | 'duck.quack';

/** The shared game SFX kit every game may use (report 08 §12). */
export type KitCueId =
  | 'sfx.jump'
  | 'sfx.land'
  | 'sfx.coin'
  | 'sfx.powerup'
  | 'sfx.hit'
  | 'sfx.hurt'
  | 'sfx.explode'
  | 'sfx.shoot'
  | 'sfx.laser'
  | 'sfx.step'
  | 'sfx.win'
  | 'sfx.lose'
  | 'sfx.highscore'
  | 'sfx.countdown';

/** A cue: a hub cue, a kit cue, or a game's own cue namespaced by its id (`cloud-hopper/flap`). */
export type CueId = HubCueId | KitCueId | `${string}/${string}`;

/** A music track: hub and genre loops, or a game's own track (`featherstorm/e1m1`). */
export type MusicTrackId = 'bgm.hub' | 'bgm.arcade' | 'bgm.calm' | 'bgm.action' | 'bgm.party' | 'bgm.lobby' | 'bgm.pause' | `${string}/${string}`;

/** Mixer buses. Every bus has its own volume; Master scales them all. */
export type AudioBus = 'master' | 'music' | 'effects' | 'alerts';

/**
 * How much sound the player wants (synthesis §3.9): everything, effects without music, alerts only,
 * the terminal bell for alerts, or nothing.
 */
export type AudioMode = 'full' | 'sfx' | 'alerts' | 'bell' | 'off';

/** The alert kinds the hub raises for agent sessions. */
export type AlertKind = 'done' | 'attention' | 'error';

/** Per-cue options. */
export interface CueOptions {
  /** 0..1 relative to the bus (default 1). */
  readonly volume?: number;
  /** -1 (left) .. 1 (right), default 0. */
  readonly pan?: number;
  /** Pitch shift in semitones (default 0), for variety on repeated cues. */
  readonly pitch?: number;
  /**
   * What to play instead when the engine has no patch for this cue (a game's namespaced cue before
   * its sounds exist): a kit or hub cue (GameEvents.cueFallbacks).
   */
  readonly fallback?: KitCueId | HubCueId;
}

/** What the audio engine is doing, for Settings › Sound and `sudocade doctor audio`. */
export interface AudioStatus {
  /** A sink is running and accepting cues. */
  readonly available: boolean;
  /** `AudioSinkProvider.id` of the sink in use ('jxa', 'pw-cat', 'pacat', 'pwsh', 'bell', …) or 'none'. */
  readonly backend: string;
  readonly mode: AudioMode;
  /** Estimated trigger-to-sound latency (gate: ≤50 ms), when measured. */
  readonly latencyMs?: number;
}

/**
 * The audio port. Music ducks automatically under cues and alerts (−9 dB, 30 ms attack, 400 ms
 * release); `duck()` adds an explicit hold for longer moments (a level-up banner).
 */
export interface AudioPort {
  /** Plays a cue (dropped silently when muted, rate-limited per cue). */
  cue(id: CueId, options?: CueOptions): void;
  /** Starts a track (crossfading from the current one), or stops music with `null`. */
  music(track: MusicTrackId | null, options?: { readonly fadeMs?: number }): void;
  /** Raises a session alert: a sound in full/sfx/alerts modes, the bell in bell mode. */
  alert(kind: AlertKind): void;
  /** Sets a bus volume, 0..1. */
  setVolume(bus: AudioBus, volume: number): void;
  /** Changes the audio mode. */
  setMode(mode: AudioMode): void;
  /** Holds music ducked while true. */
  duck(active: boolean): void;
  /** Muffles music while the game is paused. */
  pause(paused: boolean): void;
  /** Hub window focus; music can mute while unfocused (a setting). */
  focus(focused: boolean): void;
  readonly status: AudioStatus;
  /** Stops the engine and the sink. */
  dispose(): Promise<void>;
}

/** An AudioPort that does nothing: the default until Phase 2, and in tests, CI and SSH sessions. */
export function silentAudio(): AudioPort {
  const status: AudioStatus = Object.freeze({ available: false, backend: 'none', mode: 'off' as const });
  const noop = (): void => {};
  return Object.freeze({
    cue: noop,
    music: noop,
    alert: noop,
    setVolume: noop,
    setMode: noop,
    duck: noop,
    pause: noop,
    focus: noop,
    status,
    dispose: async (): Promise<void> => {},
  });
}

// ─── Sinks (pluggable, decision O11) ─────────────────────────────────────────────────────────────

/** PCM format of a streaming sink: signed 16-bit little-endian, interleaved. */
export interface PcmFormat {
  readonly sampleRate: 44_100 | 48_000;
  readonly channels: 1 | 2;
}

/**
 * A sink that takes a continuous PCM stream (`pw-cat`, `pacat`, `aplay`, a native helper): the
 * engine mixes everything itself, so cues, music and ducking all work.
 */
export interface PcmStreamSink {
  readonly kind: 'pcm';
  readonly format: PcmFormat;
  /**
   * Queues interleaved samples. Returns false when the sink's buffer is above its high-water mark;
   * the engine then waits for `onDrain` (it renders ahead about 40 ms, never more).
   */
  write(samples: Int16Array): boolean;
  /** Called once each time the buffer falls below its low-water mark after `write` returned false. */
  onDrain(listener: () => void): () => void;
  close(): Promise<void>;
}

/**
 * A sink that plays prepared clips (JXA AVAudioPlayer, PowerShell SoundPlayer): the engine renders
 * each cue to a WAV once and triggers it by id. No mixing of music under cues beyond what the OS does.
 */
export interface ClipSink {
  readonly kind: 'clip';
  /** Hands over rendered clips (RIFF WAV bytes) before they are played. */
  preload(clips: ReadonlyMap<string, Uint8Array>): Promise<void>;
  /** Plays a preloaded clip; unknown ids are ignored. */
  play(clipId: string, options?: CueOptions): void;
  /** Starts a looping clip as music, or stops it with null. */
  loop(clipId: string | null): void;
  close(): Promise<void>;
}

/** The last resort: BEL to the terminal (through the presenter's raw channel), alerts only. */
export interface BellSink {
  readonly kind: 'bell';
  ring(): void;
  close(): Promise<void>;
}

/** Any opened sink. */
export type AudioSink = PcmStreamSink | ClipSink | BellSink;

/** What a sink provider's probe found. Never plays a sound. */
export interface AudioSinkProbe {
  readonly ok: boolean;
  /** Why not, for `sudocade doctor audio` ("pw-cat not found on PATH"). */
  readonly reason?: string;
  /** Expected trigger-to-sound latency when known. */
  readonly latencyMs?: number;
}

/**
 * A way to make sound on some platforms, registered in the audio sink registry (registry.ts). The
 * engine probes providers for the current platform by descending `priority` and opens the first
 * that works; the bell provider (priority 0) always works.
 */
export interface AudioSinkProvider {
  /** Shown as `AudioStatus.backend`. */
  readonly id: string;
  /** `process.platform` values it can run on; all when absent. */
  readonly platforms?: readonly string[];
  /** Higher is tried first. Built-ins use 10–100; the bell is 0. */
  readonly priority: number;
  probe(): Promise<AudioSinkProbe>;
  open(): Promise<AudioSink>;
}
