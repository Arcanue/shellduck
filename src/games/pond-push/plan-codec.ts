/**
 * The LAN seam for Pond Push (class B, commit-reveal; synthesis §3.10, report 04 §0.4): a plan's
 * canonical bytes. The net stream's commit-reveal session commits to `SHA-256(round ‖ planBytes ‖
 * nonce)` and later reveals the bytes; the receiving peer decodes them with `decodePlan` (which
 * range-checks everything: peers are untrusted) and applies them as a `{ kind: 'plan', lock: true }`
 * input for that seat. Both peers then resolve the same revealed plans with the same fixed-point
 * physics, so neither has to be authoritative.
 *
 * Format: one byte per duck, in duck order: the direction in the low 4 bits, the power (0–5) in the
 * high 4 bits. A plan for n ducks is n bytes.
 */

import { DIRECTIONS, MAX_POWER } from './physics.js';
import type { Move, Plan } from './module-state.js';

/** A plan as its canonical bytes. */
export function encodePlan(plan: Plan): Uint8Array {
  const out = new Uint8Array(plan.length);
  plan.forEach((m, i) => {
    out[i] = ((Math.max(0, Math.min(MAX_POWER, m.power | 0)) & 0xf) << 4) | (m.dir & (DIRECTIONS - 1));
  });
  return out;
}

/** Bytes back to a plan of `ducks` moves. Throws on a wrong length or an out-of-range power. */
export function decodePlan(bytes: Uint8Array, ducks: number): Move[] {
  if (bytes.length !== ducks) throw new RangeError(`plan: expected ${ducks} bytes, got ${bytes.length}`);
  return Array.from(bytes, (b) => {
    const power = b >> 4;
    if (power > MAX_POWER) throw new RangeError(`plan: power ${power} out of range`);
    return { dir: b & 0xf, power };
  });
}
