// The mixer: voices, buses, music, ducking, the pause muffle and the limiter, on samples. No clock:
// every test renders frames and looks at them.

import { describe, expect, it } from 'vitest';

import { CUES } from '../cues.js';
import { MOODS } from '../moods.js';
import { loadUnits } from './compose.js';
import type { Mixer } from './mixer.js';

const { dsp, mixer: lib } = loadUnits();
const RATE = 48_000;
const BLOCK = 480;

const tone = (ms: number, level = 0.5, hz = 440): Float32Array => dsp.renderPatch({ tones: [{ w: 'sine', f: hz, d: ms, a: 2, r: 5, v: level }] }, RATE);
const create = (): Mixer => {
  const m = lib.createMixer({ rate: RATE });
  m.setClip('beep', tone(100), { bus: 'effects', priority: 1 });
  m.setClip('long', tone(1000, 0.2), { bus: 'effects', priority: 1 });
  m.setClip('tick', tone(1000, 0.2, 880), { bus: 'effects', priority: 0 });
  m.setClip('alert', tone(300, 0.5, 660), { bus: 'alerts', priority: 3, duck: true });
  m.setClip('loud', tone(300, 0.9, 220), { bus: 'effects', priority: 2 });
  return m;
};
const run = (m: Mixer, frames: number, block = BLOCK): Float32Array => {
  const out = new Float32Array(frames * 2);
  const buf = new Float32Array(block * 2);
  for (let at = 0; at < frames; at += block) {
    const n = Math.min(block, frames - at);
    m.render(buf, n);
    out.set(buf.subarray(0, n * 2), at * 2);
  }
  return out;
};
const rms = (pcm: Float32Array, from: number, to: number, channel = 0): number => {
  let e = 0;
  for (let i = from; i < to; i++) e += pcm[i * 2 + channel]! * pcm[i * 2 + channel]!;
  return Math.sqrt(e / (to - from));
};
const hash = (pcm: Float32Array): string => dsp.hash16(dsp.toInt16(pcm)).toString(16).padStart(8, '0');
const pcmLoop = (frames: number): Int16Array => {
  const data = new Int16Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    data[i * 2] = Math.round(8000 * dsp.sinTurn((i * 8) / frames));
    data[i * 2 + 1] = Math.round(8000 * dsp.sinTurn((i * 16) / frames));
  }
  return data;
};

