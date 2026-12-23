/**
 * The CellPresenter (contracts/present.ts `Presenter`): turns a root surface into terminal bytes and
 * paces them by what the terminal has actually consumed.
 *
 * Per `present()`:
 * 1. **Drop instead of queue.** Under backpressure (MAX_FENCES_IN_FLIGHT fences unanswered, or a
 *    writer backlog) the frame is skipped: nothing is encoded, the surface keeps its damage, and the
 *    next frame carries the changes. `force` overrides this for resize repaints and final frames.
 * 2. **Latest frame wins.** If the previous frame is still waiting in the writer, it is taken back and
 *    the encoder re-covers every cell it touched, so the replacement loses nothing (present.ts
 *    "Superseding never loses changes").
 * 3. **Encode** the diff (present-encoder.ts) into one reusable buffer: DEC 2026 bracket, SGR
 *    de-duplication, cursor heuristics, `CSI K` tails, and a DSR fence when fences are on.
 * 4. **Hand over** to the sink: the writer worker (shared memory or transfer) or the same thread.
 *
 * Budget. `FrameStats` reports bytes and encode time; a frame above `budget.hardCapBytes` is still
 * sent (holding it back would freeze the screen, and the bytes do not shrink by waiting) but is
 * flagged `overBudget`, which is the quality ladder's cue to step down (fps, pixel mode, colour
 * depth). Frames are dropped by the pacing rules above, never by size alone.
 *
 * Frame cap. With `setFrameCap(bytes)` (a game's frame target at its quality rung) a frame that needs
 * more is not dropped either: it carries the rows that fit (present-encoder.ts "A byte cap") and
 * reports the rest as `deferredRows`. Those rows go out as a frame of their own the moment the
 * terminal acknowledges the first part (`acknowledge`), or inside the host's next frame if that comes
 * first, so the terminal never has more than the cap to parse at once and nothing waits for a timer.
 * Only fenced frames are held to the cap (without the reply nothing would send the rest while the
 * game is idle); full repaints and forced frames never are.
 *
 * Failures. A non-fatal write error drops a frame in the writer; the presenter then forgets the front
 * buffer, so the next frame repaints everything. A fatal one (the terminal is gone) stops all output.
 *
 * Self-healing. A surface swapped for another, a root resize, or a grapheme pool or link table that
 * was cleared (its `generation` moved, with or without `invalidate()`) all trigger a full repaint.
 */

import type { TerminalCaps, FrameBudget } from '../contracts/caps.js';
import type { Quantizer } from '../contracts/color.js';
import type { Size } from '../contracts/geometry.js';
import * as presentContract from '../contracts/present.js';
import type { FenceAck, FrameStats, PresentOptions, Presenter, PresenterOptions, PresenterTotals } from '../contracts/present.js';
import type { RootSurface, SurfaceStorage } from '../contracts/surface.js';
import { FrameEncoder, type EncoderCaps } from './present-encoder.js';
import { FenceTracker, type FenceStats } from './present-fences.js';
import { InlineSink, createSinkHooks, fdWriter, type FrameSink, type SinkHooks, type WriterFailure } from './present-sink.js';
import { startWriter } from './writer-start.js';

const { MAX_FENCES_IN_FLIGHT, SYNC_RESET_MS } = presentContract;

/** Extra options of the CellPresenter beyond the contract's. */
export interface CellPresenterOptions extends PresenterOptions {
  /** Clock for fence latency and timeouts (default `performance.now`; the loop uses the same). */
  readonly now?: () => number;
  /** An unanswered fence is dropped after this many ms (default SYNC_RESET_MS). */
  readonly fenceTimeoutMs?: number;
  /** Write failures (after the presenter has reacted to them). */
  readonly onError?: (failure: WriterFailure) => void;
  /** Worker transport (default 'shared' where SharedArrayBuffer exists). */
  readonly transport?: 'shared' | 'transfer';
  /** Bytes per shared slot (default WRITER_SLOT_BYTES). */
  readonly slotBytes?: number;
  /** How long `dispose()` waits for the worker (default 2000 ms). */
  readonly closeTimeoutMs?: number;
  /**
   * When the writer worker cannot start (a runtime without working workers), write on the calling
   * thread instead of failing (default true). `transport` then reports 'inline', and `onWorkerError`
   * hears why.
   */
  readonly fallbackToInline?: boolean;
  readonly onWorkerError?: (err: Error) => void;
  /** How long to wait for the worker to start (default 5000 ms). */
  readonly startTimeoutMs?: number;
}

