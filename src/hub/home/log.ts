/**
 * The hub's rotating log (`log/hub.log`, contracts/home.ts `LOG_POLICY`).
 *
 * - Nothing secret reaches it: messages go through `redactText` (the hub token, API keys, bearer
 *   tokens, JWTs, URL secrets) and `cleanLogText` (controls, bidi overrides, invisible characters);
 *   structured data goes through `redact` (secret-looking keys become "[redacted]"). Callers still
 *   never pass hook payloads or prompt text: this is the safety net, not the policy.
 * - Each line is cut to `maxLineBytes` (UTF-8) with a '…', so one bad value cannot flood the file.
 * - Writes are queued and appended asynchronously in order, off the frame path; `hub.log` rolls to
 *   `hub.log.1` … `.keep` once it would pass `maxBytes`.
 * - Logging never throws and never stops the hub: a failed write is counted and dropped.
 * - A crash cannot wait for the queue: `writeCrashLineSync` appends one redacted line at once.
 */

import { appendFileSync } from 'node:fs';
import { appendFile, rename, stat } from 'node:fs/promises';
import { cleanLogText, FILE_MODE, LOG_POLICY, redact, redactText, rotationPlan, utf8Length } from '../contracts/home.js';

/** Severity, lowest first. */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

/** A log the hub's services share. */
export interface HubLog {
  log(level: LogLevel, message: string, data?: unknown): void;
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
  /** Resolves once every line logged so far is on disk (or dropped). */
  flush(): Promise<void>;
  /** Flushes, then ignores further lines. */
  close(): Promise<void>;
  /** Lines that could not be written. */
  readonly dropped: number;
}

/** Options of `createLogWriter`. */
export interface LogWriterOptions {
  /** `SudocadePaths.hubLog`; its directory must exist (ensureHome). */
  readonly path: string;
  readonly maxBytes?: number;
  readonly keep?: number;
  readonly maxLineBytes?: number;
  /** Lines below this level are skipped (default 'info'). */
  readonly minLevel?: LogLevel;
  /** Epoch ms (default Date.now). */
  readonly now?: () => number;
}

/** Cuts `text` so its UTF-8 encoding fits `maxBytes`, ending in '…' when it was cut. */
export function cutUtf8(text: string, maxBytes: number): string {
  if (utf8Length(text) <= maxBytes) return text;
  // '…' takes 3 bytes; never split a code point.
  const budget = maxBytes - 3;
  if (budget < 0) return '';
  let out = '';
  let used = 0;
  for (const ch of text) {
    const n = utf8Length(ch);
    if (used + n > budget) break;
    out += ch;
    used += n;
  }
  return `${out}…`;
}

/**
 * One log line (with its newline): ISO time, level, the cleaned and redacted message, and the
 * redacted data as JSON. Pure.
 */
export function formatLogLine(now: number, level: LogLevel, message: string, data?: unknown, maxLineBytes: number = LOG_POLICY.maxLineBytes): string {
  const head = `${new Date(now).toISOString()} ${level.toUpperCase().padEnd(5)} `;
  const text = cleanLogText(redactText(message), maxLineBytes);
  let extra = '';
  if (data !== undefined) {
    try {
      extra = ` ${cleanLogText(JSON.stringify(redact(data)) ?? String(data), maxLineBytes)}`;
    } catch {
      extra = ' [unserializable]';
    }
  }
  return `${cutUtf8(`${head}${text}${extra}`, maxLineBytes)}\n`;
}

/** A rotating, redacting, asynchronous log file. */
export function createLogWriter(options: LogWriterOptions): HubLog {
  const maxBytes = options.maxBytes ?? LOG_POLICY.maxBytes;
  const keep = options.keep ?? LOG_POLICY.keep;
  const maxLineBytes = options.maxLineBytes ?? LOG_POLICY.maxLineBytes;
  const min = LEVELS.indexOf(options.minLevel ?? 'info');
  const now = options.now ?? Date.now;
  let queue: string[] = [];
  let size: number | undefined;
  let chain: Promise<void> = Promise.resolve();
  let scheduled = false;
  let closed = false;
  let dropped = 0;

  const rotate = async (): Promise<void> => {
    for (const { from, to } of rotationPlan(options.path, keep)) {
      await rename(from, to).catch(() => undefined);
    }
    size = 0;
  };

  const drain = async (): Promise<void> => {
    scheduled = false;
    const lines = queue;
    queue = [];
    if (lines.length === 0) return;
    if (size === undefined) size = await stat(options.path).then((s) => s.size).catch(() => 0);
    let batch = '';
    let batchBytes = 0;
    const write = async (): Promise<void> => {
      if (batch === '') return;
      try {
        await appendFile(options.path, batch, { mode: FILE_MODE });
        size = (size ?? 0) + batchBytes;
      } catch {
        dropped += batch.split('\n').length - 1;
      }
      batch = '';
      batchBytes = 0;
    };
    for (const line of lines) {
      const n = utf8Length(line);
      if ((size ?? 0) + batchBytes + n > maxBytes && (size ?? 0) + batchBytes > 0) {
        await write();
        if (keep > 0) await rotate();
      }
      batch += line;
      batchBytes += n;
    }
    await write();
  };

  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    chain = chain.then(drain, drain);
  };

  const log = (level: LogLevel, message: string, data?: unknown): void => {
    if (closed || LEVELS.indexOf(level) < min) return;
    try {
      queue.push(formatLogLine(now(), level, message, data, maxLineBytes));
    } catch {
      dropped++;
      return;
    }
    schedule();
  };

  return {
    log,
    debug: (m, d) => log('debug', m, d),
    info: (m, d) => log('info', m, d),
    warn: (m, d) => log('warn', m, d),
    error: (m, d) => log('error', m, d),
    async flush() {
      schedule();
      await chain;
    },
    async close() {
      schedule();
      await chain;
      closed = true;
    },
    get dropped() {
      return dropped;
    },
  };
}

/** The most a crash line may take in the log (message and stack, after redaction). */
export const CRASH_LINE_MAX_BYTES = 4096;

/**
 * Appends `hub crashed: <message and stack>` to the log synchronously: called from the process's
 * uncaught-exception monitor, where the asynchronous queue would never be written. Redacted and
 * cleaned like every other line, cut to CRASH_LINE_MAX_BYTES. Never throws.
 */
export function writeCrashLineSync(path: string, error: unknown, now: number = Date.now()): void {
  try {
    const what = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
    appendFileSync(path, formatLogLine(now, 'error', `hub crashed: ${what.replace(/\s*\n\s*/g, ' | ')}`, undefined, CRASH_LINE_MAX_BYTES), { mode: FILE_MODE });
  } catch {
    // Nothing is left to report it to.
  }
}
