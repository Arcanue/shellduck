/**
 * Live pty sessions for tests: run a command in a pseudo-terminal that impersonates a chosen
 * terminal (scripts/harness/ptyrun.py in control mode), drive it with keys, mouse, resizes and
 * signals, and read the emulated screen while it runs.
 *
 *   const s = await spawnPty(['node', 'dist/main.js', 'play', 'cloud-hopper'], { profile: 'ghostty' });
 *   await s.waitForText('Cloud Hopper');
 *   await s.key('space');
 *   await s.signal('TERM');
 *   const exit = await s.waitForExit();
 *   expectRestored(s.recording);
 *
 * The Python host does the terminal's side (query replies, key encodings that follow the modes the
 * app set); this side keeps every event, feeds output to @xterm/headless and offers waits. Commands
 * are acknowledged once Python has written their bytes, so `await s.key('q')` means "typed", not
 * "handled": wait for the screen to change when that matters.
 *
 * POSIX only (macOS, Linux). Check `ptySupported()` before using it in a test.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

import type { Rect } from '../contracts/geometry.js';
import { PTYRUN_PATH, pythonCommand } from './paths.js';
import {
  parseEvent,
  recordingFromEvents,
  recordingStats,
  streamBytes,
  type ExitEvent,
  type Recording,
  type RecordingEvent,
  type RecordingStats,
} from './recording.js';
import { checkRestore, type RestoreOptions, type RestoreReport } from './restore.js';
import { HeadlessScreen, type ScreenSnapshot } from './screen.js';

/** Terminals ptyrun.py can impersonate (`python3 scripts/harness/ptyrun.py --list-profiles`). */
export const TERMINAL_PROFILES = [
  'ghostty',
  'kitty',
  'iterm2',
  'terminal-app',
  'terminal-app-26',
  'alacritty',
  'wezterm',
  'warp',
  'rio',
  'tabby',
  'hyper',
  'vscode',
  'cursor',
  'windsurf',
  'zed',
  'jetbrains',
  'windows-terminal',
  'xterm-256',
  'dumb',
] as const;
export type TerminalProfileName = (typeof TERMINAL_PROFILES)[number];

/** How to run the command. */
export interface PtyOptions {
  /** Size in cells (default 120 × 40, the Phase 0 gate size). */
  readonly cols?: number;
  readonly rows?: number;
  /** Text-area size in pixels (default: cells × the profile's cell size). */
  readonly px?: { readonly width: number; readonly height: number };
  /** Terminal to impersonate (default 'ghostty'). */
  readonly profile?: TerminalProfileName;
  /** Extra environment for the command (on top of the scrubbed harness environment). */
  readonly env?: Readonly<Record<string, string>>;
  /** Do not scrub terminal and CI variables from the inherited environment. */
  readonly keepEnv?: boolean;
  readonly cwd?: string;
  /** Also write the NDJSON recording to this file. */
  readonly record?: string;
  /** Delay before query replies, to simulate a slow link (ms). */
  readonly replyDelayMs?: number;
  /** Hard limit for the whole session (default 120 s): the host kills the job after it. */
  readonly timeoutMs?: number;
  /** Press-to-release time of a key tap (default 30 ms). */
  readonly tapMs?: number;
  /**
   * Treat every ESC byte the app writes as an 'escape' violation (ptyrun `--expect-no-escapes`):
   * 'forbid' for any profile, 'allow' to turn it off. Default: the profile decides (on for 'dumb',
   * whose terminal prints escape sequences as text).
   */
  readonly escapes?: 'forbid' | 'allow';
}

/** A wait ran out; the message carries the screen as it was. */
export class HarnessTimeoutError extends Error {
  /** The screen when the wait gave up. */
  readonly screen: ScreenSnapshot | undefined;

  constructor(message: string, screen?: ScreenSnapshot) {
    super(screen ? `${message}\n${frameText(screen)}` : message);
    this.name = 'HarnessTimeoutError';
    this.screen = screen;
  }
}

/** The screen as numbered rows inside a frame, for failure messages and the run CLI. */
export function frameText(s: ScreenSnapshot): string {
  const width = s.cols;
  const top = `    ┌${'─'.repeat(width)}┐`;
  const bottom = `    └${'─'.repeat(width)}┘`;
  const rows = s.cells.map((_, y) => `${String(y).padStart(3)} │${s.region({ x: 0, y, width, height: 1 })[0]}│`);
  return [top, ...rows, bottom].join('\n');
}

/**
 * Quotes text as one DSL string token: printable text as is, control characters as \xHH, so any
 * key name, label or paste survives the trip (';' and '#' are safe inside quotes).
 */
