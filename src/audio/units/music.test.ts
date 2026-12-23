// The procedural music: every mood renders, loops without a seam (sample-exact), does not depend on
// block sizes, and a pass is never the pass before it note for note.

import { describe, expect, it } from 'vitest';

import { CORE_MOODS, MOODS, moodOfTrack, MUSIC_TRACKS, type MoodId } from '../moods.js';
import { loadUnits } from './compose.js';
import type { MusicNote } from './music.js';

const { dsp, music } = loadUnits();
/** A low rate keeps the suite quick; the engine's own rate is covered by one mood below. */
const RATE = 16_000;
const LOOPS = (Object.keys(MOODS) as MoodId[]).filter((id) => MOODS[id].loop);
const JINGLES = (Object.keys(MOODS) as MoodId[]).filter((id) => !MOODS[id].loop);

const render = (id: MoodId, frames: number, options: { rate?: number; period?: number; block?: (at: number) => number } = {}): Float32Array => {
  const seq = music.createSequencer(MOODS[id], { rate: options.rate ?? RATE, period: options.period ?? 0 });
  const out = new Float32Array(frames * 2);
  for (let at = 0; at < frames; ) {
    const n = Math.min(frames - at, options.block?.(at) ?? 1024);
    seq.render(out, n, at);
    at += n;
  }
  return out;
};
const hash = (pcm: Float32Array): string => `${pcm.length / 2}:${dsp.hash16(dsp.toInt16(pcm)).toString(16).padStart(8, '0')}`;
const lead = (notes: readonly MusicNote[]): string[] => {
  const bars: string[] = [];
  for (const n of notes) if (n.track === 0) bars[n.bar] = `${bars[n.bar] ?? ''}${n.step}:${n.midi}:${n.frames} `;
  return bars;
};

describe('the moods', () => {
  it('cover what the hub asks for: four loops, three jingles, and a mood for every music track', () => {
    expect([...CORE_MOODS]).toEqual(['hub', 'arcade', 'puzzle', 'lobby', 'victory', 'defeat', 'levelup']);
    for (const id of ['hub', 'arcade', 'puzzle', 'lobby'] as const) expect(MOODS[id].loop).toBe(true);
    for (const id of ['victory', 'defeat', 'levelup'] as const) expect(MOODS[id].loop).toBe(false);
    for (const track of ['bgm.hub', 'bgm.arcade', 'bgm.calm', 'bgm.action', 'bgm.party', 'bgm.lobby', 'bgm.pause']) expect(moodOfTrack(track), track).toBeDefined();
    expect(moodOfTrack('some-game/theme')).toBeUndefined();
    expect(moodOfTrack('constructor')).toBeUndefined();
    for (const track of MUSIC_TRACKS) expect(MOODS[moodOfTrack(track)!]).toBeDefined();
    for (const [id, mood] of Object.entries(MOODS)) {
      expect(mood.id).toBe(id);
      expect(mood.scale.length).toBe(7);
      for (const bar of mood.bars) expect(mood.sections[bar.charAt(0)], `${id} ${bar}`).toBeDefined();
      for (const section of Object.values(mood.sections)) {
        for (const pattern of [...(section.rhythms ?? []), ...(section.ends ?? []), section.bass, section.kick, section.snare, section.hat, section.fill]) if (pattern !== undefined) expect(pattern.length, `${id} ${pattern}`).toBe(mood.steps ?? 16);
      }
    }
  });

  it('a looping mood is at least 55 seconds long before anything can repeat; a jingle is short', () => {
    for (const id of LOOPS) {
      const seq = music.createSequencer(MOODS[id], { rate: RATE });
      expect(seq.cycleFrames / RATE, id).toBeGreaterThanOrEqual(55);
      expect(seq.cycleFrames / RATE, id).toBeLessThan(120);
    }
    for (const id of JINGLES) {
      const pcm = music.renderLoop(MOODS[id], { rate: RATE });
      expect(pcm.length / 2 / RATE, id).toBeGreaterThan(2);
      expect(pcm.length / 2 / RATE, id).toBeLessThan(12);
    }
  });
});

