/**
 * Raise requests: how the hub asks an agent session to raise itself, the 'session' layer of the jump
 * chain (windows.ts; research 07 §6.4: "a notification from the target's own surface").
 *
 * The Claude mod has no sockets and no Node (only `$.fs`, `$.clock`, `$.ui.notify`), so the request is
 * a file:
 * - The hub (the 'session' layer adapter in `src/hub/windows`) writes
 *   `run/raise/<agent>-<id>.json` atomically (home.ts AtomicWriter) with a fresh nonce, and reports
 *   `FocusResult { ok: true, precision: 'none', notified: true }`.
 * - The mod of that session checks for its own file every RAISE_POLL_MS. When it finds a valid,
 *   unexpired request (`parseRaiseRequest`) it deletes the file first, then calls `$.ui.notify(text)`
 *   from its own terminal. Clicking that notification focuses the exact tab in Ghostty, iTerm2 and
 *   kitty, with no permission prompt.
 * - A request carries no command and the mod runs nothing because of it: it only shows the text.
 *   The hub sends one only on a user action (a jump), never because a session changed state.
 * - Requests older than RAISE_REQUEST_TTL_MS are ignored by the mod and deleted by the hub.
 *
 * Only agents with an in-process integration can answer (Claude's mod today); the adapter matches
 * only sessions whose record came from such a writer (source 'mod').
 */

import { cleanUntrustedText } from './text.js';
import { isSafeAgentId, isSafeSessionId, sessionKey, type AgentId } from './sessions.js';

/** Schema version of a raise request. */
export const RAISE_REQUEST_VERSION = 1;
/** How often the mod checks for its request file (one stat per tick). */
export const RAISE_POLL_MS = 1_000;
/** A request older than this is stale: the user has moved on. */
export const RAISE_REQUEST_TTL_MS = 15_000;
/** Longest notification text. */
export const RAISE_TEXT_MAX = 120;
/** The text when the hub gives none. */
export const DEFAULT_RAISE_TEXT = 'Ducky Games: this session needs you. Click to switch here.';

/** `run/raise/<agent>-<id>.json`. */
export interface RaiseRequest {
  readonly v: 1;
  readonly agent: AgentId;
  readonly id: string;
  /** Epoch ms when the hub wrote it. */
  readonly at: number;
  /** Random per request (1–32 lowercase hex or alphanumerics), so a re-sent jump is a new request. */
  readonly nonce: string;
  /** What the notification says (cleaned, at most RAISE_TEXT_MAX). */
  readonly text: string;
}

/** The request file name for a session, or undefined when agent or id is not file-safe. */
export function raiseRequestFileName(agent: AgentId, id: string): string | undefined {
  return isSafeAgentId(agent) && isSafeSessionId(id) ? `${sessionKey(agent, id)}.json` : undefined;
}

/** A request (text cleaned and capped). */
export function makeRaiseRequest(agent: AgentId, id: string, at: number, nonce: string, text: string = DEFAULT_RAISE_TEXT): RaiseRequest {
  return { v: 1, agent, id, at, nonce: nonce.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32) || '0', text: cleanUntrustedText(text, RAISE_TEXT_MAX) || DEFAULT_RAISE_TEXT };
}

/**
 * Validates a request read from disk (untrusted) for the session `expect`, at time `now`. Undefined
 * when it is malformed, for another session, from the future (more than a minute) or expired.
 */
export function parseRaiseRequest(input: unknown, now: number, expect?: { readonly agent: AgentId; readonly id: string }): RaiseRequest | undefined {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const o = input as Record<string, unknown>;
  if (o.v !== RAISE_REQUEST_VERSION) return undefined;
  if (typeof o.agent !== 'string' || !isSafeAgentId(o.agent) || typeof o.id !== 'string' || !isSafeSessionId(o.id)) return undefined;
  if (expect !== undefined && (o.agent !== expect.agent || o.id !== expect.id)) return undefined;
  if (typeof o.at !== 'number' || !Number.isFinite(o.at)) return undefined;
  if (now - o.at > RAISE_REQUEST_TTL_MS || o.at - now > 60_000) return undefined;
  if (typeof o.nonce !== 'string' || !/^[a-z0-9]{1,32}$/.test(o.nonce)) return undefined;
  const text = typeof o.text === 'string' ? cleanUntrustedText(o.text, RAISE_TEXT_MAX) : '';
  return { v: 1, agent: o.agent, id: o.id, at: o.at, nonce: o.nonce, text: text === '' ? DEFAULT_RAISE_TEXT : text };
}
