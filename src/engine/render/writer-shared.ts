/**
 * The main-thread half of the shared-memory writer transport (contracts/present.ts, "Slot states").
 *
 * Main publishes into WRITER_SLOT_COUNT slots of a SharedArrayBuffer and never blocks: when no slot
 * can be published right now, data waits in a main-side queue that is pumped whenever the worker
 * reports a finished slot ('written'). Exactly one slot is Ready at any time, so the worker always
 * writes slots in publish order.
 *
 * Latest frame wins. The last submitted frame can be taken back while it is still waiting:
 * - in a Ready slot: `Ready → Encoding` by compare-and-swap, which fails once the worker has moved it
 *   to Writing, so a frame is either written whole or not at all;
 * - in the main-side queue: its chunks are removed (only while none of them was published).
 * Its raw prefix stays in order: it rejoins the pending raw bytes (or the queue) ahead of anything
 * submitted after the frame. A frame bigger than a slot becomes a run of slots (frame id 0 on all but
 * the last) and is never taken back once its first slot is published.
 *
 * Raw bytes (`writeRaw`) wait until the end of the current task: a frame submitted in the same task
 * carries them as its prefix (one slot, one write); otherwise a microtask publishes them as a
 * raw-only slot, so a mode switch never waits for the next frame.
 */

import type { Worker } from 'node:worker_threads';
import * as presentContract from '../contracts/present.js';
import type { WriterToMain } from '../contracts/present.js';
import type { FrameSink, SinkHooks } from './present-sink.js';

const { SlotState, WRITER_SLOT_COUNT, WriterControl } = presentContract;

/** A piece of data waiting for a slot. */
interface Chunk {
  readonly bytes: Uint8Array;
  /** Frame id stored in the slot: 0 for raw bytes and for every slot of a run but the last. */
  readonly frameId: number;
  /** The frame this chunk belongs to (0 for raw bytes). */
  readonly owner: number;
}

/** The last submitted frame while it may still be taken back. */
interface Reclaimable {
  readonly frameId: number;
  /** Slot holding it (Ready), or -1 while it is still queued on main. */
  slot: number;
  /** Raw bytes published in front of it. */
  readonly prefix: Uint8Array;
  /** Queue chunks it occupies while queued (prefix chunks included). */
  readonly chunks: number;
}

