/**
 * The adaptive quality ladder (report 02 §4.3, report 05 §2.8 #10).
 *
 * The presenter keeps one DSR fence in flight. When the terminal acknowledges frames more slowly
 * than the frame period, or the main thread spends too long encoding, or frames carry more bytes than
 * the budget aims for, the ladder steps down one rung: fps first (60 → 30 → 20 → 15), then pixel resolution (octant →
 * sextant → quadrant → half), then colour depth (24-bit → 5-bit RGB, and on a slow link → 256 colours). It climbs back
 * one rung only after a sustained stretch of clear headroom, and waits longer after every climb that
 * did not hold, so it settles instead of oscillating between two rungs.
 *
 * **Round trip or bytes?** A slow fence has two possible causes, and only one of them is fixed by
 * sending less. Fence latency is about `rtt + bytes / throughput`: a fixed round trip (SSH, a
 * terminal slow to answer DSR) plus the time the terminal takes to eat the frame. The ladder fits
 * that line to recent (bytes, latency) samples (`estimateLink`). When the round trip alone fills the
 * frame period, or the bytes explain only a small share of the latency, coarser pixels or fewer
 * colours cannot help: it then takes only fps steps (and stays put once none are left) instead of
 * walking every rung down to 256 colours and staying there. Frames over the byte target, slow
 * writes are load, and step down whatever the link looks like. A slow encode is a busy computer: only
 * fewer frames help it.
 *
 * **A hiccup is not pressure.** A screenshot, Mission Control or a build starting stops a window for a
 * few tenths of a second, and frames pile up behind it. Pressure has to last (`sustainMs`) before
 * anything steps down: four screenshots in a row once walked a fast terminal down to 256 colours.
 *
 * **A local terminal keeps its colours.** The 256-colour cube has few dark tones besides grey, so a
 * dimmed picture loses its colours in it. That is only worth it where every byte crosses a slow link
 * (the ssh and slow budgets).
 *
 * **The byte target is a rate.** `budget.bytesPerFrame` is what a frame may carry at the budget's
 * fps (64 KB at 30 fps on a local GPU terminal). A frame over it is pressure even when the terminal
 * keeps up: a fast local terminal acknowledges 130 KB frames in time, and the same game then stalls
 * on a slower one. A few large frames in a row are not (a crash flash, a menu opening: fewer than
 * `downThreshold` of the last `windowFrames`). At a slower rung a frame may carry proportionally more
 * (`frameTarget`), so a window too large for the target at 30 fps settles at 20 or 15 fps in full
 * colour and does not walk on down to 256 colours. Frames over `budget.hardCapBytes` are over at
 * every rung.
 *
 * **The target is also the cap.** The embedder gives the presenter the rung's `frameTarget` as its
 * frame cap (`Presenter.setFrameCap`), so a game frame never carries more: a repaint that needs more
 * (a crash flash in a 200×60 window) goes out over two frames. Such a frame arrives here as
 * `deferred` and counts as load exactly like a frame over the target did, so the ladder steps the
 * same way as before; what changed is that the terminal never gets the oversized frame.
 *
 * Headroom to climb is measured, not assumed: low fence latency at the better rung's period and
 * frames that would fit the better rung's byte target.
 *
 * The ladder is pure bookkeeping: it never touches the loop, the surface or the presenter. The game
 * host applies a changed rung (`loop.setRenderFps`, `root.setPixelMode`, a new quantizer).
 */

import type { ColorDepth, FrameBudget, FrameSample, PixelMode, QualityLadder, QualityStep } from '../contracts/index.js';
import { FRAME_BUDGETS, PIXEL_MODES, STAGE_BUDGET_MS } from '../contracts/index.js';

/** The fps rungs, best first (report 05 §2.8 #10 plus 15 fps for slow links, synthesis §3.8). */
export const LADDER_FPS: readonly number[] = Object.freeze([60, 30, 20, 15]);

