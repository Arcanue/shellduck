/**
 * Crockford base32: the alphabet for things people read aloud and type (pairing codes, identity
 * fingerprints). Digits and capital letters without I, L, O and U, so nothing looks or sounds like
 * something else; when reading, `O` is taken as `0` and `I` or `L` as `1`, in either case.
 */

/** The 32 symbols, in value order. */
export const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The first `chars` symbols of `bytes` read as a bit string, five bits a symbol. */
export function crockfordEncode(bytes: Uint8Array, chars: number): string {
  if (!Number.isInteger(chars) || chars < 0 || chars * 5 > bytes.length * 8) throw new RangeError('not enough bytes for that many symbols');
  let out = '';
  let buffer = 0;
  let bits = 0;
  let at = 0;
  while (out.length < chars) {
    if (bits < 5) {
      buffer = (buffer << 8) | bytes[at++]!;
      bits += 8;
    }
    out += CROCKFORD_ALPHABET[(buffer >> (bits - 5)) & 31]!;
    bits -= 5;
    buffer &= (1 << bits) - 1;
  }
  return out;
}

/**
 * What a person typed, as canonical symbols: upper case, `O` → `0`, `I` and `L` → `1`, spaces and
 * hyphens dropped. Null when anything else is in it (a `U`, punctuation) or the length is not
 * `chars`.
 */
export function crockfordNormalize(text: string, chars: number): string | null {
  if (text.length > chars * 4 + 16) return null;
  let out = '';
  for (const typed of text) {
    if (typed === ' ' || typed === '-' || typed === '\t') continue;
    // ASCII only: `toUpperCase` on other letters can change their number ("ß" → "SS").
    if (!/^[0-9A-Za-z]$/.test(typed)) return null;
    const ch = typed.toUpperCase();
    const symbol = ch === 'O' ? '0' : ch === 'I' || ch === 'L' ? '1' : ch;
    if (!CROCKFORD_ALPHABET.includes(symbol)) return null;
    out += symbol;
  }
  return out.length === chars ? out : null;
}

/** `symbols` in groups of `size` joined by hyphens ("ABCD-EFGH-JKMN"). */
export function groupSymbols(symbols: string, size: number): string {
  const groups: string[] = [];
  for (let at = 0; at < symbols.length; at += size) groups.push(symbols.slice(at, at + size));
  return groups.join('-');
}
