/**
 * Harness recordings: the NDJSON stream `scripts/harness/ptyrun.py` writes (one JSON object per
 * line, format in scripts/harness/README.md), parsed into typed events with their bytes decoded,
 * plus the measurements every scenario wants (frames, bytes per frame, fps, CPU).
 *
 * A recording is the single source of truth for a run: the live `PtySession`, `screen.mjs` and the
 * replay tests all read the same events, so a failure seen in CI can be replayed byte for byte on a
 * laptop without a pty.
 */

/** Recording format version written by ptyrun.py (`start.v`). */
export const RECORDING_VERSION = 1;

/** First event: how the run was set up. */
export interface StartEvent {
  readonly type: 'start';
  readonly t: number;
  readonly v: number;
  readonly argv: readonly string[];
  readonly profile: string;
  readonly cols: number;
  readonly rows: number;
  /** Text-area size in pixels. */
  readonly wpx: number;
  readonly hpx: number;
  /** The impersonated terminal's default colours, 'rrggbb'. */
  readonly fg: string;
  readonly bg: string;
  readonly term?: string;
  readonly time?: string;
}

/** Bytes the app wrote (`out`), the harness typed (`in`) or the terminal answered (`reply`). */
export interface BytesEvent {
  readonly type: 'out' | 'in' | 'reply';
  readonly t: number;
  readonly bytes: Uint8Array;
  /** What the bytes stand for ('press enter', 'da1', …); absent on `out`. */
  readonly what?: string;
}

export interface ResizeEvent {
  readonly type: 'resize';
  readonly t: number;
  readonly cols: number;
  readonly rows: number;
  readonly wpx: number;
  readonly hpx: number;
}

export interface SignalEvent {
  readonly type: 'signal';
  readonly t: number;
  readonly name: string;
}

export interface MarkEvent {
  readonly type: 'mark';
  readonly t: number;
  readonly label: string;
}

/** The app sent something the impersonated terminal would show as garbage (DCS to Terminal.app). */
export interface ViolationEvent {
  readonly type: 'violation';
  readonly t: number;
  readonly what: string;
  readonly detail: string;
}

export interface NoteEvent {
  readonly type: 'note';
  readonly t: number;
  readonly level: 'info' | 'warn' | 'error';
  readonly msg: string;
}

/** The job stopped (SIGTSTP/SIGSTOP) or resumed. */
export interface StateEvent {
  readonly type: 'state';
  readonly t: number;
  readonly state: 'stopped' | 'running';
  readonly signal?: string;
}

/** The harness closed the terminal (like closing the window). */
export interface HangupEvent {
  readonly type: 'hangup';
  readonly t: number;
}

/** The job exited. CPU times come from wait4's rusage, so they are the child's own. */
export interface ExitEvent {
  readonly type: 'exit';
  readonly t: number;
  readonly code: number | null;
  readonly signal: string | null;
  readonly cpu: { readonly user: number; readonly sys: number };
  /** Peak resident set size in bytes. */
  readonly maxrss: number;
  readonly error?: string;
}

/** Last event of a complete recording. */
export interface EndEvent {
  readonly type: 'end';
  readonly t: number;
  readonly outBytes: number;
}

/** Control mode only: a command finished (`ack`) or failed (`error`). */
export interface AckEvent {
  readonly type: 'ack' | 'error';
  readonly t: number;
  readonly id: number | null;
  readonly msg?: string;
}

export type RecordingEvent =
  | StartEvent
  | BytesEvent
  | ResizeEvent
  | SignalEvent
  | MarkEvent
  | ViolationEvent
  | NoteEvent
  | StateEvent
  | HangupEvent
  | ExitEvent
  | EndEvent
  | AckEvent;

/** A parsed recording. */
export interface Recording {
  readonly start: StartEvent;
  readonly events: readonly RecordingEvent[];
}

const KNOWN_TYPES: ReadonlySet<string> = new Set([
  'start',
  'out',
  'in',
  'reply',
  'resize',
  'signal',
  'mark',
  'violation',
  'note',
  'state',
  'hangup',
  'exit',
  'end',
  'ack',
  'error',
]);

/** Parses one NDJSON line. Throws on malformed JSON or an unknown event type. */
export function parseEvent(line: string): RecordingEvent {
  const raw: unknown = JSON.parse(line);
  if (typeof raw !== 'object' || raw === null || !('type' in raw)) throw new Error(`not a recording event: ${line.slice(0, 80)}`);
  const obj = raw as Record<string, unknown>;
  const type = String(obj['type']);
  if (!KNOWN_TYPES.has(type)) throw new Error(`unknown recording event type "${type}"`);
  if (typeof obj['b64'] === 'string') {
    const { b64, ...rest } = obj;
    return { ...rest, bytes: new Uint8Array(Buffer.from(b64 as string, 'base64')) } as unknown as BytesEvent;
  }
  return obj as unknown as RecordingEvent;
}

/**
 * Parses a whole NDJSON recording. A truncated last line (the harness was killed mid-write) is
 * ignored; any other bad line throws with its line number.
 */
