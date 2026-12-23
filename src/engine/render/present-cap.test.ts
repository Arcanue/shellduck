/**
 * The frame cap (present-encoder.ts "A byte cap", present-cell.ts "Frame cap"): a frame that needs
 * more bytes than its cap carries the rows that fit, and the rest follows when the terminal has
 * acknowledged it. Nothing is lost on the way: after the follow-up the emulated screen equals the
 * surface cell for cell (the @xterm/headless oracle), whatever was drawn and however small the cap.
 *
 * Why it exists: Cloud Hopper's whole-picture changes (a crash flash, a restart) were single frames
 * of 65 to 84 KB in a 200×60 window, over the 64 KiB a frame may carry on a local terminal (audit
 * item O5). The picture is not made poorer for it; the repaint goes out over two frames.
 */

import { describe, expect, it } from 'vitest';
import { FRAME_BUDGETS } from '../contracts/caps.js';
import { rgb } from '../contracts/color.js';
import { createRng } from '../contracts/rng.js';
import type { RootSurface } from '../contracts/surface.js';
import { createQuantizer } from './color-quantize.js';
import { CellPresenter } from './present-cell.js';
import { FrameEncoder, type EncodeRequest, type EncodeResult, type EncoderCaps } from './present-encoder.js';
import { createSinkHooks } from './present-sink.js';
import { ScriptedSink, XtermOracle, scribble, testCaps } from './present-testkit.js';
import { createSurface } from './surface.js';
import { createGlyphMeasure } from './text-measure.js';

const TC: EncoderCaps = { syncOutput: 'yes', hyperlinks: true, underlineStyles: true, underlineColors: true };
const REQ: EncodeRequest = { fence: false, cursor: null, repaintAll: false };
const CAPS = testCaps();
const Q = createQuantizer('truecolor');

function surface(w: number, h: number): RootSurface {
  return createSurface({ size: { width: w, height: h }, caps: { glyphTier: CAPS.glyphTier, pixelModes: CAPS.pixelModes, colorDepth: 'truecolor' }, measure: createGlyphMeasure() });
}

/** Encodes like the presenter does (damage reset unless the frame is the held-rows follow-up). */
function encode(enc: FrameEncoder, s: RootSurface, req: Partial<EncodeRequest> = {}): EncodeResult & { readonly text: string } {
  const r = enc.encode(s.storage, { ...REQ, ...req });
  if (req.heldOnly !== true) s.storage.damage.reset();
  return { ...r, text: r.bytes === 0 ? '' : new TextDecoder().decode(enc.bytes()) };
}

/** Rows where the emulated screen is not the surface yet: the rows the frames so far left out. */
async function behind(oracle: XtermOracle, s: RootSurface): Promise<number[]> {
  await oracle.flush();
  const rows = new Set(oracle.compare(s.storage, { quantizer: Q, caps: CAPS }, 1_000_000).map((m) => m.y));
  return [...rows].sort((x, y) => x - y);
}

/** Paints every cell of every row a different colour pair: the costliest picture there is. */
function paint(s: RootSurface, seed: number): void {
  for (let y = 0; y < s.height; y++) {
    for (let x = 0; x < s.width; x++) {
      const v = (seed * 31 + x * 7 + y * 13) & 0xff;
      s.set(x, y, '▀', { fg: rgb(v, 255 - v, (x * 5) & 0xff), bg: rgb((y * 9) & 0xff, v, 255 - v) });
    }
  }
}

