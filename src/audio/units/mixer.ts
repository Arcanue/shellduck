/**
 * The mixer: sixteen one-shot voices for cues, a music bus (the sequencer or a PCM loop, crossfaded,
 * with a jingle over it), three bus volumes under a master, ducking, the pause muffle and the limiter.
 *
 * It renders blocks of interleaved stereo floats and knows no clock: what comes out depends only on
 * the calls made and the frames rendered between them, so the golden tests are sample-exact.
 *
 * - **Voices.** A cue is a mono clip rendered ahead (dsp.renderPatch) and played with a gain, a pan
 *   and an optional pitch. When all sixteen are busy the newcomer takes the voice of the least
 *   important cue (the oldest among equals) unless it is itself less important than all of them; the
 *   voice it takes fades out over two milliseconds instead of stopping dead.
 * - **Music** ducks under alerts and the cues marked as big moments (−9 dB, about 30 ms down and
 *   400 ms back up), under `duck(true)` for as long as it is held, and under a jingle. Paused, it
 *   drops 12 dB and loses its highs (a 1.2 kHz low-pass), moving there in about 150 ms.
 * - **Gains never step**: every volume moves in a ramp over the block.
 *
 * A unit (see units/compose.ts): self-contained, built on `dsp` and `music`.
 */

import type { DspLib } from './dsp.js';
import type { MoodSpec, MusicLib } from './music.js';

/** How a clip is played. */
export interface ClipInfo {
  readonly bus: 'effects' | 'alerts';
  /** 0..3: who keeps a voice when all are busy. */
  readonly priority: number;
  /** Music ducks while it sounds. */
  readonly duck?: boolean;
}

export interface VoiceOptions {
  /** 0..1 (default 1). */
  readonly volume?: number;
  /** -1..1 (default 0). */
  readonly pan?: number;
  /** Semitones (default 0). */
  readonly pitch?: number;
  /** Whether music ducks under this play (default: the clip's own setting). */
  readonly duck?: boolean;
}

/** What the music bus can play. */
export type MusicSource =
  | { readonly kind: 'mood'; readonly mood: MoodSpec; readonly period?: number }
  /** Interleaved 16-bit samples at the mixer's rate. */
  | { readonly kind: 'pcm'; readonly data: Int16Array; readonly channels: number; readonly loop: boolean; readonly gain?: number };

export type MixerBus = 'master' | 'music' | 'effects' | 'alerts';

export interface MixerOptions {
  readonly rate: number;
  /** One-shot voices (default 16). */
  readonly voices?: number;
}

export interface Mixer {
  readonly rate: number;
  /** Frames the output is late by (the limiter's look-ahead). */
  readonly latency: number;
  setClip(id: string, pcm: Float32Array, info: ClipInfo): void;
  hasClip(id: string): boolean;
  /** Starts a cue. False when it has no clip or no voice was free for it. */
  play(id: string, options?: VoiceOptions): boolean;
  /** Crossfades to `source` over `fadeMs` (default 400), or fades the music out with `null`. */
  music(source: MusicSource | null, fadeMs?: number): void;
  /** Plays `source` once over the music, which ducks under it. */
  jingle(source: MusicSource): void;
  setVolume(bus: MixerBus, volume: number): void;
  /** Which buses sound at all (the audio mode). */
  setEnabled(bus: 'music' | 'effects' | 'alerts', enabled: boolean): void;
  duck(active: boolean): void;
  pause(paused: boolean): void;
  /** Writes the next `frames` stereo frames to `out` (interleaved; it is overwritten). */
  render(out: Float32Array, frames: number): void;
  /** Nothing sounds and nothing is on its way out: the next blocks are zeros. */
  silent(): boolean;
  /** Voices in use (for tests and doctor). */
  activeVoices(): number;
  /** Music is playing or fading. */
  musicActive(): boolean;
  /** Stops every voice and the music at once (the limiter's tail still plays out). */
  stop(): void;
}

export interface MixerLib {
  createMixer(options: MixerOptions): Mixer;
}