/**
 * `present()` options of the presenter's own follow-up frame: only the rows a capped frame held
 * back, with the surface's damage left for the host's next frame. Recognised by identity.
 */
const HELD_ROWS: PresentOptions = Object.freeze({});

/** FrameStats plus the presenter's own diagnostics. */
export interface CellFrameStats extends FrameStats {
  /** The frame exceeded `budget.hardCapBytes` (sent anyway; the ladder should step down). */
  readonly overBudget: boolean;
  /** Why a skipped frame was skipped. */
  readonly skipReason: 'fence' | 'backlog' | 'stopped' | undefined;
}

/** PresenterTotals plus the presenter's own diagnostics. */
export interface CellPresenterTotals extends PresenterTotals {
  /** Frames sent although above the hard cap. */
  readonly overBudget: number;
  /** Frames that reached the frame cap and held rows back for the next one. */
  readonly deferred: number;
  /** Write failures reported by the writer. */
  readonly writeErrors: number;
  /** Synchronous write time of the last frame the writer finished, in ms. */
  readonly lastWriteMs: number | undefined;
  readonly fences: FenceStats;
}

/** The encoder's view of the terminal caps. */
export function encoderCapsOf(caps: TerminalCaps): EncoderCaps {
  return {
    syncOutput: caps.syncOutput,
    hyperlinks: caps.hyperlinks,
    underlineStyles: caps.underline.styles,
    underlineColors: caps.underline.colors,
    blocksLeaveTopGap: caps.unicode.blocksLeaveTopGap === true,
  };
}

const utf8 = new TextEncoder();

/** `PresenterOptions.repaint` default: what the caps say, else full repaints under ConPTY only. */
function defaultRepaint(caps: TerminalCaps): 'diff' | 'full' {
  return caps.repaint ?? (caps.env.isConpty ? 'full' : 'diff');
}

/** The cell presenter over any sink. Create it with `createCellPresenter`. */
export class CellPresenter implements Presenter {
  private readonly encoder: FrameEncoder;
  private readonly fences: FenceTracker;
  private readonly sink: FrameSink;
  private readonly now: () => number;
  private readonly onError: ((failure: WriterFailure) => void) | undefined;
  private readonly repaintOption: 'diff' | 'full' | undefined;
  private budget: FrameBudget;
  /** The most bytes a frame may carry (`setFrameCap`), or undefined for no cap. */
  private frameCap: number | undefined;
  /** The surface whose rows the last frame held back (undefined: nothing is waiting). */
  private heldSurface: RootSurface | undefined;
  private repaint: 'diff' | 'full';
  private encoderCaps: EncoderCaps;

  private nextFrameId = 0;
  /** The last frame handed to the sink, while it may still be taken back (0: none). */
  private lastFrameId = 0;
  private lastFenced = false;
  private lastStorage: SurfaceStorage | undefined;
  private lastGeneration = 0;
  private lastPoolGeneration = 0;
  private lastLinkGeneration = 0;
  /** Bumped on every write failure, so `present()` can tell whether its own frame failed. */
  private failures = 0;
  private stopped = false;
  private disposing: Promise<void> | undefined;

  private frames = 0;
  private skipped = 0;
  private bytes = 0;
  private superseded = 0;
  private overBudget = 0;
  private deferred = 0;
  private lastWriteMs: number | undefined;