export function dslQuote(text: string): string {
  let out = '"';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (ch === '"' || ch === '\\') out += `\\${ch}`;
    else if (cp < 0x20 || cp === 0x7f) out += `\\x${cp.toString(16).padStart(2, '0')}`;
    else out += ch;
  }
  return `${out}"`;
}

/** Mouse click options. */
export interface ClickOptions {
  readonly button?: 'left' | 'middle' | 'right';
  /** 2 for a double click. */
  readonly count?: number;
  readonly mods?: readonly ('shift' | 'ctrl' | 'alt')[];
}

/** Wait options. */
export interface WaitOptions {
  /** Default 5000 ms. */
  readonly timeoutMs?: number;
}

const live = new Set<ChildProcess>();
let exitHookInstalled = false;

/** Kills every host still running when the test process exits, so no job outlives its test. */
function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const child of live) child.kill('SIGKILL');
  });
}

/** A running command in an impersonated terminal. Create with `spawnPty`. */
export class PtySession {
  /** Every event so far, in order (the same stream a recording file holds). */
  readonly events: RecordingEvent[] = [];
  private readonly screen: HeadlessScreen;
  private readonly pending = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
  private readonly listeners = new Set<() => void>();
  private nextId = 1;
  private stderr = '';
  private hostExited = false;
  private readonly hostDone: Promise<void>;
  private readonly child: ChildProcess;
  /** Initial size in cells. */
  readonly cols: number;
  readonly rows: number;

