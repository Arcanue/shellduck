import { describe, expect, it } from 'vitest';

import { blockRects, htmlPageSize, paletteColor, screenToHtml } from './html.js';
import { HeadlessScreen, type ScreenSnapshot } from './screen.js';

async function snap(text: string, cols = 8, rows = 2): Promise<ScreenSnapshot> {
  const s = new HeadlessScreen({ cols, rows });
  await s.write(text);
  const out = s.snapshot();
  s.dispose();
  return out;
}

describe('blockRects', () => {
  it('describes half, eighth and quadrant blocks', () => {
    expect(blockRects(0x2580)).toEqual([[0, 0, 1, 0.5]]); // ▀
    expect(blockRects(0x2584)).toEqual([[0, 0.5, 1, 0.5]]); // ▄
    expect(blockRects(0x2588)).toEqual([[0, 0, 1, 1]]); // █
    expect(blockRects(0x258c)).toEqual([[0, 0, 0.5, 1]]); // ▌
    expect(blockRects(0x2590)).toEqual([[0.5, 0, 0.5, 1]]); // ▐
    expect(blockRects(0x259a)).toEqual([
      [0, 0, 0.5, 0.5],
      [0.5, 0.5, 0.5, 0.5],
    ]); // ▚
    expect(blockRects(0x41)).toBeUndefined();
  });

  it('decodes sextants, skipping the two half blocks', () => {
    expect(blockRects(0x1fb00)).toEqual([[0, 0, 0.5, 1 / 3]]); // 🬀 top-left
    expect(blockRects(0x1fb13)).toEqual([
      [0, 1 / 3, 0.5, 1 / 3],
      [0, 2 / 3, 0.5, 1 / 3],
    ]); // pattern 20: bits 2 and 4
    // U+1FB14 is pattern 22 (21 is ▌): bits 1, 2 and 4.
    expect(blockRects(0x1fb14)).toEqual([
      [0.5, 0, 0.5, 1 / 3],
      [0, 1 / 3, 0.5, 1 / 3],
      [0, 2 / 3, 0.5, 1 / 3],
    ]);
    expect(blockRects(0x1fb3b)).toHaveLength(5); // pattern 62: everything but top-left
  });
});

describe('screenToHtml', () => {
  it('writes a standalone page with a size hint and the profile colours', async () => {
    const html = screenToHtml(await snap('hi'), { fg: 'ffffff', bg: '282c34', title: 'demo <1>', caption: 'cap' });
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<title>demo &lt;1&gt;</title>');
    expect(html).toContain(`<meta name="harness-size" content="${htmlPageSize(8, 2, { caption: 'x' }).width}x${htmlPageSize(8, 2, { caption: 'x' }).height}">`);
    expect(html).toContain('background:#282c34');
    expect(html).toContain('<t>h</t><t>i</t>');
    expect(html).toContain('<div class="cap">cap</div>');
  });

  it('escapes text', async () => {
    expect(screenToHtml(await snap('<&>'))).toContain('<t>&lt;</t><t>&amp;</t><t>&gt;</t>');
  });

  it('styles runs of cells with colours and attributes', async () => {
    const html = screenToHtml(await snap('\x1b[1;31mA\x1b[0;38;2;1;2;3;4mB\x1b[0;7mC'), { fg: '#eeeeee', bg: '#111111' });
    expect(html).toContain('<span style="color:#cd3131;font-weight:700"><t>A</t></span>');
    expect(html).toContain('<span style="color:#010203;text-decoration:underline"><t>B</t></span>');
    expect(html).toContain('<span style="color:#111111;background:#eeeeee"><t>C</t></span>');
  });

  it('dims by mixing toward the background', async () => {
    const html = screenToHtml(await snap('\x1b[2mD'), { fg: '#ffffff', bg: '#000000' });
    expect(html).toContain('color:#999999');
  });

  it('draws block elements as rectangles, not glyphs', async () => {
    const html = screenToHtml(await snap('\x1b[31;44m▀'), { cellWidth: 10, cellHeight: 20 });
    expect(html).toContain('<t style="background:linear-gradient(#cd3131,#cd3131) 0px 0px/10px 10px no-repeat,#2472c8"></t>');
  });

  it('gives wide glyphs two cells', async () => {
    expect(screenToHtml(await snap('🦆'))).toContain('<t class="w">🦆</t>');
  });

  it('marks the cursor only when asked', async () => {
    const s = await snap('ab');
    expect(screenToHtml(s)).not.toContain('class="cur"');
    expect(screenToHtml(s, { cursor: true })).toContain('<t class="cur"> </t>');
  });
});

describe('palette', () => {
  it('covers the ANSI colours, the cube and the greys', () => {
    expect(paletteColor(1)).toBe('#cd3131');
    expect(paletteColor(196)).toBe('#ff0000');
    expect(paletteColor(16)).toBe('#000000');
    expect(paletteColor(244)).toBe('#808080');
  });

  it('computes the page size', () => {
    expect(htmlPageSize(10, 2)).toEqual({ width: 10 * 9 + 24, height: 2 * 18 + 24 });
    expect(htmlPageSize(10, 2, { caption: 'x', padding: 0, cellWidth: 1, cellHeight: 1 })).toEqual({ width: 10, height: 24 });
  });
});
