import { describe, expect, it } from 'vitest';

import {
  allIndexesOf,
  eventsOf,
  exitOf,
  findFrames,
  formatStats,
  parseEvent,
  parseRecording,
  recordingFromEvents,
  recordingStats,
  streamBytes,
  type RecordingEvent,
} from './recording.js';

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');
const line = (o: Record<string, unknown>): string => JSON.stringify(o);
const START = { type: 'start', v: 1, t: 0, argv: ['app'], profile: 'ghostty', cols: 10, rows: 3, wpx: 100, hpx: 60, fg: 'ffffff', bg: '000000' };

/** Builds an NDJSON recording from (type, t, payload) triples. */
function ndjson(...events: Record<string, unknown>[]): string {
  return `${[START, ...events].map(line).join('\n')}\n`;
}

describe('parseEvent', () => {
  it('decodes base64 payloads into bytes', () => {
    const e = parseEvent(line({ type: 'out', t: 1.5, b64: b64('hi\x1b[0m') }));
    expect(e.type).toBe('out');
    expect(e.type === 'out' && Buffer.from(e.bytes).toString()).toBe('hi\x1b[0m');
    expect('b64' in e).toBe(false);
  });

  it('rejects unknown types and non-objects', () => {
    expect(() => parseEvent(line({ type: 'nope', t: 0 }))).toThrow(/unknown recording event type/);
    expect(() => parseEvent('42')).toThrow(/not a recording event/);
  });
});

describe('parseRecording', () => {
  it('reads every event and keeps their order', () => {
    const rec = parseRecording(ndjson({ type: 'out', t: 1, b64: b64('a') }, { type: 'mark', t: 2, label: 'x' }, { type: 'out', t: 3, b64: b64('b') }));
    expect(rec.start.cols).toBe(10);
    expect(rec.events.map((e) => e.type)).toEqual(['start', 'out', 'mark', 'out']);
    expect(Buffer.from(streamBytes(rec)).toString()).toBe('ab');
  });

  it('ignores a truncated last line (the host was killed mid-write)', () => {
    const text = `${ndjson({ type: 'out', t: 1, b64: b64('a') })}{"type":"out","t":2,"b6`;
    expect(parseRecording(text).events).toHaveLength(2);
  });

  it('reports the line number of a bad line in the middle', () => {
    const text = `${line(START)}\n{oops\n${line({ type: 'out', t: 1, b64: b64('a') })}\n`;
    expect(() => parseRecording(text)).toThrow(/line 2/);
  });

  it('requires a start event and a known version', () => {
    expect(() => parseRecording(`${line({ type: 'out', t: 1, b64: b64('a') })}\n`)).toThrow(/start event/);
    expect(() => parseRecording(`${line({ ...START, v: 99 })}\n`)).toThrow(/newer/);
  });
});

describe('helpers', () => {
  it('finds byte patterns', () => {
    const hay = new TextEncoder().encode('ab\x1b[5nab\x1b[5n');
    expect(allIndexesOf(hay, new TextEncoder().encode('\x1b[5n'))).toEqual([2, 8]);
    expect(allIndexesOf(hay, new TextEncoder().encode('zz'))).toEqual([]);
  });

  it('filters events by type and finds the exit', () => {
    const rec = parseRecording(ndjson({ type: 'mark', t: 1, label: 'a' }, { type: 'exit', t: 2, code: 0, signal: null, cpu: { user: 0.1, sys: 0.05 }, maxrss: 1000 }));
    expect(eventsOf(rec, 'mark').map((m) => m.label)).toEqual(['a']);
    expect(exitOf(rec)?.code).toBe(0);
  });

  it('wraps live events', () => {
    const events: RecordingEvent[] = [parseEvent(line(START))];
    expect(recordingFromEvents(events).start.profile).toBe('ghostty');
  });
});

describe('findFrames', () => {
  it('splits at DEC 2026 brackets, even when a bracket straddles two reads', () => {
    const f1 = '\x1b[?2026hAAA\x1b[?2026l';
    const f2 = '\x1b[?2026hBB\x1b[?2026l';
    const rec = parseRecording(
      ndjson(
        { type: 'out', t: 10, b64: b64(f1 + f2.slice(0, 5)) },
        { type: 'out', t: 20, b64: b64(f2.slice(5)) },
        { type: 'out', t: 30, b64: b64('\x1b[?1049l') },
      ),
    );
    const { method, frames } = findFrames(rec);
    expect(method).toBe('sync');
    expect(frames.map((f) => [f.start, f.end, f.t])).toEqual([
      [0, f1.length, 10],
      [f1.length, f1.length + f2.length, 20],
    ]);
  });

  it('does not count a lone sync end (teardown closes any open update) as a frame', () => {
    const f1 = '\x1b[?2026hA\x1b[?2026l';
    const rec = parseRecording(ndjson({ type: 'out', t: 10, b64: b64(`${f1}\x1b[?1049l\x1b[?2026l`) }));
    expect(findFrames(rec).frames.map((f) => [f.start, f.end])).toEqual([[0, f1.length]]);
  });

  it('falls back to output bursts without 2026', () => {
    const rec = parseRecording(
      ndjson(
        { type: 'out', t: 10, b64: b64('aa') },
        { type: 'out', t: 12, b64: b64('bb') },
        { type: 'out', t: 50, b64: b64('cc') },
      ),
    );
    const { method, frames } = findFrames(rec);
    expect(method).toBe('burst');
    expect(frames.map((f) => [f.start, f.end])).toEqual([
      [0, 4],
      [4, 6],
    ]);
  });
});

describe('recordingStats', () => {
  it('measures bytes, frames, fps, fences and CPU', () => {
    const frame = '\x1b[?2026hXXXXXX\x1b[?2026l\x1b[5n';
    const rec = parseRecording(
      ndjson(
        { type: 'reply', t: 1, b64: b64('\x1b[?62c'), what: 'da1' },
        { type: 'out', t: 100, b64: b64(frame) },
        { type: 'out', t: 200, b64: b64(frame) },
        { type: 'out', t: 300, b64: b64(frame) },
        { type: 'in', t: 310, b64: b64('q'), what: 'press q' },
        { type: 'violation', t: 320, what: 'dcs', detail: '+q544e' },
        { type: 'exit', t: 2000, code: 0, signal: null, cpu: { user: 0.15, sys: 0.05 }, maxrss: 50_000_000 },
      ),
    );
    const s = recordingStats(rec);
    expect(s.frames).toBe(3);
    expect(s.frameMethod).toBe('sync');
    expect(s.fps).toBe(10);
    expect(s.fences).toBe(3);
    expect(s.bytesOut).toBe(frame.length * 3);
    expect(s.bytesIn).toBe(1);
    expect(s.replies).toBe(1);
    expect(s.violations).toBe(1);
    expect(s.bytesPerFrame.max).toBeGreaterThan(0);
    expect(s.cpu?.totalS).toBeCloseTo(0.2);
    expect(s.cpu?.pctOfCore).toBe(10);
    expect(s.exit).toEqual({ code: 0, signal: null });
    expect(formatStats(s)).toMatch(/10% of a core/);
  });

  it('reports a run that never exited', () => {
    const s = recordingStats(parseRecording(ndjson({ type: 'out', t: 5, b64: b64('x') })));
    expect(s.cpu).toBeUndefined();
    expect(s.durationMs).toBe(5);
    expect(formatStats(s)).toMatch(/still running/);
  });
});
