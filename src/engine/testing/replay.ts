/**
 * Replays a recording into a headless screen and returns what was on it at a chosen moment: the
 * end, a `mark`, the Nth frame, or a time. No pty, no app: the bytes the app wrote are enough, so
 * a CI failure replays identically anywhere.
 */

import { findFrames, type BytesEvent, type Recording } from './recording.js';
import { HeadlessScreen, type ScreenSnapshot } from './screen.js';

/**
 * When to look at the screen:
 * - 'end': after every byte (usually the shell's main screen again, once the app tore down);
 * - { mark }: at the first `mark <label>` event;
 * - { frame }: right after the Nth synchronized frame (negative counts from the end: -1 is the last
 *   frame, which is what the app last showed before its teardown);
 * - { timeMs }: after every event up to that recording time;
 * - 'auto': the mark 'final' if it came before the app exited, else the last frame, else the end.
 */
export type ReplayPoint =
  | 'end'
  | 'auto'
  | { readonly mark: string }
  | { readonly frame: number }
  | { readonly timeMs: number };

/** Parses 'end', 'auto', 'mark:<label>', 'frame:<n>' or 'time:<ms>'. */
export function parseReplayPoint(text: string): ReplayPoint {
  if (text === 'end' || text === 'auto') return text;
  const m = /^(mark|frame|time):(.+)$/.exec(text);
  if (!m) throw new Error(`bad replay point "${text}" (use end, auto, mark:<label>, frame:<n>, time:<ms>)`);
  const [, kind, value] = m as unknown as [string, string, string];
  if (kind === 'mark') return { mark: value };
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`bad number in "${text}"`);
  return kind === 'frame' ? { frame: Math.trunc(n) } : { timeMs: n };
}

/** Describes a replay point for captions ('mark:final', 'frame:-1', …). */
export function formatReplayPoint(at: ReplayPoint): string {
  if (typeof at === 'string') return at;
  if ('mark' in at) return `mark:${at.mark}`;
  if ('frame' in at) return `frame:${at.frame}`;
  return `time:${at.timeMs}`;
}

/** Turns 'auto' into the concrete point it stands for in this recording. */
export function resolveReplayPoint(rec: Recording, at: ReplayPoint): Exclude<ReplayPoint, 'auto'> {
  if (at !== 'auto') return at;
  const exitIndex = rec.events.findIndex((e) => e.type === 'exit');
  const markIndex = rec.events.findIndex((e) => e.type === 'mark' && e.label === 'final');
  // A mark taken after the app exited shows the shell it tore down to; the last frame is what the
  // player last saw.
  if (markIndex >= 0 && (exitIndex < 0 || markIndex < exitIndex)) return { mark: 'final' };
  if (findFrames(rec).frames.length > 0) return { frame: -1 };
  return 'end';
}

/** Replays `rec` and returns the screen at `at`. Throws when a mark or frame does not exist. */
export async function replay(rec: Recording, at: ReplayPoint = 'end'): Promise<ScreenSnapshot> {
  const point = resolveReplayPoint(rec, at);
  const screen = new HeadlessScreen({ cols: rec.start.cols, rows: rec.start.rows });
  try {
    let stopAtByte = Number.POSITIVE_INFINITY;
    if (typeof point === 'object' && 'frame' in point) {
      const { frames } = findFrames(rec);
      const idx = point.frame < 0 ? frames.length + point.frame : point.frame;
      const frame = frames[idx];
      if (!frame) throw new Error(`frame ${point.frame} does not exist (the recording has ${frames.length} frames)`);
      stopAtByte = frame.end;
    }
    let written = 0;
    for (const e of rec.events) {
      if (typeof point === 'object' && 'timeMs' in point && e.t > point.timeMs) break;
      if (typeof point === 'object' && 'mark' in point && e.type === 'mark' && e.label === point.mark) {
        return await screen.capture();
      }
      if (e.type === 'resize') void screen.resize(e.cols, e.rows);
      if (e.type !== 'out') continue;
      const bytes = (e as BytesEvent).bytes;
      if (written + bytes.length >= stopAtByte) {
        void screen.write(bytes.subarray(0, stopAtByte - written));
        return await screen.capture();
      }
      void screen.write(bytes);
      written += bytes.length;
    }
    if (typeof point === 'object' && 'mark' in point) throw new Error(`mark "${point.mark}" not found in the recording`);
    return await screen.capture();
  } finally {
    screen.dispose();
  }
}

/** Replays once and returns the screen at every mark, by label (later duplicates are ignored). */
export async function replayMarks(rec: Recording): Promise<Map<string, ScreenSnapshot>> {
  const screen = new HeadlessScreen({ cols: rec.start.cols, rows: rec.start.rows });
  const out = new Map<string, ScreenSnapshot>();
  try {
    for (const e of rec.events) {
      if (e.type === 'resize') void screen.resize(e.cols, e.rows);
      else if (e.type === 'out') void screen.write(e.bytes);
      else if (e.type === 'mark' && !out.has(e.label)) out.set(e.label, await screen.capture());
    }
    return out;
  } finally {
    screen.dispose();
  }
}
