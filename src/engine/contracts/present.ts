/**
 * Presenting frames: the Presenter that turns a root Surface into terminal bytes, and the protocol
 * between the main thread and the writer worker that owns fd 1.
 *
 * Why a worker (report 05 §3.2): on POSIX, Node's TTY writes are synchronous, so a slow terminal
 * stalls input and simulation on the main thread (3–4 ms per frame measured, vs 0.5 ms with a
 * worker). The main thread therefore only **encodes** (≤0.5 ms into a preallocated buffer); the
 * worker only **writes**.
 *
 * Frame path: Surface → diff against the front buffer (dirty spans only) → SGR-deduplicated encode
 * into a frame slot, wrapped in one DEC 2026 bracket and followed by a DSR fence → writer worker →
 * `fs.writeSync(1)`. Latest frame wins: a frame that was never started is replaced by a newer one.
 *
 * **Superseding never loses changes.** Frames are diffs, so a replacement must cover everything the
 * replaced frame changed. The CellPresenter keeps one front buffer (the screen once every handed-over
 * frame is written) and remembers which cells the last frame touched. When it reclaims a Ready frame
 * the worker never started, it marks exactly those cells GLYPH_INVALID in the front buffer, so the
 * next diff re-sends them whatever they hold now. (An earlier design kept two front buffers; the
 * guarantee is the same, at one buffer's cost.) With fences on, superseding is rare: the loop does not
 * render while a fence is out.
 *
 * **Raw bytes ride in slots.** Mode switches, titles and notifications (`writeRaw`) are placed at the
 * start of the next slot the presenter publishes (a slot with only raw bytes when no frame is due),
 * and a reclaimed slot keeps its raw prefix ahead of the new frame, so raw bytes are never dropped and
 * stay in order with frames without a second channel that could race the shared slots. Raw bytes must
 * not depend on frame content: anything that moves the screen (leaving the alternate screen) goes
 * through `dispose()` or `TerminalSession.suspend()`, which drain first.
 *
 * Pacing (report 05 §2.8 #9): every fenced frame ends with `CSI 5 n`; the terminal answers `CSI 0 n`
 * only after parsing everything before it. At most MAX_FENCES_IN_FLIGHT fences are outstanding; while
 * that many are, the loop skips rendering instead of queuing bytes. Fence replies carry no id, so they
 * match fenced frames that were **written** (a superseded frame's fence never went out) in FIFO order.
 * The reply can arrive on stdin before the worker's 'written' message reaches the main thread, so
 * `acknowledge()` reads `WriterControl.LastWritten` from shared memory instead of waiting for it.
 */

import type { FrameBudget, TerminalCaps } from './caps.js';
import type { Quantizer } from './color.js';
import type { Size } from './geometry.js';
import type { RootSurface } from './surface.js';

/** What one `present()` call did. Feeds the fps ladder, `--perf` and `sudocade doctor --bench`. */
export interface FrameStats {
  /** Monotonic frame id (0 when the frame was skipped before getting one). */
  readonly frameId: number;
  /** Bytes encoded for this frame (0 when nothing changed or the frame was skipped). */
  readonly bytes: number;
  /** Cells whose words differed from the front buffer. */
  readonly cellsChanged: number;
  /** Main-thread time spent diffing and encoding, in ms. */
  readonly encodeMs: number;
  /** Every cell was repainted (after `invalidate`, a resize, or on ConPTY). */
  readonly fullRepaint: boolean;
  /** Nothing was written because of backpressure (a fence still outstanding). */
  readonly skipped: boolean;
  /** The frame ends with a DSR fence. */
  readonly fenced: boolean;
  /**
   * The frame was larger than `budget.hardCapBytes`. It was still sent (holding it back would freeze
   * the screen); this is the quality ladder's cue to step down. Absent from presenters that do not
   * track it.
   */
  readonly overBudget?: boolean;
  /**
   * Why a skipped frame was skipped: a fence out ('fence'), the writer still behind ('backlog'), or
   * the presenter stopped or disposing ('stopped').
   */
  readonly skipReason?: 'fence' | 'backlog' | 'stopped' | undefined;
  /**
   * Rows held back because the frame reached its byte cap (`Presenter.setFrameCap`): the frame
   * carried the other rows, and these follow as soon as the terminal has acknowledged it. Pressure
   * for the quality ladder (`FrameSample.deferred`). Absent or 0: the frame carried everything.
   */
  readonly deferredRows?: number;
}

/** The hardware cursor after a frame. Hidden during games; shown in hub text fields. */
export interface CursorRequest {
  /** Cell in root coordinates. */
  readonly x: number;
  readonly y: number;
  readonly visible: boolean;
  /** DECSCUSR shape; harmless where unsupported. */
  readonly shape?: 'block' | 'bar' | 'underline';
  readonly blink?: boolean;
}

