/**
 * TermIO over Node's stdin and stdout: the production seam under a terminal session.
 *
 * - Writes are `fs.writeSync` on the output fd, retried through EAGAIN and partial writes. They must
 *   be synchronous: the teardown runs inside 'exit' and signal handlers, where an async
 *   `stdout.write` may never flush (and on Windows TTY writes are asynchronous).
 * - stdin chunks are delivered as bytes (no `setEncoding`, so a UTF-8 sequence split across reads
 *   reaches the decoder intact). The stream is paused again when the last listener leaves, so a
 *   restored session no longer keeps the process alive. A TTY stdin that errors (EIO) or ends while
 *   read means the terminal hung up: `onHangup` (default: the SIGHUP path) instead of a crash.
 * - `drainInputSync` reads the terminal without the event loop, for the exit paths that cannot wait
 *   for it (a crash, `exit`): a reply still on its way is read while raw mode is on rather than
 *   echoed at the shell prompt as `^[[0n`. It reads through its own non-blocking descriptor on the
 *   terminal device, never through fd 0: whether fd 0 blocks depends on how libuv could reopen it,
 *   and a blocking read here would hang a crashing process until a key is pressed.
 * - Windows: libuv's raw mode may or may not turn on ENABLE_VIRTUAL_TERMINAL_INPUT depending on the
 *   Node version, and pure JS cannot ask the console which one happened. Without VT input, mouse,
 *   focus, paste and kitty reports never reach stdin (report 02 §7 #10), and pushing kitty flags
 *   would garble keys under ConPTY. Windows Terminal (WT_SESSION set) passes VT input through, so
 *   `vtInput` is on there; the classic console host (conhost) stays on Tier C input unless
 *   `SUDOCADE_VT_INPUT=1`; `SUDOCADE_VT_INPUT=0` turns it off anywhere (DEC-21, `vtInputState`).
 * - Windows output: opening stdout makes libuv enable VT processing, so escape sequences work. But
 *   `fs.writeSync` (here and in the writer worker) hands the console raw bytes, which it decodes in
 *   its output code page, usually 437 or 1252, not UTF-8: every `▀`, box line and emoji would come
 *   out as mojibake. (`process.stdout.write` converts to UTF-16 itself, but it is asynchronous on a
 *   Windows TTY, so the teardown could not rely on it.) So while raw mode is on, the console runs
 *   code page 65001 (UTF-8), set with `chcp.com`, which shares our console; turning raw mode off
 *   puts the previous code page back. The session holds raw mode for exactly its active life.
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import type { Size, TermIO } from '../contracts/index.js';

/** Streams and hooks for `createNodeTermIO` (defaults: the real process). */
export interface NodeTermIOOptions {
  readonly stdin?: NodeJS.ReadStream;
  readonly stdout?: NodeJS.WriteStream;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: string;
  /** Synchronous write primitive (default `fs.writeSync`). */
  readonly writeSync?: (fd: number, data: Uint8Array) => number;
  /** Runs `chcp.com` with `args` and returns its output (Windows; default `runChcp`). */
  readonly chcp?: ChcpRunner;
  /**
   * Called once when a TTY stdin fails or ends while it is read: the terminal hung up (Linux reads
   * EIO once the window is gone). Default `processHangup`: the SIGHUP path, as for a closed window.
   */
  readonly onHangup?: () => void;
  /** Synchronous access to the terminal device for `drainInputSync` (default `nodeTtyReader`). */
  readonly ttyReader?: TtyReader;
}

/**
 * A TermIO that can also read stdin without the event loop (`createNodeTermIO` returns one; a
 * session uses it when present).
 */
export interface SyncDrainIO {
  /**
   * Reads what the terminal sends for at most `maxMs`, synchronously, and hands every chunk to
   * `chunk`; stops as soon as that returns true, or when the terminal is gone. `ready` runs once the
   * terminal can be read, right before the first read: the place to send a query whose reply this
   * drain is there to read (never before: a reply nobody reads echoes at the prompt). Returns false,
   * without calling `ready`, when it cannot read this way (Windows, not a TTY, no terminal device).
   */
  drainInputSync(maxMs: number, chunk: (bytes: Uint8Array) => boolean, ready?: () => void): boolean;
}

/** How `drainInputSync` reaches the terminal device (a seam for tests). */
export interface TtyReader {
  /** Opens the terminal behind `fd` for non-blocking reads; throws when there is none. */
  open(fd: number, platform: string): number;
  /** Bytes read into `buffer`: 0 at end of file; throws EAGAIN when nothing is there yet. */
  read(fd: number, buffer: Uint8Array): number;
  close(fd: number): void;
  sleep(ms: number): void;
  now(): number;
}

/**
 * The real terminal device. Linux names the device behind a descriptor (`/proc/self/fd/N`), so the
 * very terminal stdin reads is opened; elsewhere it is `/dev/tty`, the controlling terminal, which
 * is where an interactive stdin points. A fresh open with O_NONBLOCK never blocks and changes
 * nothing for the descriptors the shell shares with us.
 */
