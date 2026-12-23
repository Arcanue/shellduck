/**
 * The audio engine's signal maths: exact trigonometry and exponentials, the tone synth that renders
 * every cue, the quack, a look-ahead limiter, sample conversion and WAV encoding.
 *
 * **Bit-exact on every machine.** Nothing here calls `Math.sin`, `cos`, `exp`, `pow`, `log` or
 * `tanh`: ECMAScript leaves their last bits to the implementation, and the golden tests compare
 * samples exactly. Everything is built from `+ − × ÷`, `Math.sqrt`, `Math.floor` and integer
 * operations, which IEEE 754 and the language define exactly (the same rule as the engine's
 * `contracts/fixed.ts`). `dsp.test.ts` scans this file for the forbidden calls.
 *
 * **A unit.** `dspUnit` is shipped to the audio worker as its own source text (units/compose.ts), so
 * its body may reference nothing outside itself: no imports (types excepted), no module constants.
 */

/** Oscillators of a tone. */
export type ToneWave = 'sine' | 'tri' | 'saw' | 'pulse' | 'noise' | 'quack';

/**
 * One tone of a patch: an oscillator with a pitch glide, an envelope and optional filter. Times are
 * milliseconds, frequencies hertz. A patch is a handful of these (a blip is one, a fanfare is an
 * arpeggio of several with `t` offsets).
 */
export interface Tone {
  readonly w: ToneWave;
  /** Start frequency. For `noise`: the rate the generator is clocked at (at or above half the sample rate: white). */
  readonly f: number;
  /** End frequency of an exponential glide over the gate (default: none). */
  readonly f2?: number;
  /** Start offset (default 0). */
  readonly t?: number;
  /** Gate time. */
  readonly d: number;
  /** Attack (default 2). */
  readonly a?: number;
  /** Release after the gate, a linear fade (default: a quarter of the gate, 8 to 60 ms). */
  readonly r?: number;
  /** Decay curve over the gate: the level falls to exp(-c) by its end (default 0: held). */
  readonly c?: number;
  /** Level, 0..1 (default 0.5). */
  readonly v?: number;
  /** Pulse width, 0..1 (default 0.5), and where it sweeps to. */
  readonly duty?: number;
  readonly duty2?: number;
  /** Vibrato: rate in Hz and depth in semitones. */
  readonly vib?: readonly [number, number];
  /** Tremolo: rate in Hz and depth 0..1. */
  readonly trem?: readonly [number, number];
  /** Low-pass cutoff and where it sweeps to. */
  readonly lp?: number;
  readonly lp2?: number;
  /** High-pass cutoff. */
  readonly hp?: number;
  /** Filter resonance, 0..1 (default 0). */
  readonly q?: number;
  /** Sample-and-hold rate (a bit-crushed, steppy sound). */
  readonly crush?: number;
  /** A pitch jump: after this many ms, by this many semitones (the classic coin). */
  readonly jump?: readonly [number, number];
  /** Noise only: 0 white (default), 1 a 15-bit shift register (long), 2 its 93-step mode (metallic). */
  readonly n?: 0 | 1 | 2;
  /** Quack only: the two formants, each from..to in Hz (default 950..780 and 2500..2100). */
  readonly fm?: readonly [number, number, number, number];
}

/** A cue's sound: tones mixed together, times a gain. */
export interface Patch {
  readonly tones: readonly Tone[];
  /** Overall gain (default 1). */
  readonly gain?: number;
}

/** A seeded generator of the unit (xorshift32): integers only, so it is exact. */
export interface DspRng {
  /** The next float in [0, 1). */
  next(): number;
  /** The next integer in [0, n). */
  int(n: number): number;
  /** The state, to store and restore. */
  state(): number;
}

/** A stereo look-ahead limiter working on interleaved float frames in place (its output is `latency` frames late). */
export interface Limiter {
  readonly latency: number;
  /** Limits `frames` interleaved stereo frames of `buf` in place. */
  process(buf: Float32Array, frames: number): void;
  /** The gain applied to the last frame (1 = untouched). */
  gain(): number;
  reset(): void;
}