/** Per-frame options. */
export interface PresentOptions {
  /** Cursor state after the frame; undefined keeps the previous one, null hides it. */
  readonly cursor?: CursorRequest | null;
  /** End the frame with a DSR fence (default true). */
  readonly fence?: boolean;
  /** Encode even under backpressure (resize repaint, final frame before teardown). */
  readonly force?: boolean;
}

/** A fence acknowledgement matched to its frame. */
export interface FenceAck {
  readonly frameId: number;
  /** Time from handing the frame to the writer to the terminal's `CSI 0 n`. */
  readonly latencyMs: number;
}

/** Running totals since the presenter was created. */
export interface PresenterTotals {
  readonly frames: number;
  readonly skipped: number;
  readonly bytes: number;
  /** Frames replaced in the writer before being written (latest wins). */
  readonly superseded: number;
  readonly fencesOutstanding: number;
}

/**
 * Where non-frame bytes go once the writer worker owns fd 1. The Presenter implements it, and
 * `TerminalSession.attachWriter` routes the session's mode switches through it.
 */
export interface RawWriter {
  /**
   * Queues bytes that are not a frame (mode changes, title, notifications). They are written in
   * order relative to frames and never dropped (see "Raw bytes ride in slots").
   */
  writeRaw(bytes: Uint8Array | string): void;
  /**
   * Emergency stop for a crash or fatal signal: synchronous, idempotent and bounded (about 50 ms).
   * Sets `WriterControl.Closing` to 2 and `Atomics.wait`s on LastWritten until no slot is Writing;
   * afterwards nothing more reaches fd 1 from the worker and the caller writes the teardown itself.
   */
  abortSync(): void;
}

/**
 * Diffs a root surface against what the terminal shows and hands the bytes to the writer. One
 * presenter per terminal; it owns the front buffers and the cursor state. Implemented by
 * `render/CellPresenter` (all terminals); a KittyPresenter for Tier A "HD" frames may follow.
 */
export interface Presenter extends RawWriter {
  /**
   * Encodes the changes since the last frame and queues them for writing. Resets the surface's damage.
   * Returns quickly with `skipped: true` under backpressure unless `force` is set.
   */
  present(surface: RootSurface, options?: PresentOptions): FrameStats;
  /** Forgets the front buffer, so the next frame repaints every cell (focus regained, screen reset). */
  invalidate(): void;
  /** Resizes the front buffer to the new terminal size and invalidates it. */
  resize(size: Size): void;
  /**
   * Swaps in new capabilities (late probe reply) and quantizer; invalidates. Also the way to change
   * colour depth for the quality ladder (same caps, a coarser quantizer). It never changes the byte
   * budget: `caps.budget` is only the starting point `PresenterOptions.budget` is usually built from.
   */
  setCaps(caps: TerminalCaps, quantizer: Quantizer): void;
  /**
   * Replaces the byte budget `FrameStats.overBudget` is judged against (the hub switches between
   * `FRAME_BUDGETS.hubIdle` and the terminal's own budget). The budget given here or in
   * `PresenterOptions.budget` wins over `caps.budget` until the next call.
   */
  setBudget(budget: FrameBudget): void;
  /**
   * The most bytes one frame may carry (a game's frame target at its quality rung, loop/ladder.ts
   * `frameTarget`), or undefined for no cap (the hub's own screens). A repaint that needs more is
   * spread over frames: this frame carries the rows that fit (those held back last time first, then
   * every other row, so the picture dissolves in instead of tearing), and the rest follows when the
   * terminal acknowledges it (`acknowledge`) or with the next frame, whichever comes first. Full
   * repaints, forced frames and frames without a fence are never held to it. Optional: a presenter
   * without it sends every frame whole.
   */
  setFrameCap?(bytes: number | undefined): void;
  /** True while MAX_FENCES_IN_FLIGHT fences are outstanding: the loop should skip this frame. */
  readonly backpressure: boolean;
  /**
   * Called by the host for every `dsr` reply with status 0; returns the matched frame. When the frame
   * before it was skipped for backpressure, the host then calls `loop.requestRender()`, so the next
   * frame goes out as soon as the terminal catches up instead of a full period later. `now` must be
   * on the presenter's clock (`PresenterOptions.now`, default `performance.now()`).
   */
  acknowledge(now: number): FenceAck | undefined;
  readonly totals: PresenterTotals;
  /**
   * Lets every frame already handed over reach fd 1, then writes `teardown` (when given) as the very
   * last bytes, stops the writer and resolves when fd 1 is quiet. Idempotent. The usual shutdown is
   * `dispose()` without a teardown, then `TerminalSession.attachWriter(undefined)` and
   * `TerminalSession.restore()`, which writes the teardown itself; pass `teardown` only when no
   * session will restore afterwards.
   */
  dispose(teardown?: Uint8Array | string): Promise<void>;
}

