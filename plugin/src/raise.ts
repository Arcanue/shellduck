/**
 * Raise requests (contracts/raise.ts): when the person jumps to this session from the hub and no
 * window adapter can raise its tab precisely, the hub leaves `<home>/run/raise/claude-<id>.json`.
 * The mod checks for its own file every RAISE_POLL_MS, deletes it first, and shows its text as a
 * native notification from this session's terminal; clicking it focuses the exact tab in Ghostty,
 * iTerm2 and kitty. A request carries no command: the mod only shows the text.
 */

import type { ModIo, Timer } from './api.js';
import { parseRaiseRequest, RAISE_POLL_MS, raiseRequestFileName } from './contracts.js';
import { inDir, type ModHome } from './home.js';

/** The notification title. */
export const RAISE_TITLE = 'Ducky Games';

/** Checks once for this session's raise request; true when a notification was sent. */
export async function checkRaise(io: ModIo, home: ModHome, id: string | undefined): Promise<boolean> {
  const name = id !== undefined ? raiseRequestFileName('claude', id) : undefined;
  if (id === undefined || name === undefined) return false;
  const path = inDir(home, home.raise, name);
  if (!(await io.exists(path).catch(() => false))) return false;
  const text = await io.read(path).catch(() => undefined);
  // Delete first, so a request is shown at most once even if notify hangs or the mod reloads.
  await io.remove(path).catch(() => undefined);
  if (text === undefined || text.length > 4096) return false;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return false;
  }
  const request = parseRaiseRequest(value, await io.now(), { agent: 'claude', id });
  if (request === undefined) return false;
  await io.notify(request.text, RAISE_TITLE).catch(() => undefined);
  return true;
}

/** Starts the watcher; `currentId` is read on every tick (the id changes on /clear). */
export function startRaiseWatcher(io: ModIo, home: ModHome, currentId: () => string | undefined): Timer {
  let busy = false;
  return io.every(RAISE_POLL_MS, () => {
    if (busy) return;
    busy = true;
    void checkRaise(io, home, currentId())
      .catch(() => false)
      .finally(() => {
        busy = false;
      });
  });
}
