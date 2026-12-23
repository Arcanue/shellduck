/**
 * The writer worker: the only code that writes fd 1 while a presenter exists (contracts/present.ts,
 * docs/architecture/engine.md §4).
 *
 * Why it is shipped as a function's source text: the worker is started with `eval: true` from
 * `writerWorkerMain.toString()` (writer-start.ts `writerWorkerSource`). That works unchanged under
 * tsx, vitest, the tsdown bundle (one `dist/main.js`, no second entry to keep in sync) and Bun,
 * without a `.js` file next to the bundle or a `new URL(…, import.meta.url)` that bundlers rewrite
 * differently. The price is that the function must be **self-contained**: no imports, no references
 * to anything outside its body, plain syntax only. Even `require` stays out of the body (a bundler
 * may rewrite it into a module-level helper the worker does not have): the eval'd prelude, a plain
 * string no tool transforms, requires the two modules and passes them in. Its constants arrive in
 * `workerData` (`WriterWorkerConstants`); the protocol messages are the contract's.
 * `writer-worker.test.ts` runs it in a real worker.
 *
 * Transports:
 * - **shared**: frame slots in a SharedArrayBuffer announced through an Int32Array control block.
 *   The worker blocks in `Atomics.wait` on `Wake`, takes the Ready slot (Ready → Writing by CAS, so
 *   main can never reclaim a slot being written), writes it with `fs.writeSync`, frees it, stores
 *   `LastWritten` (frames only) and `notify`s it. No messages are received after 'init'. After each
 *   slot it posts 'written' (frame id 0 for a raw-only slot), which main uses to publish queued data.
 * - **transfer**: frames and raw bytes arrive as messages with transferred buffers and are written
 *   in message order, one per event-loop turn so a newer frame can still replace a queued one.
 *
 * Writes loop until every byte is out (partial writes), retry EAGAIN/EINTR after a 1 ms sleep, and
 * classify errors: EPIPE, EIO, EBADF, ENXIO, ENOTTY and ECONNRESET mean the terminal is gone (fatal:
 * stop writing); anything else drops the slot and reports it, and main repaints.
 */

/** Constants the worker needs, passed in `workerData` (it cannot import the contracts). */
export interface WriterWorkerConstants {
  readonly version: number;
  readonly slotCount: number;
  readonly control: {
    readonly ReadySlot: number;
    readonly Wake: number;
    readonly Closing: number;
    readonly LastWritten: number;
    readonly Errors: number;
    readonly SlotStateBase: number;
    readonly SlotLengthBase: number;
    readonly SlotFrameBase: number;
  };
  readonly state: { readonly Free: number; readonly Encoding: number; readonly Ready: number; readonly Writing: number };
  /** Error codes that mean the terminal is gone. */
  readonly fatalCodes: readonly string[];
}

/** Error codes after which nothing more can be written (the worker stops). */
export const FATAL_WRITE_CODES: readonly string[] = Object.freeze(['EPIPE', 'EIO', 'EBADF', 'ENXIO', 'ENOTTY', 'ECONNRESET']);

/**
 * The worker's entry point. Runs inside the worker thread only; see the file comment for why it must
 * not reference anything outside its own body.
 */