/** Options for creating a presenter (`render/createCellPresenter`). */
export interface PresenterOptions {
  readonly caps: TerminalCaps;
  readonly quantizer: Quantizer;
  readonly budget: FrameBudget;
  /** File descriptor the writer owns (1 for stdout). */
  readonly fd: number;
  /**
   * 'worker' (default): a writer worker writes fd 1. 'inline': write synchronously on the calling
   * thread, for tests, `sudocade doctor --bench` baselines and runtimes without workers.
   */
  readonly writer?: 'worker' | 'inline';
  /** Sink used instead of fd in 'inline' mode (tests capture bytes here). */
  readonly sink?: (bytes: Uint8Array) => void;
  /**
   * 'diff' sends changed cells only. 'full' repaints every row each frame (still SGR-deduplicated
   * and synchronized): ConPTY on Windows can leave stale fragments with diffs (report 01 §3.3,
   * decision O6). Default: `caps.repaint` (which already folds in ConPTY, the profile and
   * `CapsOverrides.repaint`), else 'full' when `caps.env.isConpty`, else 'diff'.
   */
  readonly repaint?: 'diff' | 'full';
  /**
   * The clock fence latency and fence timeouts are measured on (default `performance.now`). The host
   * passes the same clock to `acknowledge(now)` and to the loop, so latencies compare with frame
   * periods.
   */
  readonly now?: () => number;
}

/** Stage budgets per frame on an M-series Mac at 160×48 (synthesis §3.8, report 05 §5.3). */
export const STAGE_BUDGET_MS = Object.freeze({ sim: 1, raster: 1, encode: 0.5 });

/** Fences allowed in flight. One bounds latency on slow terminals without per-terminal tables. */
export const MAX_FENCES_IN_FLIGHT = 1;

/** Ghostty ends a sync block after 1 s (`sync_reset_ms`); a frame must never take that long. */
export const SYNC_RESET_MS = 1000;

// ─── Writer worker protocol ──────────────────────────────────────────────────────────────────────

/** Bumped on any incompatible change to the messages or the shared layout below. */
export const WRITER_PROTOCOL_VERSION = 1;

/**
 * Frame slots in shared mode. Three slots let the main thread always find a free one: at most one
 * is being written, at most one is ready (waiting), and at least one is free to encode into.
 */
export const WRITER_SLOT_COUNT = 3;

/**
 * Default bytes per slot: the largest hard cap (200 KB) with headroom. A bigger frame (a full repaint
 * of a very large window) is published as a run of consecutive slots inside one sync bracket: every
 * slot but the last has frame id 0, the last carries the frame id and the fence, main never reclaims
 * slots of a run, and while no slot is Free main keeps the rest of the run (and any raw bytes) queued
 * in order and publishes it as slots free up. Only whole frames are ever superseded.
 */
export const WRITER_SLOT_BYTES = 256 * 1024;

/**
 * Slot states in shared mode, stored in the control array. Transitions (all with
 * `Atomics.compareExchange`, so the two threads never touch the same slot at once):
 *
 * ```text
 *   main:   Free ──► Encoding ──► Ready        (publish: also set ReadySlot, bump Wake, notify)
 *   main:   Ready ──► Encoding                 (reclaim a slot the writer has not started; keeps its
 *                                               raw prefix, re-diffs per "Superseding never loses changes")
 *   worker: Ready ──► Writing ──► Free         (after fs.writeSync returns; then LastWritten, notify)
 * ```
 *
 * Shared mode uses no messages after 'init': the worker may block in `Atomics.wait` on Wake, where it
 * could not receive any. Raw bytes travel in slots, and shutdown is a final slot carrying the
 * teardown followed by `Closing = 1`. When a raw prefix plus a frame would not fit in
 * WRITER_SLOT_BYTES, the presenter publishes the raw bytes as a raw-only slot first. (Messages from
 * the worker to main are fine: main is never blocked.)
 */
export const SlotState = {
  Free: 0,
  Encoding: 1,
  Ready: 2,
  Writing: 3,
} as const;
export type SlotState = (typeof SlotState)[keyof typeof SlotState];

/**
 * Indexes into the control `Int32Array` (shared mode). Slot arrays start at the given bases and have
 * WRITER_SLOT_COUNT entries each.
 */
