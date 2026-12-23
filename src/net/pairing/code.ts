/**
 * The pairing code: six Crockford base32 symbols (30 bits), shown as "7K2-M9Q", read aloud or typed.
 *
 * Six symbols is short enough to say in one breath and long enough only because the exchange behind
 * it (pake.ts) gives an attacker one guess per attempt and the host allows few attempts (host.ts):
 * a guess is right with probability 1 in 2³⁰, about one in a billion. The code itself is never sent,
 * in any form an attacker could test guesses against.
 *
 * The alphabet has no I, L, O or U; typing accepts either case, `O` for `0`, `I` or `L` for `1`,
 * and spaces or hyphens anywhere.
 */

import { crockfordEncode, crockfordNormalize, groupSymbols } from '../crypto/crockford.js';
import { systemRandom, type RandomSource } from '../crypto/primitives.js';

/** Symbols in a pairing code. */
export const PAIRING_CODE_SYMBOLS = 6;
/** Bits of secret in a pairing code. */
export const PAIRING_CODE_BITS = PAIRING_CODE_SYMBOLS * 5;

/** A fresh code in canonical form ("7K2M9Q"): 30 uniform bits from `random`. */
export function generatePairingCode(random: RandomSource = systemRandom): string {
  return crockfordEncode(random(4), PAIRING_CODE_SYMBOLS);
}

/** What a person typed as a canonical code, or null when it cannot be one. */
export function normalizePairingCode(text: string): string | null {
  return crockfordNormalize(text, PAIRING_CODE_SYMBOLS);
}

/** A canonical code as shown to people: "7K2-M9Q". */
export function formatPairingCode(code: string): string {
  return groupSymbols(code, PAIRING_CODE_SYMBOLS / 2);
}
