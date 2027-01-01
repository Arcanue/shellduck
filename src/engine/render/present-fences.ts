/**
 * DSR frame fences (report 05 §2.8 #9): every fenced frame ends with `CSI 5 n`, and the terminal
 * answers `CSI 0 n` only after it has parsed everything before it. The round trip is the honest
 * measure of "the terminal has consumed this frame", which a write returning cannot give (the pty
 * buffers ~64 KB). The presenter keeps at most MAX_FENCES_IN_FLIGHT outstanding and the loop skips
 * frames while it does, so a slow terminal sets the pace instead of a queue growing.
 *
 * Matching. Replies carry no id, so they match outstanding fences in FIFO order, and only fences of
 * frames the writer has actually **written**: a reply that arrives while the oldest outstanding frame
 * is not written yet (a stray `CSI 0 n` from somewhere else) is ignored rather than mis-matched.
 *
 * Lost replies. A terminal that never answers (a broken emulator, a reply eaten by another reader)
 * would stall the game forever. A fence unanswered for `timeoutMs` is dropped; after
 * `disableAfter` consecutive timeouts fences are switched off (pacing falls back to the writer's
 * latest-frame-wins), and any later reply switches them back on.
 *
 * Late replies. A timed-out fence is usually just slow, not lost: its reply still comes, ahead of
 * the next fence's. Matched FIFO against the outstanding queue it would be credited to the next
 * frame, and every later reply would stay one frame early for as long as frames flow (too-short
 * latencies, two frames in flight). So an expired fence stays on a `late` list for `lateMs`, and
 * the next reply pays it off first. If its reply was in fact lost, that absorbs the next frame's
 * reply instead, and that frame times out in turn; so the fence at the head when a late reply is
 * absorbed is marked suspect, and a suspect that times out is not kept (its reply was the one
 * absorbed). One lost reply costs one extra timeout, never a chain of them.
 *
 * Latency statistics feed the adaptive fps ladder (`QualityLadder`): the last value, an
 * exponentially weighted mean and the maximum since the last `resetStats()`.
 */

import type { FenceAck } from '../contracts/present.js';

/** An outstanding fence: its frame and when the frame was handed to the writer. */
interface Outstanding {
  readonly frameId: number;
  readonly sentAt: number;
}

/** Fence latency figures for `--perf`, `sudocade doctor` and the quality ladder. */
export interface FenceStats {
  /** Replies matched to frames. */
  readonly acks: number;
  /** Fences dropped because no reply came within the timeout. */
  readonly timeouts: number;
  /** Replies matched to a fence that had already timed out (included in `acks`). */
  readonly late: number;
  /** Replies that matched no written frame (ignored). */
  readonly strays: number;
  /** Latest round trip in ms (undefined before the first reply). */
  readonly lastMs: number | undefined;
  /** Exponentially weighted mean round trip in ms (α = 0.2). */
  readonly meanMs: number | undefined;
  /** Largest round trip since the last `resetStats()`. */
  readonly maxMs: number | undefined;
  /** False after repeated timeouts: frames are not fenced until a reply arrives again. */
  readonly enabled: boolean;
}

/** Options for a fence tracker. */
export interface FenceTrackerOptions {
  /** An unanswered fence is dropped after this many ms (default 1000, Ghostty's sync timeout). */
  readonly timeoutMs?: number;
  /** Consecutive timeouts after which fences are switched off (default 3). */
  readonly disableAfter?: number;
  /** How long a timed-out fence may still be answered late (default 4 × `timeoutMs`). */
  readonly lateMs?: number;
}

const EWMA_ALPHA = 0.2;

/** Outstanding fences in FIFO order plus latency statistics. */
export class FenceTracker {
  private readonly queue: Outstanding[] = [];
  /** Timed-out fences whose reply may still arrive, oldest first. */
  private readonly lateQueue: Outstanding[] = [];
  /** The fence that was at the head when a late reply was absorbed (see the file comment). */
  private suspect: number | undefined;
  private readonly timeoutMs: number;
  private readonly lateMs: number;
  private readonly disableAfter: number;
  private lateAcks = 0;
  private consecutiveTimeouts = 0;
  private on = true;
  private acks = 0;
  private timeouts = 0;
  private strays = 0;
  private lastMs: number | undefined;
  private meanMs: number | undefined;
  private maxMs: number | undefined;