export function parseRecording(text: string): Recording {
  const lines = text.split('\n');
  const events: RecordingEvent[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line === '') continue;
    try {
      events.push(parseEvent(line));
    } catch (error) {
      const isLast = lines.slice(i + 1).every((l) => l.trim() === '');
      if (isLast && !text.endsWith('\n')) break;
      throw new Error(`recording line ${i + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return recordingFromEvents(events);
}

/** Wraps already-parsed events (a live session's) as a Recording; the first must be `start`. */
export function recordingFromEvents(events: readonly RecordingEvent[]): Recording {
  const start = events[0];
  if (!start || start.type !== 'start') throw new Error('a recording must begin with a start event');
  if (start.v > RECORDING_VERSION) throw new Error(`recording version ${start.v} is newer than this reader (${RECORDING_VERSION})`);
  return { start, events };
}

function isBytes(e: RecordingEvent, type: BytesEvent['type']): e is BytesEvent {
  return e.type === type;
}

/** All bytes of one direction, concatenated in order. */
export function streamBytes(rec: Recording, type: BytesEvent['type'] = 'out'): Uint8Array {
  const parts = rec.events.filter((e): e is BytesEvent => isBytes(e, type)).map((e) => e.bytes);
  return Buffer.concat(parts);
}

/** The exit event, when the job exited during the recording. */
export function exitOf(rec: Recording): ExitEvent | undefined {
  return rec.events.find((e): e is ExitEvent => e.type === 'exit');
}

/** Events of one type. */
export function eventsOf<T extends RecordingEvent['type']>(rec: Recording, type: T): Extract<RecordingEvent, { type: T }>[] {
  return rec.events.filter((e) => e.type === type) as Extract<RecordingEvent, { type: T }>[];
}

/** Index of `needle` in `haystack` at or after `from`, or -1. */
export function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  return Buffer.from(haystack.buffer, haystack.byteOffset, haystack.byteLength).indexOf(needle, from);
}

/** Every start offset of `needle` in `haystack`. */
export function allIndexesOf(haystack: Uint8Array, needle: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = indexOfBytes(haystack, needle); i >= 0; i = indexOfBytes(haystack, needle, i + needle.length)) out.push(i);
  return out;
}

const SYNC_BEGIN = new TextEncoder().encode('\x1b[?2026h');
const SYNC_END = new TextEncoder().encode('\x1b[?2026l');
const FENCE = new TextEncoder().encode('\x1b[5n');

/** One frame of output. */
export interface Frame {
  /** Zero-based frame number. */
  readonly index: number;
  /** Byte range in the concatenated output stream ([start, end)). */
  readonly start: number;
  readonly end: number;
  /** Recording time (ms) of the out event that completed the frame. */
  readonly t: number;
}

/** How frames were told apart: DEC 2026 brackets when the app uses them, else output bursts. */
export type FrameMethod = 'sync' | 'burst';

/** Output chunks closer together than this belong to one burst (one frame) when there is no 2026. */
export const BURST_GAP_MS = 8;

/**
 * Byte offsets just past each `CSI ? 2026 l` that closes an open `CSI ? 2026 h`. A lone end
 * (teardown sends one to close any update a crash left open) is not a frame.
 */
function syncFrameEnds(out: Uint8Array): number[] {
  const begins = allIndexesOf(out, SYNC_BEGIN);
  const ends: number[] = [];
  let b = 0;
  let lastEnd = -1;
  for (const e of allIndexesOf(out, SYNC_END)) {
    while (b < begins.length && begins[b]! < e) b++;
    // Some begin lies between the previous end and this one.
    const opened = b > 0 && begins[b - 1]! > lastEnd;
    if (opened) ends.push(e + SYNC_END.length);
    lastEnd = e;
  }
  return ends;
}

/**
 * Splits the output into frames. With synchronized output (the engine and Ink both use it) a frame
 * ends at each `CSI ? 2026 l`; bytes after the last one (the teardown) belong to no frame. Without
 * it, consecutive out events less than BURST_GAP_MS apart form one frame.
 */
export function findFrames(rec: Recording): { readonly method: FrameMethod; readonly frames: readonly Frame[] } {
  const outs = rec.events.filter((e): e is BytesEvent => isBytes(e, 'out'));
  const total = Buffer.concat(outs.map((e) => e.bytes));
  const ends = syncFrameEnds(total);
  // Time of the out event containing each byte offset. Queried with increasing offsets, so one
  // forward-moving cursor keeps this linear in the number of events.
  const offsets: number[] = [];
  let acc = 0;
  for (const e of outs) {
    acc += e.bytes.length;
    offsets.push(acc);
  }
  let cursor = 0;
  const timeAt = (offset: number): number => {
    while (cursor < offsets.length - 1 && offset > offsets[cursor]!) cursor++;
    return outs.length ? outs[cursor]!.t : 0;
  };
  if (ends.length > 0) {
    const frames: Frame[] = [];
    let start = 0;
    for (const end of ends) {
      frames.push({ index: frames.length, start, end, t: timeAt(end) });
      start = end;
    }
    return { method: 'sync', frames };
  }
  const frames: Frame[] = [];
  let start = 0;
  let pos = 0;
  let lastT = Number.NEGATIVE_INFINITY;
  for (const e of outs) {
    if (pos > start && e.t - lastT >= BURST_GAP_MS) {
      frames.push({ index: frames.length, start, end: pos, t: lastT });
      start = pos;
    }
    pos += e.bytes.length;
    lastT = e.t;
  }
  if (pos > start) frames.push({ index: frames.length, start, end: pos, t: lastT });
  return { method: 'burst', frames };
}

/** Summary numbers for a run. */
export interface RecordingStats {
  /** Start to exit (or to the last event when the job never exited). */
  readonly durationMs: number;
  readonly bytesOut: number;
  readonly bytesIn: number;
  /** Query replies the impersonated terminal sent. */
  readonly replies: number;
  readonly frames: number;
  readonly frameMethod: FrameMethod;
  readonly bytesPerFrame: { readonly avg: number; readonly p50: number; readonly p95: number; readonly max: number };
  /** Frames per second between the first and the last frame. */
  readonly fps: number;
  /** DSR fences (`CSI 5 n`) the app sent. */
  readonly fences: number;
  /** The child's CPU time (user + sys) and its share of one core over the run. */
  readonly cpu?: { readonly userS: number; readonly sysS: number; readonly totalS: number; readonly pctOfCore: number };
  readonly maxrssBytes?: number;
  readonly exit?: { readonly code: number | null; readonly signal: string | null };
  readonly violations: number;
  readonly warnings: number;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

/** Computes RecordingStats. */
export function recordingStats(rec: Recording): RecordingStats {
  const out = streamBytes(rec, 'out');
  const { method, frames } = findFrames(rec);
  const sizes = frames.map((f) => f.end - f.start).sort((a, b) => a - b);
  const sum = sizes.reduce((a, b) => a + b, 0);
  const exit = exitOf(rec);
  const last = rec.events[rec.events.length - 1];
  const durationMs = exit ? exit.t : last ? last.t : 0;
  const span = frames.length > 1 ? frames[frames.length - 1]!.t - frames[0]!.t : 0;
  const stats: RecordingStats = {
    durationMs,
    bytesOut: out.length,
    bytesIn: streamBytes(rec, 'in').length,
    replies: rec.events.filter((e) => e.type === 'reply').length,
    frames: frames.length,
    frameMethod: method,
    bytesPerFrame: {
      avg: sizes.length ? Math.round(sum / sizes.length) : 0,
      p50: percentile(sizes, 50),
      p95: percentile(sizes, 95),
      max: sizes.length ? sizes[sizes.length - 1]! : 0,
    },
    fps: span > 0 ? Math.round(((frames.length - 1) / span) * 1000 * 10) / 10 : 0,
    fences: allIndexesOf(out, FENCE).length,
    violations: rec.events.filter((e) => e.type === 'violation').length,
    warnings: rec.events.filter((e) => e.type === 'note' && e.level !== 'info').length,
  };
  if (!exit) return stats;
  const totalS = exit.cpu.user + exit.cpu.sys;
  return {
    ...stats,
    cpu: {
      userS: exit.cpu.user,
      sysS: exit.cpu.sys,
      totalS,
      pctOfCore: durationMs > 0 ? Math.round((totalS / (durationMs / 1000)) * 1000) / 10 : 0,
    },
    maxrssBytes: exit.maxrss,
    exit: { code: exit.code, signal: exit.signal },
  };
}

/** Human-readable, one-line-per-number summary (the run CLI prints it). */
export function formatStats(s: RecordingStats): string {
  const kb = (n: number): string => (n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
  const lines = [
    `duration     ${(s.durationMs / 1000).toFixed(2)} s`,
    `bytes out    ${kb(s.bytesOut)} (in ${kb(s.bytesIn)}, ${s.replies} replies)`,
    `frames       ${s.frames} (${s.frameMethod}), ${s.fps} fps, ${s.fences} fences`,
    `bytes/frame  avg ${kb(s.bytesPerFrame.avg)}, p95 ${kb(s.bytesPerFrame.p95)}, max ${kb(s.bytesPerFrame.max)}`,
  ];
  if (s.cpu) {
    lines.push(`cpu          ${s.cpu.totalS.toFixed(3)} s (user ${s.cpu.userS.toFixed(3)}, sys ${s.cpu.sysS.toFixed(3)}) = ${s.cpu.pctOfCore}% of a core`);
  }
  if (s.maxrssBytes !== undefined) lines.push(`max rss      ${(s.maxrssBytes / 1048576).toFixed(1)} MB`);
  if (s.exit) lines.push(`exit         ${s.exit.signal ? `signal ${s.exit.signal}` : `code ${s.exit.code}`}`);
  else lines.push('exit         (still running when the recording ended)');
  if (s.violations) lines.push(`violations   ${s.violations}`);
  if (s.warnings) lines.push(`warnings     ${s.warnings}`);
  return lines.join('\n');
}
