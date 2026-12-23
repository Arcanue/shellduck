import { describe, expect, it } from 'vitest';
import { FRAME_BUDGETS, type FrameBudget } from '../contracts/caps.js';
import { rgb } from '../contracts/color.js';
import { MAX_FENCES_IN_FLIGHT } from '../contracts/present.js';
import type { RootSurface } from '../contracts/surface.js';
import { createQuantizer } from './color-quantize.js';
import { CellPresenter, createCellPresenter, encoderCapsOf, type CellPresenterOptions } from './present-cell.js';
import { createSinkHooks, type SinkHooks } from './present-sink.js';
import { ScriptedSink, XtermOracle, testCaps, type TestCapsOverrides } from './present-testkit.js';
import { createSurface } from './surface.js';
import { createGlyphMeasure } from './text-measure.js';

interface Rig {
  readonly s: RootSurface;
  readonly sink: ScriptedSink;
  readonly hooks: SinkHooks;
  readonly p: CellPresenter;
  readonly clock: { t: number };
}

function rig(o: { caps?: TestCapsOverrides; budget?: FrameBudget; extra?: Partial<CellPresenterOptions> } = {}): Rig {
  const caps = testCaps(o.caps);
  const s = createSurface({ size: { width: 20, height: 4 }, caps: { glyphTier: caps.glyphTier, pixelModes: caps.pixelModes, colorDepth: caps.colorDepth }, measure: createGlyphMeasure() });
  const sink = new ScriptedSink();
  const hooks = createSinkHooks();
  const clock = { t: 1000 };
  const p = new CellPresenter(
    { caps, quantizer: createQuantizer(caps.colorDepth), budget: o.budget ?? FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', now: () => clock.t, ...o.extra },
    sink,
    hooks,
  );
  return { s, sink, hooks, p, clock };
}

describe('CellPresenter pacing', () => {
  it('keeps one fence in flight: frames are skipped (damage kept) until the reply arrives', () => {
    const { s, sink, p, clock } = rig();
    s.text(0, 0, 'one');
    const f1 = p.present(s);
    expect(f1).toMatchObject({ frameId: 1, fenced: true, skipped: false });
    expect(p.backpressure).toBe(true);
    expect(p.totals.fencesOutstanding).toBe(MAX_FENCES_IN_FLIGHT);
    s.text(0, 1, 'two');
    const f2 = p.present(s);
    expect(f2).toMatchObject({ skipped: true, skipReason: 'fence', bytes: 0 });
    expect(s.storage.damage.any).toBe(true);
    // The reply only counts once the frame was written.
    expect(p.acknowledge(clock.t)).toBeUndefined();
    sink.deliver();
    clock.t += 12;
    expect(p.acknowledge(clock.t)).toEqual({ frameId: 1, latencyMs: 12 });
    expect(p.backpressure).toBe(false);
    const f3 = p.present(s);
    expect(f3.frameId).toBe(2);
    expect(f3.cellsChanged).toBe(3);
    expect(p.totals).toMatchObject({ frames: 2, skipped: 1 });
    expect(p.fenceStats.lastMs).toBe(12);
  });

  it('force presents through backpressure, and fence: false sends no fence', () => {
    const { s, sink, p } = rig();
    s.text(0, 0, 'a');
    p.present(s);
    s.text(0, 0, 'b');
    expect(p.present(s, { force: true }).skipped).toBe(false);
    s.text(0, 0, 'c');
    const f = p.present(s, { force: true, fence: false });
    expect(f.fenced).toBe(false);
    sink.deliver();
    expect(sink.text().endsWith('\x1b[5n')).toBe(false);
  });

  it('a lost reply times out, and after three in a row frames go unfenced', () => {
    const { s, p, clock } = rig({ extra: { fenceTimeoutMs: 100 } });
    for (let i = 0; i < 3; i++) {
      s.text(0, 0, `f${i}`);
      expect(p.present(s).fenced).toBe(true);
      clock.t += 100;
      expect(p.backpressure).toBe(false);
    }
    s.text(0, 0, 'f3');
    expect(p.present(s).fenced).toBe(false);
    expect(p.totals.fences.timeouts).toBe(3);
  });

  it('a writer backlog skips frames', () => {
    const { s, sink, p } = rig();
    sink.backlogged = true;
    s.text(0, 0, 'x');
    expect(p.present(s)).toMatchObject({ skipped: true, skipReason: 'backlog' });
    expect(p.backpressure).toBe(true);
  });
});

describe('CellPresenter superseding', () => {
  it('takes back a frame the writer has not started and re-covers its cells', async () => {
    const { s, sink, p } = rig();
    const oracle = new XtermOracle(20, 4, createGlyphMeasure());
    sink.target = (b) => oracle.write(b);
    s.text(0, 0, 'first', { fg: rgb(255, 0, 0) });
    p.present(s, { fence: false });
    s.text(0, 2, 'second');
    p.present(s, { fence: false });
    s.text(10, 3, 'third');
    p.present(s, { fence: false });
    expect(sink.reclaimed).toEqual([1, 2]);
    expect(p.totals.superseded).toBe(2);
    sink.deliver();
    await oracle.flush();
    expect(oracle.compare(s.storage, { quantizer: createQuantizer('truecolor'), caps: testCaps() })).toEqual([]);
  });

  it("a superseded frame's fence is forgotten", () => {
    const { s, sink, p, clock } = rig();
    s.text(0, 0, 'a');
    p.present(s);
    s.text(0, 0, 'b');
    p.present(s, { force: true });
    expect(sink.reclaimed).toEqual([1]);
    expect(p.totals.fencesOutstanding).toBe(1);
    sink.deliver();
    expect(p.acknowledge(clock.t)?.frameId).toBe(2);
  });

  it('raw bytes keep their place around frames', () => {
    const { s, sink, p } = rig();
    p.writeRaw('\x1b]0;title\x07');
    s.text(0, 0, 'a');
    p.present(s, { fence: false });
    p.writeRaw(new TextEncoder().encode('RAW'));
    s.text(0, 0, 'b');
    p.present(s, { fence: false });
    sink.deliver();
    const out = sink.text();
    expect(out.indexOf('title')).toBeLessThan(out.indexOf('RAW'));
    expect(out).not.toContain('a');
    expect(out.indexOf('RAW')).toBeLessThan(out.indexOf('b'));
  });
});

describe('CellPresenter repaints and failures', () => {
  it('repaints everything after a write failure, and stops after a fatal one', () => {
    const { s, sink, hooks, p } = rig();
    const errors: string[] = [];
    const q = rig({ extra: { onError: (f) => errors.push(f.code) } });
    s.text(0, 0, 'abc');
    p.present(s, { fence: false });
    sink.deliver();
    hooks.onFailure({ code: 'ENOSPC', message: 'x', fatal: false });
    s.text(0, 1, 'd');
    const f = p.present(s, { fence: false });
    expect(f.fullRepaint).toBe(true);
    expect(p.totals.writeErrors).toBe(1);
    hooks.onFailure({ code: 'EPIPE', message: 'gone', fatal: true });
    s.text(0, 1, 'e');
    expect(p.present(s)).toMatchObject({ skipped: true, skipReason: 'stopped' });
    expect(p.backpressure).toBe(true);
    q.hooks.onFailure({ code: 'EIO', message: 'x', fatal: true });
    expect(errors).toEqual(['EIO']);
  });

  it('repaints after a surface swap, a resize, or a cleared grapheme pool', () => {
    const { s, p } = rig();
    s.text(0, 0, '👍🏽 ok');
    p.present(s, { fence: false });
    s.storage.graphemes.clear();
    s.text(0, 0, 'plain');
    expect(p.present(s, { fence: false }).fullRepaint).toBe(true);
    const other = rig().s;
    other.text(0, 0, 'other');
    expect(p.present(other, { fence: false }).fullRepaint).toBe(true);
    other.resize({ width: 30, height: 5 });
    expect(p.present(other, { fence: false }).fullRepaint).toBe(true);
    p.invalidate();
    expect(p.present(other, { fence: false }).fullRepaint).toBe(true);
    p.resize({ width: 30, height: 5 });
    expect(p.present(other, { fence: false }).fullRepaint).toBe(true);
  });

  it('flags frames over the hard cap but still sends them', () => {
    const tiny: FrameBudget = { ...FRAME_BUDGETS.gpu, bytesPerFrame: 16, hardCapBytes: 32 };
    const { s, sink, p } = rig({ budget: tiny });
    s.text(0, 0, 'a line that is longer than thirty-two bytes');
    const f = p.present(s, { fence: false });
    expect(f.overBudget).toBe(true);
    expect(p.totals.overBudget).toBe(1);
    sink.deliver();
    expect(sink.text()).toContain('a line that');
    p.setBudget(FRAME_BUDGETS.gpu);
    s.text(0, 1, 'x');
    expect(p.present(s, { fence: false }).overBudget).toBe(false);
  });

  it('chooses full repaints on ConPTY unless told otherwise, and follows setCaps', () => {
    expect(rig({ caps: { env: { isConpty: true } } }).p.repaintMode).toBe('full');
    expect(rig({ caps: { env: { isConpty: true } }, extra: { repaint: 'diff' } }).p.repaintMode).toBe('diff');
    const { p } = rig();
    expect(p.repaintMode).toBe('diff');
    p.setCaps(testCaps({ env: { isConpty: true } }), createQuantizer('truecolor'));
    expect(p.repaintMode).toBe('full');
    expect(encoderCapsOf(testCaps({ hyperlinks: false }))).toEqual({ syncOutput: 'yes', hyperlinks: false, underlineStyles: true, underlineColors: true, blocksLeaveTopGap: false });
  });

  it('dispose lets queued frames out, then the teardown, then nothing', async () => {
    const { s, sink, p } = rig();
    s.text(0, 0, 'last');
    p.present(s, { fence: false });
    await p.dispose('\x1b[?1049l');
    const out = sink.text();
    expect(out).toContain('last');
    expect(out.endsWith('\x1b[?1049l')).toBe(true);
    s.text(0, 0, 'late');
    expect(p.present(s)).toMatchObject({ skipped: true, skipReason: 'stopped' });
    expect(p.dispose()).toBe(p.dispose());
  });

  it('createCellPresenter inline writes through the given sink', async () => {
    const caps = testCaps();
    const chunks: string[] = [];
    const p = await createCellPresenter({ caps, quantizer: createQuantizer('truecolor'), budget: caps.budget, fd: -1, writer: 'inline', sink: (b) => chunks.push(new TextDecoder().decode(b)) });
    expect(p.transport).toBe('inline');
    const s = createSurface({ size: { width: 10, height: 2 }, caps: { glyphTier: 3, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: createGlyphMeasure() });
    s.text(0, 0, 'hi');
    p.present(s);
    expect(chunks.join('')).toContain('hi');
    expect(p.acknowledge(performance.now())?.frameId).toBe(1);
    p.abortSync();
    expect(p.present(s).skipped).toBe(true);
  });
});

describe('CellPresenter.setCaps (review: every ladder move was a full repaint)', () => {
  it('the same caps and quantizer again cost nothing: the next change is just that change', () => {
    const { s, sink, p, clock } = rig({ caps: { colorDepth: 'truecolor' } });
    for (let y = 0; y < 4; y++) for (let x = 0; x < 20; x++) s.fill({ x, y, width: 1, height: 1 }, { bg: rgb(x * 12, y * 60, 99) });
    p.present(s, { fence: false });
    sink.deliver();
    const caps = testCaps({ colorDepth: 'truecolor' });
    p.setCaps(caps, createQuantizer('truecolor'));
    s.text(5, 2, 'x');
    clock.t += 1;
    const f = p.present(s, { fence: false });
    expect(f.fullRepaint).toBe(false);
    expect(f.cellsChanged).toBe(1);
    expect(f.bytes).toBeLessThan(80);
  });

  it('a colour-depth step re-sends only what looks different, never a clear', () => {
    const { s, sink, p } = rig({ caps: { colorDepth: 'truecolor' } });
    s.fill({ x: 0, y: 0, width: 20, height: 4 }, { bg: rgb(0, 0, 0) });
    s.text(0, 0, 'hi', { fg: rgb(255, 255, 255) });
    p.present(s, { fence: false });
    sink.deliver();
    p.setCaps(testCaps({ colorDepth: 'truecolor' }), createQuantizer('256'));
    const f = p.present(s, { fence: false });
    // Every cell's colour is now sent as an index, so each is re-sent once, but as a diff: no clear.
    expect(f.fullRepaint).toBe(false);
    const before = sink.text().length;
    sink.deliver();
    expect(sink.text().slice(before)).not.toContain('\x1b[2J');
    // From then on an unchanged screen costs nothing.
    expect(p.present(s, { fence: false }).bytes).toBe(0);
  });

  it('a change of terminal features still repaints in full', () => {
    const { s, sink, p } = rig();
    s.text(0, 0, 'hi');
    p.present(s, { fence: false });
    sink.deliver();
    p.setCaps(testCaps({ hyperlinks: false }), createQuantizer('truecolor'));
    expect(p.present(s, { fence: false }).fullRepaint).toBe(true);
  });
});
