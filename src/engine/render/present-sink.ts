/**
 * Where the presenter's encoded bytes go: the seam between the CellPresenter (diffing, fences,
 * superseding policy) and the writer transports (shared-memory worker, transfer worker, same
 * thread). Keeping the policy in the presenter and the mechanics here means the three transports
 * share one tested diff/fence path.
 *
 * Ordering rule every sink keeps: raw bytes and frames reach the terminal in the order they were
 * handed over, and raw bytes are never dropped. Only a whole frame that the writer has not started
 * may be taken back (`reclaimLast`), and its raw prefix then still goes out ahead of anything queued
 * after it.
 */

import * as fs from 'node:fs';
import * as writerWorker from './writer-worker.js';

const { FATAL_WRITE_CODES } = writerWorker;

/** A failed write, as reported to the presenter. */
export interface WriterFailure {
  /** Node error code (EPIPE, EIO, …), or EXIT when the worker died. */
  readonly code: string;
  readonly message: string;
  /** The terminal is gone: nothing more will be written. */
  readonly fatal: boolean;
}

/** Callbacks a sink reports through. Filled in by the presenter after construction. */
export interface SinkHooks {
  onFailure(failure: WriterFailure): void;
  /** A frame reached fd 1, `writeMs` being the synchronous write time (a second backpressure signal). */
  onWritten(frameId: number, bytes: number, writeMs: number): void;
}

/** A writer transport. */
export interface FrameSink {
  readonly kind: 'inline' | 'shared' | 'transfer';
  /** Queues bytes that are not a frame; copied, ordered with frames, never dropped. */
  writeRaw(bytes: Uint8Array): void;
  /**
   * Hands over an encoded frame (a view of the encoder's buffer: copied before returning). Any raw
   * bytes still pending ride in front of it.
   */
  submitFrame(bytes: Uint8Array, frameId: number): void;
  /**
   * Takes back frame `frameId` (the last one submitted) if the writer has not started it. True when
   * it did: the frame will never be written, and its raw prefix is still sent before anything
   * submitted later.
   */
  reclaimLast(frameId: number): boolean;
  /** The highest frame id that has been written, or that will be written for certain. */
  written(): number;
  /** True while the writer has a backlog the presenter must not add to (it drops the frame instead). */
  readonly backlogged: boolean;
  /** Emergency stop (contracts RawWriter.abortSync): synchronous, idempotent, bounded. */
  abortSync(): void;
  /** Writes everything queued, then `teardown`, then stops. Resolves when fd 1 is quiet. */
  close(teardown: Uint8Array | undefined): Promise<void>;
}

/** Hooks that do nothing (until the presenter installs its own). */
export function createSinkHooks(): SinkHooks {
  return { onFailure: () => undefined, onWritten: () => undefined };
}

const sleeper = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : undefined;

/** Error code of a thrown fs error. */
export function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'EIO';
}

/** True when a write error means the terminal is gone. */
export function isFatalWriteCode(code: string): boolean {
  return FATAL_WRITE_CODES.includes(code);
}

/**
 * Writes all of `bytes` to `fd` synchronously: loops over partial writes and retries EAGAIN (a
 * non-blocking fd whose buffer is full) after a 1 ms sleep. Throws other errors.
 */
export function writeAllSync(fd: number, bytes: Uint8Array): void {
  let done = 0;
  while (done < bytes.length) {
    try {
      done += fs.writeSync(fd, bytes, done, bytes.length - done);
    } catch (err) {
      const code = errorCode(err);
      if (code !== 'EAGAIN' && code !== 'EWOULDBLOCK' && code !== 'EINTR') throw err;
      if (sleeper !== undefined) Atomics.wait(sleeper, 0, 0, 1);
    }
  }
}

/**
 * The same-thread sink (`writer: 'inline'`): every frame and raw write goes out synchronously on the
 * calling thread. For tests, `sudocade doctor --bench` baselines and runtimes where workers misbehave.
 * Nothing is ever in flight, so nothing can be reclaimed and there is never a backlog.
 */
export class InlineSink implements FrameSink {
  readonly kind = 'inline';
  readonly backlogged = false;
  private readonly write: (bytes: Uint8Array) => void;
  private readonly hooks: SinkHooks;
  private lastWritten = 0;
  private stopped = false;

  /**
   * @param write receives a view that is only valid during the call (copy it to keep it).
   */
  constructor(write: (bytes: Uint8Array) => void, hooks: SinkHooks) {
    this.write = write;
    this.hooks = hooks;
  }

  writeRaw(bytes: Uint8Array): void {
    if (this.stopped || bytes.length === 0) return;
    this.guarded(() => this.write(bytes));
  }

  submitFrame(bytes: Uint8Array, frameId: number): void {
    if (this.stopped) return;
    const t0 = performance.now();
    if (this.guarded(() => this.write(bytes))) {
      this.lastWritten = frameId;
      this.hooks.onWritten(frameId, bytes.length, performance.now() - t0);
    }
  }

  reclaimLast(): boolean {
    return false;
  }

  written(): number {
    return this.lastWritten;
  }

  abortSync(): void {
    this.stopped = true;
  }

  close(teardown: Uint8Array | undefined): Promise<void> {
    if (!this.stopped && teardown !== undefined && teardown.length > 0) this.guarded(() => this.write(teardown));
    this.stopped = true;
    return Promise.resolve();
  }

  /** Runs a write; reports a thrown error as a failure. Returns true on success. */
  private guarded(fn: () => void): boolean {
    try {
      fn();
      return true;
    } catch (err) {
      const code = errorCode(err);
      const fatal = isFatalWriteCode(code);
      if (fatal) this.stopped = true;
      this.hooks.onFailure({ code, message: err instanceof Error ? err.message : String(err), fatal });
      return false;
    }
  }
}

/** A write function for the inline sink that writes to a file descriptor. */
export function fdWriter(fd: number): (bytes: Uint8Array) => void {
  return (bytes) => writeAllSync(fd, bytes);
}
