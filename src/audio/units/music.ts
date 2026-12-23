/**
 * The procedural music: a small chiptune sequencer (lead with an echo, arpeggio, bass, kick, snare,
 * hat) that writes a mood's song from a seed, bar by bar, and renders it as it goes.
 *
 * - **A mood is data** (`MoodSpec`, src/audio/moods.ts): tempo, scale, a chord per bar, and for each
 *   section its rhythm cells and patterns. The melody is written by a seeded walk over the scale that
 *   lands on chord tones on the strong beats; a bar's motif depends on its section and its place in
 *   the phrase, so a theme comes back, and a share of the bars is rewritten on every pass (`vary`),
 *   so one pass is never the last one note for note.
 * - **Exact and periodic.** Every note is placed on a sample computed from its step, starts its
 *   oscillator at phase zero and seeds its own noise, and the tracks are mixed in a fixed order: the
 *   output depends on nothing but the song position. With `period` passes the stream repeats exactly
 *   every `period × cycleFrames` frames, tails included, which is what makes a rendered loop seamless
 *   (`renderLoop`). Block sizes do not change a sample.
 * - **No clock, no allocation while rendering** (the events of a pass are written at its first frame).
 *
 * A unit (see units/compose.ts): self-contained, built on `dsp`. No `Math.sin`/`exp`/`pow`: see dsp.ts.
 */

import type { DspLib } from './dsp.js';

/** A melodic voice of a mood. */
export interface MusicVoice {
  readonly wave: 'pulse' | 'tri' | 'saw';
  /** Pulse width (default 0.5). */
  readonly duty?: number;
  /** Level, 0..1. */
  readonly v: number;
  /** -1 (left) .. 1 (right); default 0. */
  readonly pan?: number;
  /** Attack in ms (default 3). */
  readonly a?: number;
  /** How far the level falls over a note: to exp(-c) at its end (default 0.6). */
  readonly c?: number;
  /** Release in ms (default 40). */
  readonly r?: number;
  /** The share of a note's steps that sounds (default 0.85). */
  readonly gate?: number;
  /** Vibrato on notes longer than `after` ms: rate in Hz, depth in semitones. */
  readonly vib?: readonly [rate: number, depth: number, after: number];
}

/** What a section of a song plays. Patterns are one character per step of a bar. */
export interface MusicSection {
  /** Lead rhythm cells: `x` a note starts, `-` it holds, `.` rest. One is picked per bar. */
  readonly rhythms?: readonly string[];
  /** Cells for the last bar of a four-bar phrase (default: `rhythms`). */
  readonly ends?: readonly string[];
  /** Lead octave shift (default 0). */
  readonly octave?: number;
  /** Arpeggio patterns: a digit is a scale step above the chord root (0 root, 2 third, 4 fifth, 7 octave), `.` rest. One is picked per phrase. */
  readonly arps?: readonly string[];
  /** Bass pattern: digits as in `arps`, `-` hold, `.` rest. */
  readonly bass?: string;
  /** Drums: `x` a hit, `o` a soft kick or snare, or an open hat. */
  readonly kick?: string;
  readonly snare?: string;
  readonly hat?: string;
  /** The snare of the last bar of every eight (a fill). */
  readonly fill?: string;
}

/** A mood: everything the sequencer needs to write and play its song. Plain data (it crosses to the worker). */
export interface MoodSpec {
  readonly id: string;
  readonly bpm: number;
  /** Steps in a bar (default 16: four beats of sixteenths; 12 for 3/4). */
  readonly steps?: number;
  /** MIDI note of the tonic (60 = C4). */
  readonly root: number;
  /** The seven semitone offsets of the scale. */
  readonly scale: readonly number[];
  /** One entry per bar: a section letter and the chord's scale degree, e.g. `A0`, `B4`. */
  readonly bars: readonly string[];
  readonly sections: Readonly<Record<string, MusicSection>>;
  readonly seed: number;
  /** The share of bars rewritten on each pass, 0..1 (default 0.3). */
  readonly vary?: number;
  /** How late the off sixteenths are, as a share of a step (default 0). */
  readonly swing?: number;
  readonly lead: MusicVoice;
  readonly arp: MusicVoice;
  readonly bass: MusicVoice;
  /** The lead again, `steps` later at `level` times its volume, on the other side. */
  readonly echo?: { readonly steps: number; readonly level: number };
  /** Drum levels (default 1). */
  readonly drums?: number;
  /** Overall gain (default 1). */
  readonly gain?: number;
  /** False for a jingle: it plays once. */
  readonly loop: boolean;
  /** A written melody, per bar: `[step, scale steps above the chord root, length in steps]`. A bar listed here is not generated. */
  readonly tune?: readonly (readonly (readonly [number, number, number])[] | null)[];
}