/** Tuning for `createQualityLadder`. Defaults in LADDER_DEFAULTS. */
export interface LadderOptions {
  /** Samples remembered for the step-down decision. */
  readonly windowFrames: number;
  /** Bad samples within the window that trigger a step down ("several frames"). */
  readonly downThreshold: number;
  /** A fence latency above `latencyFactor` × the frame period is a bad sample. */
  readonly latencyFactor: number;
  /** Encode time above this is a bad sample (4 × the 0.5 ms stage budget by default). */
  readonly encodeLimitMs: number;
  /** How long the pressure has to last, without the window clearing, before a step down. */
  readonly sustainMs: number;
  /** Least time between two step-downs, so the effect of one is measured before the next. */
  readonly cooldownMs: number;
  /** Clear headroom needed before climbing one rung. */
  readonly recoverAfterMs: number;
  /** Ceiling for the recovery wait, which doubles after every climb that falls back quickly. */
  readonly maxRecoverMs: number;
  /**
   * A sample has headroom when its fence latency is under `headroomFactor` × the period of the rung
   * above, its encode time under `headroomFactor` × `encodeLimitMs`, and its bytes within the byte
   * target of the rung above (`frameTarget`). Anything else (including a bad sample) restarts the
   * recovery wait.
   */
  readonly headroomFactor: number;
  /** Samples with a fence latency the round-trip model is fitted to (about 3 s at 30 fps). */
  readonly modelFrames: number;
  /**
   * Pixel and colour steps only help when the bytes explain at least this share of the frame period
   * (the rest is the round trip, which only an fps step works around).
   */
  readonly byteShare: number;
}

/** Default ladder tuning. */
export const LADDER_DEFAULTS: LadderOptions = Object.freeze({
  windowFrames: 10,
  downThreshold: 5,
  latencyFactor: 1,
  encodeLimitMs: STAGE_BUDGET_MS.encode * 4,
  sustainMs: 700,
  cooldownMs: 1000,
  recoverAfterMs: 5000,
  maxRecoverMs: 60_000,
  headroomFactor: 0.6,
  modelFrames: 90,
  byteShare: 0.25,
});

/** What the fence latencies say about the link (see the file comment). */
export interface LinkEstimate {
  /** The fixed part of the fence latency: what an empty frame would take. */
  readonly rttMs: number;
  /** The part a typical recent frame's bytes add on top. */
  readonly byteMs: number;
  /** Extra latency per byte, when the frames varied enough in size to tell (else undefined). */
  readonly msPerByte: number | undefined;
}

/**
 * Fits `latency ≈ rtt + bytes × msPerByte` to samples: the mean of the larger half of the frames
 * against the mean of the smaller half gives the slope; the intercept is the round trip, never more
 * than the fastest fence seen. When the frames are all about the same size the slope cannot be told,
 * and the fastest fence stands for the round trip. Undefined with fewer than 6 samples.
 */
export function estimateLink(bytes: ArrayLike<number>, latency: ArrayLike<number>, count: number): LinkEstimate | undefined {
  if (count < 6) return undefined;
  const order = Array.from({ length: count }, (_, i) => i).sort((a, b) => bytes[a]! - bytes[b]!);
  const half = count >> 1;
  let mbS = 0;
  let mlS = 0;
  let mbL = 0;
  let mlL = 0;
  let minLat = Number.POSITIVE_INFINITY;
  for (let k = 0; k < count; k++) {
    const i = order[k]!;
    if (latency[i]! < minLat) minLat = latency[i]!;
    if (k < half) {
      mbS += bytes[i]!;
      mlS += latency[i]!;
    } else {
      mbL += bytes[i]!;
      mlL += latency[i]!;
    }
  }
  mbS /= half;
  mlS /= half;
  mbL /= count - half;
  mlL /= count - half;
  const meanBytes = (mbS * half + mbL * (count - half)) / count;
  const meanLat = (mlS * half + mlL * (count - half)) / count;
  if (mbL - mbS >= Math.max(1024, 0.2 * mbS)) {
    const msPerByte = Math.max(0, (mlL - mlS) / (mbL - mbS));
    const rttMs = Math.min(minLat, Math.max(0, mlS - msPerByte * mbS));
    return { rttMs, byteMs: Math.max(0, meanLat - rttMs, msPerByte * meanBytes), msPerByte };
  }
  return { rttMs: minLat, byteMs: Math.max(0, meanLat - minLat), msPerByte: undefined };
}

/**
 * The bytes a frame may carry at `fps` before it counts as pressure: the budget's target at the
 * budget's own fps and faster, proportionally more below it (the target is a rate, see the file
 * comment), and never more than the hard cap.
 */