export function writerWorkerMain(wt: typeof import('node:worker_threads'), fs: typeof import('node:fs')): void {
  const port = wt.parentPort;
  if (port === null) return;
  const K = wt.workerData as WriterWorkerConstants;
  const C = K.control;
  const S = K.state;
  const fatalCodes = new Set(K.fatalCodes);
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  let fd = -1;

  const post = (m: unknown): void => {
    port.postMessage(m);
  };

  /** Writes `len` bytes of `buf` from `off`; returns undefined, an error code, or 'ABORTED'. */
  const writeAll = (buf: Uint8Array, off: number, len: number, aborted: () => boolean): string | undefined => {
    let done = 0;
    while (done < len) {
      try {
        done += fs.writeSync(fd, buf, off + done, len - done);
      } catch (err) {
        const code = (err as { code?: unknown }).code;
        if (code === 'EAGAIN' || code === 'EWOULDBLOCK' || code === 'EINTR') {
          if (aborted()) return 'ABORTED';
          Atomics.wait(sleeper, 0, 0, 1);
          continue;
        }
        return typeof code === 'string' ? code : 'EIO';
      }
    }
    return undefined;
  };

  const report = (code: string, message: string): boolean => {
    const fatal = fatalCodes.has(code);
    post({ type: 'error', code, message, fatal });
    return fatal;
  };

  const runShared = (control: Int32Array, slots: Uint8Array, slotBytes: number): void => {
    const aborted = (): boolean => Atomics.load(control, C.Closing) === 2;
    post({ type: 'ready' });
    for (;;) {
      const wake = Atomics.load(control, C.Wake);
      if (aborted()) break;
      const closing = Atomics.load(control, C.Closing);
      const r = Atomics.load(control, C.ReadySlot);
      if (r >= 0 && r < K.slotCount && Atomics.compareExchange(control, C.SlotStateBase + r, S.Ready, S.Writing) === S.Ready) {
        Atomics.compareExchange(control, C.ReadySlot, r, -1);
        const len = Math.min(Math.max(0, Atomics.load(control, C.SlotLengthBase + r)), slotBytes);
        const frameId = Atomics.load(control, C.SlotFrameBase + r);
        let error: string | undefined;
        let ms = 0;
        if (!aborted()) {
          const t0 = performance.now();
          error = writeAll(slots, r * slotBytes, len, aborted);
          ms = performance.now() - t0;
        } else {
          error = 'ABORTED';
        }
        Atomics.store(control, C.SlotStateBase + r, S.Free);
        if (error === undefined && frameId > 0) Atomics.store(control, C.LastWritten, frameId);
        Atomics.notify(control, C.LastWritten);
        if (error === undefined) {
          post({ type: 'written', frameId, bytes: len, writeMs: ms });
        } else if (error !== 'ABORTED') {
          Atomics.add(control, C.Errors, 1);
          if (report(error, `write of ${len} bytes failed`)) break;
          // A dropped slot still frees up the pipeline for main.
          post({ type: 'written', frameId: 0, bytes: 0, writeMs: ms });
        }
        continue;
      }
      if (closing === 1) break;
      Atomics.wait(control, C.Wake, wake);
    }
    post({ type: 'closed' });
  };

  const runTransfer = (): void => {
    interface Item {
      kind: 'frame' | 'raw';
      id: number;
      bytes: Uint8Array;
    }
    const queue: Item[] = [];
    let scheduled = false;
    let closing = false;
    let teardown: Uint8Array | undefined;
    let dead = false;

    const finish = (): void => {
      port.removeAllListeners('message');
      post({ type: 'closed' });
    };

    const drainOne = (): void => {
      scheduled = false;
      const item = queue.shift();
      if (item !== undefined && !dead) {
        const t0 = performance.now();
        const error = writeAll(item.bytes, 0, item.bytes.length, () => false);
        const ms = performance.now() - t0;
        if (error === undefined) {
          post(item.kind === 'frame' ? { type: 'written', frameId: item.id, bytes: item.bytes.length, writeMs: ms } : { type: 'raw-written', id: item.id });
        } else {
          dead = report(error, `write of ${item.bytes.length} bytes failed`);
          // Account for the bytes either way so main's in-flight count drains.
          post(item.kind === 'frame' ? { type: 'written', frameId: 0, bytes: item.bytes.length, writeMs: ms } : { type: 'raw-written', id: item.id });
        }
      }
      if (queue.length > 0 && !dead) {
        schedule();
        return;
      }
      if (closing) {
        if (teardown !== undefined && !dead) writeAll(teardown, 0, teardown.length, () => false);
        finish();
      }
    };

    const schedule = (): void => {
      if (scheduled) return;
      scheduled = true;
      setImmediate(drainOne);
    };

    port.on('message', (m: { type: string; frameId?: number; id?: number; bytes?: Uint8Array; replaces?: number; teardown?: Uint8Array }) => {
      if (closing) return;
      if (m.type === 'frame' && m.bytes !== undefined) {
        const frame: Item = { kind: 'frame', id: m.frameId ?? 0, bytes: m.bytes };
        if (m.replaces !== undefined) {
          const i = queue.findIndex((q) => q.kind === 'frame' && q.id === m.replaces);
          if (i >= 0) {
            queue[i] = frame;
            post({ type: 'superseded', frameId: m.replaces });
            schedule();
            return;
          }
        }
        queue.push(frame);
      } else if (m.type === 'raw' && m.bytes !== undefined) {
        queue.push({ kind: 'raw', id: m.id ?? 0, bytes: m.bytes });
      } else if (m.type === 'close') {
        closing = true;
        teardown = m.teardown;
      }
      schedule();
    });
    post({ type: 'ready' });
  };

  port.once('message', (init: { type?: string; version?: number; fd?: number; transport?: string; control?: SharedArrayBuffer; slots?: SharedArrayBuffer; slotBytes?: number }) => {
    if (init.type !== 'init' || init.version !== K.version || typeof init.fd !== 'number') {
      post({ type: 'error', code: 'EPROTO', message: 'bad init message', fatal: true });
      post({ type: 'closed' });
      return;
    }
    fd = init.fd;
    if (init.transport === 'shared' && init.control !== undefined && init.slots !== undefined && typeof init.slotBytes === 'number') {
      runShared(new Int32Array(init.control), new Uint8Array(init.slots), init.slotBytes);
    } else {
      runTransfer();
    }
  });
}
