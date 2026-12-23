/**
 * Byte-level UTF-8 helpers for the stdin decoder.
 *
 * The decoder works on bytes rather than strings because escape sequences, pastes and text can all
 * be split across stdin chunks at any byte offset; decoding chunk by chunk with a TextDecoder would
 * turn a split character into U+FFFD and lose the boundary between text and the next sequence.
 */

/** Result of decoding one code point. */
export type Utf8Result =
  | { readonly kind: 'ok'; readonly cp: number; readonly length: number }
  /** The buffer ends inside a valid-so-far sequence: wait for more bytes. */
  | { readonly kind: 'incomplete' }
  /** Not valid UTF-8 at this byte (stray continuation, overlong form, surrogate, > U+10FFFF). */
  | { readonly kind: 'invalid' };

const INCOMPLETE: Utf8Result = Object.freeze({ kind: 'incomplete' });
const INVALID: Utf8Result = Object.freeze({ kind: 'invalid' });

/**
 * Decodes the code point starting at `buf[i]` (which must be < `end`). Strict: overlong encodings,
 * UTF-16 surrogates and values above U+10FFFF are invalid, as in the WHATWG decoder, so a malicious
 * or corrupted byte stream can never smuggle an ESC or a control character through as "text".
 */
export function decodeUtf8At(buf: Uint8Array, i: number, end: number): Utf8Result {
  const b0 = buf[i]!;
  if (b0 < 0x80) return { kind: 'ok', cp: b0, length: 1 };
  let length: number;
  let lower = 0x80;
  let upper = 0xbf;
  let cp: number;
  if (b0 >= 0xc2 && b0 <= 0xdf) {
    length = 2;
    cp = b0 & 0x1f;
  } else if (b0 >= 0xe0 && b0 <= 0xef) {
    length = 3;
    cp = b0 & 0x0f;
    if (b0 === 0xe0) lower = 0xa0;
    if (b0 === 0xed) upper = 0x9f;
  } else if (b0 >= 0xf0 && b0 <= 0xf4) {
    length = 4;
    cp = b0 & 0x07;
    if (b0 === 0xf0) lower = 0x90;
    if (b0 === 0xf4) upper = 0x8f;
  } else {
    return INVALID;
  }
  for (let k = 1; k < length; k++) {
    if (i + k >= end) return INCOMPLETE;
    const b = buf[i + k]!;
    if (b < lower || b > upper) return INVALID;
    lower = 0x80;
    upper = 0xbf;
    cp = (cp << 6) | (b & 0x3f);
  }
  return { kind: 'ok', cp, length };
}

const decoder = new TextDecoder('utf-8');

/** Decodes a byte range leniently (invalid bytes become U+FFFD): for reply payloads and pastes. */
export function bytesToString(buf: Uint8Array, start = 0, end = buf.length): string {
  return decoder.decode(buf.subarray(start, end));
}

/**
 * Length of the longest prefix of `buf` that does not end inside a multi-byte sequence. Used when a
 * paste is cut at the size cap, so the cut never leaves half a character behind.
 */
export function codePointBoundary(buf: Uint8Array): number {
  const n = buf.length;
  // Walk back over at most three continuation bytes to the lead byte of the last sequence.
  let i = n - 1;
  while (i >= 0 && i > n - 4 && (buf[i]! & 0xc0) === 0x80) i--;
  if (i < 0) return 0;
  const lead = buf[i]!;
  const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return i + need <= n ? n : i;
}

/** True for C0, DEL and C1 controls: never part of a KeyEvent's text. */
export function isControlCodePoint(cp: number): boolean {
  return cp < 0x20 || (cp >= 0x7f && cp <= 0x9f);
}

/** Drops control characters (C0, DEL, C1) from text a terminal reported. */
export function stripControlChars(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
}

type Segmenter = { segment(input: string): Iterable<{ segment: string }> };

let graphemeSegmenter: Segmenter | null | undefined;

/**
 * Splits text into grapheme clusters, so an emoji with a skin tone or a ZWJ family typed through an
 * emoji picker or an IME arrives as one text event, not as fragments a text field could cut apart.
 * Falls back to code points on runtimes without `Intl.Segmenter` (small-icu builds).
 */
export function graphemes(text: string): string[] {
  if (graphemeSegmenter === undefined) {
    const Ctor = (Intl as unknown as { Segmenter?: new (locale?: string, options?: { granularity: 'grapheme' }) => Segmenter }).Segmenter;
    graphemeSegmenter = Ctor ? new Ctor(undefined, { granularity: 'grapheme' }) : null;
  }
  if (graphemeSegmenter === null) return [...text];
  const out: string[] = [];
  for (const s of graphemeSegmenter.segment(text)) out.push(s.segment);
  return out;
}
