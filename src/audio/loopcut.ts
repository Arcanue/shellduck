/**
 * Turns a decoded music track into a loop that repeats without a seam, or a stinger into a clean
 * one-shot. Pure sample work (no files, no tools): scripts/music/build-loops.mts decodes the track,
 * calls this, and writes the result.
 *
 * A loop is cut like this:
 * 1. Leading and trailing silence goes (generated tracks start and end with some).
 * 2. The loop length is a whole number of bars when the tempo is known, so the beat carries over the
 *    seam; then the end point is nudged by up to 80 ms to where the music after it best matches the
 *    music at the start (generated tracks do not keep their tempo to the sample).
 * 3. The first moments of the loop are a crossfade from what followed the end point into the start.
 *    So the last sample of the loop is followed, at the wrap, by the very sample that followed it in
 *    the track: no click, and no gap.
 * 4. The level is normalised to a peak (the same for every track, so they sit alike in the mix).
 */

export interface LoopCutOptions {
  /** Sample rate of `pcm`. */
  readonly rate: number;
  /** True: cut a seamless loop. False: a one-shot (trimmed, with a short fade at the end). */
  readonly loop: boolean;
  /** Tempo, when known: the loop is then a whole number of bars of four beats. */
  readonly bpm?: number;
  /** Length of the crossfade at the seam in ms (default 400). */
  readonly crossfadeMs?: number;
  /** Peak after normalising, 0..1 (default 0.7, about −3 dBFS). */
  readonly peak?: number;
}

export interface LoopCut {
  /** Interleaved stereo, 16-bit. */
  readonly samples: Int16Array;
  readonly frames: number;
  /** Where in the source the loop starts (after the silence). */
  readonly startFrame: number;
  /** Frames of crossfade at the start of the loop (0 for a one-shot). */
  readonly crossfadeFrames: number;
  /** Whole bars in the loop, when the tempo was given and the track was long enough. */
  readonly bars?: number;
  /** The gain that was applied. */
  readonly gain: number;
  /** How alike the two sides of the seam were, −1..1 (a loop only). */
  readonly match?: number;
}

const SILENCE = 0.004;