  constructor(options: CellPresenterOptions, sink: FrameSink, hooks: SinkHooks) {
    this.sink = sink;
    this.now = options.now ?? (() => performance.now());
    this.onError = options.onError;
    this.budget = options.budget;
    this.repaintOption = options.repaint;
    this.repaint = options.repaint ?? defaultRepaint(options.caps);
    this.encoderCaps = encoderCapsOf(options.caps);
    this.encoder = new FrameEncoder(this.encoderCaps, options.quantizer, Math.max(64 * 1024, options.budget.bytesPerFrame * 2));
    this.fences = new FenceTracker({ timeoutMs: options.fenceTimeoutMs ?? SYNC_RESET_MS });
    hooks.onFailure = (failure) => this.handleFailure(failure);
    hooks.onWritten = (_frameId, _bytes, writeMs) => {
      this.lastWriteMs = writeMs;
    };
  }

  /** Which transport frames go through. */
  get transport(): FrameSink['kind'] {
    return this.sink.kind;
  }

  /** 'diff' or 'full' (ConPTY). */
  get repaintMode(): 'diff' | 'full' {
    return this.repaint;
  }

  get backpressure(): boolean {
    if (this.stopped) return true;
    this.fences.expire(this.now());
    return this.fences.outstanding >= MAX_FENCES_IN_FLIGHT || this.sink.backlogged;
  }

  get totals(): CellPresenterTotals {
    return {
      frames: this.frames,
      skipped: this.skipped,
      bytes: this.bytes,
      superseded: this.superseded,
      fencesOutstanding: this.fences.outstanding,
      overBudget: this.overBudget,
      deferred: this.deferred,
      writeErrors: this.failures,
      lastWriteMs: this.lastWriteMs,
      fences: this.fences.stats(),
    };
  }

  /** Fence latency figures for the quality ladder and `--perf`. */
  get fenceStats(): FenceStats {
    return this.fences.stats();
  }

  present(surface: RootSurface, options: PresentOptions = {}): CellFrameStats {
    const t0 = this.now();
    if (this.stopped || this.disposing !== undefined) return this.skip(t0, 'stopped');
    this.fences.expire(t0);
    if (options.force !== true) {
      if (this.fences.outstanding >= MAX_FENCES_IN_FLIGHT) return this.skip(t0, 'fence');
      if (this.sink.backlogged) return this.skip(t0, 'backlog');
    }
    const storage = surface.storage;
    this.checkStorage(storage);
    this.settleLast(true);

    const heldOnly = options === HELD_ROWS;
    const fence = options.fence !== false && this.fences.enabled;
    // Held to the cap only when the terminal will say it has consumed the frame: the rows left out
    // go out on that reply (`acknowledge`).
    const maxBytes = fence && options.force !== true ? this.frameCap : undefined;
    const r = this.encoder.encode(storage, {
      fence,
      cursor: options.cursor,
      repaintAll: this.repaint === 'full',
      ...(maxBytes !== undefined ? { maxBytes } : {}),
      ...(heldOnly ? { heldOnly: true } : {}),
    });
    // The follow-up frame read only the rows held back: what the host drew since is its next frame's.
    if (!heldOnly) storage.damage.reset();
    this.heldSurface = this.encoder.heldRows > 0 ? surface : undefined;
    if (r.bytes === 0) {
      return { frameId: 0, bytes: 0, cellsChanged: 0, encodeMs: this.now() - t0, fullRepaint: false, skipped: false, fenced: false, overBudget: false, skipReason: undefined };
    }
    const id = ++this.nextFrameId;
    const failuresBefore = this.failures;
    this.sink.submitFrame(this.encoder.bytes(), id);
    const failed = this.failures !== failuresBefore;
    if (!failed) {
      this.lastFrameId = id;
      this.lastFenced = fence;
      if (fence) this.fences.add(id, this.now());
    }
    const over = r.bytes > this.budget.hardCapBytes;
    this.frames++;
    this.bytes += r.bytes;
    if (over) this.overBudget++;
    if (r.deferredRows > 0) this.deferred++;
    return {
      frameId: id,
      bytes: r.bytes,
      cellsChanged: r.cellsChanged,
      encodeMs: this.now() - t0,
      fullRepaint: r.fullRepaint,
      skipped: false,
      fenced: fence && !failed,
      overBudget: over,
      skipReason: undefined,
      ...(r.deferredRows > 0 ? { deferredRows: r.deferredRows } : {}),
    };
  }