/** A note of a pass, for tests and tools. */
export interface MusicNote {
  /** 0 lead, 1 echo, 2 arp, 3 bass, 4 kick, 5 snare, 6 hat. */
  readonly track: number;
  /** Frames from the start of the pass. */
  readonly at: number;
  readonly bar: number;
  readonly step: number;
  /** MIDI note (drums: 0). */
  readonly midi: number;
  /** Gate length in frames. */
  readonly frames: number;
}

export interface SequencerOptions {
  readonly rate: number;
  /** Passes after which the song repeats exactly; 0 (default): every pass is new. */
  readonly period?: number;
  /** The pass to start with (default 0). */
  readonly startPass?: number;
  /** Frames into the first pass to start at: notes that began before it are not played (default 0). For `renderLoop`: -1 warms up on a whole pass instead of its end. */
  readonly startFrame?: number;
}

export interface Sequencer {
  readonly rate: number;
  /** Frames of one pass through the bars. */
  readonly cycleFrames: number;
  /** Mixes the next `frames` stereo frames into `out` (interleaved, from frame `offset`), times `gain`. False once a jingle has ended. */
  render(out: Float32Array, frames: number, offset?: number, gain?: number): boolean;
  /** Frames rendered so far. */
  position(): number;
  /** A jingle that has played out. */
  ended(): boolean;
}

/** A loop being rendered a piece at a time (so the thread that renders it stays responsive). */
export interface LoopJob {
  /** Renders up to `frames` more frames. True when the loop is complete. */
  step(frames: number): boolean;
  /** The loop (complete once `step` returned true). */
  result(): Float32Array;
}

export interface MusicLib {
  createSequencer(mood: MoodSpec, options: SequencerOptions): Sequencer;
  /** The notes of pass `pass` (as `createSequencer` with the same options would play them). */
  notes(mood: MoodSpec, options: SequencerOptions, pass: number): MusicNote[];
  /**
   * One period as interleaved stereo floats that loops without a seam: what a looping player needs.
   * The tails that ring over the end are those of the period before, so the last frame runs into the
   * first. A jingle is rendered once, to its last sounding frame.
   */
  renderLoop(mood: MoodSpec, options: SequencerOptions): Float32Array;
  /** `renderLoop`, a piece at a time. */
  loopJob(mood: MoodSpec, options: SequencerOptions): LoopJob;
}