export const nodeTtyReader: TtyReader = {
  open(fd, platform) {
    const flags = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOCTTY;
    if (platform === 'linux') {
      try {
        const device = fs.readlinkSync(`/proc/self/fd/${fd}`);
        if (device.startsWith('/dev/')) return fs.openSync(device, flags);
      } catch {
        // No /proc (a container without it): the controlling terminal below.
      }
    }
    return fs.openSync('/dev/tty', flags);
  },
  read: (fd, buffer) => fs.readSync(fd, buffer, 0, buffer.length, null),
  close: (fd) => fs.closeSync(fd),
  sleep: (ms) => sleepSync(ms),
  now: () => performance.now(),
};

/** Read errors that only mean "nothing there yet". */
const NOT_YET = new Set(['EAGAIN', 'EWOULDBLOCK', 'EINTR']);

/** `drainInputSync` over `reader` (see SyncDrainIO); `fd` is stdin's descriptor. */
export function drainTtySync(reader: TtyReader, fd: number, platform: string, maxMs: number, chunk: (bytes: Uint8Array) => boolean, ready?: () => void): boolean {
  if (platform === 'win32') return false;
  let tty: number;
  try {
    tty = reader.open(fd, platform);
  } catch {
    return false;
  }
  try {
    ready?.();
    const buffer = new Uint8Array(1024);
    const deadline = reader.now() + maxMs;
    for (;;) {
      let n: number;
      try {
        n = reader.read(tty, buffer);
      } catch (error) {
        // Anything but "not yet" means the terminal is gone (EIO after a hang-up): nothing will come.
        if (!NOT_YET.has((error as NodeJS.ErrnoException).code ?? '')) return true;
        n = -1;
      }
      if (n === 0) return true;
      if (n > 0) {
        if (chunk(buffer.subarray(0, n))) return true;
        continue;
      }
      if (reader.now() >= deadline) return true;
      reader.sleep(1);
    }
  } finally {
    try {
      reader.close(tty);
    } catch {
      // Closing a descriptor of a terminal that went away may fail; nothing to do about it.
    }
  }
}

/**
 * The default hang-up: the process's own SIGHUP listeners (the exit hooks: the app's `onSignal`, then
 * the restore) run as for a closed window, rather than Node's uncaught `read EIO` crash, which skips
 * the app's cleanup. With no listener, exit 129 (what SIGHUP's default would give).
 */
export function processHangup(): void {
  if (process.listenerCount('SIGHUP') > 0) process.emit('SIGHUP', 'SIGHUP');
  else process.exit(129);
}

/** Runs `chcp.com args…` on our console; its output, or undefined when it could not run. */
export type ChcpRunner = (args: readonly string[]) => string | undefined;

/** The UTF-8 console code page. */
export const UTF8_CODE_PAGE = 65001;

/**
 * The real `chcp.com`. It must share this process's console (no `windowsHide`, which would give it
 * none) and must not write to it: its output goes to a pipe.
 */
export const runChcp: ChcpRunner = (args) => {
  const r = spawnSync('chcp.com', [...args], { encoding: 'latin1', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: false, timeout: 3000 });
  return r.status === 0 && typeof r.stdout === 'string' ? r.stdout : undefined;
};

/** The code page in `chcp` output ("Active code page: 437", or its translation). */
export function parseCodePage(output: string | undefined): number | undefined {
  const m = output === undefined ? null : /(\d+)\D*$/.exec(output.trim());
  const n = m === null ? NaN : Number(m[1]);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
}

/**
 * Switches the console to UTF-8 and back (see the file comment). `enter` remembers the code page it
 * replaced; `leave` restores it. Failures leave the console as it was: the game still runs, with
 * mojibake, and `sudocade doctor` is where that shows.
 */
export function windowsCodePage(chcp: ChcpRunner): { enter(): void; leave(): void } {
  let saved: number | undefined;
  let entered = false;
  return {
    enter(): void {
      if (entered) return;
      entered = true;
      const current = parseCodePage(chcp([]));
      if (current === undefined || current === UTF8_CODE_PAGE) return;
      if (parseCodePage(chcp([String(UTF8_CODE_PAGE)])) === UTF8_CODE_PAGE) saved = current;
    },
    leave(): void {
      if (!entered) return;
      entered = false;
      if (saved !== undefined) chcp([String(saved)]);
      saved = undefined;
    },
  };
}

/** Fallback size when the stream does not know (not a TTY, or a terminal that reports 0). */
export const DEFAULT_SIZE: Size = Object.freeze({ width: 80, height: 24 });