/** Options for the shared sink. */
export interface SharedSinkOptions {
  readonly worker: Worker;
  readonly control: Int32Array;
  readonly slots: Uint8Array;
  readonly slotBytes: number;
  readonly hooks: SinkHooks;
  /** How long `close()` waits for the worker before terminating it (default 2000 ms). */
  readonly closeTimeoutMs?: number;
  /** How long `abortSync()` waits for a write in progress (default 50 ms). */
  readonly abortWaitMs?: number;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

const EMPTY = new Uint8Array(0);

/** Waits for `p` until the `performance.now()` deadline; true when it settled in time. */
async function settlesBefore(p: Promise<unknown>, deadline: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(0, deadline - performance.now()));
  });
  try {
    return await Promise.race([p.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The shared-memory transport, main side. */
export class SharedWriterSink implements FrameSink {
  readonly kind = 'shared';
  private readonly worker: Worker;
  private readonly control: Int32Array;
  private readonly slots: Uint8Array;
  private readonly slotBytes: number;
  private readonly hooks: SinkHooks;
  private readonly closeTimeoutMs: number;
  private readonly abortWaitMs: number;

  private readonly queue: Chunk[] = [];
  private pendingRaw: Uint8Array[] = [];
  private rawFlushScheduled = false;
  private last: Reclaimable | undefined;
  private dead = false;
  private closing: Promise<void> | undefined;
  /** Settles when the worker has posted 'closed' or exited. */
  private readonly closed: Promise<void>;
  private markClosed!: () => void;
  private drainedResolve: (() => void) | undefined;

  constructor(options: SharedSinkOptions) {
    this.worker = options.worker;
    this.control = options.control;
    this.slots = options.slots;
    this.slotBytes = options.slotBytes;
    this.hooks = options.hooks;
    this.closeTimeoutMs = options.closeTimeoutMs ?? 2000;
    this.abortWaitMs = options.abortWaitMs ?? 50;
    this.closed = new Promise<void>((resolve) => {
      this.markClosed = resolve;
    });
    this.worker.on('message', (m: WriterToMain) => this.onMessage(m));
    this.worker.on('error', (err: Error) => this.onDeath('EWORKER', err.message));
    this.worker.on('exit', (code: number) => {
      if (!this.dead && this.closing === undefined) this.onDeath('EXIT', `writer worker exited with code ${code}`);
      this.markClosed();
    });
  }

  /** True while queued data (other than a frame that can still be taken back) waits for slots. */
  get backlogged(): boolean {
    const n = this.queue.length;
    if (n === 0) return false;
    const l = this.last;
    return !(l !== undefined && l.slot < 0 && l.chunks === n);
  }

  writeRaw(bytes: Uint8Array): void {
    if (this.dead || this.closing !== undefined || bytes.length === 0) return;
    this.pendingRaw.push(bytes.slice());
    if (!this.rawFlushScheduled) {
      this.rawFlushScheduled = true;
      queueMicrotask(() => this.flushRaw());
    }
  }

  submitFrame(bytes: Uint8Array, frameId: number): void {
    if (this.dead || this.closing !== undefined) return;
    const prefix = this.takePendingRaw();
    const total = prefix.length + bytes.length;
    if (this.queue.length === 0 && total <= this.slotBytes) {
      const slot = this.publishableSlot();
      if (slot >= 0) {
        this.publish(slot, prefix, bytes, frameId);
        this.last = { frameId, slot, prefix, chunks: 0 };
        return;
      }
    }
    let chunks = 0;
    if (total <= this.slotBytes) {
      this.queue.push({ bytes: concat(prefix, bytes), frameId, owner: frameId });
      chunks = 1;
    } else {
      // A run: the prefix in raw slots of its own, then the frame split into whole slots.
      for (let i = 0; i < prefix.length; i += this.slotBytes) {
        this.queue.push({ bytes: prefix.subarray(i, i + this.slotBytes), frameId: 0, owner: frameId });
        chunks++;
      }
      for (let i = 0; i < bytes.length; i += this.slotBytes) {
        const end = Math.min(bytes.length, i + this.slotBytes);
        this.queue.push({ bytes: bytes.slice(i, end), frameId: end === bytes.length ? frameId : 0, owner: frameId });
        chunks++;
      }
    }
    this.last = { frameId, slot: -1, prefix, chunks };
    this.pump();
  }

  reclaimLast(frameId: number): boolean {
    const l = this.last;
    this.last = undefined;
    if (l === undefined || l.frameId !== frameId || this.dead) return false;
    const c = this.control;
    if (l.slot >= 0) {
      const st = WriterControl.SlotStateBase + l.slot;
      if (Atomics.compareExchange(c, st, SlotState.Ready, SlotState.Encoding) !== SlotState.Ready) return false;
      if (Atomics.load(c, WriterControl.SlotFrameBase + l.slot) !== frameId) {
        Atomics.store(c, st, SlotState.Ready); // not ours after all: leave it for the worker
        // Which may have looked just now, found it taken and gone to sleep.
        Atomics.add(c, WriterControl.Wake, 1);
        Atomics.notify(c, WriterControl.Wake);
        return false;
      }
      Atomics.compareExchange(c, WriterControl.ReadySlot, l.slot, -1);
      Atomics.store(c, st, SlotState.Free);
      // Everything queued now was queued after the frame: the prefix goes in front of it.
      this.restorePrefix(l.prefix, true);
      // What was queued behind the frame waited for its slot. The worker never saw the frame, so no
      // 'written' will come for it: without this the queue, and with it every later frame, stands still.
      this.pump();
      return true;
    }
    const n = this.queue.length;
    if (n < l.chunks) return false;
    for (let i = n - l.chunks; i < n; i++) if (this.queue[i]!.owner !== frameId) return false;
    this.queue.length = n - l.chunks;
    this.restorePrefix(l.prefix, false);
    return true;
  }

  written(): number {
    return Atomics.load(this.control, WriterControl.LastWritten);
  }

  abortSync(): void {
    if (this.dead) return;
    this.dead = true;
    this.queue.length = 0;
    this.pendingRaw = [];
    this.last = undefined;
    const c = this.control;
    Atomics.store(c, WriterControl.Closing, 2);
    Atomics.add(c, WriterControl.Wake, 1);
    Atomics.notify(c, WriterControl.Wake);
    const deadline = performance.now() + this.abortWaitMs;
    for (;;) {
      let writing = false;
      for (let i = 0; i < WRITER_SLOT_COUNT; i++) if (Atomics.load(c, WriterControl.SlotStateBase + i) === SlotState.Writing) writing = true;
      const left = deadline - performance.now();
      if (!writing || left <= 0) break;
      // Short waits: a notify between the check above and the wait would otherwise cost the whole budget.
      Atomics.wait(c, WriterControl.LastWritten, Atomics.load(c, WriterControl.LastWritten), Math.min(5, left));
    }
    void this.worker.terminate();
  }

  close(teardown: Uint8Array | undefined): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    if (teardown !== undefined && teardown.length > 0 && !this.dead) this.pendingRaw.push(teardown.slice());
    this.closing = this.doClose();
    return this.closing;
  }

  private async doClose(): Promise<void> {
    const deadline = performance.now() + this.closeTimeoutMs;
    if (!this.dead) {
      this.last = undefined; // nothing is superseded during shutdown
      this.flushRaw();
      if (this.queue.length > 0 && !this.dead) {
        const drained = new Promise<void>((resolve) => {
          this.drainedResolve = resolve;
        });
        if (!(await settlesBefore(drained, deadline))) {
          await this.worker.terminate();
          return;
        }
      }
    }
    if (this.dead) {
      await this.worker.terminate();
      return;
    }
    const c = this.control;
    Atomics.store(c, WriterControl.Closing, 1);
    Atomics.add(c, WriterControl.Wake, 1);
    Atomics.notify(c, WriterControl.Wake);
    if (!(await settlesBefore(this.closed, deadline))) await this.worker.terminate();
  }

  // ─── Internals ─────────────────────────────────────────────────────────────────────────────────

  private onMessage(m: WriterToMain): void {
    switch (m.type) {
      case 'written':
        if (m.frameId > 0) this.hooks.onWritten(m.frameId, m.bytes, m.writeMs);
        this.pump();
        return;
      case 'error':
        if (m.fatal) this.dead = true;
        this.hooks.onFailure({ code: m.code, message: m.message, fatal: m.fatal });
        if (!m.fatal) this.pump();
        return;
      case 'closed':
        this.markClosed();
        return;
      default:
        return;
    }
  }

  private onDeath(code: string, message: string): void {
    if (this.dead) return;
    this.dead = true;
    this.queue.length = 0;
    this.pendingRaw = [];
    this.last = undefined;
    this.drainedResolve?.();
    this.hooks.onFailure({ code, message, fatal: true });
  }

  /** Puts a taken-back frame's prefix back in order (ahead of everything submitted after it). */
  private restorePrefix(prefix: Uint8Array, atQueueHead: boolean): void {
    if (prefix.length === 0) return;
    if (this.queue.length === 0) {
      this.pendingRaw.unshift(prefix);
      if (!this.rawFlushScheduled) {
        this.rawFlushScheduled = true;
        queueMicrotask(() => this.flushRaw());
      }
    } else if (atQueueHead) {
      this.queue.unshift({ bytes: prefix, frameId: 0, owner: 0 });
    } else {
      this.queue.push({ bytes: prefix, frameId: 0, owner: 0 });
    }
  }

  private takePendingRaw(): Uint8Array {
    const parts = this.pendingRaw;
    if (parts.length === 0) return EMPTY;
    this.pendingRaw = [];
    if (parts.length === 1) return parts[0]!;
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  /** Moves pending raw bytes into the queue (raw-only slots) and publishes what it can. */
  private flushRaw(): void {
    this.rawFlushScheduled = false;
    if (this.dead) return;
    const raw = this.takePendingRaw();
    for (let i = 0; i < raw.length; i += this.slotBytes) this.queue.push({ bytes: raw.subarray(i, i + this.slotBytes), frameId: 0, owner: 0 });
    this.pump();
  }

  /** A Free slot that may be published now (no other slot is Ready), or -1. */
  private publishableSlot(): number {
    const c = this.control;
    const r = Atomics.load(c, WriterControl.ReadySlot);
    if (r >= 0 && Atomics.load(c, WriterControl.SlotStateBase + r) === SlotState.Ready) return -1;
    for (let i = 0; i < WRITER_SLOT_COUNT; i++) if (Atomics.load(c, WriterControl.SlotStateBase + i) === SlotState.Free) return i;
    return -1;
  }

  /** Copies `a` then `b` into `slot` and announces it to the worker. */
  private publish(slot: number, a: Uint8Array, b: Uint8Array, frameId: number): void {
    const c = this.control;
    const st = WriterControl.SlotStateBase + slot;
    Atomics.compareExchange(c, st, SlotState.Free, SlotState.Encoding);
    const base = slot * this.slotBytes;
    this.slots.set(a, base);
    this.slots.set(b, base + a.length);
    Atomics.store(c, WriterControl.SlotLengthBase + slot, a.length + b.length);
    Atomics.store(c, WriterControl.SlotFrameBase + slot, frameId);
    Atomics.store(c, st, SlotState.Ready);
    Atomics.store(c, WriterControl.ReadySlot, slot);
    Atomics.add(c, WriterControl.Wake, 1);
    Atomics.notify(c, WriterControl.Wake);
  }

  /** Publishes queued chunks while slots allow (one Ready at a time keeps the write order). */
  private pump(): void {
    while (!this.dead && this.queue.length > 0) {
      const slot = this.publishableSlot();
      if (slot < 0) return;
      const chunk = this.queue.shift()!;
      this.publish(slot, EMPTY, chunk.bytes, chunk.frameId);
      const l = this.last;
      if (l !== undefined && l.slot < 0 && chunk.owner === l.frameId) {
        // A single-slot frame stays reclaimable in its slot; a run never is once it has started.
        if (l.chunks === 1) l.slot = slot;
        else this.last = undefined;
      }
    }
    if (this.queue.length === 0 && this.drainedResolve !== undefined) {
      const resolve = this.drainedResolve;
      this.drainedResolve = undefined;
      resolve();
    }
  }
}
