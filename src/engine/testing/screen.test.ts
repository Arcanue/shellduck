import { describe, expect, it } from 'vitest';

import { HeadlessScreen } from './screen.js';

async function screenOf(text: string, cols = 20, rows = 4) {
  const s = new HeadlessScreen({ cols, rows });
  await s.write(text);
  const snap = s.snapshot();
  s.dispose();
  return snap;
}

describe('HeadlessScreen', () => {
  it('captures text, cursor and buffer', async () => {
    const s = await screenOf('\x1b[?1049h\x1b[2;3Hhello\x1b[?25l');
    expect(s.lines).toEqual(['', '  hello', '', '']);
    expect(s.text()).toBe('\n  hello\n\n');
    expect(s.cursor).toEqual({ x: 7, y: 1 });
    expect(s.buffer).toBe('alternate');
    expect(s.cursorVisible).toBe(false);
  });

  it('records colours and attributes per cell', async () => {
    const s = await screenOf('\x1b[1;31mA\x1b[0;38;2;1;2;3;48;5;200;3;4;7mB\x1b[0;2;9;53mC\x1b[0mD');
    expect(s.cell(0, 0)).toMatchObject({ chars: 'A', bold: true, fg: { mode: 'palette', index: 1 }, bg: { mode: 'default' } });
    expect(s.cell(1, 0)).toMatchObject({
      chars: 'B',
      fg: { mode: 'rgb', rgb: 0x010203 },
      bg: { mode: 'palette', index: 200 },
      italic: true,
      underline: true,
      inverse: true,
      bold: false,
    });
    expect(s.cell(2, 0)).toMatchObject({ chars: 'C', dim: true, strikethrough: true, overline: true });
    expect(s.cell(3, 0)).toMatchObject({ chars: 'D', fg: { mode: 'default' }, bold: false });
    expect(s.cell(4, 0)).toMatchObject({ chars: ' ', width: 1 });
    expect(s.cell(99, 0)).toBeUndefined();
  });

  it('measures wide glyphs like string-width (emoji are two cells)', async () => {
    const s = await screenOf('a🦆b漢c');
    expect(s.lines[0]).toBe('a🦆b漢c');
    expect(s.cell(1, 0)).toMatchObject({ chars: '🦆', width: 2 });
    expect(s.cell(2, 0)).toMatchObject({ chars: '', width: 0 });
    expect(s.cell(3, 0)?.chars).toBe('b');
    expect(s.find('b')).toEqual({ x: 3, y: 0 });
    expect(s.find('c')).toEqual({ x: 6, y: 0 });
  });

  it('cuts wide glyphs at region edges into spaces', async () => {
    const s = await screenOf('a🦆b');
    expect(s.region({ x: 0, y: 0, width: 2, height: 1 })).toEqual(['a ']);
    expect(s.region({ x: 2, y: 0, width: 2, height: 1 })).toEqual([' b']);
    expect(s.region({ x: 0, y: 0, width: 4, height: 1 })).toEqual(['a🦆b']);
  });

  it('pads regions that leave the screen', async () => {
    const s = await screenOf('xy', 4, 2);
    expect(s.region({ x: -1, y: 0, width: 4, height: 3 })).toEqual([' xy ', '    ', '    ']);
  });

  it('finds text and matches regular expressions', async () => {
    const s = await screenOf('\x1b[3;5HScore: 42');
    expect(s.contains('Score')).toBe(true);
    expect(s.contains(/Score: \d+/)).toBe(true);
    expect(s.contains('Lives')).toBe(false);
    expect(s.find('42')).toEqual({ x: 11, y: 2 });
    expect(s.find('nope')).toBeUndefined();
  });

  it('knows when the output stopped inside a synchronized update', async () => {
    expect((await screenOf('\x1b[?2026hhalf')).inSyncUpdate).toBe(true);
    expect((await screenOf('\x1b[?2026hwhole\x1b[?2026l')).inSyncUpdate).toBe(false);
  });

  it('applies a resize before the writes queued after it', async () => {
    const s = new HeadlessScreen({ cols: 10, rows: 2 });
    void s.write('\x1b[1;1H');
    void s.resize(5, 2);
    // At 5 columns the cursor clamps to the last one; had the write gone first, Z would sit at x 8.
    void s.write('\x1b[1;9HZ');
    const snap = await s.capture();
    s.dispose();
    expect(snap.cols).toBe(5);
    expect(snap.lines[0]).toBe('    Z');
  });
});