  constructor(options: FenceTrackerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 1000;
    this.lateMs = options.lateMs ?? this.timeoutMs * 4;
    this.disableAfter = options.disableAfter ?? 3;
  }

  /** Fences currently outstanding. */
  get outstanding(): number {
    return this.queue.length;
  }

  /** True while frames should carry a fence. */
  get enabled(): boolean {
    return this.on;
  }

  /** Records a fenced frame handed to the writer at `now`. */
  add(frameId: number, now: number): void {
    this.queue.push({ frameId, sentAt: now });
  }

  /** Forgets the fence of a frame that never went out (superseded before the writer started it). */
  remove(frameId: number): boolean {
    const i = this.queue.findIndex((f) => f.frameId === frameId);
    if (i < 0) return false;
    this.queue.splice(i, 1);
    if (this.suspect === frameId) this.suspect = undefined;
    return true;
  }

  /** Forgets every outstanding fence (the writer died, or the presenter shut down). */
  clear(): void {
    this.queue.length = 0;
    this.lateQueue.length = 0;
    this.suspect = undefined;
  }

  /** Drops fences older than the timeout. Returns how many were dropped. */
  expire(now: number): number {
    let n = 0;
    while (this.queue.length > 0 && now - this.queue[0]!.sentAt >= this.timeoutMs) {
      const fence = this.queue.shift()!;
      if (this.suspect === fence.frameId) this.suspect = undefined;
      else this.lateQueue.push(fence);
      n++;
      this.timeouts++;
      this.consecutiveTimeouts++;
    }
    this.pruneLate(now);
    if (this.consecutiveTimeouts >= this.disableAfter) this.on = false;
    return n;
  }

  /** Forgets timed-out fences too old to be answered any more. */
  private pruneLate(now: number): void {
    while (this.lateQueue.length > 0 && now - this.lateQueue[0]!.sentAt >= this.lateMs) this.lateQueue.shift();
  }

  /**
   * Matches a `CSI 0 n` reply at `now` to the oldest outstanding fence whose frame has been written
   * (`written` = the highest frame id the writer has finished). Undefined for a stray reply.
   */
  ack(now: number, written: number): FenceAck | undefined {
    // Any reply proves the terminal answers DSR: fences come back on after a timeout streak.
    this.consecutiveTimeouts = 0;
    this.on = true;
    this.pruneLate(now);
    const late = this.lateQueue[0];
    if (late !== undefined && late.frameId <= written) {
      // The terminal answers in order: a reply owed to a timed-out fence comes before the rest.
      this.lateQueue.shift();
      this.lateAcks++;
      this.suspect = this.queue[0]?.frameId;
      return this.record(late, now);
    }
    const head = this.queue[0];
    if (head === undefined || head.frameId > written) {
      this.strays++;
      return undefined;
    }
    this.queue.shift();
    if (this.suspect === head.frameId) this.suspect = undefined;
    return this.record(head, now);
  }

  /** Counts a matched reply into the latency figures. */
  private record(fence: Outstanding, now: number): FenceAck {
    const latencyMs = Math.max(0, now - fence.sentAt);
    this.acks++;
    this.lastMs = latencyMs;
    this.meanMs = this.meanMs === undefined ? latencyMs : this.meanMs + EWMA_ALPHA * (latencyMs - this.meanMs);
    this.maxMs = this.maxMs === undefined ? latencyMs : Math.max(this.maxMs, latencyMs);
    return { frameId: fence.frameId, latencyMs };
  }

  /** Clears the maximum (the ladder samples it per window). */
  resetStats(): void {
    this.maxMs = undefined;
  }

  stats(): FenceStats {
    return {
      acks: this.acks,
      timeouts: this.timeouts,
      late: this.lateAcks,
      strays: this.strays,
      lastMs: this.lastMs,
      meanMs: this.meanMs,
      maxMs: this.maxMs,
      enabled: this.on,
    };
  }
}