describe('the sequencer', () => {
  it('makes sound on every track, in both channels, inside full scale', () => {
    for (const id of Object.keys(MOODS) as MoodId[]) {
      const notes = music.notes(MOODS[id], { rate: RATE }, 0);
      const tracks = new Set(notes.map((n) => n.track));
      // Lead, echo, bass and a kick everywhere; the arpeggio and hats where the mood has them.
      for (const track of [0, 1, 3, 4]) expect(tracks.has(track), `${id} track ${track}`).toBe(true);
      const pcm = render(id, RATE * 8);
      expect(dsp.peak(pcm), id).toBeGreaterThan(0.15);
      expect(dsp.peak(pcm), id).toBeLessThan(0.95);
      let left = 0;
      let right = 0;
      for (let i = 0; i < pcm.length; i += 2) {
        left += pcm[i]! * pcm[i]!;
        right += pcm[i + 1]! * pcm[i + 1]!;
      }
      expect(left, id).toBeGreaterThan(0);
      expect(right, id).toBeGreaterThan(0);
      expect(Math.abs(left - right) / (left + right), id).toBeLessThan(0.5);
    }
  });

  it('does not depend on how it is asked: any block sizes give the same samples', () => {
    for (const id of ['hub', 'lobby', 'victory'] as const) {
      const frames = RATE * 12;
      const whole = hash(render(id, frames, { block: () => frames }));
      expect(hash(render(id, frames, { block: () => 160 })), id).toBe(whole);
      expect(hash(render(id, frames, { block: (at) => 1 + ((at * 7919) % 997) })), id).toBe(whole);
    }
  });

  it('a gain scales the output and nothing else', () => {
    const seq = music.createSequencer(MOODS.hub, { rate: RATE });
    const plain = render('hub', 4000);
    const half = new Float32Array(8000);
    seq.render(half, 1500, 0, 0.5);
    seq.render(half, 2500, 1500, 0.5);
    for (let i = 0; i < 8000; i++) expect(half[i]).toBe(Math.fround(plain[i]! * 0.5));
  });

  it('is periodic sample for sample once the first period has played (a seamless loop)', () => {
    for (const id of LOOPS) {
      const period = id === 'hub' ? 2 : 1;
      const seq = music.createSequencer(MOODS[id], { rate: RATE, period });
      const span = seq.cycleFrames * period;
      const pcm = render(id, span * 3, { period });
      // Period 2 and period 3 are the same samples; period 1 differs only where period 0 had no tails.
      let differences = 0;
      for (let i = 0; i < span * 2; i++) if (pcm[span * 2 + i] !== pcm[span * 4 + i]) differences++;
      expect(differences, id).toBe(0);
      // And the loop file is exactly that period: its last frame runs into its first.
      const loop = music.renderLoop(MOODS[id], { rate: RATE, period });
      expect(loop.length, id).toBe(span * 2);
      let loopDifferences = 0;
      for (let i = 0; i < span * 2; i++) if (loop[i] !== pcm[span * 2 + i]) loopDifferences++;
      expect(loopDifferences, id).toBe(0);
      // The short warm-up and a whole pass of warm-up agree.
      expect(hash(music.renderLoop(MOODS[id], { rate: RATE, period, startFrame: -1 })), id).toBe(hash(loop));
      // Something does ring over the seam (otherwise this proves little): the first period starts drier.
      let headDifferences = 0;
      for (let i = 0; i < RATE; i++) if (pcm[i] !== pcm[span * 2 + i]) headDifferences++;
      expect(headDifferences, id).toBeGreaterThan(0);
    }
  }, 60_000);

  it('the seam is no louder a step than the music itself makes', () => {
    for (const id of LOOPS) {
      const loop = music.renderLoop(MOODS[id], { rate: RATE });
      const frames = loop.length / 2;
      let worst = 0;
      for (let i = 1; i < frames; i++) worst = Math.max(worst, Math.abs(loop[i * 2]! - loop[(i - 1) * 2]!));
      const seam = Math.abs(loop[0]! - loop[(frames - 1) * 2]!);
      expect(seam, id).toBeLessThanOrEqual(worst);
    }
  }, 60_000);

  it('never plays a pass the way it played the one before, and keeps its theme', () => {
    for (const id of LOOPS) {
      const passes = [0, 1, 2, 3, 4, 5].map((pass) => lead(music.notes(MOODS[id], { rate: RATE }, pass)));
      const bars = MOODS[id].bars.length;
      for (let a = 0; a < passes.length; a++) {
        for (let b = a + 1; b < passes.length; b++) {
          let same = 0;
          for (let bar = 0; bar < bars; bar++) if (passes[a]![bar] === passes[b]![bar]) same++;
          // Different in at least a tenth of the bars, the same in at least a quarter (it is one tune).
          expect(bars - same, `${id} pass ${a} vs ${b}`).toBeGreaterThanOrEqual(Math.ceil(bars / 10));
          expect(same, `${id} pass ${a} vs ${b}`).toBeGreaterThanOrEqual(Math.floor(bars / 4));
        }
      }
      // With a period the passes come round again, exactly.
      expect(lead(music.notes(MOODS[id], { rate: RATE, period: 2 }, 2))).toEqual(lead(music.notes(MOODS[id], { rate: RATE, period: 2 }, 0)));
      expect(lead(music.notes(MOODS[id], { rate: RATE, period: 2 }, 1))).not.toEqual(lead(music.notes(MOODS[id], { rate: RATE, period: 2 }, 0)));
    }
  });

  it('keeps the melody in a singable range and on the scale', () => {
    for (const id of LOOPS) {
      const mood = MOODS[id];
      for (const pass of [0, 1, 2]) {
        for (const note of music.notes(mood, { rate: RATE }, pass)) {
          if (note.track > 3) continue;
          expect(mood.scale.includes(((note.midi - mood.root) % 12 + 12) % 12), `${id} ${note.midi}`).toBe(true);
          if (note.track === 0) {
            expect(note.midi, id).toBeGreaterThanOrEqual(55);
            expect(note.midi, id).toBeLessThanOrEqual(91);
          }
          expect(note.frames / RATE, id).toBeLessThanOrEqual(2.7);
        }
      }
    }
  });

  it('a jingle plays once and ends', () => {
    for (const id of JINGLES) {
      const seq = music.createSequencer(MOODS[id], { rate: RATE });
      const buf = new Float32Array(RATE * 2);
      let seconds = 0;
      while (seq.render(buf.fill(0), RATE) && seconds < 30) seconds++;
      expect(seq.ended(), id).toBe(true);
      expect(seconds, id).toBeLessThan(14);
      // After the end it stays silent.
      seq.render(buf.fill(0), RATE);
      expect(dsp.peak(buf), id).toBe(0);
    }
  });

  it('is sample-exact (golden hashes of the first seconds of every mood, and one at the engine rate)', () => {
    expect(Object.fromEntries((Object.keys(MOODS) as MoodId[]).map((id) => [id, hash(render(id, RATE * 6))]))).toMatchSnapshot();
    expect(hash(render('hub', 48_000 * 4, { rate: 48_000 }))).toMatchSnapshot();
  });
});