  /** @internal use spawnPty */
  constructor(child: ChildProcess, cols: number, rows: number) {
    this.child = child;
    this.cols = cols;
    this.rows = rows;
    this.screen = new HeadlessScreen({ cols, rows });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (d: string) => {
      this.stderr = (this.stderr + d).slice(-4000);
    });
    const lines = createInterface({ input: child.stdout! });
    lines.on('line', (line) => this.onLine(line));
    this.hostDone = new Promise<void>((resolve) => {
      child.once('close', () => {
        this.hostExited = true;
        live.delete(child);
        const err = new Error(`pty host exited${this.stderr ? `: ${this.stderr.trim()}` : ''}`);
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
        void this.screen.flush().then(() => this.notify());
        resolve();
      });
    });
  }

  private onLine(line: string): void {
    if (line.trim() === '') return;
    let event: RecordingEvent;
    try {
      event = parseEvent(line);
    } catch {
      this.stderr += `\n(unparsable host line: ${line.slice(0, 120)})`;
      return;
    }
    this.events.push(event);
    if (event.type === 'out') void this.screen.write(event.bytes).then(() => this.notify());
    else if (event.type === 'resize') void this.screen.resize(event.cols, event.rows).then(() => this.notify());
    else if (event.type === 'ack' || event.type === 'error') {
      const p = event.id === null ? undefined : this.pending.get(event.id);
      if (p && event.id !== null) {
        this.pending.delete(event.id);
        if (event.type === 'ack') p.resolve();
        else p.reject(new Error(`harness command failed: ${event.msg ?? 'unknown error'}`));
      }
      this.notify();
    } else this.notify();
  }

  private notify(): void {
    for (const l of [...this.listeners]) l();
  }

  /** Resolves on the next event (or when the host exits, or after `ms`). */
  private nextChange(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.listeners.delete(done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, ms));
      this.listeners.add(done);
    });
  }

  /** The recording so far. */
  get recording(): Recording {
    return recordingFromEvents(this.events);
  }

  /** The exit event, once the job has exited. */
  get exit(): ExitEvent | undefined {
    return this.events.find((e): e is ExitEvent => e.type === 'exit');
  }

  /** Everything the app wrote so far. */
  output(): Uint8Array {
    return streamBytes(this.recording, 'out');
  }

  /** Bytes, frames, CPU (once exited) of the run so far. */
  stats(): RecordingStats {
    return recordingStats(this.recording);
  }

  /** The restore check over everything the app wrote (meaningful once it exited). */
  restore(opts?: RestoreOptions): RestoreReport {
    return checkRestore(this.recording, opts);
  }

  /** Runs DSL commands (see scripts/harness/README.md); resolves when the host has done them. */
  run(dsl: string): Promise<void> {
    if (this.hostExited) return Promise.reject(new Error(`pty host has exited; cannot run: ${dsl}`));
    const id = this.nextId++;
    return new Promise<void>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin!.write(`${JSON.stringify({ id, cmd: dsl })}\n`);
    });
  }

  /** Taps keys in turn ('enter', 'ctrl+c', 'shift+tab', 'a', '?', 'f5', …). */
  key(...keys: string[]): Promise<void> {
    return this.run(`key ${keys.map(dslQuote).join(' ')}`);
  }

  /** One key press (no release). */
  press(key: string): Promise<void> {
    return this.run(`press ${dslQuote(key)}`);
  }

  /** One key release (only apps with kitty flag 2 or win32-input-mode can see it). */
  release(key: string): Promise<void> {
    return this.run(`release ${dslQuote(key)}`);
  }

  /** Presses, auto-repeats like a held key, releases after `ms`. */
  hold(key: string, ms: number): Promise<void> {
    return this.run(`hold ${dslQuote(key)} ${Math.round(ms)}ms`);
  }

  /** Types text character by character, as key taps. */
  type(text: string): Promise<void> {
    return this.run(`type ${dslQuote(text)}`);
  }

  /** Pastes text (bracketed when the app enabled 2004). */
  paste(text: string): Promise<void> {
    return this.run(`paste ${dslQuote(text)}`);
  }

  /** Sends exact bytes. */
  raw(text: string): Promise<void> {
    return this.run(`raw ${dslQuote(text)}`);
  }

  /** Clicks a zero-based cell (needs the app to have enabled mouse tracking). */
  click(x: number, y: number, opts: ClickOptions = {}): Promise<void> {
    const parts = ['click', String(x), String(y), opts.button ?? 'left'];
    if (opts.count && opts.count > 1) parts.push(`x${opts.count}`);
    for (const m of opts.mods ?? []) parts.push(m);
    return this.run(parts.join(' '));
  }

  /** Resizes the terminal (SIGWINCH, plus the 2048 report when the app enabled it). */
  resize(cols: number, rows: number, px?: { readonly width: number; readonly height: number }): Promise<void> {
    return this.run(`resize ${cols}x${rows}${px ? ` ${px.width}x${px.height}` : ''}`);
  }

  /** Sends a signal to the job's process group ('TERM', 'KILL', 'TSTP', 'CONT', 'INT', 'HUP', …). */
  signal(name: string): Promise<void> {
    return this.run(`signal ${name}`);
  }

  /** Focus in/out report (only when the app enabled 1004). */
  focus(focused: boolean): Promise<void> {
    return this.run(`focus ${focused ? 'in' : 'out'}`);
  }

  /** Puts a labelled mark in the recording (replay at it with { mark: label }). */
  mark(label: string): Promise<void> {
    return this.run(`mark ${dslQuote(label)}`);
  }

  /**
   * The emulated screen now (after all output received so far was parsed). It may be mid-frame
   * (see ScreenSnapshot.inSyncUpdate); waitFor and waitForText only return whole frames.
   */
  snapshot(): Promise<ScreenSnapshot> {
    return this.screen.capture();
  }

  /**
   * Waits until `pred(screen)` holds. The screen is only judged between DEC 2026 updates: a real
   * terminal never shows a half-drawn synchronized frame, so neither should a test.
   */
  async waitFor(pred: (s: ScreenSnapshot) => boolean, opts: WaitOptions & { readonly what?: string } = {}): Promise<ScreenSnapshot> {
    const timeout = opts.timeoutMs ?? 5000;
    const deadline = Date.now() + timeout;
    for (;;) {
      const snap = await this.screen.capture();
      if (!snap.inSyncUpdate && pred(snap)) return snap;
      const left = deadline - Date.now();
      if (left <= 0) throw new HarnessTimeoutError(`${opts.what ?? 'waitFor'}: not true after ${timeout} ms`, snap);
      if (this.hostExited) throw new HarnessTimeoutError(`${opts.what ?? 'waitFor'}: the pty host exited first${this.stderr ? ` (${this.stderr.trim()})` : ''}`, snap);
      await this.nextChange(left);
    }
  }

  /** Waits until the screen (or a region of it) shows `text`. */
  waitForText(text: string | RegExp, opts: WaitOptions & { readonly region?: Rect } = {}): Promise<ScreenSnapshot> {
    const region = opts.region;
    const matches = (s: ScreenSnapshot): boolean => {
      if (!region) return s.contains(text);
      const lines = s.region(region);
      return typeof text === 'string' ? lines.some((l) => l.includes(text)) : text.test(lines.join('\n'));
    };
    return this.waitFor(matches, { ...opts, what: `waitForText(${String(text)})` });
  }

  /** Waits until no output has arrived for `quietMs` (the app settled), up to the timeout. */
  async waitForIdle(quietMs: number, opts: WaitOptions = {}): Promise<ScreenSnapshot> {
    const deadline = Date.now() + (opts.timeoutMs ?? 5000);
    let since = Date.now();
    let seen = this.events.length;
    for (;;) {
      const left = Math.min(since + quietMs, deadline) - Date.now();
      if (left <= 0 || this.hostExited) return this.screen.capture();
      await this.nextChange(left);
      // Other events (a key's release, a mark) wake this too: they are no output, and no end of the wait.
      if (this.events.slice(seen).some((e) => e.type === 'out')) since = Date.now();
      seen = this.events.length;
    }
  }

  /** Waits for an event matching `pred` (already received ones count). */
  async waitForEvent<T extends RecordingEvent>(pred: (e: RecordingEvent) => e is T, opts: WaitOptions = {}): Promise<T> {
    const timeout = opts.timeoutMs ?? 5000;
    const deadline = Date.now() + timeout;
    for (;;) {
      const found = this.events.find(pred);
      if (found) return found;
      const left = deadline - Date.now();
      if (left <= 0 || this.hostExited) {
        throw new HarnessTimeoutError(`waitForEvent: no matching event ${left <= 0 ? `after ${timeout} ms` : 'before the host exited'}`, await this.screen.capture());
      }
      await this.nextChange(left);
    }
  }

  /** Waits for the job to exit. */
  waitForExit(opts: WaitOptions = {}): Promise<ExitEvent> {
    return this.waitForEvent((e): e is ExitEvent => e.type === 'exit', opts);
  }

  /**
   * Ends the session: closes the terminal (the job gets SIGHUP, like a closed window) unless it
   * already exited, and waits for the host. Safe to call twice. Returns the job's exit event.
   */
  async close(opts: WaitOptions = {}): Promise<ExitEvent | undefined> {
    if (!this.hostExited) {
      this.child.stdin!.end();
      const timer = setTimeout(() => this.child.kill('SIGKILL'), opts.timeoutMs ?? 8000);
      await this.hostDone;
      clearTimeout(timer);
    }
    await this.screen.flush();
    return this.exit;
  }

  /** Kills the host at once (its job gets SIGHUP when the pty closes, then SIGKILL from the host). */
  kill(): void {
    this.child.kill('SIGTERM');
  }

  /** Host diagnostics (stderr), for failure messages. */
  get diagnostics(): string {
    return this.stderr;
  }
}