/** What `dspUnit()` gives the other units. */
export interface DspLib {
  /** sin(2π·turns), from a 4096-entry table with linear interpolation (error below 4e-7). */
  sinTurn(turns: number): number;
  cosTurn(turns: number): number;
  exp(x: number): number;
  log2(x: number): number;
  /** 2^(semitones/12). */
  semitones(semitones: number): number;
  /** 10^(db/20). */
  dbToGain(db: number): number;
  /** A smooth saturator: x for small x, ±1 from |x| ≥ 3 (a rational stand-in for tanh). */
  softClip(x: number): number;
  rng(seed: number): DspRng;
  /** Frames a patch renders to at `rate`. */
  patchFrames(patch: Patch, rate: number): number;
  /** Renders a patch to mono floats. `pitch` shifts every tone by semitones. */
  renderPatch(patch: Patch, rate: number, pitch?: number): Float32Array;
  createLimiter(options: { readonly rate: number; readonly lookaheadMs?: number; readonly threshold?: number; readonly releaseMs?: number }): Limiter;
  /** Floats to 16-bit samples (rounded to nearest, clamped). */
  toInt16(samples: Float32Array, out?: Int16Array): Int16Array;
  /** A RIFF WAV file (16-bit PCM) of interleaved samples. */
  wav(samples: Int16Array, rate: number, channels: number): Uint8Array;
  /** FNV-1a of the samples' bytes (little-endian), as an unsigned 32-bit number: the golden tests' fingerprint. */
  hash16(samples: Int16Array): number;
  /** The largest absolute sample. */
  peak(samples: Float32Array): number;
}

