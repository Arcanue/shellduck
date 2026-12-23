/**
 * Wake Riders' input: one small integer per seat per step, and its three-byte encoding.
 *
 * Rollback and replays want inputs that are tiny, fixed-size and exact, so an input is a bit mask:
 *
 *   bits 0–3    directions tapped this step (up, right, down, left): absolute steering and the menus
 *   bits 4–5    relative steering held this step (left, right): the step turns on the rising edge
 *   bit  6      relative mode: the steering bits steer, the direction bits do not
 *   bit  7      boost tapped (a short burst); confirms on cards
 *   bit  8      boost held (or the cruise throttle is open)
 *   bit  9      go (Enter): confirms on cards
 *   bit  10     pause
 *   bit  11     a click somewhere in the view (resume, next round)
 *   bits 12–16  the setup card's control under that click (SETUP_*), 0 for none
 *   bits 17–18  the match-end card's button under that click (END_*), 0 for none
 *
 * Clicks are resolved to card controls on the input side (the card layouts depend on the window,
 * the simulation must not), so the step only ever sees which control was meant.
 */

import type { InputCodec } from '../../engine/contracts/index.js';

/** One step's input for one seat (see the file comment). 0 is "nothing". */
export type WakeInput = number;

export const IN_UP = 1 << 0;
export const IN_RIGHT = 1 << 1;
export const IN_DOWN = 1 << 2;
export const IN_LEFT = 1 << 3;
export const IN_DIRS = IN_UP | IN_RIGHT | IN_DOWN | IN_LEFT;
export const IN_STEER_LEFT = 1 << 4;
export const IN_STEER_RIGHT = 1 << 5;
export const IN_REL = 1 << 6;
export const IN_BOOST = 1 << 7;
export const IN_HOLD = 1 << 8;
export const IN_GO = 1 << 9;
export const IN_PAUSE = 1 << 10;
export const IN_CLICK = 1 << 11;
/** Every bit a key or a click sets (the card commands above them ride on a click). */
export const IN_KEYS = (1 << 12) - 1;
const SETUP_SHIFT = 12;
const SETUP_MASK = 0x1f;
const END_SHIFT = 17;
const END_MASK = 0x3;
/** Bits an input may use. */
export const IN_ALL = (1 << 19) - 1;

/** The direction bit of heading 0–3 (up, right, down, left). */
export const DIR_BIT: readonly number[] = Object.freeze([IN_UP, IN_RIGHT, IN_DOWN, IN_LEFT]);

/** Controls of the setup card. Frozen numbers: they travel in inputs and replays. */
export const SETUP_RIVALS = 1; // 1..3: one to three rivals
export const SETUP_SKILL = 4; // 4..6: easy, normal, hard
export const SETUP_TOUR = 7; // a different pond every round
export const SETUP_POND = 8; // 8..12: one pond (arena index 0..4)
export const SETUP_TARGET = 13; // 13..15: first to 2, 3, 5
export const SETUP_START = 16;
export const SETUP_MAX = 16;

/** Buttons of the match-end card. */
export const END_AGAIN = 1;
export const END_SETUP = 2;
export const END_MAX = 2;

/** The setup control an input carries (0: none). */
export function setupCommand(input: WakeInput): number {
  return (input >>> SETUP_SHIFT) & SETUP_MASK;
}

/** The match-end button an input carries (0: none). */
export function endCommand(input: WakeInput): number {
  return (input >>> END_SHIFT) & END_MASK;
}

/** `input` with a click on setup control `command`. */
export function withSetupCommand(input: WakeInput, command: number): WakeInput {
  return (input & ~(SETUP_MASK << SETUP_SHIFT)) | IN_CLICK | ((command & SETUP_MASK) << SETUP_SHIFT);
}

/** `input` with a click on match-end button `command`. */
export function withEndCommand(input: WakeInput, command: number): WakeInput {
  return (input & ~(END_MASK << END_SHIFT)) | IN_CLICK | ((command & END_MASK) << END_SHIFT);
}

/** True when `value` is a well-formed input (replays, saves and peers are untrusted). */
export function isWakeInput(value: unknown): value is WakeInput {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > IN_ALL) return false;
  if ((value & IN_STEER_LEFT) !== 0 && (value & IN_STEER_RIGHT) !== 0) return false;
  return setupCommand(value) <= SETUP_MAX && endCommand(value) <= END_MAX;
}

/** Bytes per encoded input. */
export const INPUT_BYTES = 3;

/** `GameModule.codec`: three bytes, little-endian, every field range-checked on the way in. */
export const WAKE_CODEC: InputCodec<WakeInput> = Object.freeze({
  size: INPUT_BYTES,
  neutral: 0,
  encode(input: WakeInput, out: DataView, offset: number): number {
    const v = isWakeInput(input) ? input : 0;
    out.setUint8(offset, v & 0xff);
    out.setUint8(offset + 1, (v >>> 8) & 0xff);
    out.setUint8(offset + 2, (v >>> 16) & 0xff);
    return INPUT_BYTES;
  },
  decode(src: DataView, offset: number): { readonly input: WakeInput; readonly size: number } {
    if (offset < 0 || offset + INPUT_BYTES > src.byteLength) throw new RangeError('wake-riders input: truncated');
    const v = src.getUint8(offset) | (src.getUint8(offset + 1) << 8) | (src.getUint8(offset + 2) << 16);
    if (!isWakeInput(v)) throw new RangeError(`wake-riders input: bad value ${v}`);
    return { input: v, size: INPUT_BYTES };
  },
});