/** Builds the music library. Self-contained: see the file comment. */
export function musicUnit(dsp: DspLib): MusicLib {
  const TRACKS = 7;
  const LEAD = 0;
  const ECHO = 1;
  const ARP = 2;
  const BASS = 3;
  const KICK = 4;
  const SNARE = 5;
  const HAT = 6;
  const CUT = 96;
  /** No note sounds longer than this many seconds, release included (renderLoop's warm-up relies on it). */
  const MAX_NOTE_S = 3;

  const hash = (a: number, b: number, c: number): number => {
    let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 15) ^ Math.imul(b + 0x7f4a7c15, 0x27d4eb2f), 0xc2b2ae35);
    h = Math.imul(h ^ (h >>> 13) ^ Math.imul(c + 0x165667b1, 0x9e3779b1), 0x85ebca6b);
    return (h ^ (h >>> 16)) >>> 0;
  };

  const blep = (t: number, dt: number): number => {
    if (t < dt) {
      const x = t / dt;
      return x + x - x * x - 1;
    }
    if (t > 1 - dt) {
      const x = (t - 1) / dt;
      return x * x + x + x + 1;
    }
    return 0;
  };

  interface Event {
    at: number;
    track: number;
    bar: number;
    step: number;
    midi: number;
    frames: number;
    level: number;
    soft: boolean;
    seed: number;
  }

  interface Voice {
    on: boolean;
    /** 0 pulse, 1 triangle, 2 saw, 3 sine (kick), 4 noise, 5 noise through a difference (hat). */
    wave: number;
    phase: number;
    dt: number;
    baseDt: number;
    dtMul: number;
    dtMin: number;
    duty: number;
    age: number;
    attack: number;
    gate: number;
    rel: number;
    env: number;
    envMul: number;
    cut: number;
    gl: number;
    gr: number;
    noise: number;
    value: number;
    last: number;
    vibRate: number;
    vibDepth: number;
    vibAfter: number;
    /** A second, pitched part of the snare. */
    tone: number;
    toneDt: number;
  }

  const newVoice = (): Voice => ({ on: false, wave: 0, phase: 0, dt: 0, baseDt: 0, dtMul: 1, dtMin: 0, duty: 0.5, age: 0, attack: 1, gate: 1, rel: 1, env: 1, envMul: 1, cut: 0, gl: 0, gr: 0, noise: 1, value: 0, last: 0, vibRate: 0, vibDepth: 0, vibAfter: 0, tone: 0, toneDt: 0 });

  const renderVoice = (v: Voice, out: Float32Array, o: number, n: number): void => {
    let phase = v.phase;
    let dt = v.dt;
    let env = v.env;
    let age = v.age;
    let cut = v.cut;
    const wave = v.wave;
    const duty = v.duty;
    for (let i = 0; i < n; i++) {
      let s: number;
      if (wave === 0) {
        let p2 = phase + 1 - duty;
        if (p2 >= 1) p2 -= 1;
        s = (phase < duty ? 1 : -1) + blep(phase, dt) - blep(p2, dt);
      } else if (wave === 1) s = phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase;
      else if (wave === 2) s = 2 * phase - 1 - blep(phase, dt);
      else if (wave === 3) s = dsp.sinTurn(phase);
      else if (wave === 4) s = v.value + v.tone * dsp.sinTurn(age * v.toneDt);
      else {
        s = (v.value - v.last) * 0.5;
        v.last = v.value;
      }
      phase += dt;
      if (phase >= 1) {
        phase -= Math.floor(phase);
        if (wave >= 4) {
          let x = v.noise;
          x ^= x << 13;
          x ^= x >>> 17;
          x ^= x << 5;
          v.noise = x;
          v.value = (x >>> 0) / 2147483648 - 1;
        }
      }
      if (v.dtMul !== 1) {
        dt *= v.dtMul;
        if (dt < v.dtMin) dt = v.dtMin;
      } else if (v.vibDepth !== 0 && age >= v.vibAfter && (age & 31) === 0) dt = v.baseDt * (1 + v.vibDepth * dsp.sinTurn((age - v.vibAfter) * v.vibRate));
      let a = age < v.attack ? (age + 1) / v.attack : 1;
      a *= env;
      env *= v.envMul;
      if (age >= v.gate) {
        const k = age - v.gate;
        if (k >= v.rel) {
          v.on = false;
          break;
        }
        a *= 1 - (k + 1) / v.rel;
      }
      if (cut > 0) {
        a *= cut / CUT;
        cut--;
        if (cut === 0) v.on = false;
      }
      age++;
      const x = s * a;
      out[o + i * 2] = out[o + i * 2]! + x * v.gl;
      out[o + i * 2 + 1] = out[o + i * 2 + 1]! + x * v.gr;
      if (!v.on) break;
    }
    v.phase = phase;
    v.dt = dt;
    v.env = env;
    v.age = age;
    v.cut = cut;
  };

  /** What does not change from pass to pass. */
  const plan = (mood: MoodSpec, rate: number) => {
    const steps = mood.steps ?? 16;
    const stepFrames = (rate * 60) / mood.bpm / 4;
    const bars = mood.bars.length;
    const cycleFrames = Math.floor(bars * steps * stepFrames + 0.5);
    const swing = mood.swing ?? 0;
    /** The frame a step of the pass starts on. */
    const frameOf = (step: number): number => Math.floor((step + ((step & 1) === 1 ? swing : 0)) * stepFrames + 0.5);
    return { steps, stepFrames, bars, cycleFrames, frameOf };
  };

  const snap = (off: number): number => {
    const m = ((off % 7) + 7) % 7;
    if (m === 1 || m === 3 || m === 5) return off - 1;
    if (m === 6) return off + 1;
    return off;
  };

  /** The events of one pass, sorted by frame then track. `variation` picks the bars that are rewritten. */
  const write = (mood: MoodSpec, rate: number, variation: number): Event[] => {
    const { steps, bars, frameOf } = plan(mood, rate);
    const events: Event[] = [];
    const scale = mood.scale;
    const maxFrames = Math.floor(MAX_NOTE_S * rate) - Math.floor(0.3 * rate);
    const midiOf = (index: number, octave: number): number => {
      const oct = Math.floor(index / 7);
      return mood.root + 12 * (oct + octave) + scale[index - 7 * oct]!;
    };
    const vary = Math.floor((mood.vary ?? 0.3) * 1000);
    const push = (track: number, bar: number, step: number, midi: number, lengthSteps: number, gate: number, level: number, soft: boolean): void => {
      const first = bar * steps + step;
      const at = frameOf(first);
      const frames = Math.max(1, Math.min(maxFrames, Math.floor((frameOf(first + lengthSteps) - at) * gate)));
      events.push({ at, track, bar, step, midi, frames, level, soft, seed: hash(mood.seed, track * 4096 + bar, step) | 1 });
    };
    const lead = (bar: number, step: number, midi: number, lengthSteps: number): void => {
      push(LEAD, bar, step, midi, lengthSteps, mood.lead.gate ?? 0.85, 1, false);
      if (mood.echo !== undefined) {
        const s = bar * steps + step + mood.echo.steps;
        push(ECHO, Math.floor(s / steps), s % steps, midi, lengthSteps, mood.lead.gate ?? 0.85, mood.echo.level, false);
      }
    };
    for (let bar = 0; bar < bars; bar++) {
      const entry = mood.bars[bar]!;
      const letter = entry.charAt(0);
      const degree = Number(entry.slice(1)) || 0;
      const section = mood.sections[letter];
      if (section === undefined) continue;
      const phrase = bar % 4;
      const octave = section.octave ?? 0;

      // The lead: a written bar, or a walk over the scale.
      const written = mood.tune?.[bar];
      if (written !== undefined && written !== null) {
        for (const [step, off, length] of written) lead(bar, step, midiOf(degree + off, octave + 1), length);
      } else if (section.rhythms !== undefined && section.rhythms.length > 0) {
        const varied = hash(mood.seed ^ 0x51ed, variation, bar) % 1000 < vary;
        const r = dsp.rng(varied ? hash(mood.seed ^ 0xa11ce, variation, bar) : hash(mood.seed, letter.charCodeAt(0), phrase + 16 * (Math.floor(bar / 4) % 2)));
        const cells = phrase === 3 && section.ends !== undefined && section.ends.length > 0 ? section.ends : section.rhythms;
        const cell = cells[r.int(cells.length)]!;
        // The melody is a walk over scale steps counted from the tonic. It stays in one register
        // whatever the chord (an octave and a third), and lands on chord tones on the strong beats.
        let index = degree + 2 * r.int(3) + (r.int(4) === 0 ? 7 : 0);
        while (index > 7) index -= 7;
        let first = true;
        let lastStart = -1;
        for (let s = 0; s < steps; s++) if (cell.charAt(s) === 'x') lastStart = s;
        for (let s = 0; s < steps; s++) {
          if (cell.charAt(s) !== 'x') continue;
          if (!first) {
            if (s % 8 === 0) index = degree + snap(index - degree + r.int(5) - 2);
            else if (s % 4 === 0) {
              index += r.int(2) === 0 ? (r.int(2) === 0 ? -1 : 1) : r.int(2) === 0 ? -2 : 2;
              if (r.int(2) === 0) index = degree + snap(index - degree);
            } else index += r.int(2) === 0 ? -1 : 1;
            if (index > 9) index -= 3;
            if (index < -2) index += 3;
          }
          first = false;
          // A phrase comes to rest on the chord.
          if (phrase === 3 && s === lastStart) index = degree + snap(index - degree);
          let length = 1;
          while (s + length < steps && cell.charAt(s + length) === '-') length++;
          lead(bar, s, midiOf(index, octave + 1), length);
        }
      }

      // The arpeggio: one pattern per phrase, another one on another pass.
      if (section.arps !== undefined && section.arps.length > 0) {
        const pattern = section.arps[hash(mood.seed ^ 0xa49, variation, Math.floor(bar / 4)) % section.arps.length]!;
        for (let s = 0; s < steps; s++) {
          const ch = pattern.charCodeAt(s % pattern.length) - 48;
          if (ch >= 0 && ch <= 9) push(ARP, bar, s, midiOf(degree + ch, 0), 1, mood.arp.gate ?? 0.85, 1, false);
        }
      }

      if (section.bass !== undefined) {
        for (let s = 0; s < steps; s++) {
          const ch = section.bass.charCodeAt(s) - 48;
          if (!(ch >= 0 && ch <= 9)) continue;
          let length = 1;
          while (s + length < steps && section.bass.charAt(s + length) === '-') length++;
          push(BASS, bar, s, midiOf(degree + ch, -2), length, mood.bass.gate ?? 0.85, 1, false);
        }
      }

      const snare = bar % 8 === 7 && section.fill !== undefined ? section.fill : section.snare;
      const drums: readonly [number, string | undefined][] = [[KICK, section.kick], [SNARE, snare], [HAT, section.hat]];
      for (const [track, pattern] of drums) {
        if (pattern === undefined) continue;
        for (let s = 0; s < steps; s++) {
          const ch = pattern.charAt(s);
          if (ch === 'x' || ch === 'o') push(track, bar, s, 0, 1, 1, 1, ch === 'o');
        }
      }
    }
    events.sort((a, b) => a.at - b.at || a.track - b.track);
    return events;
  };

  const variationOf = (pass: number, period: number): number => (period > 0 ? pass % period : pass);

  const createSequencer = (mood: MoodSpec, options: SequencerOptions): Sequencer => {
    const rate = options.rate;
    const period = options.period ?? 0;
    const { cycleFrames } = plan(mood, rate);
    const gainAll = mood.gain ?? 1;
    const drumLevel = (mood.drums ?? 1) * gainAll;
    // Two voices a track: the note that sounds and the one it cut short (fading over CUT frames).
    const voices: Voice[] = [];
    for (let i = 0; i < TRACKS * 2; i++) voices.push(newVoice());
    let queue: Event[] = [];
    let qi = 0;
    let pos = Math.max(0, options.startFrame ?? 0);
    let pass = options.startPass ?? 0;
    let nextPassAt = 0;
    let passes = 0;

    const msFrames = (ms: number): number => Math.max(1, Math.floor((ms * rate) / 1000 + 0.5));
    const pan = (v: Voice, level: number, p: number): void => {
      // Constant-sum panning keeps a centred voice at its level.
      v.gl = level * (p > 0 ? 1 - p : 1);
      v.gr = level * (p < 0 ? 1 + p : 1);
    };

    const trigger = (e: Event): void => {
      const cur = voices[e.track * 2]!;
      const old = voices[e.track * 2 + 1]!;
      if (cur.on) {
        // The note in the way fades out quickly in the track's second voice.
        Object.assign(old, cur);
        old.cut = CUT;
      }
      const v = cur;
      v.on = true;
      v.phase = 0;
      v.age = 0;
      v.env = 1;
      v.cut = 0;
      v.dtMul = 1;
      v.dtMin = 0;
      v.vibDepth = 0;
      v.value = 0;
      v.last = 0;
      v.tone = 0;
      v.noise = e.seed;
      if (e.track <= BASS) {
        const spec = e.track === ARP ? mood.arp : e.track === BASS ? mood.bass : mood.lead;
        v.wave = spec.wave === 'pulse' ? 0 : spec.wave === 'tri' ? 1 : 2;
        v.duty = spec.duty ?? 0.5;
        if (v.wave === 1) v.phase = 0.25;
        v.dt = (440 * dsp.semitones(e.midi - 69)) / rate;
        if (v.dt > 0.45) v.dt = 0.45;
        v.baseDt = v.dt;
        v.attack = msFrames(spec.a ?? 3);
        v.gate = e.frames;
        v.rel = msFrames(spec.r ?? 40);
        v.envMul = dsp.exp(-(spec.c ?? 0.6) / e.frames);
        const side = e.track === ECHO ? -(spec.pan ?? 0) - 0.35 : (spec.pan ?? 0);
        pan(v, spec.v * e.level * gainAll, side < -1 ? -1 : side);
        if (spec.vib !== undefined && e.track === LEAD && e.frames > msFrames(spec.vib[2])) {
          v.vibRate = spec.vib[0] / rate;
          v.vibDepth = dsp.semitones(spec.vib[1]) - 1;
          v.vibAfter = msFrames(spec.vib[2]);
        }
      } else if (e.track === KICK) {
        v.wave = 3;
        v.dt = 165 / rate;
        v.dtMin = 46 / rate;
        v.dtMul = dsp.exp(-1 / msFrames(22));
        v.attack = msFrames(1);
        v.gate = msFrames(110);
        v.rel = msFrames(40);
        v.envMul = dsp.exp(-3.2 / v.gate);
        pan(v, (e.soft ? 0.16 : 0.3) * drumLevel, 0);
      } else if (e.track === SNARE) {
        v.wave = 4;
        v.dt = 1;
        v.tone = 0.35;
        v.toneDt = 190 / rate;
        v.attack = msFrames(1);
        v.gate = msFrames(e.soft ? 50 : 90);
        v.rel = msFrames(30);
        v.envMul = dsp.exp(-4.2 / v.gate);
        pan(v, (e.soft ? 0.06 : 0.13) * drumLevel, 0.1);
      } else {
        v.wave = 5;
        v.dt = 1;
        v.attack = msFrames(0.5);
        v.gate = msFrames(e.soft ? 110 : 24);
        v.rel = msFrames(e.soft ? 60 : 16);
        v.envMul = dsp.exp(-(e.soft ? 3 : 2.5) / v.gate);
        pan(v, (e.soft ? 0.07 : 0.085) * drumLevel, -0.25);
      }
    };

    const anyOn = (): boolean => {
      for (const v of voices) if (v.on) return true;
      return false;
    };
    const ended = (): boolean => !mood.loop && passes >= 1 && qi >= queue.length && !anyOn();

    return {
      rate,
      cycleFrames,
      render(out, frames, offset = 0, gain = 1) {
        let done = 0;
        // A gain other than 1 is applied by rendering apart and adding: the samples of the song itself never depend on it.
        const direct = gain === 1;
        const target = direct ? out : scratch(frames);
        const base = direct ? offset : 0;
        while (done < frames) {
          if (passes === 0 || (pos === nextPassAt && mood.loop)) {
            let fresh = write(mood, rate, variationOf(pass, period));
            for (const e of fresh) e.at += nextPassAt;
            if (passes === 0 && pos > 0) fresh = fresh.filter((e) => e.at >= pos);
            queue = qi < queue.length ? queue.slice(qi).concat(fresh) : fresh;
            if (queue.length !== fresh.length) queue.sort((a, b) => a.at - b.at || a.track - b.track);
            qi = 0;
            pass++;
            passes++;
            nextPassAt += cycleFrames;
          }
          while (qi < queue.length && queue[qi]!.at <= pos) trigger(queue[qi++]!);
          let n = frames - done;
          if (qi < queue.length && queue[qi]!.at - pos < n) n = queue[qi]!.at - pos;
          if (mood.loop && nextPassAt - pos < n) n = nextPassAt - pos;
          const o = (base + done) * 2;
          for (let i = 0; i < voices.length; i++) {
            const v = voices[i]!;
            if (v.on) renderVoice(v, target, o, n);
          }
          pos += n;
          done += n;
        }
        if (!direct) {
          const o = offset * 2;
          for (let i = 0; i < frames * 2; i++) out[o + i] = out[o + i]! + target[i]! * gain;
        }
        return !ended();
      },
      position: () => pos,
      ended,
    };
  };

  let scratchBuf = new Float32Array(0);
  const scratch = (frames: number): Float32Array => {
    if (scratchBuf.length < frames * 2) scratchBuf = new Float32Array(frames * 2);
    else scratchBuf.fill(0, 0, frames * 2);
    return scratchBuf;
  };

  const notes = (mood: MoodSpec, options: SequencerOptions, pass: number): MusicNote[] =>
    write(mood, options.rate, variationOf(pass, options.period ?? 0)).map((e) => ({ track: e.track, at: e.at, bar: e.bar, step: e.step, midi: e.midi, frames: e.frames }));

  const renderOnce = (mood: MoodSpec, rate: number): Float32Array => {
    const { cycleFrames } = plan(mood, rate);
    const seq = createSequencer(mood, { rate, period: 1 });
    const cap = cycleFrames + Math.floor(MAX_NOTE_S * rate);
    const out = new Float32Array(cap * 2);
    let frames = 0;
    while (frames < cap) {
      const n = Math.min(4096, cap - frames);
      const more = seq.render(out, n, frames);
      frames += n;
      if (!more) break;
    }
    // Up to the last frame that sounds.
    let end = frames;
    while (end > 0 && out[end * 2 - 1] === 0 && out[end * 2 - 2] === 0) end--;
    return out.slice(0, end * 2);
  };

  const loopJob = (mood: MoodSpec, options: SequencerOptions): LoopJob => {
    const rate = options.rate;
    if (!mood.loop) {
      let once: Float32Array | undefined;
      return {
        step() {
          once ??= renderOnce(mood, rate);
          return true;
        },
        result: () => (once ??= renderOnce(mood, rate)),
      };
    }
    const { cycleFrames } = plan(mood, rate);
    const period = Math.max(1, options.period ?? 1);
    const total = cycleFrames * period;
    // Warm up on the end of the pass before: what still rings when the loop starts is what rings when
    // it ends. No note sounds longer than MAX_NOTE_S, so that much of the pass is enough (`startFrame:
    // -1` plays all of it; the tests hold the two to the same samples).
    const startFrame = options.startFrame === -1 ? 0 : Math.max(0, cycleFrames - Math.floor(MAX_NOTE_S * rate) - CUT);
    const seq = createSequencer(mood, { rate, period, startPass: period - 1, startFrame });
    const warm = new Float32Array(8192 * 2);
    const out = new Float32Array(total * 2);
    let warmLeft = cycleFrames - startFrame;
    let at = 0;
    return {
      step(frames) {
        let budget = frames;
        while (budget > 0 && warmLeft > 0) {
          const n = Math.min(8192, warmLeft, budget);
          warm.fill(0);
          seq.render(warm, n);
          warmLeft -= n;
          budget -= n;
        }
        while (budget > 0 && at < total) {
          const n = Math.min(8192, total - at, budget);
          seq.render(out, n, at);
          at += n;
          budget -= n;
        }
        return at >= total;
      },
      result: () => out,
    };
  };

  const renderLoop = (mood: MoodSpec, options: SequencerOptions): Float32Array => {
    const job = loopJob(mood, options);
    while (!job.step(1 << 20)) {
      // Until the whole period is rendered.
    }
    return job.result();
  };

  return { createSequencer, notes, renderLoop, loopJob };
}