describe('FrameEncoder: a frame held to a byte cap', () => {
  it('sends a frame that fits exactly as it would without a cap', () => {
    const a = surface(40, 10);
    const b = surface(40, 10);
    const capped = new FrameEncoder(TC, Q);
    const plain = new FrameEncoder(TC, Q);
    encode(capped, a);
    encode(plain, b);
    for (const s of [a, b]) {
      s.text(2, 1, 'hello', { fg: rgb(255, 0, 0) });
      s.text(0, 7, 'world wide', { bg: rgb(0, 0, 255) });
    }
    const withCap = encode(capped, a, { maxBytes: 4096 });
    const without = encode(plain, b);
    expect(withCap.text).toBe(without.text);
    expect(withCap.deferredRows).toBe(0);
    expect(capped.heldRows).toBe(0);
  });

  it('cuts a frame that does not fit: every other row now, the rest in the next frame, the screen whole after both', async () => {
    const s = surface(60, 20);
    const enc = new FrameEncoder(TC, Q);
    const oracle = new XtermOracle(60, 20, createGlyphMeasure());
    oracle.write(encode(enc, s).text);
    paint(s, 1);
    const whole = new FrameEncoder(TC, Q);
    const other = surface(60, 20);
    encode(whole, other);
    paint(other, 1);
    const uncut = encode(whole, other).bytes;

    const cap = Math.ceil(uncut * 0.6);
    const first = encode(enc, s, { maxBytes: cap });
    expect(uncut).toBeGreaterThan(cap);
    expect(first.bytes).toBeLessThanOrEqual(cap);
    expect(first.bytes).toBeGreaterThan(cap * 0.8);
    expect(first.deferredRows).toBeGreaterThan(0);
    expect(enc.heldRows).toBe(first.deferredRows);
    oracle.write(first.text);
    // All ten even rows went first, then the odd rows that still fitted: only odd rows wait.
    const waiting = await behind(oracle, s);
    expect(waiting.length).toBe(first.deferredRows);
    expect(waiting.every((y) => y % 2 === 1)).toBe(true);

    // Nothing new was drawn: the next frame is the rows left out, and only those.
    const second = encode(enc, s, { maxBytes: cap });
    expect(second.deferredRows).toBe(0);
    expect(enc.heldRows).toBe(0);
    expect(second.cellsChanged).toBe(waiting.length * 60);
    oracle.write(second.text);
    expect(await behind(oracle, s)).toEqual([]);
    expect(encode(enc, s, { maxBytes: cap }).bytes).toBe(0);
  });

  it('the rows that waited go first in the next capped frame, before rows that were sent and changed again', async () => {
    const s = surface(60, 20);
    const enc = new FrameEncoder(TC, Q);
    const oracle = new XtermOracle(60, 20, createGlyphMeasure());
    oracle.write(encode(enc, s).text);
    paint(s, 1);
    const first = encode(enc, s, { maxBytes: 9000 });
    oracle.write(first.text);
    const waiting = await behind(oracle, s);
    expect(waiting.length).toBe(first.deferredRows);
    expect(waiting.length).toBeGreaterThan(4);
    // The whole picture changes again before the rest went out: every row is behind now.
    paint(s, 2);
    const second = encode(enc, s, { maxBytes: 9000 });
    expect(second.deferredRows).toBeGreaterThan(0);
    oracle.write(second.text);
    const stillBehind = await behind(oracle, s);
    const sent = Array.from({ length: 20 }, (_, y) => y).filter((y) => !stillBehind.includes(y));
    expect(sent.length).toBeGreaterThan(0);
    for (const y of sent) expect(waiting.includes(y), `row ${y} was sent last frame; the rows that waited come first`).toBe(true);
    // And the cut never starves a row: with nothing new drawn the picture completes.
    for (let i = 0; i < 20 && enc.heldRows > 0; i++) oracle.write(encode(enc, s, { maxBytes: 9000 }).text);
    expect(await behind(oracle, s)).toEqual([]);
  });

  it('a cap smaller than one row still sends a row each frame', () => {
    const s = surface(40, 6);
    const enc = new FrameEncoder(TC, Q);
    encode(enc, s);
    paint(s, 3);
    const frames: number[] = [];
    for (let i = 0; i < 12; i++) {
      const r = encode(enc, s, { maxBytes: 100 });
      if (r.bytes === 0) break;
      frames.push(r.deferredRows);
    }
    expect(frames).toEqual([5, 4, 3, 2, 1, 0]);
  });

  it('never cuts a full repaint', () => {
    const s = surface(60, 20);
    const enc = new FrameEncoder(TC, Q);
    paint(s, 1);
    const r = encode(enc, s, { maxBytes: 2000 });
    expect(r.fullRepaint).toBe(true);
    expect(r.deferredRows).toBe(0);
    expect(r.bytes).toBeGreaterThan(2000);
    enc.invalidate();
    expect(encode(enc, s, { maxBytes: 2000 }).deferredRows).toBe(0);
  });

  it('the follow-up frames send only the rows held back and leave what was drawn since to the next frame', async () => {
    const s = surface(60, 20);
    const enc = new FrameEncoder(TC, Q);
    const oracle = new XtermOracle(60, 20, createGlyphMeasure());
    oracle.write(encode(enc, s).text);
    paint(s, 1);
    const first = encode(enc, s, { maxBytes: 9000 });
    oracle.write(first.text);
    const waiting = await behind(oracle, s);
    expect(waiting.length).toBe(first.deferredRows);
    expect(waiting).not.toContain(0);
    // The host draws its next frame (in a row that was sent); the terminal's replies come before it presents.
    s.text(0, 0, 'NEW', { fg: rgb(1, 2, 3), bg: rgb(9, 9, 9) });
    let cells = 0;
    for (let i = 0; i < 20 && enc.heldRows > 0; i++) {
      const follow = encode(enc, s, { maxBytes: 9000, heldOnly: true });
      expect(follow.bytes).toBeLessThanOrEqual(9000);
      expect(follow.text).not.toContain('NEW');
      cells += follow.cellsChanged;
      oracle.write(follow.text);
    }
    expect(cells).toBe(waiting.length * 60);
    expect(s.storage.damage.any).toBe(true);
    expect(await behind(oracle, s)).toEqual([0]);
    // With nothing held, a follow-up has nothing to say, whatever the host drew.
    expect(encode(enc, s, { maxBytes: 9000, heldOnly: true }).bytes).toBe(0);
    const next = encode(enc, s, { maxBytes: 9000 });
    expect(next.text).toContain('NEW');
    oracle.write(next.text);
    expect(await behind(oracle, s)).toEqual([]);
  });

  it('a cut frame that never reached the terminal is covered again, with the rows it had left out', async () => {
    const s = surface(60, 20);
    const enc = new FrameEncoder(TC, Q);
    const oracle = new XtermOracle(60, 20, createGlyphMeasure());
    oracle.write(encode(enc, s).text);
    enc.commitLast();
    paint(s, 1);
    const lost = encode(enc, s, { maxBytes: 9000 }); // superseded: never written
    expect(lost.deferredRows).toBeGreaterThan(0);
    enc.revertLast();
    let frames = 0;
    for (; frames < 10; frames++) {
      const r = encode(enc, s, { maxBytes: 9000 });
      if (r.bytes === 0) break;
      expect(r.bytes).toBeLessThanOrEqual(9000);
      oracle.write(r.text);
      enc.commitLast();
    }
    expect(frames).toBeGreaterThan(1);
    await oracle.flush();
    expect(oracle.compare(s.storage, { quantizer: Q, caps: CAPS })).toEqual([]);
  });

  it('whatever is drawn and whatever the cap, the screen ends up equal to the surface (seeded)', async () => {
    for (const seed of [11, 12, 13, 14, 15, 16]) {
      const rng = createRng(seed);
      const s = surface(48, 14);
      const enc = new FrameEncoder(TC, Q);
      const oracle = new XtermOracle(48, 14, createGlyphMeasure(CAPS.unicode));
      oracle.write(encode(enc, s).text);
      let cut = 0;
      // Frames over their cap: only when a single row is larger than the cap (it always goes out).
      let oneRow = 0;
      for (let f = 0; f < 40; f++) {
        scribble(s, rng, 1 + rng.int(14));
        const cap = 300 + rng.int(2500);
        const r = encode(enc, s, { maxBytes: cap });
        if (r.deferredRows > 0) cut++;
        if (r.deferredRows > 0 && r.bytes > cap) oneRow++;
        // The cap is a hard limit: a frame is over it only when it is one row that alone is larger.
        if (r.bytes > cap) expect(r.cellsChanged, `seed ${seed} frame ${f}: ${r.bytes} B over the ${cap} B cap with more than one row`).toBeLessThanOrEqual(48);
        oracle.write(r.text);
        // Now and then the reply comes before the next frame, and the held rows go out on their own.
        if (enc.heldRows > 0 && rng.chance(0.5)) {
          const follow = encode(enc, s, { maxBytes: cap, heldOnly: true });
          if (follow.bytes > cap) expect(follow.cellsChanged, `seed ${seed} frame ${f}: follow-up over the cap with more than one row`).toBeLessThanOrEqual(48);
          oracle.write(follow.text);
        }
      }
      for (let i = 0; i < 40 && enc.heldRows > 0; i++) oracle.write(encode(enc, s, { maxBytes: 600 }).text);
      oracle.write(encode(enc, s).text);
      await oracle.flush();
      expect(cut, `seed ${seed}: the caps were tight enough to cut frames`).toBeGreaterThan(3);
      expect(oneRow, `seed ${seed}: frames over their cap`).toBeLessThanOrEqual(cut / 2);
      expect(oracle.compare(s.storage, { quantizer: Q, caps: CAPS }), `seed ${seed}\n${oracle.lines().join('\n')}`).toEqual([]);
    }
  });
});

