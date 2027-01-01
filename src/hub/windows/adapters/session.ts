/**
 * The 'session' layer: ask the agent session to raise itself (research 07 §6.4, raise.ts). The hub
 * writes `run/raise/<agent>-<id>.json` atomically; the Claude mod of that session polls it every
 * second, deletes it and posts `$.ui.notify` from its own terminal, whose click focuses the exact tab
 * in Ghostty, iTerm2 and kitty with no permission prompt. The request carries no command.
 *
 * Only sessions with an in-process integration can answer (Claude's mod today), so the adapter
 * matches Claude sessions whose record came from the mod (or whose source is unknown).
 */

import { readdir, readFile, stat, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import {
  makeRaiseRequest,
  parseRaiseRequest,
  raiseRequestFileName,
  TEMP_FILE_PATTERN,
  type AtomicWriter,
} from '../../contracts/index.js';
import { extrasOf, failed, type SudocadeWindowAdapter } from '../types.js';

/** Agents whose integration answers raise requests. */
export const RAISE_AGENTS: readonly string[] = Object.freeze(['claude']);

/** What the session adapter needs. */
export interface SessionRaiseOptions {
  /** `SudocadePaths.raise` (`<home>/run/raise`). */
  readonly dir: string;
  readonly writer: AtomicWriter;
  /** A fresh nonce per request (default: 8 random bytes, hex). */
  readonly nonce?: () => string;
  /** The notification text (default DEFAULT_RAISE_TEXT). */
  readonly text?: string;
}

/** The 'claude-notify' adapter. */
export function createSessionRaiseAdapter(options: SessionRaiseOptions): SudocadeWindowAdapter {
  const nonce = options.nonce ?? (() => randomBytes(8).toString('hex'));
  return {
    id: 'claude-notify',
    label: 'Ask the session to post a notification',
    layer: 'session',
    order: 10,
    async detect() {
      return { available: true };
    },
    matches(target) {
      const source = extrasOf(target).source;
      return RAISE_AGENTS.includes(target.agent) && (source === undefined || source === 'mod') && raiseRequestFileName(target.agent, target.id) !== undefined;
    },
    async focusTarget(target, ctx) {
      const name = raiseRequestFileName(target.agent, target.id);
      if (name === undefined) return failed('unsafe session id');
      const request = makeRaiseRequest(target.agent, target.id, ctx.now(), nonce(), options.text);
      try {
        await options.writer.writeJson(join(options.dir, name), request);
      } catch (error) {
        return failed(`could not write the raise request: ${(error as Error)?.message ?? 'error'}`);
      }
      return { ok: true, precision: 'none', notified: true, stop: false, detail: 'asked the session to post a notification from its tab' };
    },
  };
}

/** Temp files of an atomic write younger than this may still be in use. */
const TEMP_GRACE_MS = 60_000;

/**
 * Deletes raise requests the mods never picked up (expired per RAISE_REQUEST_TTL_MS or unreadable)
 * and temp files left by an interrupted write (older than a minute). The hub calls it on start and
 * now and then. Returns how many files it removed.
 */
export async function pruneRaiseRequests(dir: string, now: number): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    const path = join(dir, name);
    let stale = false;
    if (TEMP_FILE_PATTERN.test(name)) {
      try {
        stale = now - (await stat(path)).mtimeMs > TEMP_GRACE_MS;
      } catch {
        stale = false;
      }
    } else if (name.endsWith('.json')) {
      try {
        const parsed = parseRaiseRequest(JSON.parse(await readFile(path, 'utf8')), now);
        stale = parsed === undefined;
      } catch {
        stale = true;
      }
    }
    if (!stale) continue;
    try {
      await unlink(path);
      removed++;
    } catch {
      // Someone else (the mod) removed it first.
    }
  }
  return removed;
}
