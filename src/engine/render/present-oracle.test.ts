/**
 * Correctness oracle: random Surfaces go through the CellPresenter into @xterm/headless 6, and the
 * emulated screen must equal the Surface cell for cell (glyph, width, colours after quantization,
 * attributes, underline style and colour, links). Sequences of frames exercise the diff path; held
 * frames exercise superseding (latest frame wins); resizes and invalidation exercise full repaints.
 * Everything is seeded, so a failure reproduces exactly.
 */

import { describe, expect, it } from 'vitest';
import { FRAME_BUDGETS } from '../contracts/caps.js';
import type { ColorDepth, Quantizer } from '../contracts/color.js';
import { rgb } from '../contracts/color.js';
import type { CursorRequest } from '../contracts/present.js';
import { createRng, type Rng } from '../contracts/rng.js';
import type { RootSurface } from '../contracts/surface.js';
import { createQuantizer } from './color-quantize.js';
import { CellPresenter } from './present-cell.js';
import { createSinkHooks } from './present-sink.js';
import { ORACLE_ALPHABET, ScriptedSink, XtermOracle, scribble, testCaps, type TestCapsOverrides } from './present-testkit.js';
import { createSurface } from './surface.js';
import { checkSurfaceInvariants } from './surface-check.js';
import { createGlyphMeasure, type TextMeasure } from './text-measure.js';

interface Rig {
  readonly surface: RootSurface;
  readonly oracle: XtermOracle;
  readonly sink: ScriptedSink;
  readonly presenter: CellPresenter;
  readonly quantizer: Quantizer;
  readonly caps: ReturnType<typeof testCaps>;
  readonly measure: TextMeasure;
}

interface RigOptions {
  readonly cols?: number;
  readonly rows?: number;
  readonly caps?: TestCapsOverrides;
  readonly depth?: ColorDepth;
  readonly rgbBits?: 4 | 5 | 6 | 8;
  readonly repaint?: 'diff' | 'full';
  readonly measure?: TextMeasure;
}