describe('voices', () => {
  it('is silent until a cue plays, plays it once, and is silent again', () => {
    const m = create();
    expect(m.silent()).toBe(true);
    expect(dsp.peak(run(m, 960))).toBe(0);
    expect(m.play('beep')).toBe(true);
    expect(m.silent()).toBe(false);
    const out = run(m, RATE / 2);
    // The clip, late by the limiter's look-ahead, on both channels alike.
    const clip = tone(100);
    for (let i = 0; i < clip.length; i += 97) {
      expect(out[(i + m.latency) * 2]).toBe(clip[i]);
      expect(out[(i + m.latency) * 2 + 1]).toBe(clip[i]);
    }
    expect(dsp.peak(out.subarray((clip.length + m.latency + 1) * 2))).toBe(0);
    expect(m.silent()).toBe(true);
    expect(m.activeVoices()).toBe(0);
  });

  it('applies volume, pan and pitch', () => {
    const m = create();
    m.play('beep', { volume: 0.5, pan: -1 });
    const left = run(m, 9600);
    expect(dsp.peak(left)).toBeCloseTo(0.25, 2);
    expect(rms(left, 0, 9600, 1)).toBe(0);
    m.play('beep', { pan: 0.5 });
    const right = run(m, 9600);
    expect(rms(right, 0, 9600, 0) / rms(right, 0, 9600, 1)).toBeCloseTo(0.5, 2);
    // An octave up: half as long.
    m.play('beep', { pitch: 12 });
    const up = run(m, 9600);
    let lastSound = 0;
    for (let i = 0; i < 9600; i++) if (up[i * 2] !== 0) lastSound = i;
    expect(Math.abs(lastSound - m.latency - tone(100).length / 2)).toBeLessThan(8);
  });

  it('refuses a cue it has no clip for', () => {
    const m = create();
    expect(m.play('nope')).toBe(false);
    expect(m.hasClip('beep')).toBe(true);
    expect(m.hasClip('nope')).toBe(false);
    expect(m.silent()).toBe(true);
  });

  it('has sixteen voices: a more important cue takes the oldest lesser one, a lesser one waits its turn', () => {
    const m = create();
    for (let i = 0; i < 16; i++) expect(m.play('long')).toBe(true);
    expect(m.activeVoices()).toBe(16);
    // Lower priority than all sixteen: dropped.
    expect(m.play('tick')).toBe(false);
    // Equal priority: takes the oldest.
    expect(m.play('long')).toBe(true);
    expect(m.activeVoices()).toBe(16);
    // An alert always gets through.
    expect(m.play('alert')).toBe(true);
    expect(m.activeVoices()).toBe(16);
    const out = run(m, RATE * 2);
    // Sixteen at 0.2 would be 3.2: the limiter holds the sum under its threshold, without wrapping.
    expect(dsp.peak(out)).toBeLessThanOrEqual(0.892);
    expect(dsp.peak(out)).toBeGreaterThan(0.8);
    expect(m.silent()).toBe(true);
  });

  it('a stolen voice fades instead of clicking', () => {
    const m = lib.createMixer({ rate: RATE, voices: 1 });
    m.setClip('dc', new Float32Array(RATE).fill(0.5), { bus: 'effects', priority: 1 });
    m.setClip('quiet', new Float32Array(RATE), { bus: 'effects', priority: 1 });
    m.play('dc');
    run(m, 4800);
    m.play('quiet');
    const out = run(m, 4800);
    let worst = 0;
    for (let i = 1; i < 4800; i++) worst = Math.max(worst, Math.abs(out[i * 2]! - out[(i - 1) * 2]!));
    expect(worst).toBeLessThan(0.5 / 90);
    expect(out[4799 * 2]).toBe(0);
  });
});

describe('buses', () => {
  it('scales effects and alerts by their own volume and by the master', () => {
    const m = create();
    m.setVolume('effects', 0.5);
    m.setVolume('master', 0.5);
    run(m, BLOCK);
    m.play('beep');
    expect(dsp.peak(run(m, 9600))).toBeCloseTo(0.125, 3);
    m.play('alert');
    expect(dsp.peak(run(m, RATE))).toBeCloseTo(0.25, 3);
    m.setVolume('master', 7);
    m.setVolume('alerts', Number.NaN);
    run(m, BLOCK);
    m.play('alert');
    expect(dsp.peak(run(m, RATE))).toBe(0);
  });

  it('a volume change moves in a ramp', () => {
    const m = lib.createMixer({ rate: RATE });
    m.setClip('dc', new Float32Array(RATE).fill(0.5), { bus: 'effects', priority: 1 });
    m.play('dc');
    run(m, 4800);
    m.setVolume('effects', 0);
    const out = run(m, 4800);
    let worst = 0;
    for (let i = 1; i < 4800; i++) worst = Math.max(worst, Math.abs(out[i * 2]! - out[(i - 1) * 2]!));
    expect(worst).toBeLessThan(0.5 / 400);
    expect(out[4799 * 2]).toBe(0);
  });

  it('a disabled bus plays nothing (the audio modes)', () => {
    const m = create();
    m.play('long');
    run(m, BLOCK);
    m.setEnabled('effects', false);
    expect(m.play('beep')).toBe(false);
    expect(m.play('alert')).toBe(true);
    run(m, RATE);
    expect(m.silent()).toBe(true);
    m.setEnabled('alerts', false);
    expect(m.play('alert')).toBe(false);
    m.setEnabled('effects', true);
    expect(m.play('beep')).toBe(true);
    run(m, RATE);
    m.setEnabled('music', false);
    m.music({ kind: 'pcm', data: pcmLoop(4800), channels: 2, loop: true });
    expect(dsp.peak(run(m, 9600))).toBe(0);
    // Enabled again while it plays: it comes up in a ramp.
    m.setEnabled('music', true);
    expect(dsp.peak(run(m, 9600))).toBeGreaterThan(0.2);
  });
});