  invalidate(): void {
    this.settleLast(false);
    this.encoder.invalidate();
  }

  resize(size: Size): void {
    this.settleLast(false);
    this.encoder.resize(size.width, size.height);
  }

  setCaps(caps: TerminalCaps, quantizer: Quantizer): void {
    this.settleLast(false);
    this.repaint = this.repaintOption ?? defaultRepaint(caps);
    const next = encoderCapsOf(caps);
    const prev = this.encoderCaps;
    this.encoderCaps = next;
    // Same terminal features, new colours only (a quality-ladder step, or a caps update that did not
    // touch them): diff against what is shown instead of clearing and repainting every cell, which
    // would send the biggest frame there is just when the terminal is struggling.
    if (prev.syncOutput === next.syncOutput && prev.hyperlinks === next.hyperlinks && prev.underlineStyles === next.underlineStyles && prev.underlineColors === next.underlineColors && prev.blocksLeaveTopGap === next.blocksLeaveTopGap) {
      this.encoder.setQuantizer(quantizer);
    } else {
      this.encoder.setCaps(next, quantizer);
    }
  }

  /** Swaps the byte budget (the hub idles at `FRAME_BUDGETS.hubIdle`, games use the terminal's). */
  setBudget(budget: FrameBudget): void {
    this.budget = budget;
  }

  /** The most bytes one frame may carry, or undefined for no cap (see the file comment, "Frame cap"). */
  setFrameCap(bytes: number | undefined): void {
    this.frameCap = bytes !== undefined && bytes > 0 ? Math.floor(bytes) : undefined;
  }

  acknowledge(now: number): FenceAck | undefined {
    const ack = this.fences.ack(now, this.sink.written());
    if (ack !== undefined) this.sendHeldRows();
    return ack;
  }

  /**
   * The terminal has consumed a frame: the rows the last capped frame held back go out now, as a
   * frame of their own. Only on the surface they came from, unchanged in size and tables; anything
   * else (and a writer still behind) leaves them to the host's next frame, which carries them too.
   */
  private sendHeldRows(): void {
    const surface = this.heldSurface;
    if (surface === undefined) return;
    const storage = surface.storage;
    if (
      this.encoder.heldRows === 0 ||
      storage !== this.lastStorage ||
      storage.generation !== this.lastGeneration ||
      storage.graphemes.generation !== this.lastPoolGeneration ||
      storage.links.generation !== this.lastLinkGeneration
    ) {
      this.heldSurface = undefined;
      return;
    }
    this.present(surface, HELD_ROWS);
  }

  writeRaw(bytes: Uint8Array | string): void {
    if (this.stopped) return;
    this.sink.writeRaw(typeof bytes === 'string' ? utf8.encode(bytes) : bytes);
  }

  abortSync(): void {
    this.stopped = true;
    this.fences.clear();
    this.sink.abortSync();
  }

  /**
   * Lets every frame already handed over reach the terminal, then `teardown` (optional: the host may
   * also restore the terminal itself afterwards), then stops the writer. Idempotent.
   */
  dispose(teardown?: Uint8Array | string): Promise<void> {
    if (this.disposing !== undefined) return this.disposing;
    this.lastFrameId = 0; // the last frame must be written, not superseded
    this.encoder.commitLast();
    const bytes = teardown === undefined ? undefined : typeof teardown === 'string' ? utf8.encode(teardown) : teardown;
    this.disposing = this.sink.close(this.stopped ? undefined : bytes).finally(() => {
      this.stopped = true;
      this.fences.clear();
    });
    return this.disposing;
  }

