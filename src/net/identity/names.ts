/**
 * Names that come from another computer. A peer's display name is attacker-chosen text that will be
 * drawn in a terminal, written to `friends.json` and possibly logged, so nothing keeps the bytes a
 * peer sent: `cleanPeerName` runs on every name on its way in (pairing, the lobby, loading the
 * friends file) and its result is the only form that is stored or shown.
 *
 * On top of `cleanUntrustedText` (src/hub/contracts/text.ts: C0 and C1 controls, DEL and line
 * separators become spaces, so no escape sequence survives; bidi overrides, zero-width and tag
 * characters are removed; lone surrogates become U+FFFD) it:
 * - bounds the work first (a megabyte "name" is cut before anything scans it);
 * - decodes bytes leniently (invalid UTF-8 becomes U+FFFD, never an exception);
 * - collapses every run of white space to one space;
 * - keeps at most two combining marks in a row, so a "zalgo" name cannot grow into the rows above
 *   and below it;
 * - caps the result at `PEER_NAME_MAX` code points (24), which also fits the 96 bytes a name has on
 *   the wire;
 * - falls back to a neutral name when nothing visible is left.
 *
 * What it does not do: stop look-alike names. Two friends may both call themselves "Sam", and
 * Cyrillic "а" looks like Latin "a". The friends list shows the fingerprint beside the name for
 * that reason.
 *
 * Per synthesis §3.6 and §3.12, a peer's name never goes into a model prompt, cleaned or not.
 */

import { cleanUntrustedText, cutCodePoints } from '../../hub/contracts/text.js';
import { utf8, utf8Lenient } from '../crypto/bytes.js';

/** Longest name shown or stored, in code points. */
export const PEER_NAME_MAX = 24;
/** Bytes a name may take on the wire (24 code points of at most 4 bytes). */
export const PEER_NAME_WIRE_BYTES = 96;
/** What a peer with no usable name is called. */
export const PEER_NAME_FALLBACK = 'Mystery Duck';

/** Input beyond this many UTF-16 units is dropped before cleaning. */
const INPUT_UNITS_MAX = 512;
const WHITE_SPACE = /\s+/gu;
const MARK_RUN = /(\p{M}{2})\p{M}+/gu;
/**
 * Characters that draw nothing on their own: white space, format characters (joiners, soft hyphen),
 * variation selectors, combining marks, and the blank "letters" (braille blank, Hangul fillers).
 */
const NOTHING_VISIBLE = /^[\s\p{Cf}\p{M}\ufe00-\ufe0f\u2800\u3164\u115f\u1160\uffa0]*$/u;

/**
 * A peer-supplied name made safe to show and store: at most `PEER_NAME_MAX` code points, no control
 * or invisible characters, never empty (`fallback` when nothing visible is left).
 */
export function cleanPeerName(raw: string | Uint8Array, fallback: string = PEER_NAME_FALLBACK): string {
  const text = typeof raw === 'string' ? raw.slice(0, INPUT_UNITS_MAX) : utf8Lenient(raw.subarray(0, INPUT_UNITS_MAX));
  const clean = cleanUntrustedText(text, INPUT_UNITS_MAX).replace(WHITE_SPACE, ' ').replace(MARK_RUN, '$1').trim();
  const cut = cutCodePoints(clean, PEER_NAME_MAX).trim();
  return NOTHING_VISIBLE.test(cut) ? fallback : cut;
}

/** The bytes of our own name for the wire: cleaned like a peer's, so it always fits. */
export function encodePeerName(name: string): Uint8Array {
  const bytes = utf8(cleanPeerName(name));
  // 24 code points are at most 96 bytes; this guards the invariant rather than a real case.
  return bytes.length <= PEER_NAME_WIRE_BYTES ? bytes : utf8(PEER_NAME_FALLBACK);
}