/** Builds the DSP library. Self-contained: see the file comment. */
export function dspUnit(): DspLib {
  const TAU = 6.283185307179586;
  const LN2 = 0.6931471805599453;
  const LN10_OVER_20 = 0.11512925464970229;
  const SIN_N = 4096;

  // sin on [0, π/2] by its Taylor series (15 terms of x²: exact operations only).
  const sinSeries = (x: number): number => {
    const x2 = x * x;
    let term = x;
    let sum = x;
    for (let k = 1; k <= 12; k++) {
      term = (-term * x2) / (2 * k * (2 * k + 1));
      sum += term;
    }
    return sum;
  };
  const SIN = new Float64Array(SIN_N + 2);
  for (let i = 0; i <= SIN_N / 4; i++) SIN[i] = sinSeries((TAU * i) / SIN_N);
  SIN[SIN_N / 4] = 1;
  for (let i = SIN_N / 4 + 1; i <= SIN_N / 2; i++) SIN[i] = SIN[SIN_N / 2 - i]!;
  for (let i = SIN_N / 2 + 1; i <= SIN_N + 1; i++) SIN[i] = -SIN[i - SIN_N / 2]!;
  SIN[SIN_N / 2] = 0;
  SIN[SIN_N] = 0;

  const sinTurn = (turns: number): number => {
    const p = turns - Math.floor(turns);
    const x = p * SIN_N;
    const i = x | 0;
    const a = SIN[i]!;
    return a + (SIN[i + 1]! - a) * (x - i);
  };
  const cosTurn = (turns: number): number => sinTurn(turns + 0.25);

  const exp = (x: number): number => {
    if (x !== x) return 0;
    if (x > 700) x = 700;
    if (x < -700) return 0;
    let n = 0;
    let ax = x < 0 ? -x : x;
    while (ax > 0.0625) {
      ax *= 0.5;
      n++;
    }
    const y = x < 0 ? -ax : ax;
    let r = 1 + y * (1 + y * (1 / 2 + y * (1 / 6 + y * (1 / 24 + y * (1 / 120 + y * (1 / 720 + y * (1 / 5040 + y / 40320)))))));
    while (n-- > 0) r *= r;
    return r;
  };

  const log2 = (x: number): number => {
    if (!(x > 0)) return -1100;
    let e = 0;
    while (x >= 1.4142135623730951) {
      x *= 0.5;
      e++;
    }
    while (x < 0.7071067811865476) {
      x *= 2;
      e--;
    }
    const z = (x - 1) / (x + 1);
    const z2 = z * z;
    const ln = 2 * z * (1 + z2 * (1 / 3 + z2 * (1 / 5 + z2 * (1 / 7 + z2 * (1 / 9 + z2 * (1 / 11 + z2 * (1 / 13 + z2 * (1 / 15 + z2 / 17))))))));
    return e + ln / LN2;
  };

  const semitones = (s: number): number => exp((s * LN2) / 12);
  const dbToGain = (db: number): number => exp(db * LN10_OVER_20);

  const softClip = (x: number): number => {
    if (x >= 3) return 1;
    if (x <= -3) return -1;
    const x2 = x * x;
    return (x * (27 + x2)) / (27 + 9 * x2);
  };

  const rng = (seed: number): DspRng => {
    let s = seed | 0;
    if (s === 0) s = 0x9e3779b9 | 0;
    const step = (): number => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return s >>> 0;
    };
    // The first outputs of a small seed are poorly mixed.
    for (let i = 0; i < 8; i++) step();
    return {
      next: () => step() / 4294967296,
      int: (n: number) => (n <= 1 ? 0 : Math.floor((step() / 4294967296) * n)),
      state: () => s,
    };
  };

  // Band-limited step correction (polyBLEP) for saw and pulse edges.
  const blep = (t: number, dt: number): number => {
    if (dt <= 0) return 0;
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

  const ms = (value: number, rate: number): number => Math.max(0, Math.floor((value * rate) / 1000 + 0.5));

  const releaseOf = (tone: Tone): number => (tone.r !== undefined ? tone.r : Math.min(60, Math.max(8, tone.d * 0.25)));

  const toneFrames = (tone: Tone, rate: number): number => ms(tone.t ?? 0, rate) + ms(tone.d, rate) + ms(releaseOf(tone), rate);

  const patchFrames = (patch: Patch, rate: number): number => {
    let n = 0;
    for (const tone of patch.tones) n = Math.max(n, toneFrames(tone, rate));
    return n;
  };

  /** Mixes one tone into `out`. */
  const renderTone = (out: Float32Array, tone: Tone, rate: number, gain: number, pitch: number, seed: number): void => {
    const start = ms(tone.t ?? 0, rate);
    const gate = Math.max(1, ms(tone.d, rate));
    const rel = ms(releaseOf(tone), rate);
    const total = gate + rel;
    const attack = Math.max(1, ms(tone.a ?? 2, rate));
    const level = (tone.v ?? 0.5) * gain;
    const shift = pitch === 0 ? 1 : semitones(pitch);
    // An oscillator stays below Nyquist; noise may be clocked up to the sample rate (white).
    const top = tone.w === 'noise' ? rate : rate * 0.49;
    let freq = Math.min(top, Math.max(1, tone.f * shift));
    const f2 = tone.f2 !== undefined ? Math.min(top, Math.max(1, tone.f2 * shift)) : freq;
    const glide = f2 !== freq ? exp((log2(f2 / freq) * LN2) / gate) : 1;
    const jumpAt = tone.jump !== undefined ? ms(tone.jump[0], rate) : -1;
    const jumpBy = tone.jump !== undefined ? semitones(tone.jump[1]) : 1;
    const decay = tone.c !== undefined && tone.c > 0 ? exp(-tone.c / gate) : 1;
    const duty0 = tone.duty ?? 0.5;
    const dutyStep = tone.duty2 !== undefined ? (tone.duty2 - duty0) / gate : 0;
    const vibStep = tone.vib !== undefined ? tone.vib[0] / rate : 0;
    const vibDepth = tone.vib !== undefined ? semitones(tone.vib[1]) - 1 : 0;
    const tremStep = tone.trem !== undefined ? tone.trem[0] / rate : 0;
    const tremDepth = tone.trem !== undefined ? tone.trem[1] : 0;
    const maxCut = rate / 6.5;
    const hasLp = tone.lp !== undefined;
    let lpCut = Math.min(maxCut, Math.max(20, tone.lp ?? maxCut));
    const lpEnd = Math.min(maxCut, Math.max(20, tone.lp2 ?? lpCut));
    const lpGlide = lpEnd !== lpCut ? exp((log2(lpEnd / lpCut) * LN2) / gate) : 1;
    const hasHp = tone.hp !== undefined;
    const hpF = hasHp ? 2 * sinTurn(Math.min(maxCut, Math.max(20, tone.hp!)) / rate / 2) : 0;
    // 1/Q of the state-variable filter: Butterworth by default, resonant towards q = 1. (More damping
    // than this is unstable at the highest cutoff.)
    const damp = 1.414 - 1.3 * Math.min(1, Math.max(0, tone.q ?? 0));
    const crushStep = tone.crush !== undefined && tone.crush > 0 ? tone.crush / rate : 0;
    const wave = tone.w;
    const noiseMode = tone.n ?? 0;
    const white = rng(seed);
    let lfsr = 1;
    let noiseValue = 0;
    const quack = wave === 'quack';
    const fm = tone.fm ?? [950, 780, 2500, 2100];
    let form1 = fm[0]!;
    let form2 = fm[2]!;
    const form1Glide = quack && fm[1] !== fm[0] ? exp((log2(fm[1]! / fm[0]!) * LN2) / gate) : 1;
    const form2Glide = quack && fm[3] !== fm[2] ? exp((log2(fm[3]! / fm[2]!) * LN2) / gate) : 1;

    let phase = 0;
    let vibPhase = 0;
    let tremPhase = 0;
    let env = 1;
    let duty = duty0;
    let lpLow = 0;
    let lpBand = 0;
    let hpLow = 0;
    let hpBand = 0;
    let f1Low = 0;
    let f1Band = 0;
    let f2Low = 0;
    let f2Band = 0;
    let crushPhase = 1;
    let held = 0;
    const end = Math.min(out.length, start + total);
    for (let i = 0, o = start; o < end; i++, o++) {
      if (i === jumpAt) freq = Math.min(top, freq * jumpBy);
      const f = vibDepth !== 0 ? freq * (1 + vibDepth * sinTurn(vibPhase)) : freq;
      const dt = f / rate;
      let s: number;
      if (wave === 'sine') s = sinTurn(phase);
      else if (wave === 'tri') s = phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase;
      else if (wave === 'saw') s = 2 * phase - 1 - blep(phase, dt);
      else if (wave === 'pulse' || quack) {
        const w = quack ? 0.22 : duty;
        let p2 = phase + 1 - w;
        if (p2 >= 1) p2 -= 1;
        s = (phase < w ? 1 : -1) + blep(phase, dt) - blep(p2, dt);
      } else s = noiseValue;
      phase += dt;
      if (phase >= 1) {
        phase -= Math.floor(phase);
        if (wave === 'noise') {
          if (noiseMode === 0) noiseValue = white.next() * 2 - 1;
          else {
            const tap = noiseMode === 2 ? 6 : 1;
            const bit = (lfsr ^ (lfsr >> tap)) & 1;
            lfsr = (lfsr >> 1) | (bit << 14);
            noiseValue = lfsr & 1 ? 1 : -1;
          }
        }
      }
      if (quack) {
        // Two resonant band-passes over the narrow pulse (the "aa" of a quack), plus a little of the buzz.
        const a1 = 2 * sinTurn(Math.min(maxCut, form1) / rate / 2);
        const a2 = 2 * sinTurn(Math.min(maxCut, form2) / rate / 2);
        f1Low += a1 * f1Band;
        f1Band += a1 * (s - f1Low - 0.22 * f1Band);
        f2Low += a2 * f2Band;
        f2Band += a2 * (s - f2Low - 0.18 * f2Band);
        s = 0.3 * f1Band + 0.2 * f2Band + 0.12 * s;
      }
      if (crushStep > 0) {
        crushPhase += crushStep;
        if (crushPhase >= 1) {
          crushPhase -= Math.floor(crushPhase);
          held = s;
        }
        s = held;
      }
      if (hasLp) {
        const a = 2 * sinTurn(lpCut / rate / 2);
        lpLow += a * lpBand;
        lpBand += a * (s - lpLow - damp * lpBand);
        s = lpLow;
      }
      if (hasHp) {
        hpLow += hpF * hpBand;
        const high = s - hpLow - damp * hpBand;
        hpBand += hpF * high;
        s = high;
      }
      let amp = i < attack ? (i + 1) / attack : 1;
      amp *= env;
      if (i >= gate) amp *= rel > 0 ? 1 - (i - gate + 1) / rel : 0;
      if (tremDepth !== 0) amp *= 1 - tremDepth * (0.5 + 0.5 * sinTurn(tremPhase));
      out[o] = out[o]! + s * amp * level;
      if (i < gate) {
        freq *= glide;
        env *= decay;
        duty += dutyStep;
        lpCut *= lpGlide;
        form1 *= form1Glide;
        form2 *= form2Glide;
      }
      vibPhase += vibStep;
      tremPhase += tremStep;
    }
  };

  const renderPatch = (patch: Patch, rate: number, pitch = 0): Float32Array => {
    const frames = patchFrames(patch, rate);
    const out = new Float32Array(frames);
    const gain = patch.gain ?? 1;
    let index = 0;
    for (const tone of patch.tones) renderTone(out, tone, rate, gain, pitch, 0x5eed + 977 * index++);
    for (let i = 0; i < frames; i++) {
      const v = out[i]!;
      if (v > 1) out[i] = 1;
      else if (v < -1) out[i] = -1;
    }
    return out;
  };

  const createLimiter = (options: { readonly rate: number; readonly lookaheadMs?: number; readonly threshold?: number; readonly releaseMs?: number }): Limiter => {
    const L = Math.max(8, ms(options.lookaheadMs ?? 3, options.rate));
    const threshold = options.threshold ?? 0.891;
    const release = 1 - exp(-1 / Math.max(1, ms(options.releaseMs ?? 120, options.rate)));
    const delay = new Float32Array(L * 2);
    // A sliding minimum of the gain each incoming frame needs (a monotonic queue), then a moving
    // average of that minimum: the gain is fully down when the loud frame leaves the delay line and
    // moves in ramps, never steps.
    const C = L + 2;
    const queueAt = new Int32Array(C);
    const queueGain = new Float64Array(C);
    const box = new Float64Array(L);
    let head = 0;
    let tail = 0;
    let size = 0;
    let boxSum = L;
    let at = 0;
    let frame = 0;
    let current = 1;
    const reset = (): void => {
      delay.fill(0);
      box.fill(1);
      head = 0;
      tail = 0;
      size = 0;
      boxSum = L;
      at = 0;
      frame = 0;
      current = 1;
    };
    reset();
    return {
      latency: L,
      process(buf, frames) {
        for (let i = 0; i < frames; i++) {
          const l = buf[i * 2]!;
          const r = buf[i * 2 + 1]!;
          const al = l < 0 ? -l : l;
          const ar = r < 0 ? -r : r;
          const peak = al > ar ? al : ar;
          const need = peak > threshold ? threshold / peak : 1;
          while (size > 0 && queueGain[(tail + C - 1) % C]! >= need) {
            tail = (tail + C - 1) % C;
            size--;
          }
          queueAt[tail] = frame;
          queueGain[tail] = need;
          tail = (tail + 1) % C;
          size++;
          // The window is this frame and the L before it: the frame leaving the delay line now is its oldest.
          while (size > 0 && queueAt[head]! < frame - L) {
            head = (head + 1) % C;
            size--;
          }
          const windowMin = queueGain[head]!;
          boxSum += windowMin - box[at]!;
          box[at] = windowMin;
          // The running sum is rebuilt once a lap, so rounding never accumulates.
          if (at === L - 1) {
            let sum = 0;
            for (let k = 0; k < L; k++) sum += box[k]!;
            boxSum = sum;
          }
          const target = boxSum / L;
          current = target < current ? target : current + (target - current) * release;
          const dl = delay[at * 2]!;
          const dr = delay[at * 2 + 1]!;
          delay[at * 2] = l;
          delay[at * 2 + 1] = r;
          let ol = dl * current;
          let or = dr * current;
          // What the gain could not catch (nothing, by construction) saturates instead of wrapping.
          if (ol > threshold || ol < -threshold) ol = ol > 0 ? threshold + (1 - threshold) * softClip((ol - threshold) / (1 - threshold)) : -threshold - (1 - threshold) * softClip((-ol - threshold) / (1 - threshold));
          if (or > threshold || or < -threshold) or = or > 0 ? threshold + (1 - threshold) * softClip((or - threshold) / (1 - threshold)) : -threshold - (1 - threshold) * softClip((-or - threshold) / (1 - threshold));
          buf[i * 2] = ol;
          buf[i * 2 + 1] = or;
          at = at + 1 === L ? 0 : at + 1;
          frame++;
        }
      },
      gain: () => current,
      reset,
    };
  };

  const toInt16 = (samples: Float32Array, out?: Int16Array): Int16Array => {
    const result = out ?? new Int16Array(samples.length);
    const n = Math.min(samples.length, result.length);
    for (let i = 0; i < n; i++) {
      const v = samples[i]! * 32767;
      const q = v < 0 ? -Math.floor(0.5 - v) : Math.floor(v + 0.5);
      result[i] = q > 32767 ? 32767 : q < -32767 ? -32767 : q;
    }
    return result;
  };

  const wav = (samples: Int16Array, rate: number, channels: number): Uint8Array => {
    const bytes = samples.length * 2;
    const out = new Uint8Array(44 + bytes);
    const view = new DataView(out.buffer);
    const tag = (offset: number, text: string): void => {
      for (let i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i);
    };
    tag(0, 'RIFF');
    view.setUint32(4, 36 + bytes, true);
    tag(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    tag(36, 'data');
    view.setUint32(40, bytes, true);
    for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i]!, true);
    return out;
  };

  const hash16 = (samples: Int16Array): number => {
    let h = 0x811c9dc5;
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i]! & 0xffff;
      h = Math.imul(h ^ (v & 0xff), 0x01000193);
      h = Math.imul(h ^ (v >>> 8), 0x01000193);
    }
    return h >>> 0;
  };

  const peak = (samples: Float32Array): number => {
    let p = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i]!;
      const a = v < 0 ? -v : v;
      if (a > p) p = a;
    }
    return p;
  };

  return { sinTurn, cosTurn, exp, log2, semitones, dbToGain, softClip, rng, patchFrames, renderPatch, createLimiter, toInt16, wav, hash16, peak };
}