export const WriterControl = {
  /** WRITER_PROTOCOL_VERSION, written by main before init. */
  Version: 0,
  /** Index of the slot in state Ready, or -1. */
  ReadySlot: 1,
  /** Incremented on every publish; the worker `Atomics.wait`s on it (not used as a clock). */
  Wake: 2,
  /**
   * 1 once main has published its final slot (the teardown) and asked the worker to drain and exit;
   * 2 for an emergency stop (crash, signal):
   * the worker finishes the write in progress, starts nothing new, and main writes the teardown
   * itself after waiting (bounded, ~50 ms, `Atomics.wait` on LastWritten) for no slot to be Writing.
   * This keeps a half-written frame from landing after the teardown.
   */
  Closing: 3,
  /**
   * Frame id of the last frame fully written; the worker `Atomics.notify`s it after every write.
   * Frame ids start at 1 and increase by one per encoded frame. A raw-only slot has frame id 0 and
   * leaves LastWritten unchanged (it is still notified), so fence matching only ever sees frames.
   */
  LastWritten: 4,
  /** Count of write errors (EAGAIN retries excluded). */
  Errors: 5,
  /** Base of the per-slot SlotState entries. */
  SlotStateBase: 8,
  /** Base of the per-slot byte lengths. */
  SlotLengthBase: 8 + WRITER_SLOT_COUNT,
  /** Base of the per-slot frame ids. */
  SlotFrameBase: 8 + 2 * WRITER_SLOT_COUNT,
} as const;

/** Length of the control `Int32Array` in elements (rounded up for future fields). */
export const WRITER_CONTROL_WORDS = 32;

/** First message: the worker learns its fd and the transport. */
export interface WriterInitMessage {
  readonly type: 'init';
  readonly version: number;
  readonly fd: number;
  /**
   * 'shared': frames live in `slots` (WRITER_SLOT_COUNT × `slotBytes`) and are announced through
   * `control`. 'transfer': frames arrive as transferred buffers in `frame` messages (fallback where
   * SharedArrayBuffer is unavailable).
   */
  readonly transport: 'shared' | 'transfer';
  readonly control?: SharedArrayBuffer;
  readonly slots?: SharedArrayBuffer;
  readonly slotBytes?: number;
}

/**
 * Messages from the main thread to the writer. In shared mode only 'init' is ever sent; the others
 * are the transfer-mode transport, where message order is the write order.
 */
export type MainToWriter =
  | WriterInitMessage
  /**
   * Transfer mode: a complete frame (any raw prefix already inside `bytes`). Replaces a queued frame
   * not yet started only when main marks it `replaces` (main re-diffed it per the superseding rule).
   */
  | { readonly type: 'frame'; readonly frameId: number; readonly bytes: Uint8Array; readonly replaces?: number }
  /** Transfer mode: non-frame bytes, written in message order and never dropped. */
  | { readonly type: 'raw'; readonly id: number; readonly bytes: Uint8Array }
  /**
   * Transfer mode: drain and exit. Write everything queued, then `teardown` (the terminal-restore
   * sequence, when the engine is shutting down), then post 'closed'. Main sends nothing after this.
   */
  | { readonly type: 'close'; readonly teardown?: Uint8Array };

/** Messages from the writer to the main thread. */
export type WriterToMain =
  | { readonly type: 'ready' }
  /**
   * A slot or frame reached fd 1; `writeMs` is the synchronous write time (a second backpressure
   * signal). `frameId` 0 means no frame: a raw-only slot, a frame-less continuation of a long frame,
   * or a slot dropped after a non-fatal error. Main still reacts to those (it publishes what it had
   * queued behind a full set of slots), but fence matching never sees them.
   */
  | { readonly type: 'written'; readonly frameId: number; readonly bytes: number; readonly writeMs: number }
  /**
   * Transfer mode: a queued frame was replaced before it was written. Reserved: in transfer mode main
   * cannot know synchronously whether the worker already started a frame, so it could not tell
   * whether to undo that frame's effect on its front buffer. Main therefore never sends `replaces`;
   * instead it drops new frames while the bytes in flight exceed `budget.hardCapBytes`, and the
   * surface keeps their damage for the next frame.
   */
  | { readonly type: 'superseded'; readonly frameId: number }
  /** Transfer mode: a 'raw' message reached fd 1. */
  | { readonly type: 'raw-written'; readonly id: number }
  /**
   * A write failed. `fatal` (EPIPE, EIO, EBADF: the terminal is gone) means the engine must shut down
   * without further output; otherwise the frame was dropped and the next one will repaint.
   */
  | { readonly type: 'error'; readonly code: string; readonly message: string; readonly fatal: boolean }
  | { readonly type: 'closed' };
