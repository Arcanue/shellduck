/**
 * Cleaning untrusted text before it reaches a terminal, a log line or a file name (synthesis §3.12).
 *
 * Session titles, `waitingFor` (which quotes the command a model wants to run), cwd paths, hook
 * payload fields and window titles are attacker-influenced: a prompt pasted from a web page can end
 * up in a title. Everything that shows such text outside the engine Surface (which drops controls and
 * bidi overrides itself) runs it through `cleanUntrustedText` first: `sudocade status`, `sudocade open`'s
 * one line, logs, IPC replies.
 *
 * Rules:
 * - C0/C1 controls, DEL and the line/paragraph separators become spaces (no escape sequence, no
 *   newline can get through, so a title cannot fake a second status line).
 * - Invisible characters are removed: bidi embeddings, overrides and isolates (the "Trojan Source"
 *   set), zero-width space, word joiner and friends, BOM, and Unicode tag characters (used to smuggle
 *   hidden ASCII). ZWJ and ZWNJ stay: emoji sequences and some scripts need them.
 * - A lone surrogate becomes U+FFFD.
 * - The result is trimmed and cut to `max` code points (never inside a surrogate pair), with '…'.
 */

/** Controls and separators that become a space. */
// eslint-disable-next-line no-control-regex
const TO_SPACE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
/** Invisible formatting characters that are removed. */
const INVISIBLE = /[\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
/** Lone surrogates (with the `u` flag a valid pair is one code point and never matches). */
const LONE_SURROGATE = /[\ud800-\udfff]/gu;

/** Cuts `text` to at most `max` code points, ending in '…' when it was longer. */
export function cutCodePoints(text: string, max: number): string {
  const limit = Math.max(0, Math.floor(max));
  // Fast path: UTF-16 length bounds the code point count from above.
  if (text.length <= limit) return text;
  const cps = Array.from(text);
  if (cps.length <= limit) return text;
  return limit === 0 ? '' : `${cps.slice(0, limit - 1).join('')}…`;
}

/**
 * Untrusted text made safe to print: controls become spaces, invisible characters go, lone
 * surrogates become U+FFFD, then it is trimmed and capped at `max` code points.
 */
export function cleanUntrustedText(text: string, max: number): string {
  const clean = text.replace(TO_SPACE, ' ').replace(INVISIBLE, '').replace(LONE_SURROGATE, '\ufffd').trim();
  return cutCodePoints(clean, max);
}

/**
 * True when `value` may be passed as one argument to another program (after a fixed option, never as
 * the program itself): non-empty, at most `max` characters, no controls, and **not starting with
 * '-'**, so an untrusted value can never be read as an option (`tmux select-pane -t <value>`).
 */
export function isSafeArgValue(value: string, max = 512): boolean {
  // eslint-disable-next-line no-control-regex
  return value.length > 0 && value.length <= max && !value.startsWith('-') && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
}

/** Escapes `text` for use as a literal inside a regular expression (compositor `title:` selectors). */
export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}