describe('CellPresenter: the frame cap', () => {
  function rig(cols = 60, rows = 20) {
    const s = surface(cols, rows);
    const oracle = new XtermOracle(cols, rows, createGlyphMeasure());
    const sink = new ScriptedSink();
    sink.target = (b) => oracle.write(b);
    const hooks = createSinkHooks();
    let now = 0;
    const presenter = new CellPresenter({ caps: CAPS, quantizer: Q, budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff', now: () => now }, sink, hooks);
    /** The terminal reads everything written and answers the fence. */
    const reply = (): void => {
      sink.deliver();
      now += 5;
      presenter.acknowledge(now);
    };
    const matches = async (): Promise<boolean> => {
      sink.deliver();
      await oracle.flush();
      return oracle.compare(s.storage, { quantizer: Q, caps: CAPS }).length === 0;
    };
    presenter.present(s);
    reply();
    return { s, sink, presenter, reply, matches, tick: (ms: number) => void (now += ms) };
  }

  it('sends the rows a capped frame held back as soon as the terminal acknowledges it, with nothing from the host', async () => {
    const r = rig();
    r.presenter.setFrameCap(9000);
    paint(r.s, 1);
    const stats = r.presenter.present(r.s);
    expect(stats.bytes).toBeLessThanOrEqual(9000);
    expect(stats.deferredRows).toBeGreaterThan(0);
    expect(stats.fenced).toBe(true);
    expect(await r.matches()).toBe(false);
    const before = r.presenter.totals.frames;
    // Each reply releases the next part, each within the cap, until the picture is whole.
    for (let i = 0; i < 6; i++) r.reply();
    expect(r.presenter.totals.frames).toBeGreaterThan(before);
    expect(await r.matches()).toBe(true);
    expect(r.presenter.totals.deferred).toBeGreaterThan(0);
    for (const frame of r.sink.delivered.slice(1)) expect(frame.length).toBeLessThanOrEqual(9000);
    // Nothing more to send.
    const frames = r.presenter.totals.frames;
    r.reply();
    expect(r.presenter.totals.frames).toBe(frames);
    expect(r.presenter.present(r.s).bytes).toBe(0);
  });

  it("the host's next frame carries the held rows when it comes before the reply does", async () => {
    const r = rig();
    r.presenter.setFrameCap(9000);
    paint(r.s, 1);
    expect(r.presenter.present(r.s).deferredRows).toBeGreaterThan(0);
    // The terminal never answers; a forced frame (a final frame, a resize repaint) is never cut.
    r.s.text(0, 0, 'last');
    const forced = r.presenter.present(r.s, { force: true });
    expect(forced.deferredRows ?? 0).toBe(0);
    expect(await r.matches()).toBe(true);
  });

  it('sends frames whole without a cap, when forced, and when the frame carries no fence', () => {
    const r = rig();
    paint(r.s, 1);
    const uncapped = r.presenter.present(r.s);
    expect(uncapped.bytes).toBeGreaterThan(9000);
    expect(uncapped.deferredRows).toBeUndefined();
    r.reply();
    r.presenter.setFrameCap(9000);
    paint(r.s, 2);
    // No fence, so no reply would ever release the rest: the frame goes out whole.
    expect(r.presenter.present(r.s, { fence: false }).deferredRows).toBeUndefined();
    paint(r.s, 3);
    expect(r.presenter.present(r.s, { force: true }).deferredRows).toBeUndefined();
    r.reply();
    r.presenter.setFrameCap(undefined);
    paint(r.s, 4);
    expect(r.presenter.present(r.s).deferredRows).toBeUndefined();
  });

  it('a resize or an invalidate between the frame and the reply drops the follow-up: the next frame repaints anyway', async () => {
    const r = rig();
    r.presenter.setFrameCap(9000);
    paint(r.s, 1);
    expect(r.presenter.present(r.s).deferredRows).toBeGreaterThan(0);
    r.presenter.invalidate();
    const frames = r.presenter.totals.frames;
    r.reply();
    expect(r.presenter.totals.frames).toBe(frames);
    const full = r.presenter.present(r.s);
    expect(full.fullRepaint).toBe(true);
    expect(full.deferredRows).toBeUndefined();
    expect(await r.matches()).toBe(true);
  });
});
