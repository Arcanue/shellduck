import { describe, expect, it } from 'vitest';

import { Seq, TEARDOWN_SEQUENCE } from '../contracts/terminal.js';
import {
  HarnessAssertionError,
  compareRegions,
  diffLines,
  expectNoViolations,
  expectRegion,
  expectRestored,
  expectSameRegion,
  expectText,
} from './expect.js';
import { parseRecording } from './recording.js';
import { HeadlessScreen, type ScreenSnapshot } from './screen.js';

async function snap(text: string): Promise<ScreenSnapshot> {
  const s = new HeadlessScreen({ cols: 10, rows: 3 });
  await s.write(text);
  const out = s.snapshot();
  s.dispose();
  return out;
}

describe('diffLines', () => {
  it('ignores trailing spaces and reports differing rows side by side', () => {
    expect(diffLines(['ab  ', 'cd'], ['ab', 'cd   '], 4).equal).toBe(true);
    const d = diffLines('ab\ncd', 'ab\ncx', 4);
    expect(d.equal).toBe(false);
    expect(d.rows).toEqual([1]);
    expect(d.report).toBe('1 of 2 rows differ:\n  row 1\n    expected │cd  │\n    actual   │cx  │');
  });

  it('treats missing rows as blank', () => {
    expect(diffLines(['a'], ['a', ''], 2).equal).toBe(true);
    expect(diffLines(['a'], ['a', 'b'], 2).rows).toEqual([1]);
  });
});

describe('region assertions', () => {
  it('passes when the region matches', async () => {
    const s = await snap('\x1b[2;3HScore 9');
    expect(() => expectRegion(s, { x: 2, y: 1, width: 7, height: 1 }, 'Score 9')).not.toThrow();
    expect(() => expectRegion(s, { x: 0, y: 0, width: 10, height: 2 }, ['', '  Score 9'])).not.toThrow();
  });

  it('throws a readable report when it does not', async () => {
    const s = await snap('\x1b[2;3HScore 9');
    let error: unknown;
    try {
      expectRegion(s, { x: 2, y: 1, width: 7, height: 1 }, 'Score 8');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(HarnessAssertionError);
    expect((error as Error).message).toContain('expected │Score 8│');
    expect((error as Error).message).toContain('actual   │Score 9│');
  });

  it('compares two screens', async () => {
    const a = await snap('hello');
    const b = await snap('help!');
    expect(compareRegions(a, b, { x: 0, y: 0, width: 3, height: 1 }).equal).toBe(true);
    expect(() => expectSameRegion(a, b, { x: 0, y: 0, width: 5, height: 1 })).toThrow(/screens differ/);
  });

  it('checks for text anywhere', async () => {
    const s = await snap('GAME OVER');
    expect(() => expectText(s, 'OVER')).not.toThrow();
    expect(() => expectText(s, /WIN/)).toThrow(/does not show/);
  });
});

describe('expectRestored', () => {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

  it('returns the report when restored', () => {
    expect(expectRestored(enc(`${Seq.altScreenEnter}${TEARDOWN_SEQUENCE}`)).ok).toBe(true);
  });

  it('lists the problems and the output tail', () => {
    expect(() => expectRestored(enc(`${Seq.altScreenEnter}${Seq.cursorHide}`))).toThrow(/not restored:\n {2}- still on the alternate screen[\s\S]*last output bytes:\n {2}\\e\[\?1049h\\e\[\?25l/);
  });
});

describe('expectNoViolations', () => {
  const start = { type: 'start', v: 1, t: 0, argv: ['x'], profile: 'terminal-app', cols: 2, rows: 1, wpx: 1, hpx: 1, fg: '000000', bg: 'ffffff' };

  it('passes a clean recording and fails one with a DCS', () => {
    expect(() => expectNoViolations(parseRecording(`${JSON.stringify(start)}\n`))).not.toThrow();
    const bad = parseRecording(`${JSON.stringify(start)}\n${JSON.stringify({ type: 'violation', t: 3, what: 'dcs', detail: '+q544e' })}\n`);
    expect(() => expectNoViolations(bad)).toThrow(/1 protocol violation\(s\) for profile terminal-app:\n {2}- DCS at 3 ms: "\+q544e"/);
  });
});