/** Builds the mixer library. Self-contained: see the file comment. */
export function mixerUnit(dsp: DspLib, music: MusicLib): MixerLib {
  const FADE = 96;
  const DUCK_GAIN = 0.3548; // −9 dB
  const PAUSE_GAIN = 0.2512; // −12 dB
  const JINGLE_DUCK = 0.22;

  interface Clip {
    readonly pcm: Float32Array;
    readonly bus: number;
    readonly priority: number;
    readonly duck: boolean;
  }
  interface Voice {
    clip: Clip | null;
    pos: number;
    step: number;
    gl: number;
    gr: number;
    /** Frames left of a fade-out (0: none). */
    fade: number;
    order: number;
    duck: boolean;
  }
  interface Player {
    /** Mixes its next frames into `out` at unit gain. False when it has ended. */
    read(out: Float32Array, frames: number): boolean;
  }
  interface Slot {
    player: Player | null;
    gain: number;
    target: number;
    /** Gain change per frame while fading. */
    slope: number;
  }

  const createMixer = (options: MixerOptions): Mixer => {
    const rate = options.rate;
    const count = Math.max(1, options.voices ?? 16);
    const clips = new Map<string, Clip>();
    const voices: Voice[] = [];
    // The last four take over a voice that was stolen while it fades.
    for (let i = 0; i < count + 4; i++) voices.push({ clip: null, pos: 0, step: 1, gl: 0, gr: 0, fade: 0, order: 0, duck: false });
    const limiter = dsp.createLimiter({ rate });
    let order = 0;
    let capacity = 0;
    let musicBuf = new Float32Array(0);
    let fxBuf = new Float32Array(0);
    let alertBuf = new Float32Array(0);
    let scratch = new Float32Array(0);
    const slots: Slot[] = [
      { player: null, gain: 0, target: 0, slope: 0 },
      { player: null, gain: 0, target: 0, slope: 0 },
    ];
    let current = 0;
    let jinglePlayer: Player | null = null;
    const volume = { master: 1, music: 1, effects: 1, alerts: 1 };
    const enabled = { music: true, effects: true, alerts: true };
    // Smoothed gains, as they stood at the end of the last block.
    let gMaster = 1;
    let gMusic = 1;
    let gFx = 1;
    let gAlert = 1;
    let musicWas = false;
    let duckHeld = false;
    let duckNow = 1;
    let paused = false;
    let pauseNow = 0;
    let lpL1 = 0;
    let lpL2 = 0;
    let lpR1 = 0;
    let lpR2 = 0;
    /** Frames of limiter tail still to flush after the last sound. */
    let tail = 0;
    const lpCoef = 1 - dsp.exp((-6.283185307179586 * 1200) / rate);
    const duckDown = 1 - dsp.exp(-1 / ((30 * rate) / 1000 / 3));
    const duckUp = 1 - dsp.exp(-1 / ((400 * rate) / 1000 / 3));
    const pauseRate = 1 - dsp.exp(-1 / ((150 * rate) / 1000 / 3));

    const ensure = (frames: number): void => {
      if (frames <= capacity) return;
      capacity = frames;
      musicBuf = new Float32Array(frames * 2);
      fxBuf = new Float32Array(frames * 2);
      alertBuf = new Float32Array(frames * 2);
      scratch = new Float32Array(frames * 2);
    };

    const playerOf = (source: MusicSource, once: boolean): Player => {
      if (source.kind === 'mood') {
        const mood = once ? { ...source.mood, loop: false } : source.mood;
        const seq = music.createSequencer(mood, { rate, period: source.period ?? 0 });
        return { read: (out, frames) => seq.render(out, frames) };
      }
      const data = source.data;
      const channels = source.channels >= 2 ? 2 : 1;
      const total = Math.floor(data.length / channels);
      const loop = source.loop && !once;
      const gain = (source.gain ?? 1) / 32768;
      let at = 0;
      return {
        read(out, frames) {
          if (total === 0) return false;
          for (let i = 0; i < frames; i++) {
            if (at >= total) {
              if (!loop) return false;
              at = 0;
            }
            const l = data[at * channels]! * gain;
            const r = channels === 2 ? data[at * channels + 1]! * gain : l;
            out[i * 2] = out[i * 2]! + l;
            out[i * 2 + 1] = out[i * 2 + 1]! + r;
            at++;
          }
          return loop || at < total;
        },
      };
    };

    const startVoice = (v: Voice, clip: Clip, o: VoiceOptions | undefined): void => {
      const vol = Math.min(1, Math.max(0, o?.volume ?? 1));
      const pan = Math.min(1, Math.max(-1, o?.pan ?? 0));
      const pitch = o?.pitch ?? 0;
      v.clip = clip;
      v.pos = 0;
      v.step = pitch === 0 ? 1 : dsp.semitones(Math.min(24, Math.max(-24, pitch)));
      v.gl = vol * (pan > 0 ? 1 - pan : 1);
      v.gr = vol * (pan < 0 ? 1 + pan : 1);
      v.fade = 0;
      v.order = ++order;
      v.duck = o?.duck ?? clip.duck;
    };

    const mixVoice = (v: Voice, frames: number): void => {
      const clip = v.clip!;
      const pcm = clip.pcm;
      const out = clip.bus === 1 ? alertBuf : fxBuf;
      const last = pcm.length - 1;
      let pos = v.pos;
      for (let i = 0; i < frames; i++) {
        const k = Math.floor(pos);
        if (k >= last) {
          v.clip = null;
          break;
        }
        const a = pcm[k]!;
        let s = v.step === 1 ? a : a + (pcm[k + 1]! - a) * (pos - k);
        if (v.fade > 0) {
          s *= v.fade / FADE;
          if (--v.fade === 0) {
            v.clip = null;
            out[i * 2] = out[i * 2]! + s * v.gl;
            out[i * 2 + 1] = out[i * 2 + 1]! + s * v.gr;
            break;
          }
        }
        out[i * 2] = out[i * 2]! + s * v.gl;
        out[i * 2 + 1] = out[i * 2 + 1]! + s * v.gr;
        pos += v.step;
      }
      v.pos = pos;
    };

    /** `buf` times a gain that moves from `from` to `to` over the block, added to `out`. */
    const addRamp = (out: Float32Array, buf: Float32Array, frames: number, from: number, to: number): void => {
      if (from === 0 && to === 0) return;
      const step = (to - from) / frames;
      let g = from;
      for (let i = 0; i < frames; i++) {
        g += step;
        out[i * 2] = out[i * 2]! + buf[i * 2]! * g;
        out[i * 2 + 1] = out[i * 2 + 1]! + buf[i * 2 + 1]! * g;
      }
    };

    const anyVoice = (): boolean => {
      for (const v of voices) if (v.clip !== null) return true;
      return false;
    };
    const musicActive = (): boolean => slots[0]!.player !== null || slots[1]!.player !== null || jinglePlayer !== null;

    return {
      rate,
      latency: limiter.latency,
      setClip(id, pcm, info) {
        clips.set(id, { pcm, bus: info.bus === 'alerts' ? 1 : 0, priority: info.priority, duck: info.duck === true });
      },
      hasClip: (id) => clips.has(id),
      play(id, o) {
        const clip = clips.get(id);
        if (clip === undefined || clip.pcm.length < 2) return false;
        if (!(clip.bus === 1 ? enabled.alerts : enabled.effects)) return false;
        let free: Voice | undefined;
        for (let i = 0; i < count; i++) {
          if (voices[i]!.clip === null) {
            free = voices[i]!;
            break;
          }
        }
        if (free === undefined) {
          // Take the voice of the least important cue, the oldest among equals.
          let victim = voices[0]!;
          for (let i = 1; i < count; i++) {
            const v = voices[i]!;
            if (v.clip!.priority < victim.clip!.priority || (v.clip!.priority === victim.clip!.priority && v.order < victim.order)) victim = v;
          }
          if (victim.clip!.priority > clip.priority) return false;
          for (let i = count; i < voices.length; i++) {
            const spare = voices[i]!;
            if (spare.clip === null) {
              spare.clip = victim.clip;
              spare.pos = victim.pos;
              spare.step = victim.step;
              spare.gl = victim.gl;
              spare.gr = victim.gr;
              spare.fade = FADE;
              spare.order = victim.order;
              spare.duck = victim.duck;
              break;
            }
          }
          free = victim;
        }
        startVoice(free, clip, o);
        return true;
      },
      music(source, fadeMs = 400) {
        const frames = Math.max(1, Math.floor((Math.max(0, fadeMs) * rate) / 1000));
        const old = slots[current]!;
        const next = slots[1 - current]!;
        // Whatever was still fading out in the other slot stops now: two songs at most.
        next.player = null;
        next.gain = 0;
        old.target = 0;
        old.slope = old.player !== null ? -old.gain / frames : 0;
        if (source === null) return;
        next.player = playerOf(source, false);
        // The first song starts at once; later ones fade in as the old one fades out.
        next.gain = old.player === null ? 1 : 0;
        next.target = 1;
        next.slope = 1 / frames;
        current = 1 - current;
      },
      jingle(source) {
        jinglePlayer = playerOf(source, true);
      },
      setVolume(bus, value) {
        volume[bus] = value !== value ? 0 : Math.min(1, Math.max(0, value));
      },
      setEnabled(bus, on) {
        enabled[bus] = on;
        if (on) return;
        if (bus === 'music') return;
        const index = bus === 'alerts' ? 1 : 0;
        for (const v of voices) if (v.clip !== null && v.clip.bus === index && v.fade === 0) v.fade = FADE;
      },
      duck(active) {
        duckHeld = active;
      },
      pause(value) {
        paused = value;
      },
      render(out, frames) {
        const tMaster = volume.master;
        const tFx = enabled.effects ? volume.effects : 0;
        const tAlert = enabled.alerts ? volume.alerts : 0;
        if (!anyVoice() && !musicActive() && tail === 0) {
          out.fill(0, 0, frames * 2);
          gMaster = tMaster;
          gFx = tFx;
          gAlert = tAlert;
          musicWas = false;
          return;
        }
        ensure(frames);
        musicBuf.fill(0, 0, frames * 2);
        fxBuf.fill(0, 0, frames * 2);
        alertBuf.fill(0, 0, frames * 2);

        // Music: the two crossfading slots, then the jingle.
        for (const slot of slots) {
          if (slot.player === null) continue;
          scratch.fill(0, 0, frames * 2);
          const more = slot.player.read(scratch, frames);
          let g = slot.gain;
          for (let i = 0; i < frames; i++) {
            if (g !== slot.target) {
              g += slot.slope;
              if ((slot.slope > 0 && g > slot.target) || (slot.slope < 0 && g < slot.target) || slot.slope === 0) g = slot.target;
            }
            musicBuf[i * 2] = musicBuf[i * 2]! + scratch[i * 2]! * g;
            musicBuf[i * 2 + 1] = musicBuf[i * 2 + 1]! + scratch[i * 2 + 1]! * g;
          }
          slot.gain = g;
          if (!more || (g === 0 && slot.target === 0)) slot.player = null;
        }

        // Does anything hold the music down in this block?
        let ducking = duckHeld;
        for (const v of voices) if (v.clip !== null && v.duck) ducking = true;
        const duckTarget = jinglePlayer !== null ? JINGLE_DUCK : ducking ? DUCK_GAIN : 1;
        const duckCoef = duckTarget < duckNow ? duckDown : duckUp;
        const pauseTarget = paused ? 1 : 0;
        const tMusic = enabled.music ? volume.music : 0;
        // Music that starts now starts at its volume: only a change while it plays is a ramp.
        if (!musicWas) gMusic = tMusic;
        musicWas = musicActive();
        const musicStep = (tMusic - gMusic) / frames;
        let gm = gMusic;
        for (let i = 0; i < frames; i++) {
          duckNow += (duckTarget - duckNow) * duckCoef;
          pauseNow += (pauseTarget - pauseNow) * pauseRate;
          gm += musicStep;
          let l = musicBuf[i * 2]!;
          let r = musicBuf[i * 2 + 1]!;
          if (pauseNow > 0.0005) {
            // Two one-pole low-passes in a row, mixed in by how far the pause has come.
            lpL1 += (l - lpL1) * lpCoef;
            lpL2 += (lpL1 - lpL2) * lpCoef;
            lpR1 += (r - lpR1) * lpCoef;
            lpR2 += (lpR1 - lpR2) * lpCoef;
            const wet = pauseNow;
            l = (l + (lpL2 - l) * wet) * (1 + (PAUSE_GAIN - 1) * wet);
            r = (r + (lpR2 - r) * wet) * (1 + (PAUSE_GAIN - 1) * wet);
          } else {
            lpL1 = lpL2 = l;
            lpR1 = lpR2 = r;
          }
          const g = gm * duckNow;
          musicBuf[i * 2] = l * g;
          musicBuf[i * 2 + 1] = r * g;
        }
        gMusic = tMusic;
        if (duckNow > 0.99999 && duckTarget === 1) duckNow = 1;
        if (pauseNow < 0.0005 && pauseTarget === 0) pauseNow = 0;

        if (jinglePlayer !== null) {
          scratch.fill(0, 0, frames * 2);
          const more = jinglePlayer.read(scratch, frames);
          const g = tMusic;
          for (let i = 0; i < frames * 2; i++) musicBuf[i] = musicBuf[i]! + scratch[i]! * g;
          if (!more) jinglePlayer = null;
        }

        for (const v of voices) if (v.clip !== null) mixVoice(v, frames);

        out.fill(0, 0, frames * 2);
        addRamp(out, musicBuf, frames, 1, 1);
        addRamp(out, fxBuf, frames, gFx, tFx);
        addRamp(out, alertBuf, frames, gAlert, tAlert);
        gFx = tFx;
        gAlert = tAlert;
        const masterStep = (tMaster - gMaster) / frames;
        let g = gMaster;
        for (let i = 0; i < frames; i++) {
          g += masterStep;
          out[i * 2] = out[i * 2]! * g;
          out[i * 2 + 1] = out[i * 2 + 1]! * g;
        }
        gMaster = tMaster;
        limiter.process(out, frames);
        // After the last sound the limiter still holds its look-ahead: flush it before going silent.
        if (anyVoice() || musicActive()) tail = limiter.latency + 1;
        else {
          tail = Math.max(0, tail - frames);
          // Going silent: the next sound meets a limiter at rest, however long the silence lasts.
          if (tail === 0) limiter.reset();
        }
      },
      silent: () => !anyVoice() && !musicActive() && tail === 0,
      activeVoices() {
        let n = 0;
        for (let i = 0; i < count; i++) if (voices[i]!.clip !== null) n++;
        return n;
      },
      musicActive,
      stop() {
        for (const v of voices) v.clip = null;
        slots[0]!.player = null;
        slots[1]!.player = null;
        jinglePlayer = null;
      },
    };
  };

  return { createMixer };
}
