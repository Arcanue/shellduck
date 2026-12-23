/**
 * The main-thread half of the transfer writer transport: frames and raw bytes travel to the worker
 * as messages with transferred buffers, and message order is the write order. It is the fallback
 * where SharedArrayBuffer is unavailable.
 *
 * Without shared memory main cannot know whether the worker has started a frame, so this transport
 * never supersedes (`reclaimLast` is always false) and instead keeps the queue short: while more
 * than `maxInFlightBytes` are posted but not yet written, `backlogged` makes the presenter drop
 * frames rather than queue them (report 01 §3.3: "drop a frame when the previous one hasn't
 * drained"). Every posted frame is written unless a write fails, so `written()` may count a frame as
 * soon as it is posted; a fence reply can then never arrive "too early" for it.
 *
 * An emergency stop cannot wait for a write in progress without shared memory: `abortSync` only
 * terminates the worker, and a write already inside `fs.writeSync` finishes on its own.
 */

import type { Worker } from 'node:worker_threads';
import type { MainToWriter, WriterToMain } from '../contracts/present.js';
import type { FrameSink, SinkHooks } from './present-sink.js';

/** Options for the transfer sink. */
export interface TransferSinkOptions {
  readonly worker: Worker;
  readonly hooks: SinkHooks;
  /** Bytes posted but not yet written above which the presenter drops frames. */
  readonly maxInFlightBytes: number;
  /** How long `close()` waits for the worker before terminating it (default 2000 ms). */
  readonly closeTimeoutMs?: number;
}

/** The transfer transport, main side. */
export class TransferWriterSink implements FrameSink {
  readonly kind = 'transfer';
  private readonly worker: Worker;
  private readonly hooks: SinkHooks;
  private readonly maxInFlightBytes: number;
  private readonly closeTimeoutMs: number;
  private posted = 0;
  private inFlight = 0;
  private nextRawId = 0;
  private readonly rawSizes = new Map<number, number>();
  private dead = false;
  private closing: Promise<void> | undefined;
  private readonly closed: Promise<void>;
  private markClosed!: () => void;

  constructor(options: TransferSinkOptions) {
    this.worker = options.worker;
    this.hooks = options.hooks;
    this.maxInFlightBytes = options.maxInFlightBytes;
    this.closeTimeoutMs = options.closeTimeoutMs ?? 2000;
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

  get backlogged(): boolean {
    return this.inFlight > this.maxInFlightBytes;
  }

  /** Bytes posted to the worker and not yet written. */
  get inFlightBytes(): number {
    return this.inFlight;
  }

  writeRaw(bytes: Uint8Array): void {
    if (this.dead || this.closing !== undefined || bytes.length === 0) return;
    const copy = bytes.slice();
    const id = ++this.nextRawId;
    this.rawSizes.set(id, copy.length);
    this.inFlight += copy.length;
    this.post({ type: 'raw', id, bytes: copy }, copy);
  }

  submitFrame(bytes: Uint8Array, frameId: number): void {
    if (this.dead || this.closing !== undefined) return;
    const copy = bytes.slice();
    this.inFlight += copy.length;
    this.posted = frameId;
    this.post({ type: 'frame', frameId, bytes: copy }, copy);
  }

  reclaimLast(): boolean {
    return false;
  }

  written(): number {
    return this.posted;
  }

  abortSync(): void {
    if (this.dead) return;
    this.dead = true;
    void this.worker.terminate();
  }

  close(teardown: Uint8Array | undefined): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    this.closing = this.doClose(teardown);
    return this.closing;
  }

  private async doClose(teardown: Uint8Array | undefined): Promise<void> {
    if (this.dead) {
      await this.worker.terminate();
      return;
    }
    const copy = teardown === undefined || teardown.length === 0 ? undefined : teardown.slice();
    this.worker.postMessage({ type: 'close', ...(copy === undefined ? {} : { teardown: copy }) } satisfies MainToWriter, copy === undefined ? [] : [copy.buffer]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), this.closeTimeoutMs);
    });
    const ok = await Promise.race([this.closed.then(() => true), timeout]);
    clearTimeout(timer);
    if (!ok) await this.worker.terminate();
  }

  private post(message: MainToWriter, transfer: Uint8Array): void {
    this.worker.postMessage(message, [transfer.buffer as ArrayBuffer]);
  }

  private onMessage(m: WriterToMain): void {
    switch (m.type) {
      case 'written':
        this.inFlight = Math.max(0, this.inFlight - m.bytes);
        if (m.frameId > 0) this.hooks.onWritten(m.frameId, m.bytes, m.writeMs);
        return;
      case 'raw-written': {
        const n = this.rawSizes.get(m.id) ?? 0;
        this.rawSizes.delete(m.id);
        this.inFlight = Math.max(0, this.inFlight - n);
        return;
      }
      case 'error':
        if (m.fatal) this.dead = true;
        this.hooks.onFailure({ code: m.code, message: m.message, fatal: m.fatal });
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
    this.hooks.onFailure({ code, message, fatal: true });
  }
}
