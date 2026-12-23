// The DSP unit: exact maths, the tone synth and the limiter. Everything runs from the unit's source
// text (loadUnits), the way the worker runs it, and every golden value is sample-exact.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { loadUnits } from './compose.js';
import type { Patch } from './dsp.js';

const { dsp } = loadUnits();
const RATE = 48_000;

const fingerprint = (patch: Patch, pitch = 0): string => {
  const mono = dsp.renderPatch(patch, RATE, pitch);
  return `${mono.length}:${dsp.hash16(dsp.toInt16(mono)).toString(16).padStart(8, '0')}`;
};

describe('exact maths', () => {
  it('sinTurn and cosTurn follow sin and cos within the table error', () => {
    let worst = 0;
    for (let i = 0; i <= 10_000; i++) {
      const t = i / 10_000;
      worst = Math.max(worst, Math.abs(dsp.sinTurn(t) - Math.sin(2 * Math.PI * t)), Math.abs(dsp.cosTurn(t) - Math.cos(2 * Math.PI * t)));
    }
    expect(worst).toBeLessThan(4e-7);
    expect(dsp.sinTurn(0)).toBe(0);
    expect(dsp.sinTurn(0.25)).toBe(1);
    expect(dsp.sinTurn(0.75)).toBe(-1);
    expect(dsp.sinTurn(-0.25)).toBe(-1);
    expect(dsp.sinTurn(3.25)).toBe(1);
  });

  it('exp, log2, semitones and dbToGain match the library functions closely', () => {
    for (const x of [-20, -3.5, -1, -0.01, 0, 0.01, 0.5, 1, 2.75, 9]) expect(Math.abs(dsp.exp(x) / Math.exp(x) - 1)).toBeLessThan(1e-11);
    for (const x of [1e-6, 0.3, 0.5, 1, 1.5, 2, 440, 48_000]) expect(Math.abs(dsp.log2(x) - Math.log2(x))).toBeLessThan(1e-10);
    expect(dsp.exp(0)).toBe(1);
    expect(dsp.log2(1)).toBe(0);
    expect(dsp.semitones(12)).toBeCloseTo(2, 12);
    expect(dsp.semitones(-12)).toBeCloseTo(0.5, 12);
    expect(dsp.semitones(7)).toBeCloseTo(2 ** (7 / 12), 11);
    expect(dsp.dbToGain(-6)).toBeCloseTo(10 ** (-6 / 20), 11);
    expect(dsp.dbToGain(0)).toBe(1);
  });

  it('softClip is the identity near zero, monotonic, and flat at ±1 from 3 on', () => {
    expect(dsp.softClip(0)).toBe(0);
    expect(dsp.softClip(0.01)).toBeCloseTo(0.01, 5);
    expect(dsp.softClip(3)).toBe(1);
    expect(dsp.softClip(-7)).toBe(-1);
    let last = -2;
    for (let x = -4; x <= 4; x += 0.01) {
      const y = dsp.softClip(x);
      expect(y).toBeGreaterThanOrEqual(last);
      expect(Math.abs(y)).toBeLessThanOrEqual(1);
      last = y;
    }
  });

  it('the generator is seeded and repeatable', () => {
    const a = dsp.rng(42);
    const b = dsp.rng(42);
    const c = dsp.rng(43);
    const va = Array.from({ length: 8 }, () => a.next());
    expect(Array.from({ length: 8 }, () => b.next())).toEqual(va);
    expect(Array.from({ length: 8 }, () => c.next())).not.toEqual(va);
    for (const v of va) expect(v >= 0 && v < 1).toBe(true);
    const d = dsp.rng(7);
    for (let i = 0; i < 200; i++) expect(d.int(5)).toBeLessThan(5);
    expect(dsp.rng(0).next()).toBe(dsp.rng(0).next());
  });

  it('no unit calls a Math function whose last bits the language leaves open', () => {
    const dir = import.meta.dirname;
    const forbidden = /\bMath\.(sin|cos|tan|asin|acos|atan|atan2|exp|expm1|log|log2|log10|log1p|pow|tanh|sinh|cosh|cbrt|hypot|random)\b|\*\*/;
    const problems: string[] = [];
    for (const name of readdirSync(dir)) {
      // The deterministic units: the ones that make samples.
      if (!/^(dsp|music|mixer)\.ts$/.test(name)) continue;
      const code = readFileSync(join(dir, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      code.split('\n').forEach((line, i) => {
        if (forbidden.test(line)) problems.push(`${name}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(problems).toEqual([]);
  });
});

describe('the tone synth', () => {
  it('renders the length the patch says, and silence stays silence', () => {
    const patch: Patch = { tones: [{ w: 'sine', f: 440, d: 100, r: 20 }] };
    expect(dsp.patchFrames(patch, RATE)).toBe(5760);
    expect(dsp.renderPatch(patch, RATE).length).toBe(5760);
    expect(dsp.patchFrames({ tones: [{ w: 'sine', f: 440, d: 100, r: 20, t: 50 }, { w: 'tri', f: 220, d: 10, r: 0 }] }, RATE)).toBe(8160);
    expect(dsp.renderPatch({ tones: [] }, RATE).length).toBe(0);
    expect(dsp.peak(dsp.renderPatch({ tones: [{ w: 'sine', f: 440, d: 50, v: 0 }] }, RATE))).toBe(0);
  });

  it('starts and ends at zero, so a cue never clicks', () => {
    for (const w of ['sine', 'tri', 'saw', 'pulse', 'noise', 'quack'] as const) {
      const out = dsp.renderPatch({ tones: [{ w, f: 523, d: 80, v: 0.8 }] }, RATE);
      expect(Math.abs(out[0]!)).toBeLessThan(0.05);
      expect(out[out.length - 1]).toBe(0);
      expect(dsp.peak(out)).toBeGreaterThan(0.05);
      expect(dsp.peak(out)).toBeLessThanOrEqual(1);
    }
  });

  it('a sine tone has the level and the pitch it was asked for', () => {
    const out = dsp.renderPatch({ tones: [{ w: 'sine', f: 1000, d: 200, a: 1, r: 10, v: 0.5 }] }, RATE);
    expect(dsp.peak(out)).toBeCloseTo(0.5, 3);
    // Upward zero crossings in the steady part: 1000 Hz for 150 ms.
    let crossings = 0;
    for (let i = RATE * 0.02; i < RATE * 0.17; i++) if (out[i - 1]! < 0 && out[i]! >= 0) crossings++;
    expect(Math.abs(crossings - 150)).toBeLessThanOrEqual(1);
    const up = dsp.renderPatch({ tones: [{ w: 'sine', f: 1000, d: 200, a: 1, r: 10, v: 0.5 }] }, RATE, 12);
    let high = 0;
    for (let i = RATE * 0.02; i < RATE * 0.17; i++) if (up[i - 1]! < 0 && up[i]! >= 0) high++;
    expect(Math.abs(high - 300)).toBeLessThanOrEqual(1);
  });

  it('a glide ends where it should, and a decay curve falls', () => {
    const out = dsp.renderPatch({ tones: [{ w: 'sine', f: 200, f2: 1600, d: 400, a: 1, r: 0, v: 0.5 }] }, RATE);
    const count = (from: number, to: number): number => {
      let n = 0;
      for (let i = Math.floor(from * RATE); i < Math.floor(to * RATE); i++) if (out[i - 1]! < 0 && out[i]! >= 0) n++;
      return n;
    };
    expect(count(0.01, 0.06)).toBeLessThan(count(0.34, 0.39) / 4);
    const decayed = dsp.renderPatch({ tones: [{ w: 'sine', f: 800, d: 200, a: 1, r: 0, c: 4, v: 0.8 }] }, RATE);
    const early = dsp.peak(decayed.subarray(0, RATE * 0.02));
    const late = dsp.peak(decayed.subarray(RATE * 0.18, RATE * 0.2));
    expect(late).toBeLessThan(early * 0.05);
    expect(late).toBeGreaterThan(0);
  });

  it('noise has no pitch of its own and its shift-register modes are two-level', () => {
    const white = dsp.renderPatch({ tones: [{ w: 'noise', f: RATE, d: 100, a: 0, r: 0, v: 1 }] }, RATE);
    let mean = 0;
    for (const v of white) mean += v;
    expect(Math.abs(mean / white.length)).toBeLessThan(0.02);
    const reg = dsp.renderPatch({ tones: [{ w: 'noise', f: 8000, d: 100, a: 0, r: 0, v: 1, n: 1 }] }, RATE);
    expect(new Set(Array.from(reg.subarray(100, 4000)).map((v) => Math.abs(v))).size).toBe(1);
    expect(dsp.hash16(dsp.toInt16(reg))).not.toBe(dsp.hash16(dsp.toInt16(dsp.renderPatch({ tones: [{ w: 'noise', f: 8000, d: 100, a: 0, r: 0, v: 1, n: 2 }] }, RATE))));
  });

  it('a low-pass removes highs and a high-pass removes lows', () => {
    const energy = (patch: Patch): number => {
      const out = dsp.renderPatch(patch, RATE);
      let e = 0;
      for (const v of out) e += v * v;
      return e;
    };
    const base = { w: 'noise' as const, f: RATE, d: 200, a: 0, r: 0, v: 0.5 };
    expect(energy({ tones: [{ ...base, lp: 400 }] })).toBeLessThan(energy({ tones: [base] }) * 0.2);
    expect(energy({ tones: [{ w: 'sine', f: 100, d: 200, v: 0.5, hp: 4000 }] })).toBeLessThan(energy({ tones: [{ w: 'sine', f: 100, d: 200, v: 0.5 }] }) * 0.01);
    // Stable at the highest cutoff and with full resonance.
    for (const q of [0, 0.5, 1]) expect(dsp.peak(dsp.renderPatch({ tones: [{ ...base, lp: 20_000, hp: 20, q }] }, RATE))).toBeLessThanOrEqual(1);
  });

  it('is sample-exact: golden fingerprints of one patch per feature', () => {
    const patches: Record<string, Patch> = {
      sine: { tones: [{ w: 'sine', f: 880, d: 60, v: 0.5 }] },
      tri: { tones: [{ w: 'tri', f: 330, d: 90, c: 2, v: 0.6 }] },
      saw: { tones: [{ w: 'saw', f: 220, f2: 880, d: 120, v: 0.4, lp: 3000, lp2: 600, q: 0.5 }] },
      pulse: { tones: [{ w: 'pulse', f: 660, d: 100, duty: 0.25, duty2: 0.5, vib: [6, 0.3], v: 0.4 }] },
      coin: { tones: [{ w: 'pulse', f: 988, d: 180, c: 3, jump: [60, 5], duty: 0.5, v: 0.35 }] },
      noise: { tones: [{ w: 'noise', f: 48_000, f2: 2000, d: 200, c: 3, lp: 6000, lp2: 300, v: 0.6 }] },
      lfsr: { tones: [{ w: 'noise', f: 6000, d: 80, n: 2, hp: 2000, v: 0.4 }] },
      crush: { tones: [{ w: 'sine', f: 500, d: 80, crush: 4000, trem: [20, 0.5], v: 0.5 }] },
      quack: { tones: [{ w: 'quack', f: 430, f2: 300, d: 140, a: 6, c: 1.5, v: 0.5 }] },
      chord: { gain: 0.8, tones: [{ w: 'sine', f: 523.25, d: 150, v: 0.3 }, { w: 'sine', f: 659.25, d: 150, t: 40, v: 0.3 }, { w: 'sine', f: 783.99, d: 150, t: 80, v: 0.3 }] },
    };
    expect(Object.fromEntries(Object.entries(patches).map(([k, p]) => [k, fingerprint(p)]))).toMatchInlineSnapshot(`
      {
        "chord": "12840:69ce40db",
        "coin": "10800:2f67a94a",
        "crush": "4800:b267f277",
        "lfsr": "4800:a071d928",
        "noise": "12000:3eb8b5cb",
        "pulse": "6000:42885d8b",
        "quack": "8400:23829218",
        "saw": "7200:8450e205",
        "sine": "3600:67bb9453",
        "tri": "5400:09ac5e48",
      }
    `);
    expect(fingerprint(patches.coin!, 7)).toMatchInlineSnapshot(`"10800:2c93aa36"`);
    // The same call again: no hidden state between renders.
    expect(fingerprint(patches.noise!)).toBe(fingerprint(patches.noise!));
  });
});

describe('sample conversion and WAV', () => {
  it('rounds to nearest and clamps', () => {
    expect(Array.from(dsp.toInt16(Float32Array.of(0, 1, -1, 0.5, -0.5, 2, -2, 0.6 / 32767, -0.6 / 32767, 0.4 / 32767)))).toEqual([0, 32767, -32767, 16384, -16384, 32767, -32767, 1, -1, 0]);
  });

  it('writes a RIFF header players accept', () => {
    const bytes = dsp.wav(Int16Array.of(1, -2, 3, -4), 48_000, 2);
    const view = new DataView(bytes.buffer);
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe('RIFF');
    expect(new TextDecoder().decode(bytes.subarray(8, 16))).toBe('WAVEfmt ');
    expect(view.getUint32(4, true)).toBe(bytes.length - 8);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48_000);
    expect(view.getUint32(28, true)).toBe(48_000 * 4);
    expect(view.getUint16(32, true)).toBe(4);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(8);
    expect([view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true), view.getInt16(50, true)]).toEqual([1, -2, 3, -4]);
  });
});

describe('the limiter', () => {
  const stereo = (frames: number, f: (i: number) => number): Float32Array => {
    const buf = new Float32Array(frames * 2);
    for (let i = 0; i < frames; i++) buf[i * 2] = buf[i * 2 + 1] = f(i);
    return buf;
  };

  it('leaves a quiet signal alone, only later by its look-ahead', () => {
    const limiter = dsp.createLimiter({ rate: RATE });
    const input = stereo(2000, (i) => 0.5 * dsp.sinTurn((i * 440) / RATE));
    const buf = Float32Array.from(input);
    limiter.process(buf, 2000);
    expect(limiter.latency).toBe(144);
    for (let i = 0; i < limiter.latency; i++) expect(buf[i * 2]).toBe(0);
    for (let i = limiter.latency; i < 2000; i++) expect(buf[i * 2]).toBe(input[(i - limiter.latency) * 2]);
    expect(limiter.gain()).toBe(1);
  });

  it('never lets a loud burst past the threshold, and recovers after it', () => {
    const limiter = dsp.createLimiter({ rate: RATE, threshold: 0.9 });
    const frames = RATE;
    const buf = stereo(frames, (i) => (i > 4800 && i < 9600 ? 3.2 : 0.4) * dsp.sinTurn((i * 300) / RATE));
    // In blocks of uneven size, as the mixer feeds it.
    for (let at = 0; at < frames; ) {
      const n = Math.min(frames - at, 100 + (at % 77));
      limiter.process(buf.subarray(at * 2, (at + n) * 2), n);
      at += n;
    }
    expect(dsp.peak(buf)).toBeLessThanOrEqual(0.9 + 1e-6);
    // Loud part: held at the threshold, not crushed far below it.
    expect(dsp.peak(buf.subarray(6000 * 2, 9000 * 2))).toBeGreaterThan(0.85);
    // Half a second later the quiet signal is back at its own level.
    expect(dsp.peak(buf.subarray((frames - 2000) * 2))).toBeCloseTo(0.4, 2);
    expect(limiter.gain()).toBeGreaterThan(0.99);
  });

  it('moves its gain in ramps: no step larger than the signal itself makes', () => {
    const limiter = dsp.createLimiter({ rate: RATE });
    const buf = stereo(4000, (i) => (i >= 1000 && i < 1010 ? 4 : 0.2));
    limiter.process(buf, 4000);
    let worst = 0;
    for (let i = 200; i < 4000; i++) if (i < 1000 + 144 || i > 1010 + 144) worst = Math.max(worst, Math.abs(buf[i * 2]! - buf[(i - 1) * 2]!));
    expect(worst).toBeLessThan(0.01);
  });

  it('is sample-exact and resets to its first state', () => {
    const limiter = dsp.createLimiter({ rate: RATE });
    const make = (): Float32Array => stereo(3000, (i) => 1.7 * dsp.sinTurn((i * 220) / RATE) * (i % 900 < 450 ? 1 : 0.2));
    const a = make();
    limiter.process(a, 3000);
    const first = dsp.hash16(dsp.toInt16(a));
    limiter.reset();
    const b = make();
    limiter.process(b, 3000);
    expect(dsp.hash16(dsp.toInt16(b))).toBe(first);
    expect(first.toString(16)).toMatchInlineSnapshot(`"1f237ead"`);
  });
});