function rig(o: RigOptions = {}): Rig {
  const cols = o.cols ?? 40;
  const rows = o.rows ?? 12;
  const depth = o.depth ?? 'truecolor';
  const caps = testCaps({ colorDepth: depth, ...o.caps });
  const quantizer = createQuantizer(depth, { ...(o.rgbBits === undefined ? {} : { rgbBits: o.rgbBits }) });
  const measure = o.measure ?? createGlyphMeasure(caps.unicode);
  const surface = createSurface({
    size: { width: cols, height: rows },
    caps: { glyphTier: caps.glyphTier, pixelModes: caps.pixelModes, colorDepth: depth },
    measure,
  });
  const oracle = new XtermOracle(cols, rows, measure);
  const sink = new ScriptedSink();
  sink.target = (b) => oracle.write(b);
  const hooks = createSinkHooks();
  const presenter = new CellPresenter(
    { caps, quantizer, budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', ...(o.repaint === undefined ? {} : { repaint: o.repaint }) },
    sink,
    hooks,
  );
  return { surface, oracle, sink, presenter, quantizer, caps, measure };
}

async function expectScreenMatches(r: Rig, label: string): Promise<void> {
  r.sink.deliver();
  await r.oracle.flush();
  const mismatches = r.oracle.compare(r.surface.storage, { quantizer: r.quantizer, caps: r.caps });
  expect(mismatches, `${label}\n${r.oracle.lines().join('\n')}`).toEqual([]);
}

/** Random frames: draw, present (sometimes holding the frame back so the next one supersedes it). */
async function runFrames(r: Rig, rng: Rng, frames: number, opts: { hold?: number; maxOps?: number; resizeEvery?: number } = {}): Promise<void> {
  const hold = opts.hold ?? 0;
  let cursor: CursorRequest | null = null;
  for (let f = 0; f < frames; f++) {
    if (opts.resizeEvery !== undefined && f > 0 && f % opts.resizeEvery === 0) {
      const w = 8 + rng.int(40);
      const h = 3 + rng.int(14);
      r.sink.deliver();
      r.surface.resize({ width: w, height: h });
      r.oracle.resize(w, h);
    }
    scribble(r.surface, rng, 1 + rng.int(opts.maxOps ?? 10));
    expect(checkSurfaceInvariants(r.surface.storage)).toEqual([]);
    // A text-input cursor somewhere, sometimes hidden, sometimes unchanged from the last frame.
    if (rng.chance(0.4)) cursor = rng.chance(0.3) ? null : { x: rng.int(r.surface.width), y: rng.int(r.surface.height), visible: true, shape: rng.pick(['bar', 'block', 'underline'] as const) };
    r.presenter.present(r.surface, { fence: false, cursor });
    if (rng.chance(hold)) continue; // the "writer" has not got to it: the next present supersedes it
    await expectScreenMatches(r, `frame ${f}`);
    if (cursor !== null && cursor.x < r.surface.width && cursor.y < r.surface.height) expect(r.oracle.cursor, `cursor, frame ${f}`).toEqual({ x: cursor.x, y: cursor.y });
  }
  await expectScreenMatches(r, 'final');
}

describe('presenter oracle (@xterm/headless)', () => {
  it('the emulator measures every test grapheme like the engine does', async () => {
    const measure = createGlyphMeasure();
    const oracle = new XtermOracle(4, ORACLE_ALPHABET.length, measure);
    for (const [i, g] of ORACLE_ALPHABET.entries()) oracle.write(`\x1b[${i + 1};1H${g}`);
    await oracle.flush();
    for (const [i, g] of ORACLE_ALPHABET.entries()) {
      const line = oracle.term.buffer.active.getLine(i)!;
      const cell = line.getCell(0)!;
      expect({ g, chars: cell.getChars(), width: cell.getWidth() }).toEqual({ g, chars: g, width: measure.graphemeWidth(g) });
    }
  });

  it('paints a fresh surface and an empty diff sends nothing', async () => {
    const r = rig();
    r.surface.text(1, 1, 'Hello, 世界 🦆!', { fg: rgb(255, 200, 0), attrs: 1 });
    const first = r.presenter.present(r.surface, { fence: false });
    expect(first.bytes).toBeGreaterThan(0);
    expect(first.fullRepaint).toBe(true);
    await expectScreenMatches(r, 'first');
    r.surface.text(1, 1, 'Hello, 世界 🦆!', { fg: rgb(255, 200, 0), attrs: 1 });
    const second = r.presenter.present(r.surface, { fence: false });
    expect(second.bytes).toBe(0);
    expect(second.frameId).toBe(0);
  });

  const configs: { name: string; o: RigOptions }[] = [
    { name: 'truecolor, sync, links, styled underlines', o: {} },
    { name: '24-bit at 5 bits per channel', o: { rgbBits: 5 } },
    { name: '256 colours, sync unknown, no links', o: { depth: '256', caps: { syncOutput: 'unknown', hyperlinks: false } } },
    { name: '16 colours, no sync, plain underlines only', o: { depth: '16', caps: { syncOutput: 'no', underline: { styles: false, colors: false } } } },
    { name: 'mono', o: { depth: 'mono', caps: { hyperlinks: false } } },
    { name: 'full repaint mode (ConPTY)', o: { repaint: 'full', caps: { env: { isConpty: true } } } },
  ];
  for (const [i, { name, o }] of configs.entries()) {
    it(`random frames on the diff path: ${name}`, async () => {
      const r = rig(o);
      await runFrames(r, createRng(1000 + i), 60);
    });
  }

  it('quality-ladder colour steps diff against what is shown: no clear, and the screen stays exact', async () => {
    // truecolor → 256 → 5-bit → 16 → truecolor, random frames between each step, frames sometimes
    // superseded. Every step only re-sends the cells whose quantized colour moved.
    let r: Rig = rig({ cols: 40, rows: 12 });
    const rng = createRng(4242);
    await runFrames(r, rng, 20, { hold: 0.2 });
    for (const [depth, rgbBits] of [['256', 8], ['truecolor', 5], ['16', 8], ['truecolor', 8]] as const) {
      const quantizer = createQuantizer(depth, { rgbBits });
      r.presenter.setCaps(r.caps, quantizer);
      r = { ...r, quantizer };
      const step = r.presenter.present(r.surface, { fence: false });
      expect(step.fullRepaint, `${depth}/${rgbBits}`).toBe(false);
      await expectScreenMatches(r, `after the step to ${depth}/${rgbBits}`);
      await runFrames(r, rng, 20, { hold: 0.2 });
    }
  });

  it('superseded frames never lose changes (frames held back and replaced)', async () => {
    for (let seed = 1; seed <= 4; seed++) {
      const r = rig();
      await runFrames(r, createRng(seed), 80, { hold: 0.5 });
      expect(r.sink.reclaimed.length).toBeGreaterThan(10);
      expect(r.presenter.totals.superseded).toBe(r.sink.reclaimed.length);
    }
  });

  it('superseding also holds without sync (no CSI 2J) and in 16 colours', async () => {
    const r = rig({ depth: '16', caps: { syncOutput: 'no' } });
    await runFrames(r, createRng(77), 60, { hold: 0.5 });
  });

  it('resizes repaint the whole screen (surface resized, presenter follows)', async () => {
    const r = rig({ cols: 30, rows: 10 });
    await runFrames(r, createRng(5), 60, { resizeEvery: 7, hold: 0.2 });
  });

  it('an explicit resize and invalidate repaint over a corrupted screen', async () => {
    for (const sync of ['yes', 'no'] as const) {
      const r = rig({ caps: { syncOutput: sync } });
      const rng = createRng(9);
      scribble(r.surface, rng, 20);
      r.presenter.present(r.surface, { fence: false });
      await expectScreenMatches(r, 'before');
      // Something else scribbles on the terminal (a resumed shell, a stray write).
      r.oracle.write('\x1b[H\x1b[31mGARBAGE\x1b[0m\x1b[5;5H\x1b[44m   \x1b[0m');
      r.presenter.invalidate();
      const stats = r.presenter.present(r.surface, { fence: false });
      expect(stats.fullRepaint).toBe(true);
      await expectScreenMatches(r, `after invalidate (sync ${sync})`);
      r.presenter.resize({ width: 30, height: 8 });
      r.surface.resize({ width: 30, height: 8 });
      r.oracle.resize(30, 8);
      scribble(r.surface, rng, 10);
      r.presenter.present(r.surface, { fence: false });
      await expectScreenMatches(r, 'after resize');
    }
  });

  it('wide glyphs, clusters and links survive scrolling text through views', async () => {
    const r = rig({ cols: 24, rows: 6 });
    const link = r.surface.storage.links.intern('https://example.com/duck', 'duck');
    const text = '中文🦆 e\u0301 👩\u200d💻 🇯🇵 ok 漢字 ❤\ufe0f';
    for (let shift = -6; shift <= 20; shift++) {
      r.surface.clear();
      const v = r.surface.view({ x: 2, y: 1, width: 18, height: 3 });
      v.text(shift, 0, text, { fg: rgb(200, 220, 255), link });
      v.text(-shift, 1, text, { bg: rgb(20, 20, 60), attrs: 4 << 3 });
      v.text(shift % 3, 2, text);
      r.presenter.present(r.surface, { fence: false });
      await expectScreenMatches(r, `shift ${shift}`);
    }
  });

  it('a 256-colour palette scene with half-block pixels matches', async () => {
    const r = rig({ depth: '256', cols: 48, rows: 16 });
    const rng = createRng(21);
    const palette = Array.from({ length: 12 }, () => rgb(rng.int(256), rng.int(256), rng.int(256)));
    for (let f = 0; f < 30; f++) {
      for (let k = 0; k < 200; k++) r.surface.plot(rng.int(48), rng.int(32), rng.pick(palette));
      scribble(r.surface, rng, 2, palette);
      r.presenter.present(r.surface, { fence: false });
      await expectScreenMatches(r, `pixels ${f}`);
    }
  });

  it('measures other terminals too: ZWJ split into parts, narrow VS16', async () => {
    const measure = createGlyphMeasure({ zwjJoined: false, vs16Wide: false });
    const r = rig({ measure, caps: { unicode: { zwjJoined: false, vs16Wide: false } } });
    r.surface.text(0, 0, 'a👩\u200d💻b ❤\ufe0f c');
    r.surface.text(0, 2, '🦆🦆 中 ok');
    r.presenter.present(r.surface, { fence: false });
    await expectScreenMatches(r, 'split zwj');
  });

  it('the cursor ends where the request puts it, and fences are answered by the terminal', async () => {
    const r = rig();
    r.surface.text(0, 0, 'type here: ');
    const stats = r.presenter.present(r.surface, { cursor: { x: 11, y: 0, visible: true, shape: 'bar' } });
    expect(stats.fenced).toBe(true);
    await expectScreenMatches(r, 'cursor');
    expect(r.oracle.cursor).toEqual({ x: 11, y: 0 });
    expect(r.oracle.replies).toEqual(['\x1b[0n']);
    expect(r.presenter.backpressure).toBe(true);
    const ack = r.presenter.acknowledge(performance.now());
    expect(ack?.frameId).toBe(stats.frameId);
    expect(r.presenter.backpressure).toBe(false);
    // Moving only the cursor is a frame of its own.
    const moved = r.presenter.present(r.surface, { cursor: { x: 3, y: 2, visible: true, shape: 'bar' }, fence: false });
    expect(moved.bytes).toBeGreaterThan(0);
    await expectScreenMatches(r, 'cursor moved');
    expect(r.oracle.cursor).toEqual({ x: 3, y: 2 });
  });
});