/** Cuts `pcm` (interleaved stereo, 16-bit). Throws when the track is silent or too short to loop. */
export function cutLoop(pcm: Int16Array, options: LoopCutOptions): LoopCut {
  const rate = options.rate;
  const total = Math.floor(pcm.length / 2);
  const level = (frame: number): number => Math.max(Math.abs(pcm[frame * 2]!), Math.abs(pcm[frame * 2 + 1]!)) / 32768;
  let first = 0;
  while (first < total && level(first) < SILENCE) first++;
  let last = total - 1;
  while (last > first && level(last) < SILENCE) last--;
  if (first >= total || last - first < rate / 10) throw new Error('the track is silent');

  const targetPeak = options.peak ?? 0.7;
  const finish = (out: Float32Array, startFrame: number, extra: Partial<LoopCut>): LoopCut => {
    let peak = 0;
    for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]!));
    const gain = peak > 0 ? targetPeak / peak : 1;
    const samples = new Int16Array(out.length);
    for (let i = 0; i < out.length; i++) samples[i] = Math.max(-32767, Math.min(32767, Math.round(out[i]! * gain * 32767)));
    return { samples, frames: out.length / 2, startFrame, crossfadeFrames: 0, gain, ...extra };
  };

  if (!options.loop) {
    const start = Math.max(0, first - Math.floor(rate * 0.005));
    const end = Math.min(total, last + 1 + Math.floor(rate * 0.05));
    const frames = end - start;
    const out = new Float32Array(frames * 2);
    const fade = Math.min(frames, Math.floor(rate * 0.03));
    for (let i = 0; i < frames; i++) {
      const g = i >= frames - fade ? (frames - i) / fade : 1;
      out[i * 2] = (pcm[(start + i) * 2]! / 32768) * g;
      out[i * 2 + 1] = (pcm[(start + i) * 2 + 1]! / 32768) * g;
    }
    return finish(out, start, {});
  }

  const available = last + 1 - first;
  const fadeFrames = Math.floor(((options.crossfadeMs ?? 400) * rate) / 1000);
  const search = Math.floor(rate * 0.08);
  const window = Math.floor(rate * 1.0);
  const reserve = Math.max(fadeFrames, window) + search;
  if (available < reserve * 2 + rate) throw new Error('the track is too short to loop');
  // Candidate lengths: the longest whole number of bars that fits, and one and two bars fewer (the
  // best seam is not always at the very end); without a tempo, simply as long as possible.
  const lengths: { readonly frames: number; readonly bars?: number }[] = [];
  if (options.bpm !== undefined && options.bpm > 0) {
    const bar = (4 * 60 * rate) / options.bpm;
    const whole = Math.floor((available - reserve) / bar);
    for (let k = whole; k >= Math.max(2, whole - 2); k--) lengths.push({ frames: Math.round(k * bar), bars: k });
  }
  if (lengths.length === 0) lengths.push({ frames: available - reserve });

  // Where does the music after the end best match the music at the start? Mono, every eighth frame.
  const STEP = 8;
  const mono = (frame: number): number => (pcm[frame * 2]! + pcm[frame * 2 + 1]!) / 65536;
  let energyA = 0;
  for (let i = 0; i < window; i += STEP) energyA += mono(first + i) ** 2;
  let length = lengths[0]!.frames;
  let bars = lengths[0]!.bars;
  let bestScore = -Infinity;
  let chosen = length;
  for (const candidate of lengths) {
    for (let lag = -search; lag <= search; lag += 4) {
      const at = first + candidate.frames + lag;
      if (at + window > total) break;
      let dot = 0;
      let energyB = 0;
      for (let i = 0; i < window; i += STEP) {
        const b = mono(at + i);
        dot += mono(first + i) * b;
        energyB += b * b;
      }
      const score = energyA > 0 && energyB > 0 ? dot / Math.sqrt(energyA * energyB) : 0;
      // A shorter loop has to be clearly better to win.
      if (score > bestScore + (candidate.frames < chosen ? 0.05 : 0)) {
        bestScore = score;
        chosen = candidate.frames;
        length = candidate.frames + lag;
        bars = candidate.bars;
      }
    }
  }
  const match = Math.max(-1, Math.min(1, bestScore === -Infinity ? 0 : bestScore));

  const out = new Float32Array(length * 2);
  // Keep the power steady through the crossfade, whatever the likeness of the two sides.
  const r = Math.max(0, match);
  for (let i = 0; i < length; i++) {
    const head = first + i;
    if (i < fadeFrames && first + length + i < total) {
      const t = (i + 1) / (fadeFrames + 1);
      const norm = 1 / Math.sqrt(t * t + (1 - t) * (1 - t) + 2 * t * (1 - t) * r);
      const a = t * norm;
      const b = (1 - t) * norm;
      const tail = first + length + i;
      out[i * 2] = (pcm[head * 2]! * a + pcm[tail * 2]! * b) / 32768;
      out[i * 2 + 1] = (pcm[head * 2 + 1]! * a + pcm[tail * 2 + 1]! * b) / 32768;
    } else {
      out[i * 2] = pcm[head * 2]! / 32768;
      out[i * 2 + 1] = pcm[head * 2 + 1]! / 32768;
    }
  }
  return finish(out, first, { crossfadeFrames: fadeFrames, match, ...(bars !== undefined ? { bars } : {}) });
}

/** The samples of a 16-bit PCM WAV file, as interleaved stereo (mono is doubled). Undefined when it is not one. */
export function readWav(bytes: Uint8Array): { readonly rate: number; readonly samples: Int16Array } | undefined {
  if (bytes.length < 44) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number): string => String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return undefined;
  let rate = 0;
  let channels = 0;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    if (id === 'fmt ') {
      if (view.getUint16(at + 8, true) !== 1 || view.getUint16(at + 22, true) !== 16) return undefined;
      channels = view.getUint16(at + 10, true);
      rate = view.getUint32(at + 12, true);
    } else if (id === 'data') {
      if (rate === 0 || (channels !== 1 && channels !== 2)) return undefined;
      // afconvert writes a data size of 0 or 0xffffffff when it streams: take what is there.
      const bytesHere = Math.min(size === 0 || size === 0xffffffff ? Infinity : size, bytes.length - at - 8) & ~1;
      const frames = Math.floor(bytesHere / 2 / channels);
      const samples = new Int16Array(frames * 2);
      for (let i = 0; i < frames; i++) {
        const l = view.getInt16(at + 8 + i * channels * 2, true);
        samples[i * 2] = l;
        samples[i * 2 + 1] = channels === 2 ? view.getInt16(at + 8 + i * channels * 2 + 2, true) : l;
      }
      return { rate, samples };
    }
    at += 8 + size + (size & 1);
  }
  return undefined;
}

/** A 16-bit PCM WAV file of interleaved stereo samples. */
export function writeWav(samples: Int16Array, rate: number): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(out.buffer);
  const tag = (at: number, text: string): void => {
    for (let i = 0; i < 4; i++) out[at + i] = text.charCodeAt(i);
  };
  tag(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i]!, true);
  return out;
}
