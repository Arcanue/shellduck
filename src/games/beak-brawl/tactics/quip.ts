/**
 * A model's quip in Tactics: one short line in a speech bubble over its fighter. It is decoration
 * only. It lives outside the game's state (a WeakMap keyed by the match's Tactics state), so it never
 * reaches a snapshot, a hash, a replay or a peer, and it can never change the game.
 *
 * SEAM(providers): the provider layer receives `MoveDecision.quip`, cleans it with
 * src/hub/contracts/text.ts `cleanUntrustedText(quip, QUIP_MAX)` and calls `showQuip`. This file
 * filters again on its own (controls, invisible characters, length), because a game module may
 * not import the hub and must not trust its caller with a terminal.
 */

import type { ModeExt } from '../modes.js';

/** Longest quip shown, in code points. */
export const QUIP_MAX = 60;
/** Frames a quip stays up. */
export const QUIP_FRAMES = 240;

export interface Quip {
  readonly seat: number;
  readonly text: string;
  /** The game frame it was shown on (BrawlState `frame`). */
  readonly at: number;
}

const QUIPS = new WeakMap<ModeExt, Quip>();

// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const INVISIBLE = /[\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const LONE_SURROGATE = /[\ud800-\udfff]/gu;

/** The quip as it will be shown: one line, no controls or invisible characters, at most QUIP_MAX. */
export function quipText(raw: string): string {
  const clean = raw.replace(CONTROLS, ' ').replace(INVISIBLE, '').replace(LONE_SURROGATE, '\ufffd').replace(/\s+/g, ' ').trim();
  const cps = Array.from(clean);
  return cps.length <= QUIP_MAX ? clean : `${cps.slice(0, QUIP_MAX - 1).join('')}…`;
}

/** Shows `raw` over `seat`'s fighter from frame `frame` on. An empty quip clears it. */
export function showQuip(ext: ModeExt, seat: number, raw: string, frame: number): void {
  const text = quipText(raw);
  if (text === '' || (seat !== 0 && seat !== 1)) {
    QUIPS.delete(ext);
    return;
  }
  QUIPS.set(ext, { seat, text, at: frame });
}

/** The quip to show at `frame`, if any. */
export function quipAt(ext: ModeExt, frame: number): Quip | undefined {
  const q = QUIPS.get(ext);
  if (q === undefined) return undefined;
  if (frame < q.at || frame - q.at >= QUIP_FRAMES) return undefined;
  return q;
}
