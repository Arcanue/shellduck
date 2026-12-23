import { describe, expect, it } from 'vitest';

import { parseRecording, type Recording } from './recording.js';
import { formatReplayPoint, parseReplayPoint, replay, replayMarks, resolveReplayPoint } from './replay.js';

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');
const START = { type: 'start', v: 1, t: 0, argv: ['app'], profile: 'ghostty', cols: 12, rows: 2, wpx: 120, hpx: 40, fg: 'ffffff', bg: '000000' };
const frame = (text: string): string => `\x1b[?2026h\x1b[1;1H\x1b[2K${text}\x1b[?2026l`;

function rec(...events: Record<string, unknown>[]): Recording {
  return parseRecording(`${[START, ...events].map((e) => JSON.stringify(e)).join('\n')}\n`);
}

/** An app that enters the alternate screen, draws three frames and tears down. */
const GAME = rec(
  { type: 'out', t: 10, b64: b64(`\x1b[?1049h${frame('one')}`) },
  { type: 'mark', t: 15, label: 'first' },
  { type: 'out', t: 20, b64: b64(frame('two') + frame('three').slice(0, 9)) },
  { type: 'out', t: 30, b64: b64(frame('three').slice(9)) },
  { type: 'mark', t: 35, label: 'final' },
  { type: 'out', t: 40, b64: b64('\x1b[?1049l') },
  { type: 'exit', t: 41, code: 0, signal: null, cpu: { user: 0, sys: 0 }, maxrss: 0 },
);

describe('replay points', () => {
  it('parses and formats', () => {
    expect(parseReplayPoint('end')).toBe('end');
    expect(parseReplayPoint('auto')).toBe('auto');
    expect(parseReplayPoint('mark:final')).toEqual({ mark: 'final' });
    expect(parseReplayPoint('mark:a:b')).toEqual({ mark: 'a:b' });
    expect(parseReplayPoint('frame:-1')).toEqual({ frame: -1 });
    expect(parseReplayPoint('time:1500')).toEqual({ timeMs: 1500 });
    expect(() => parseReplayPoint('later')).toThrow(/bad replay point/);
    expect(() => parseReplayPoint('frame:x')).toThrow(/bad number/);
    expect(formatReplayPoint({ frame: -1 })).toBe('frame:-1');
    expect(formatReplayPoint({ timeMs: 5 })).toBe('time:5');
  });

  it('auto prefers the final mark when it came before the exit', () => {
    expect(resolveReplayPoint(GAME, 'auto')).toEqual({ mark: 'final' });
    const late = rec(
      { type: 'out', t: 10, b64: b64(frame('x')) },
      { type: 'exit', t: 20, code: 0, signal: null, cpu: { user: 0, sys: 0 }, maxrss: 0 },
      { type: 'mark', t: 30, label: 'final' },
    );
    expect(resolveReplayPoint(late, 'auto')).toEqual({ frame: -1 });
    // Without 2026 every output burst is a frame; with no output at all there is only the end.
    expect(resolveReplayPoint(rec({ type: 'out', t: 1, b64: b64('plain') }), 'auto')).toEqual({ frame: -1 });
    expect(resolveReplayPoint(rec(), 'auto')).toBe('end');
  });
});

describe('replay', () => {
  it('shows the screen at a mark', async () => {
    expect((await replay(GAME, { mark: 'first' })).lines[0]).toBe('one');
    expect((await replay(GAME, { mark: 'final' })).lines[0]).toBe('three');
  });

  it('shows the screen after a frame, splitting reads at frame edges', async () => {
    expect((await replay(GAME, { frame: 0 })).lines[0]).toBe('one');
    expect((await replay(GAME, { frame: 1 })).lines[0]).toBe('two');
    const last = await replay(GAME, { frame: -1 });
    expect(last.lines[0]).toBe('three');
    expect(last.buffer).toBe('alternate');
  });

  it('shows the end (the main screen again after teardown)', async () => {
    const s = await replay(GAME, 'end');
    expect(s.buffer).toBe('normal');
    expect(s.lines[0]).toBe('');
  });

  it('shows the screen at a time', async () => {
    expect((await replay(GAME, { timeMs: 25 })).lines[0]).toBe('two');
  });

  it('applies recorded resizes', async () => {
    const r = rec({ type: 'out', t: 1, b64: b64('ab') }, { type: 'resize', t: 2, cols: 6, rows: 3, wpx: 60, hpx: 60 }, { type: 'out', t: 3, b64: b64('\x1b[3;1Hz') });
    const s = await replay(r);
    expect([s.cols, s.rows]).toEqual([6, 3]);
    expect(s.lines).toEqual(['ab', '', 'z']);
  });

  it('throws for marks and frames that do not exist', async () => {
    await expect(replay(GAME, { mark: 'nope' })).rejects.toThrow(/mark "nope" not found/);
    await expect(replay(GAME, { frame: 7 })).rejects.toThrow(/has 3 frames/);
  });

  it('collects every mark in one pass', async () => {
    const marks = await replayMarks(GAME);
    expect([...marks.keys()]).toEqual(['first', 'final']);
    expect(marks.get('final')?.lines[0]).toBe('three');
  });
});