/** Builds ptyrun.py arguments for control mode. Exported for tests. */
export function ptyrunArgs(argv: readonly string[], opts: PtyOptions = {}): string[] {
  const args = [PTYRUN_PATH, '--control', '--cols', String(opts.cols ?? 120), '--rows', String(opts.rows ?? 40), '--profile', opts.profile ?? 'ghostty'];
  if (opts.px) args.push('--px', `${opts.px.width}x${opts.px.height}`);
  if (opts.record) args.push('--record', opts.record);
  if (opts.replyDelayMs) args.push('--reply-delay', String(opts.replyDelayMs));
  if (opts.keepEnv) args.push('--keep-env');
  if (opts.cwd) args.push('--cwd', opts.cwd);
  if (opts.tapMs !== undefined) args.push('--tap-ms', String(opts.tapMs));
  if (opts.escapes === 'forbid') args.push('--expect-no-escapes');
  else if (opts.escapes === 'allow') args.push('--allow-escapes');
  args.push('--timeout', String((opts.timeoutMs ?? 120_000) / 1000));
  for (const [k, v] of Object.entries(opts.env ?? {})) args.push('--env', `${k}=${v}`);
  args.push('--', ...argv);
  return args;
}

/** Starts `argv` in an impersonated terminal; resolves once the pty host has spawned it. */
export async function spawnPty(argv: readonly string[], opts: PtyOptions = {}): Promise<PtySession> {
  if (argv.length === 0) throw new Error('spawnPty: empty command');
  installExitHook();
  const child = spawn(pythonCommand(), ptyrunArgs(argv, opts), { stdio: ['pipe', 'pipe', 'pipe'] });
  live.add(child);
  const session = new PtySession(child, opts.cols ?? 120, opts.rows ?? 40);
  const spawnError = new Promise<never>((_, reject) => {
    child.once('error', (e) => reject(new Error(`could not start ${pythonCommand()}: ${e.message}`)));
  });
  // Marked handled up front: an error after startup must not become an unhandled rejection.
  spawnError.catch(() => undefined);
  await Promise.race([
    session.waitForEvent((e): e is RecordingEvent => e.type === 'start', { timeoutMs: 10_000 }).catch((e: unknown) => {
      throw new Error(`pty host did not start: ${session.diagnostics || (e instanceof Error ? e.message : String(e))}`);
    }),
    spawnError,
  ]);
  return session;
}