describe('music', () => {
  it('plays a mood, and fades out when asked to stop', () => {
    const m = create();
    m.music({ kind: 'mood', mood: MOODS.hub });
    expect(m.musicActive()).toBe(true);
    const playing = run(m, RATE * 2);
    expect(rms(playing, RATE, RATE * 2)).toBeGreaterThan(0.02);
    m.music(null, 200);
    const fading = run(m, RATE / 2);
    expect(rms(fading, 0, 2400)).toBeGreaterThan(rms(fading, 7200, 9600));
    expect(dsp.peak(fading.subarray(RATE * 0.25 * 2))).toBe(0);
    expect(m.musicActive()).toBe(false);
    expect(m.silent()).toBe(true);
  });

  it('loops a PCM loop without a seam: the same samples every time round', () => {
    const m = create();
    const data = pcmLoop(4800);
    m.music({ kind: 'pcm', data, channels: 2, loop: true });
    const out = run(m, 4800 * 3 + m.latency);
    for (let i = 0; i < 4800 * 3; i += 13) {
      expect(out[(i + m.latency) * 2]).toBe(Math.fround(data[(i % 4800) * 2]! / 32768));
      expect(out[(i + m.latency) * 2 + 1]).toBe(Math.fround(data[(i % 4800) * 2 + 1]! / 32768));
    }
    // Mono data plays on both sides; a loop that is not one ends.
    const mono = create();
    mono.music({ kind: 'pcm', data: Int16Array.from({ length: 2400 }, (_, i) => (i % 2 === 0 ? 4000 : -4000)), channels: 1, loop: false });
    const once = run(mono, 9600);
    expect(once[(100 + mono.latency) * 2]).toBe(once[(100 + mono.latency) * 2 + 1]);
    expect(dsp.peak(once.subarray((2400 + mono.latency + 1) * 2))).toBe(0);
    expect(mono.musicActive()).toBe(false);
  });

  it('crossfades from one song to the next without a jump in level', () => {
    const m = create();
    m.music({ kind: 'pcm', data: new Int16Array(RATE * 2).fill(8000), channels: 2, loop: true });
    run(m, 4800);
    m.music({ kind: 'pcm', data: new Int16Array(RATE * 2).fill(8000), channels: 2, loop: true }, 100);
    const out = run(m, 9600);
    // Two equal signals crossfading linearly sum to the same level throughout.
    for (let i = m.latency; i < 9600; i += 50) expect(out[i * 2]).toBeCloseTo(8000 / 32768, 4);
    // A third song during a crossfade drops the oldest at once: never three.
    m.music({ kind: 'mood', mood: MOODS.puzzle }, 100);
    m.music({ kind: 'mood', mood: MOODS.arcade }, 100);
    expect(dsp.peak(run(m, RATE))).toBeLessThan(0.9);
  });

  it('ducks under an alert by about 9 dB and comes back within half a second', () => {
    const m = create();
    m.setVolume('alerts', 0);
    m.music({ kind: 'pcm', data: new Int16Array(RATE * 2).fill(8000), channels: 2, loop: true });
    const level = 8000 / 32768;
    run(m, 4800);
    m.play('alert');
    const out = run(m, RATE);
    const at = (ms: number): number => out[((ms * RATE) / 1000 + m.latency) * 2]!;
    expect(at(0)).toBeCloseTo(level, 2);
    // Down within 60 ms, held while the alert sounds (305 ms)…
    expect(at(60) / level).toBeLessThan(0.45);
    expect(at(250) / level).toBeCloseTo(0.355, 2);
    // …and back within about 400 ms of its end.
    expect(at(450) / level).toBeLessThan(0.9);
    expect(at(900) / level).toBeGreaterThan(0.97);
    // A plain cue does not duck; duck(true) holds until released.
    m.play('beep');
    m.setVolume('effects', 0);
    expect(run(m, 9600)[9000 * 2]! / level).toBeGreaterThan(0.97);
    m.duck(true);
    expect(run(m, RATE)[(RATE - 1) * 2]! / level).toBeCloseTo(0.355, 2);
    m.duck(false);
    expect(run(m, RATE)[(RATE - 1) * 2]! / level).toBeGreaterThan(0.99);
  });

  it('muffles while paused: quieter, and without its highs', () => {
    const high = new Int16Array(RATE * 2);
    for (let i = 0; i < RATE; i++) high[i * 2] = high[i * 2 + 1] = Math.round(8000 * dsp.sinTurn((i * 6000) / RATE));
    const low = new Int16Array(RATE * 2);
    for (let i = 0; i < RATE; i++) low[i * 2] = low[i * 2 + 1] = Math.round(8000 * dsp.sinTurn((i * 100) / RATE));
    const measure = (data: Int16Array): [number, number, number] => {
      const m = create();
      m.music({ kind: 'pcm', data, channels: 2, loop: true });
      const before = rms(run(m, RATE), RATE / 2, RATE);
      m.pause(true);
      const during = rms(run(m, RATE), RATE / 2, RATE);
      m.pause(false);
      const after = rms(run(m, RATE), RATE / 2, RATE);
      return [before, during, after];
    };
    const [lowBefore, lowDuring, lowAfter] = measure(low);
    const [highBefore, highDuring, highAfter] = measure(high);
    // 100 Hz passes the filter: only the 12 dB drop. 6 kHz loses about 28 dB more.
    expect(lowDuring / lowBefore).toBeCloseTo(0.251, 1);
    expect(highDuring / highBefore).toBeLessThan(0.02);
    expect(lowAfter / lowBefore).toBeCloseTo(1, 3);
    expect(highAfter / highBefore).toBeCloseTo(1, 3);
  });

  it('plays a jingle once over the music, which steps back for it', () => {
    const m = create();
    m.music({ kind: 'pcm', data: new Int16Array(RATE * 2).fill(8000), channels: 2, loop: true });
    run(m, RATE);
    m.jingle({ kind: 'mood', mood: MOODS.levelup });
    const during = run(m, RATE);
    expect(dsp.peak(during)).toBeGreaterThan(0.2);
    run(m, RATE * 6);
    const after = run(m, RATE);
    // The jingle is over: the steady music level is all there is.
    for (let i = 0; i < RATE; i += 500) expect(after[i * 2]).toBeCloseTo(8000 / 32768, 3);
    expect(m.musicActive()).toBe(true);
    m.stop();
    run(m, RATE);
    expect(m.silent()).toBe(true);
  });
});