export function frameTarget(budget: FrameBudget, fps: number): number {
  const scale = fps > 0 && fps < budget.fps ? budget.fps / fps : 1;
  return Math.min(budget.hardCapBytes, budget.bytesPerFrame * scale);
}

/** What the default rungs are built from. */
export interface LadderRungInputs {
  readonly budget: FrameBudget;
  /** Pixel modes the terminal renders, coarsest first (TerminalCaps.pixelModes). */
  readonly pixelModes: readonly PixelMode[];
  /** The terminal's colour depth (TerminalCaps.colorDepth). */
  readonly colorDepth: ColorDepth;
  /**
   * Pixel modes the game draws with when the host sets them (GameMeta.pixelModes). A mode the game
   * ignores would be a rung that costs a step and saves nothing. Default: all of the terminal's.
   */
  readonly gamePixelModes?: readonly PixelMode[];
  /** The player opted into 60 fps (synthesis §3.8: 30 default, 60 opt-in); still capped by `budget.maxFps`. */
  readonly allow60?: boolean;
  /** Lowest fps the ladder may reach (default the lowest of LADDER_FPS). */
  readonly minFps?: number;
}

/**
 * The default rungs for a terminal, best first, in the order report 02 §4.3 degrades: every fps step
 * at the finest pixel mode and full colour, then coarser pixel modes down to 'half' at the lowest fps,
 * then (truecolor terminals only) 5-bit RGB and, over a slow link, the 256-colour cube.
 */
export function defaultLadderRungs(inputs: LadderRungInputs): readonly QualityStep[] {
  const { budget, colorDepth } = inputs;
  const top = inputs.allow60 === true ? budget.maxFps : Math.min(budget.fps, budget.maxFps);
  const floor = Math.min(inputs.minFps ?? LADDER_FPS[LADDER_FPS.length - 1]!, top);
  const fpsSteps = [top, ...LADDER_FPS.filter((f) => f < top && f >= floor)];

  // Finest first, never below 'half' unless the terminal has nothing better than 'cell'; and only
  // modes the game really draws with.
  const terminal = PIXEL_MODES.filter((m) => inputs.pixelModes.includes(m)).reverse();
  const game = inputs.gamePixelModes;
  const available = game === undefined ? terminal : terminal.filter((m) => game.includes(m));
  const pixelSteps: PixelMode[] = available.filter((m) => m !== 'cell');
  if (pixelSteps.length === 0) pixelSteps.push(available[0] ?? terminal.find((m) => m !== 'cell') ?? 'cell');

  const rungs: QualityStep[] = [];
  const finest = pixelSteps[0]!;
  for (const fps of fpsSteps) rungs.push({ fps, pixelMode: finest, colorDepth, rgbBits: 8 });
  const lowestFps = fpsSteps[fpsSteps.length - 1]!;
  for (const pixelMode of pixelSteps.slice(1)) rungs.push({ fps: lowestFps, pixelMode, colorDepth, rgbBits: 8 });
  const coarsest = pixelSteps[pixelSteps.length - 1]!;
  if (colorDepth === 'truecolor') {
    rungs.push({ fps: lowestFps, pixelMode: coarsest, colorDepth: 'truecolor', rgbBits: 5 });
    if (budget.hardCapBytes <= FRAME_BUDGETS.ssh.hardCapBytes) rungs.push({ fps: lowestFps, pixelMode: coarsest, colorDepth: '256', rgbBits: 8 });
  }
  return Object.freeze(rungs.map((r) => Object.freeze(r)));
}

/** The quality ladder in its live form: the contract plus the numbers `--perf` shows. */
export interface AdaptiveQualityLadder extends QualityLadder {
  /** Index of `current` in `rungs` (0 = best). */
  readonly index: number;
  /** Bad samples in the current window. */
  readonly badFrames: number;
  /** Current wait before climbing (grows after climbs that did not hold). */
  readonly recoverDelayMs: number;
  /** The round-trip model behind the step-down choice (`--perf`, tests). */
  readonly link: LinkEstimate | undefined;
  /** What the last step down was about, for the log: how many samples, of which kind, and the worst of each. */
  readonly why: string;
}

