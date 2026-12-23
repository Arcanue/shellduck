/**
 * SharedWriterSink against a scripted stand-in for the worker: the test plays the worker's side of
 * the slot protocol step by step, so every interleaving (reclaim before/after the worker starts a
 * slot, queues, runs, raw prefixes) is deterministic.
 */

import { EventEmitter } from 'node:events';
import type { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { SlotState, WRITER_CONTROL_WORDS, WRITER_SLOT_COUNT, WriterControl } from '../contracts/present.js';
import { createSinkHooks, type WriterFailure } from './present-sink.js';
import { SharedWriterSink } from './writer-shared.js';

const SLOT = 64;
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

class FakeWorker extends EventEmitter {
  terminated = false;
  postMessage(): void {}
  terminate(): Promise<number> {
    this.terminated = true;
    return Promise.resolve(0);
  }
}

function setup(): {
  sink: SharedWriterSink;
  worker: FakeWorker;
  control: Int32Array;
  written: string[];
  failures: WriterFailure[];
  /** Worker side: take the Ready slot (Ready → Writing). Returns the slot or -1. */
  take: () => number;
  /** Worker side: finish a taken slot (write it, free it, report). */
  finish: (slot: number) => void;
  /** take + finish until nothing is Ready (microtasks flushed first). */
  drain: () => Promise<void>;
} {
  const control = new Int32Array(new SharedArrayBuffer(WRITER_CONTROL_WORDS * 4));
  control[WriterControl.ReadySlot] = -1;
  const slots = new Uint8Array(new SharedArrayBuffer(WRITER_SLOT_COUNT * SLOT));
  const worker = new FakeWorker();
  const failures: WriterFailure[] = [];
  const hooks = createSinkHooks();
  hooks.onFailure = (f) => failures.push(f);
  const sink = new SharedWriterSink({ worker: worker as unknown as Worker, control, slots, slotBytes: SLOT, hooks, closeTimeoutMs: 200 });
  const written: string[] = [];
  const take = (): number => {
    const r = Atomics.load(control, WriterControl.ReadySlot);
    if (r < 0) return -1;
    if (Atomics.compareExchange(control, WriterControl.SlotStateBase + r, SlotState.Ready, SlotState.Writing) !== SlotState.Ready) return -1;
    Atomics.compareExchange(control, WriterControl.ReadySlot, r, -1);
    return r;
  };
  const finish = (r: number): void => {
    const len = control[WriterControl.SlotLengthBase + r]!;
    const frameId = control[WriterControl.SlotFrameBase + r]!;
    written.push(new TextDecoder().decode(slots.subarray(r * SLOT, r * SLOT + len)) + (frameId > 0 ? `#${frameId}` : ''));
    Atomics.store(control, WriterControl.SlotStateBase + r, SlotState.Free);
    if (frameId > 0) Atomics.store(control, WriterControl.LastWritten, frameId);
    worker.emit('message', { type: 'written', frameId, bytes: len, writeMs: 0.1 });
  };
  const drain = async (): Promise<void> => {
    await Promise.resolve();
    for (let r = take(); r >= 0; r = take()) finish(r);
  };
  return { sink, worker, control, written, failures, take, finish, drain };
}

describe('SharedWriterSink', () => {
  it('publishes frames with their raw prefix and writes them in order', async () => {
    const t = setup();
    t.sink.writeRaw(enc('R'));
    t.sink.submitFrame(enc('one'), 1);
    expect(t.control[WriterControl.Wake]).toBe(1);
    await t.drain();
    t.sink.submitFrame(enc('two'), 2);
    await t.drain();
    expect(t.written).toEqual(['Rone#1', 'two#2']);
    expect(t.sink.written()).toBe(2);
  });

  it('raw bytes on their own go out at the end of the task', async () => {
    const t = setup();
    t.sink.writeRaw(enc('a'));
    t.sink.writeRaw(enc('b'));
    expect(t.take()).toBe(-1);
    await t.drain();
    expect(t.written).toEqual(['ab']);
  });

  it('takes back a Ready frame, but never one the worker has started', async () => {
    const t = setup();
    t.sink.writeRaw(enc('P'));
    t.sink.submitFrame(enc('f1'), 1);
    expect(t.sink.reclaimLast(1)).toBe(true);
    // The prefix still goes out, ahead of the replacement's own bytes.
    t.sink.submitFrame(enc('f2'), 2);
    await t.drain();
    expect(t.written).toEqual(['Pf2#2']);
    t.sink.submitFrame(enc('f3'), 3);
    const r = t.take();
    expect(t.sink.reclaimLast(3)).toBe(false);
    t.finish(r);
    expect(t.written.at(-1)).toBe('f3#3');
    expect(t.sink.reclaimLast(99)).toBe(false);
  });

  it('queues behind a Ready slot; only data other than the reclaimable last frame is a backlog', async () => {
    const t = setup();
    t.sink.submitFrame(enc('a'), 1);
    const r1 = t.take(); // the worker is writing frame 1
    t.sink.submitFrame(enc('b'), 2); // published (slot Ready)
    t.sink.submitFrame(enc('c'), 3); // cannot publish while 2 is Ready: queued
    // A queued last frame is no backlog: the presenter replaces it rather than adding to it.
    expect(t.sink.backlogged).toBe(false);
    expect(t.sink.reclaimLast(3)).toBe(true);
    t.sink.submitFrame(enc('d'), 4);
    expect(t.sink.backlogged).toBe(false);
    // Raw bytes queued behind it are a backlog.
    t.sink.writeRaw(enc('r'));
    await Promise.resolve();
    expect(t.sink.backlogged).toBe(true);
    t.finish(r1);
    await t.drain();
    expect(t.written).toEqual(['a#1', 'b#2', 'd#4', 'r']);
    expect(t.sink.backlogged).toBe(false);
  });

  // Two resizes within a millisecond: the first repaint is taken back while the mouse mode it changed waits
  // behind it. That chunk then waited for a 'written' that never came, and every later frame was a backlog.
  it('taking a frame back sends what was queued behind it, with nothing else in flight', async () => {
    const t = setup();
    t.sink.writeRaw(enc('P'));
    t.sink.submitFrame(enc('frame'), 1);
    t.sink.writeRaw(enc('mode'));
    await Promise.resolve();
    expect(t.sink.backlogged).toBe(true);
    const wake = t.control[WriterControl.Wake]!;
    expect(t.sink.reclaimLast(1)).toBe(true);
    expect(t.control[WriterControl.Wake]).toBeGreaterThan(wake);
    await t.drain();
    expect(t.sink.backlogged).toBe(false);
    t.sink.submitFrame(enc('next'), 2);
    await t.drain();
    expect(t.written).toEqual(['P', 'mode', 'next#2']);
  });

  it('a slot looked at and put back wakes the worker again', async () => {
    const t = setup();
    t.sink.submitFrame(enc('frame'), 1);
    t.finish(t.take());
    // Raw bytes went into the slot the frame had.
    t.sink.writeRaw(enc('raw'));
    await Promise.resolve();
    const wake = t.control[WriterControl.Wake]!;
    expect(t.sink.reclaimLast(1)).toBe(false);
    expect(t.control[WriterControl.Wake]).toBe(wake + 1);
    await t.drain();
    expect(t.written).toEqual(['frame#1', 'raw']);
  });

  it('a queued single-slot frame stays reclaimable after it reaches a slot', async () => {
    const t = setup();
    t.sink.submitFrame(enc('a'), 1); // Ready
    t.sink.submitFrame(enc('b'), 2); // queued
    const r = t.take();
    t.finish(r); // pump publishes 2 into a slot
    expect(t.control[WriterControl.ReadySlot]).toBeGreaterThanOrEqual(0);
    expect(t.sink.reclaimLast(2)).toBe(true);
    await t.drain();
    expect(t.written).toEqual(['a#1']);
  });

  it('splits frames larger than a slot into a run that is never taken back once started', async () => {
    const t = setup();
    t.sink.writeRaw(enc('<raw>'));
    const big = 'x'.repeat(SLOT * 2 + 10);
    t.sink.submitFrame(enc(big), 7);
    // The run's first slot is published at once: from then on it cannot be taken back.
    expect(t.sink.reclaimLast(7)).toBe(false);
    await t.drain();
    expect(t.written.join('')).toBe(`<raw>${big}#7`);
    expect(t.written.length).toBe(4);
    expect(t.written.slice(0, -1).every((w) => !w.includes('#'))).toBe(true);
  });

  it('a queued run can be taken back whole, keeping its raw prefix', async () => {
    const t = setup();
    t.sink.submitFrame(enc('a'), 1); // Ready
    t.sink.writeRaw(enc('[p]'));
    t.sink.submitFrame(enc('y'.repeat(SLOT + 1)), 2); // queued run (prefix + 2 chunks)
    expect(t.sink.reclaimLast(2)).toBe(true);
    t.sink.submitFrame(enc('z'), 3);
    await t.drain();
    // The prefix rejoined the pending raw bytes and rides in front of the next frame.
    expect(t.written).toEqual(['a#1', '[p]z#3']);
  });

  it('reports worker errors; a fatal one stops everything', async () => {
    const t = setup();
    t.worker.emit('message', { type: 'error', code: 'ENOSPC', message: 'x', fatal: false });
    t.sink.submitFrame(enc('a'), 1);
    await t.drain();
    expect(t.written).toEqual(['a#1']);
    t.worker.emit('message', { type: 'error', code: 'EPIPE', message: 'gone', fatal: true });
    t.sink.submitFrame(enc('b'), 2);
    t.sink.writeRaw(enc('r'));
    await t.drain();
    expect(t.written).toEqual(['a#1']);
    expect(t.failures.map((f) => f.code)).toEqual(['ENOSPC', 'EPIPE']);
  });

  it('a worker that dies unexpectedly is reported as fatal', () => {
    const t = setup();
    t.worker.emit('exit', 1);
    expect(t.failures).toEqual([{ code: 'EXIT', message: 'writer worker exited with code 1', fatal: true }]);
  });

  it('close drains the queue, adds the teardown, then signals Closing', async () => {
    const t = setup();
    t.sink.submitFrame(enc('a'), 1);
    t.sink.submitFrame(enc('b'), 2);
    const closing = t.sink.close(enc('bye'));
    expect(t.sink.close(undefined)).toBe(closing);
    // Play the worker until the sink asks it to stop, then report 'closed'.
    for (let i = 0; i < 20 && Atomics.load(t.control, WriterControl.Closing) === 0; i++) await t.drain();
    expect(Atomics.load(t.control, WriterControl.Closing)).toBe(1);
    t.worker.emit('message', { type: 'closed' });
    await closing;
    expect(t.written).toEqual(['a#1', 'b#2', 'bye']);
    expect(t.worker.terminated).toBe(false);
  });

  it('close gives up and terminates a worker that never answers', async () => {
    const t = setup();
    t.sink.submitFrame(enc('a'), 1);
    await t.sink.close(undefined);
    expect(t.worker.terminated).toBe(true);
  });

  it('abortSync stops at once, waiting only briefly for a write in progress', () => {
    const t = setup();
    t.sink.submitFrame(enc('a'), 1);
    t.take(); // in progress, and never finishes
    const t0 = performance.now();
    t.sink.abortSync();
    expect(performance.now() - t0).toBeLessThan(500);
    expect(Atomics.load(t.control, WriterControl.Closing)).toBe(2);
    expect(t.worker.terminated).toBe(true);
    t.sink.abortSync();
  });
});