describe('golden', () => {
  const scene = (): string => {
    const m = lib.createMixer({ rate: RATE });
    for (const id of ['nav.move', 'ui.confirm', 'alert.attention', 'sfx.explode', 'duck.quack']) {
      const spec = CUES[id]!;
      m.setClip(id, dsp.renderPatch(spec.patch, RATE), { bus: spec.bus, priority: spec.priority, ...(spec.duck === true ? { duck: true } : {}) });
    }
    const parts: Float32Array[] = [];
    m.setVolume('music', 0.6);
    m.music({ kind: 'mood', mood: MOODS.arcade });
    parts.push(run(m, 24_000));
    m.play('nav.move', { pan: -0.4 });
    m.play('ui.confirm');
    parts.push(run(m, 12_000));
    m.play('alert.attention');
    m.play('sfx.explode', { volume: 0.8, pitch: -3 });
    parts.push(run(m, 24_000));
    m.pause(true);
    m.play('duck.quack', { pan: 0.5 });
    parts.push(run(m, 24_000));
    m.pause(false);
    m.setVolume('master', 0.5);
    m.music({ kind: 'mood', mood: MOODS.puzzle }, 300);
    parts.push(run(m, 36_000));
    m.jingle({ kind: 'mood', mood: MOODS.victory });
    parts.push(run(m, 24_000));
    const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    expect(dsp.peak(all)).toBeLessThanOrEqual(0.892);
    return hash(all);
  };

  it('a scripted scene is sample-exact, twice over', () => {
    const first = scene();
    expect(scene()).toBe(first);
    expect(first).toMatchInlineSnapshot(`"3127422d"`);
  });
});