  // ─── Internals ─────────────────────────────────────────────────────────────────────────────────

  private skip(t0: number, reason: 'fence' | 'backlog' | 'stopped'): CellFrameStats {
    this.skipped++;
    return { frameId: 0, bytes: 0, cellsChanged: 0, encodeMs: this.now() - t0, fullRepaint: false, skipped: true, fenced: false, overBudget: false, skipReason: reason };
  }

  /**
   * Resolves the previous frame before anything changes the front buffer: taken back if the writer
   * has not started it (and, when `revert`, its cells re-queued), else committed.
   */
  private settleLast(revert: boolean): void {
    const id = this.lastFrameId;
    if (id === 0) return;
    this.lastFrameId = 0;
    if (this.sink.reclaimLast(id)) {
      if (this.lastFenced) this.fences.remove(id);
      this.superseded++;
      if (revert) this.encoder.revertLast();
      else this.encoder.commitLast();
    } else {
      this.encoder.commitLast();
    }
  }

  /** Repaints everything when the surface was swapped, resized, or its tables were cleared. */
  private checkStorage(storage: SurfaceStorage): void {
    let repaint = false;
    if (storage !== this.lastStorage || storage.generation !== this.lastGeneration) {
      repaint = this.lastStorage !== undefined;
      this.lastStorage = storage;
      this.lastGeneration = storage.generation;
    }
    // A table that was cleared (its generation moved) invalidates every id the front buffer holds.
    const pool = storage.graphemes.generation;
    const links = storage.links.generation;
    if (pool !== this.lastPoolGeneration || links !== this.lastLinkGeneration) repaint = true;
    this.lastPoolGeneration = pool;
    this.lastLinkGeneration = links;
    if (repaint) {
      this.settleLast(false);
      this.encoder.invalidate();
    }
  }

  private handleFailure(failure: WriterFailure): void {
    this.failures++;
    if (failure.fatal) {
      this.stopped = true;
      this.fences.clear();
    } else {
      // A frame was lost: nothing about the screen can be trusted, and its fence will never come.
      this.lastFrameId = 0;
      this.encoder.commitLast();
      this.encoder.invalidate();
      this.fences.clear();
    }
    this.onError?.(failure);
  }
}

/**
 * Creates a cell presenter. With `writer: 'worker'` (the default) it starts the writer worker and
 * resolves once the worker is ready to own `fd` (falling back to same-thread writes if it cannot
 * start, unless `fallbackToInline` is false); with 'inline' it writes on the calling thread to
 * `sink` (tests) or `fd`.
 */
export async function createCellPresenter(options: CellPresenterOptions): Promise<CellPresenter> {
  const hooks = createSinkHooks();
  const inline = (): FrameSink => new InlineSink(options.sink ?? fdWriter(options.fd), hooks);
  let sink: FrameSink;
  if (options.writer === 'inline') {
    sink = inline();
  } else {
    try {
      sink = await startWriter({
        fd: options.fd,
        hooks,
        maxInFlightBytes: options.budget.hardCapBytes,
        ...(options.transport === undefined ? {} : { transport: options.transport }),
        ...(options.slotBytes === undefined ? {} : { slotBytes: options.slotBytes }),
        ...(options.closeTimeoutMs === undefined ? {} : { closeTimeoutMs: options.closeTimeoutMs }),
        ...(options.startTimeoutMs === undefined ? {} : { startTimeoutMs: options.startTimeoutMs }),
      });
    } catch (err) {
      if (options.fallbackToInline === false) throw err;
      options.onWorkerError?.(err instanceof Error ? err : new Error(String(err)));
      sink = inline();
    }
  }
  return new CellPresenter(options, sink, hooks);
}