/** The quality ladder for a budget, over the rungs the terminal can show (best first). */
export function createQualityLadder(budget: FrameBudget, rungs: readonly QualityStep[], options: Partial<LadderOptions> = {}): AdaptiveQualityLadder {
  if (rungs.length === 0) throw new RangeError('a quality ladder needs at least one rung');
  const o: LadderOptions = { ...LADDER_DEFAULTS, ...options };
  if (!(Number.isInteger(o.windowFrames) && o.windowFrames >= 1)) throw new RangeError('windowFrames must be an integer ≥ 1');
  if (!(Number.isInteger(o.downThreshold) && o.downThreshold >= 1 && o.downThreshold <= o.windowFrames)) {
    throw new RangeError('downThreshold must be an integer in 1..windowFrames');
  }

  let index = 0;
  // Ring of the last `windowFrames` verdicts (1 = bad), and which of them were load (bytes over the
  // target, a slow write or encode) rather than a slow or missing fence.
  const window = new Uint8Array(o.windowFrames);
  const loadWindow = new Uint8Array(o.windowFrames);
  let filled = 0;
  let cursor = 0;
  let bad = 0;
  let loadBad = 0;
  // Ring of (bytes, fence latency) for the round-trip model.
  const modelBytes = new Float64Array(o.modelFrames);
  const modelLatency = new Float64Array(o.modelFrames);
  let modelCount = 0;
  let modelCursor = 0;
  let lastDownAt = Number.NEGATIVE_INFINITY;
  let lastClimbAt = Number.NEGATIVE_INFINITY;
  let headroomSince: number | undefined;
  /** Since when the window has been bad enough for a step. */
  let pressureSince: number | undefined;
  let recoverDelay = o.recoverAfterMs;

  // Why the samples of this window were bad, for the log.
  let causes = new Map<string, { n: number; worst: number }>();
  let why = '';
  const note = (s: FrameSample, rung: QualityStep): void => {
    const add = (kind: string, value: number): void => {
      const c = causes.get(kind);
      causes.set(kind, { n: (c?.n ?? 0) + 1, worst: Math.max(c?.worst ?? 0, value) });
    };
    if (s.skipped) add('held back, ms', 0);
    if (s.fenceLatencyMs !== undefined && s.fenceLatencyMs > periodOf(rung) * o.latencyFactor) add('answer, ms', s.fenceLatencyMs);
    if (s.encodeMs > o.encodeLimitMs) add('encode, ms', s.encodeMs);
    if (s.writeMs !== undefined && s.writeMs > periodOf(rung)) add('write, ms', s.writeMs);
    if (s.bytes > targetOf(rung) || s.deferred === true) add('bytes', s.bytes);
  };

  const clearWindow = (): void => {
    causes = new Map();
    pressureSince = undefined;
    window.fill(0);
    loadWindow.fill(0);
    filled = 0;
    cursor = 0;
    bad = 0;
    loadBad = 0;
  };

  const push = (isBad: boolean, isLoad: boolean): void => {
    if (filled === o.windowFrames) {
      bad -= window[cursor]!;
      loadBad -= loadWindow[cursor]!;
    } else {
      filled++;
    }
    window[cursor] = isBad ? 1 : 0;
    loadWindow[cursor] = isBad && isLoad ? 1 : 0;
    bad += window[cursor]!;
    loadBad += loadWindow[cursor]!;
    cursor = (cursor + 1) % o.windowFrames;
  };

  const model = (s: FrameSample): void => {
    if (s.fenceLatencyMs === undefined || s.skipped) return;
    modelBytes[modelCursor] = s.bytes;
    modelLatency[modelCursor] = s.fenceLatencyMs;
    modelCursor = (modelCursor + 1) % o.modelFrames;
    if (modelCount < o.modelFrames) modelCount++;
  };

  const periodOf = (rung: QualityStep): number => 1000 / rung.fps;
  const targetOf = (rung: QualityStep): number => frameTarget(budget, rung.fps);

  /**
   * Bytes over the target or a slow write: sending less is the fix. A frame the
   * presenter held to the target (`deferred`: rows were left for the next frame) needed more bytes
   * than the target just the same.
   */
  const isLoad = (s: FrameSample, rung: QualityStep): boolean =>
    (s.writeMs !== undefined && s.writeMs > periodOf(rung)) || s.bytes > targetOf(rung) || s.deferred === true;

  const isBadSample = (s: FrameSample, rung: QualityStep): boolean =>
    s.skipped || s.encodeMs > o.encodeLimitMs || (s.fenceLatencyMs !== undefined && s.fenceLatencyMs > periodOf(rung) * o.latencyFactor) || isLoad(s, rung);

  const hasHeadroom = (s: FrameSample): boolean => {
    const better = rungs[Math.max(0, index - 1)]!;
    const period = periodOf(better);
    return (
      !s.skipped &&
      (s.fenceLatencyMs === undefined || s.fenceLatencyMs < period * o.headroomFactor) &&
      s.encodeMs < o.encodeLimitMs * o.headroomFactor &&
      (s.writeMs === undefined || s.writeMs < period * o.headroomFactor) &&
      s.bytes <= targetOf(better) &&
      s.deferred !== true
    );
  };

  /**
   * The rung to step down to, or undefined to stay. Load steps down as it always did. Slow fences
   * step down only through fps unless the bytes explain enough of the latency for fewer bytes to
   * help (see the file comment).
   */
  const stepDown = (): number | undefined => {
    if (index >= rungs.length - 1) return undefined;
    const current = rungs[index]!;
    const next = rungs[index + 1]!;
    if (loadBad * 2 >= bad) return index + 1;
    const fpsStep = next.fps < current.fps && next.pixelMode === current.pixelMode && next.colorDepth === current.colorDepth && next.rgbBits === current.rgbBits;
    if (fpsStep) return index + 1;
    const link = estimateLink(modelBytes, modelLatency, modelCount);
    if (link === undefined) return undefined;
    const period = periodOf(current);
    const roundTripBound = link.rttMs >= period * o.latencyFactor || link.byteMs < period * o.byteShare;
    return roundTripBound ? undefined : index + 1;
  };

  return {
    rungs,
    get current() {
      return rungs[index]!;
    },
    get index() {
      return index;
    },
    get badFrames() {
      return bad;
    },
    get recoverDelayMs() {
      return recoverDelay;
    },
    get link() {
      return estimateLink(modelBytes, modelLatency, modelCount);
    },
    get why() {
      return why;
    },
    observe(sample, now) {
      // A climb that has held for a long while means the terminal recovered: relax the wait again.
      if (lastClimbAt > lastDownAt && now - lastClimbAt >= o.maxRecoverMs) recoverDelay = o.recoverAfterMs;
      const rung = rungs[index]!;
      const verdictBad = isBadSample(sample, rung);
      push(verdictBad, isLoad(sample, rung));
      model(sample);
      if (bad < o.downThreshold) pressureSince = undefined;
      else pressureSince ??= now;

      if (verdictBad) {
        note(sample, rung);
        headroomSince = undefined;
        if (pressureSince !== undefined && now - pressureSince >= o.sustainMs && index < rungs.length - 1 && now - lastDownAt >= o.cooldownMs) {
          const target = stepDown();
          if (target === undefined) {
            // Nothing below would help (a fixed round trip): look again after another full window.
            clearWindow();
            return undefined;
          }
          // A climb that falls back this quickly was premature: wait twice as long next time.
          if (now - lastClimbAt < recoverDelay) recoverDelay = Math.min(recoverDelay * 2, o.maxRecoverMs);
          index = target;
          lastDownAt = now;
          why = [...causes].map(([kind, c]) => `${c.n}× ${kind}${c.worst > 0 ? ` ${Math.round(c.worst)}` : ''}`).join(', ');
          clearWindow();
          return rungs[index]!;
        }
        return undefined;
      }

      if (index === 0 || !hasHeadroom(sample)) {
        headroomSince = undefined;
        return undefined;
      }
      headroomSince ??= now;
      if (now - headroomSince >= recoverDelay) {
        index--;
        why = 'room again';
        lastClimbAt = now;
        headroomSince = undefined;
        clearWindow();
        return rungs[index]!;
      }
      return undefined;
    },
    reset() {
      index = 0;
      clearWindow();
      modelCount = 0;
      modelCursor = 0;
      lastDownAt = Number.NEGATIVE_INFINITY;
      lastClimbAt = Number.NEGATIVE_INFINITY;
      headroomSince = undefined;
      recoverDelay = o.recoverAfterMs;
    },
  };
}
