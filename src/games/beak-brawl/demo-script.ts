/**
 * What a picker preview plays: who fights, and the scripted opening of the first match.
 *
 * A preview is bots in both seats. The first seconds are scripted so the preview always opens on
 * the same readable exchange (Quill throws a crumb, Bruna walks through it in armour and knocks him
 * down, and his Updraft on the way up beats her next swing for a counter hit); after that the bots
 * play on. The script is buttons at
 * frames of the fight, nothing else, so it is as deterministic as any replay.
 */

import { B_DOWN, B_HEAVY, B_LEFT, B_SPECIAL, INTRO_FRAMES } from './data.js';

/** The bots' level in a preview: Normal moves enough to read and little enough to stay cheap. */
export const DEMO_LEVEL = 1;

/** Fighters and stage of each preview match, in turn: `[seat 0, seat 1, stage]`. */
export const DEMO_PAIRS: readonly (readonly [number, number, number])[] = Object.freeze([
  [0, 1, 0],
  [2, 3, 1],
  [3, 0, 0],
  [1, 2, 1],
] as const);

/** The pairing of a preview's `match`-th match (from 1) for a demo seed. */
export function demoPair(seed: number, matches: number): readonly [number, number, number] {
  return DEMO_PAIRS[(seed + matches) % DEMO_PAIRS.length]!;
}

/** One scripted press: from a frame of the fight, for some frames, these buttons. */
type Press = readonly [from: number, frames: number, buttons: number];

/** Frames after the round opens (the intro is INTRO_FRAMES long). */
const T0 = INTRO_FRAMES;

/**
 * Quill throws a crumb; Bruna's Belly Bounce walks through it in armour and knocks him down; she
 * steps in with a Haymaker for when he gets up, and his Updraft goes through it: a counter hit.
 */
const SCRIPT_0: readonly Press[] = Object.freeze([
  [T0 + 10, 2, B_SPECIAL],
  [T0 + 115, 2, B_SPECIAL | B_DOWN],
] as const);
/** Seat 1 faces left, so Left is forward. */
const SCRIPT_1: readonly Press[] = Object.freeze([
  [T0 + 20, 2, B_SPECIAL],
  [T0 + 78, 30, B_LEFT],
  [T0 + 108, 2, B_HEAVY],
] as const);

/** The bots take over at this frame of the fight. */
export const DEMO_SCRIPT_END = T0 + 150;

/** True for the match the script belongs to: the first of a preview that opens on Quill and Bruna. */
export function demoScripted(seed: number, matches: number): boolean {
  if (matches !== 1) return false;
  const pair = demoPair(seed, 0);
  return pair[0] === 0 && pair[1] === 1;
}

/** The buttons a preview's seat is given at a frame of its fight: scripted, or the bot's own. */
export function demoButtons(seed: number, matches: number, frame: number, seat: number, bot: number): number {
  if (frame >= DEMO_SCRIPT_END || !demoScripted(seed, matches)) return bot;
  for (const [from, frames, buttons] of seat === 0 ? SCRIPT_0 : SCRIPT_1) if (frame >= from && frame < from + frames) return buttons;
  return 0;
}