const EAGAIN_RETRIES = 2000;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Writes every byte of `data` to `fd`, retrying partial writes and EAGAIN (non-blocking TTYs). */
export function writeFully(writeSync: (fd: number, data: Uint8Array) => number, fd: number, data: Uint8Array): void {
  let offset = 0;
  let retries = 0;
  while (offset < data.length) {
    try {
      const n = writeSync(fd, offset === 0 ? data : data.subarray(offset));
      offset += n;
      retries = 0;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN' || ++retries > EAGAIN_RETRIES) throw error;
      sleepSync(1);
    }
  }
}

/** Parses `SUDOCADE_VT_INPUT`: '1'/'true'/'yes' or '0'/'false'/'no'; anything else is undefined. */
function vtInputOverride(value: string | undefined): boolean | undefined {
  const v = value?.trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes') return true;
  if (v === '0' || v === 'false' || v === 'no') return false;
  return undefined;
}

/** Why VT input is on or off (doctor explains it). */
export type VtInputSource = 'posix' | 'windows-terminal' | 'conhost' | 'env-on' | 'env-off';

/**
 * Whether stdin carries VT input (mouse, focus, paste and kitty reports), per DEC-21: always on POSIX
 * terminals; on Windows on under Windows Terminal (WT_SESSION) and off under the classic console;
 * `SUDOCADE_VT_INPUT=1` turns it on and `SUDOCADE_VT_INPUT=0` off on every platform.
 */
export function vtInputState(platform: string, env: Readonly<Record<string, string | undefined>>): { readonly on: boolean; readonly source: VtInputSource } {
  const override = vtInputOverride(env['SUDOCADE_VT_INPUT']);
  if (override !== undefined) return { on: override, source: override ? 'env-on' : 'env-off' };
  if (platform !== 'win32') return { on: true, source: 'posix' };
  return (env['WT_SESSION'] ?? '') !== '' ? { on: true, source: 'windows-terminal' } : { on: false, source: 'conhost' };
}

/** A TermIO over `process.stdin` / `process.stdout` (or the given streams). */
export function createNodeTermIO(options: NodeTermIOOptions = {}): TermIO & SyncDrainIO {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const writeSync = options.writeSync ?? fs.writeSync;
  // tty.WriteStream keeps its descriptor in `fd` at run time, but the typings do not declare it.
  const fd = (stdout as { fd?: unknown }).fd;
  const outFd = typeof fd === 'number' ? fd : 1;
  const isTTY = stdin.isTTY === true && stdout.isTTY === true;
  const vtInput = vtInputState(platform, env).on;
  const codePage = platform === 'win32' && stdout.isTTY === true ? windowsCodePage(options.chcp ?? runChcp) : undefined;
  const encoder = new TextEncoder();
  const onHangup = options.onHangup ?? processHangup;
  const ttyReader = options.ttyReader ?? nodeTtyReader;
  const stdinFd = (stdin as { fd?: unknown }).fd;
  const inFd = typeof stdinFd === 'number' ? stdinFd : 0;
  let dataListeners = 0;
  let hungUp = false;
  // A TTY stdin that errors or ends has lost its terminal (only watched while it is read; a piped
  // stdin keeps Node's defaults).
  const lost = (): void => {
    if (hungUp) return;
    hungUp = true;
    onHangup();
  };

  return {
    isTTY,
    platform,
    env,
    outFd,
    vtInput,
    size(): Size {
      const width = stdout.columns;
      const height = stdout.rows;
      return {
        width: typeof width === 'number' && width > 0 ? width : DEFAULT_SIZE.width,
        height: typeof height === 'number' && height > 0 ? height : DEFAULT_SIZE.height,
      };
    },
    write(bytes: Uint8Array | string): void {
      const data = typeof bytes === 'string' ? encoder.encode(bytes) : bytes;
      if (data.length > 0) writeFully(writeSync, outFd, data);
    },
    onData(listener: (chunk: Uint8Array) => void): () => void {
      const handler = (chunk: Buffer | string): void => listener(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      stdin.on('data', handler);
      const watch = stdin.isTTY === true;
      if (watch) {
        stdin.on('error', lost);
        stdin.on('end', lost);
      }
      dataListeners += 1;
      stdin.resume();
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        stdin.off('data', handler);
        if (watch) {
          stdin.off('error', lost);
          stdin.off('end', lost);
        }
        dataListeners -= 1;
        if (dataListeners === 0) stdin.pause();
      };
    },
    onResize(listener: () => void): () => void {
      stdout.on('resize', listener);
      return () => {
        stdout.off('resize', listener);
      };
    },
    setRawMode(raw: boolean): void {
      if (stdin.isTTY === true) stdin.setRawMode(raw);
      if (raw) codePage?.enter();
      else codePage?.leave();
    },
    drainInputSync(maxMs: number, chunk: (bytes: Uint8Array) => boolean, ready?: () => void): boolean {
      if (stdin.isTTY !== true) return false;
      return drainTtySync(ttyReader, inFd, platform, maxMs, chunk, ready);
    },
  };
}
