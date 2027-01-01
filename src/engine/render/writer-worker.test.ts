/**
 * The writer worker in a real worker thread, writing to temporary files: protocol start-up, both
 * transports, ordering of raw bytes and frames, runs larger than a slot, errors, shutdown, and the
 * whole presenter end to end (bytes replayed into the xterm.js oracle).
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { createRng } from '../contracts/rng.js';
import type { WriterToMain } from '../contracts/present.js';
import { createQuantizer } from './color-quantize.js';
import { createCellPresenter } from './present-cell.js';
import { createSinkHooks, type FrameSink, type WriterFailure } from './present-sink.js';
import { XtermOracle, scribble, testCaps } from './present-testkit.js';
import { createSurface } from './surface.js';
import { WORKER_CONSTANTS, sharedMemoryAvailable, startWriter, writerWorkerSource } from './writer-start.js';
import { writerWorkerMain } from './writer-worker.js';
import { createGlyphMeasure } from './text-measure.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

const dirs: string[] = [];
function tempFd(): { file: string; fd: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sudocade-writer-'));
  dirs.push(dir);
  const file = path.join(dir, 'tty');
  return { file, fd: fs.openSync(file, 'w') };
}

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const end = performance.now() + ms;
  while (!cond()) {
    if (performance.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 2));
  }
}

const transports = sharedMemoryAvailable() ? (['shared', 'transfer'] as const) : (['transfer'] as const);

describe('writer worker protocol', () => {
  it('answers a bad init with a fatal EPROTO and closes', async () => {
    const w = new Worker(writerWorkerSource(), { eval: true, workerData: WORKER_CONSTANTS, stdout: true, stderr: true });
    const got: WriterToMain[] = [];
    w.on('message', (m: WriterToMain) => got.push(m));
    w.postMessage({ type: 'init', version: 999, fd: 1, transport: 'transfer' });
    await waitFor(() => got.some((m) => m.type === 'closed'));
    expect(got[0]).toMatchObject({ type: 'error', code: 'EPROTO', fatal: true });
    await w.terminate();
  });

  it('a worker that cannot start falls back to same-thread writes (or rejects when told not to)', async () => {
    const { file, fd } = tempFd();
    const caps = testCaps();
    const errors: Error[] = [];
    const base = { caps, quantizer: createQuantizer('truecolor'), budget: caps.budget, fd, writer: 'worker' as const, startTimeoutMs: 0 };
    const p = await createCellPresenter({ ...base, onWorkerError: (e) => errors.push(e) });
    expect(p.transport).toBe('inline');
    expect(errors[0]?.message).toMatch(/did not start/);
    p.writeRaw('inline!');
    await p.dispose();
    await expect(createCellPresenter({ ...base, fallbackToInline: false })).rejects.toThrow(/did not start/);
    fs.closeSync(fd);
    expect(fs.readFileSync(file, 'utf8')).toBe('inline!');
  });

  it('the worker source is self-contained', () => {
    const src = writerWorkerSource();
    const body = writerWorkerMain.toString();
    expect(src).toContain(body);
    // Modules come from the prelude: the body never calls require (bundlers rewrite it) or imports.
    expect(body).not.toMatch(/\brequire\(|\bimport\b|__vite_ssr|presentContract|surfaceContract/);
  });
});

for (const transport of transports) {
  describe(`writer worker (${transport})`, () => {
    async function start(fd: number, slotBytes = 4096): Promise<{ sink: FrameSink; failures: WriterFailure[]; written: number[] }> {
      const hooks = createSinkHooks();
      const failures: WriterFailure[] = [];
      const written: number[] = [];
      hooks.onFailure = (f) => failures.push(f);
      hooks.onWritten = (id) => written.push(id);
      const sink = await startWriter({ fd, hooks, transport, slotBytes, maxInFlightBytes: 1 << 20, closeTimeoutMs: 2000 });
      return { sink, failures, written };
    }

    it('writes raw bytes and frames in order, then the teardown', async () => {
      const { file, fd } = tempFd();
      const { sink, written } = await start(fd);
      expect(sink.kind).toBe(transport);
      let expected = '';
      for (let i = 1; i <= 50; i++) {
        if (i % 7 === 0) {
          sink.writeRaw(enc(`<r${i}>`));
          expected += `<r${i}>`;
        }
        // Frames larger than a slot on some iterations (runs).
        const body = `[f${i}]` + (i % 10 === 0 ? 'z'.repeat(9000) : '');
        sink.submitFrame(enc(body), i);
        expected += body;
        if (i % 5 === 0) await new Promise((r) => setTimeout(r, 1));
      }
      await sink.close(enc('<bye>'));
      fs.closeSync(fd);
      expect(fs.readFileSync(file, 'utf8')).toBe(`${expected}<bye>`);
      expect(written.at(-1)).toBe(50);
      expect(sink.written()).toBe(50);
    });

    it('raw bytes alone are written without waiting for a frame', async () => {
      const { file, fd } = tempFd();
      const { sink } = await start(fd);
      sink.writeRaw(enc('\x1b[?1049h'));
      await waitFor(() => fs.statSync(file).size === 8);
      await sink.close(undefined);
      fs.closeSync(fd);
    });

    it('reports a bad fd as fatal and stops', async () => {
      const { sink, failures } = await start(987654);
      sink.submitFrame(enc('x'), 1);
      await waitFor(() => failures.length > 0);
      expect(failures[0]).toMatchObject({ code: 'EBADF', fatal: true });
      await sink.close(undefined);
    });

    it('abortSync stops the worker at once', async () => {
      const { fd } = tempFd();
      const { sink } = await start(fd);
      sink.submitFrame(enc('x'.repeat(3000)), 1);
      const t0 = performance.now();
      sink.abortSync();
      expect(performance.now() - t0).toBeLessThan(500);
      sink.abortSync();
      await sink.close(undefined);
      fs.closeSync(fd);
    });

    it('end to end: random frames through the presenter and the worker match the surface', async () => {
      const { file, fd } = tempFd();
      const caps = testCaps({ syncOutput: 'unknown' });
      const quantizer = createQuantizer('truecolor');
      const measure = createGlyphMeasure();
      const p = await createCellPresenter({ caps, quantizer, budget: caps.budget, fd, writer: 'worker', transport, slotBytes: 8192 });
      expect(p.transport).toBe(transport);
      const s = createSurface({ size: { width: 60, height: 16 }, caps: { glyphTier: 3, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure });
      const rng = createRng(2024);
      let presented = 0;
      for (let f = 0; f < 120; f++) {
        scribble(s, rng, 1 + rng.int(12));
        const stats = p.present(s, { fence: false, cursor: { x: rng.int(60), y: rng.int(16), visible: rng.chance(0.5) } });
        if (!stats.skipped && stats.frameId > 0) presented++;
        if (f % 10 === 0) await new Promise((r) => setTimeout(r, 1));
      }
      // Whatever was skipped or superseded, a final forced frame carries the rest.
      p.present(s, { fence: false, force: true });
      await p.dispose('\x1b[0m');
      fs.closeSync(fd);
      expect(presented).toBeGreaterThan(10);
      const oracle = new XtermOracle(60, 16, measure);
      oracle.write(fs.readFileSync(file));
      await oracle.flush();
      expect(oracle.compare(s.storage, { quantizer, caps })).toEqual([]);
    });

    it('fences: a reply is matched once the worker has written the frame', async () => {
      const { fd } = tempFd();
      const caps = testCaps();
      const p = await createCellPresenter({ caps, quantizer: createQuantizer('truecolor'), budget: caps.budget, fd, writer: 'worker', transport });
      const s = createSurface({ size: { width: 10, height: 2 }, caps: { glyphTier: 3, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: createGlyphMeasure() });
      s.text(0, 0, 'fenced');
      const stats = p.present(s);
      expect(stats.fenced).toBe(true);
      expect(p.backpressure).toBe(true);
      let ack: ReturnType<typeof p.acknowledge>;
      await waitFor(() => (ack = p.acknowledge(performance.now())) !== undefined);
      expect(ack!.frameId).toBe(stats.frameId);
      expect(p.backpressure).toBe(false);
      await p.dispose();
      fs.closeSync(fd);
    });
  });
}
