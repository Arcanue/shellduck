/**
 * Starts the writer worker and returns the main-side sink for it.
 *
 * The worker runs `writerWorkerMain` from its source text (`eval: true`; see writer-worker.ts for
 * why). Its own stdout and stderr are captured and discarded rather than piped to the parent: a
 * stray `console.log` in the worker must never reach the terminal it is drawing on. It writes fd 1
 * directly with `fs.writeSync`, which bypasses those streams.
 *
 * The worker is unref'd: a host that forgets `dispose()` still exits (losing at most the frames in
 * flight) instead of hanging on a thread parked in `Atomics.wait`.
 */

import { Worker } from 'node:worker_threads';
import * as presentContract from '../contracts/present.js';
import type { WriterInitMessage, WriterToMain } from '../contracts/present.js';
import type { FrameSink, SinkHooks } from './present-sink.js';
import { SharedWriterSink } from './writer-shared.js';
import { TransferWriterSink } from './writer-transfer.js';
import * as writerWorker from './writer-worker.js';
import type { WriterWorkerConstants } from './writer-worker.js';

const { SlotState, WRITER_CONTROL_WORDS, WRITER_PROTOCOL_VERSION, WRITER_SLOT_BYTES, WRITER_SLOT_COUNT, WriterControl } = presentContract;
const { FATAL_WRITE_CODES, writerWorkerMain } = writerWorker;

/** Options for `startWriter`. */
export interface StartWriterOptions {
  /** The file descriptor the worker owns (1 for stdout). */
  readonly fd: number;
  readonly hooks: SinkHooks;
  /** 'shared' (default where SharedArrayBuffer exists) or 'transfer'. */
  readonly transport?: 'shared' | 'transfer';
  /** Bytes per slot in shared mode (default WRITER_SLOT_BYTES). */
  readonly slotBytes?: number;
  /** In-flight bytes above which the transfer transport reports a backlog. */
  readonly maxInFlightBytes: number;
  /** How long to wait for the worker's 'ready' (default 5000 ms). */
  readonly startTimeoutMs?: number;
  readonly closeTimeoutMs?: number;
}

/** The constants handed to the worker in `workerData`. */
export const WORKER_CONSTANTS: WriterWorkerConstants = Object.freeze({
  version: WRITER_PROTOCOL_VERSION,
  slotCount: WRITER_SLOT_COUNT,
  control: Object.freeze({
    ReadySlot: WriterControl.ReadySlot,
    Wake: WriterControl.Wake,
    Closing: WriterControl.Closing,
    LastWritten: WriterControl.LastWritten,
    Errors: WriterControl.Errors,
    SlotStateBase: WriterControl.SlotStateBase,
    SlotLengthBase: WriterControl.SlotLengthBase,
    SlotFrameBase: WriterControl.SlotFrameBase,
  }),
  state: Object.freeze({ Free: SlotState.Free, Encoding: SlotState.Encoding, Ready: SlotState.Ready, Writing: SlotState.Writing }),
  fatalCodes: FATAL_WRITE_CODES,
});

/**
 * The worker's source: a prelude, then an immediately invoked copy of `writerWorkerMain`. The prelude
 * is a string literal, so no transpiler or bundler touches it: it requires the modules the function
 * receives, and defines `__name`, the helper esbuild-based runners (tsx) insert into function bodies
 * to keep their names.
 */
export function writerWorkerSource(): string {
  return `'use strict';\nvar __name = (fn) => fn;\n(${writerWorkerMain.toString()})(require('node:worker_threads'), require('node:fs'));\n`;
}

/** True when this runtime can share memory with workers (Node and Bun always can). */
export function sharedMemoryAvailable(): boolean {
  return typeof SharedArrayBuffer === 'function' && typeof Atomics === 'object';
}

/** Starts a writer worker and resolves once it is ready. Rejects (and stops it) when it fails to start. */
export async function startWriter(options: StartWriterOptions): Promise<FrameSink> {
  const transport = options.transport ?? (sharedMemoryAvailable() ? 'shared' : 'transfer');
  const worker = new Worker(writerWorkerSource(), { eval: true, workerData: WORKER_CONSTANTS, stdout: true, stderr: true });
  worker.stdout.resume();
  worker.stderr.resume();
  worker.unref();

  let init: WriterInitMessage;
  let sink: FrameSink;
  if (transport === 'shared') {
    const slotBytes = Math.max(4096, Math.trunc(options.slotBytes ?? WRITER_SLOT_BYTES));
    const controlBuf = new SharedArrayBuffer(WRITER_CONTROL_WORDS * 4);
    const slotsBuf = new SharedArrayBuffer(WRITER_SLOT_COUNT * slotBytes);
    const control = new Int32Array(controlBuf);
    control[WriterControl.Version] = WRITER_PROTOCOL_VERSION;
    control[WriterControl.ReadySlot] = -1;
    init = { type: 'init', version: WRITER_PROTOCOL_VERSION, fd: options.fd, transport, control: controlBuf, slots: slotsBuf, slotBytes };
    sink = new SharedWriterSink({
      worker,
      control,
      slots: new Uint8Array(slotsBuf),
      slotBytes,
      hooks: options.hooks,
      ...(options.closeTimeoutMs === undefined ? {} : { closeTimeoutMs: options.closeTimeoutMs }),
    });
  } else {
    init = { type: 'init', version: WRITER_PROTOCOL_VERSION, fd: options.fd, transport };
    sink = new TransferWriterSink({
      worker,
      hooks: options.hooks,
      maxInFlightBytes: options.maxInFlightBytes,
      ...(options.closeTimeoutMs === undefined ? {} : { closeTimeoutMs: options.closeTimeoutMs }),
    });
  }

  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('writer worker did not start in time')), options.startTimeoutMs ?? 5000);
    const onMessage = (m: WriterToMain): void => {
      if (m.type === 'ready') {
        cleanup();
        resolve();
      } else if (m.type === 'error') {
        cleanup();
        reject(new Error(`writer worker failed to start: ${m.code} ${m.message}`));
      }
    };
    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };
    const onExit = (code: number): void => {
      cleanup();
      reject(new Error(`writer worker exited during start (code ${code})`));
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
    };
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
  });
  worker.postMessage(init);
  try {
    await ready;
  } catch (err) {
    await worker.terminate();
    throw err;
  }
  return sink;
}
