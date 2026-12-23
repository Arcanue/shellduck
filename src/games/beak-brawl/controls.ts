/**
 * Control schemes: how keys become the one byte of buttons a fighter is given each frame.
 *
 * Two schemes, chosen by what the terminal can report:
 * - **hold** (key-release events, Tier A): a key is down for as long as it is held. Hold a direction
 *   to walk, hold Brace to keep guarding.
 * - **taps** (no release events, Tier B and below): the terminal only says when a key goes down, so
 *   nothing can be held. A direction tap starts walking that way and the same tap again stops; Down
 *   stops too and counts as held for a moment (for Down + Heavy and Down + Special); Up is a jump;
 *   every button is a tap, and Brace is the timed tap.
 *
 * SEAM(engine/input/schemes): the realtime stream brings shared schemes for this (hold, tap, latch,
 * impulse) behind `GameModule.controls`. Until it is merged this file is the whole of it, behind the
 * two small interfaces below; swapping it in means replacing `schemeFor` and deleting the rest.
 */

import type { InputCaps } from '../../engine/contracts/index.js';
import { B_BRACE, B_DOWN, B_HEAVY, B_LEFT, B_LIGHT, B_RIGHT, B_SPECIAL, B_UP, CHORD_EX, CHORD_SUPER, CHORD_THROW } from './data.js';

/** The keys of one player's side of the keyboard, by what they do. */
export const PAD_KEYS = Object.freeze(['up', 'down', 'left', 'right', 'light', 'heavy', 'special', 'brace', 'throw', 'ex', 'super'] as const);
export type PadKey = (typeof PAD_KEYS)[number];

/** The buttons each key stands for: the last three are one key for a two-button press. */
export const PAD_BITS: Readonly<Record<PadKey, number>> = Object.freeze({
  up: B_UP,
  down: B_DOWN,
  left: B_LEFT,
  right: B_RIGHT,
  light: B_LIGHT,
  heavy: B_HEAVY,
  special: B_SPECIAL,
  brace: B_BRACE,
  throw: CHORD_THROW,
  ex: CHORD_EX,
  super: CHORD_SUPER,
});

/** What a scheme may ask about one key, each step. */
export interface PadRead {
  /** The key is down now (real on Tier A, a guess elsewhere). */
  held(key: PadKey): boolean;
  /** The key went down since the previous step. */
  pressed(key: PadKey): boolean;
}

/** What a scheme remembers between steps, per player. */
export interface PadMemo {
  /** Taps: the direction being walked (B_LEFT, B_RIGHT or 0). */
  walk: number;
  /** Taps: frames Down still counts as held, and Up as pressed. */
  downT: number;
  upT: number;
  /** The byte of the previous step, and presses that had to wait a frame to be seen as new. */
  last: number;
  owed: number;
}

export function newPadMemo(): PadMemo {
  return { walk: 0, downT: 0, upT: 0, last: 0, owed: 0 };
}

/** A way of turning keys into buttons. */
export interface ControlScheme {
  readonly id: 'hold' | 'taps';
  readonly name: string;
  /** One line for the menu and the help card. */
  readonly summary: string;
  /** How each thing is done, for the help card. */
  readonly lines: readonly (readonly [what: string, how: string])[];
  /** This step's byte of buttons. */
  sample(read: PadRead, memo: PadMemo): number;
}

const BUTTON_KEYS: readonly PadKey[] = Object.freeze(['light', 'heavy', 'special', 'brace', 'throw', 'ex', 'super']);
const ALL_BUTTONS = B_LIGHT | B_HEAVY | B_SPECIAL | B_BRACE;

/** Frames Down counts as held after a tap, and Up as pressed. */
export const TAP_DOWN_FRAMES = 10;
export const TAP_UP_FRAMES = 2;

/** Left and right together are neither. */
function tidy(byte: number): number {
  return (byte & (B_LEFT | B_RIGHT)) === (B_LEFT | B_RIGHT) ? byte & ~(B_LEFT | B_RIGHT) : byte;
}

export const HOLD_SCHEME: ControlScheme = Object.freeze({
  id: 'hold' as const,
  name: 'Hold',
  summary: 'Hold a direction to walk, hold Brace to keep guarding.',
  lines: Object.freeze([
    ['Walk', 'hold Left or Right'],
    ['Jump', 'Up, with a direction to jump that way'],
    ['Brace', 'hold to guard; just before a hit it is Perfect'],
    ['Special', 'alone, or with Forward, Back or Down held'],
    ['Sweep', 'Down + Heavy'],
  ] as const),
  sample(read: PadRead, memo: PadMemo): number {
    let byte = 0;
    for (const key of PAD_KEYS) {
      // A tap that began and ended between two steps is still one frame of the button.
      if (read.held(key) || read.pressed(key)) byte |= PAD_BITS[key];
    }
    // A button pressed again on the very next step would look held: let go for a frame first.
    let again = 0;
    for (const key of BUTTON_KEYS) if (read.pressed(key)) again |= PAD_BITS[key] & memo.last;
    const owed = memo.owed;
    memo.owed = again;
    byte = tidy((byte & ~again) | owed);
    memo.last = byte;
    return byte;
  },
});

export const TAPS_SCHEME: ControlScheme = Object.freeze({
  id: 'taps' as const,
  name: 'Taps',
  summary: 'No key releases from this terminal: every key is a tap.',
  lines: Object.freeze([
    ['Walk', 'tap Left or Right; the same key or Down stops'],
    ['Jump', 'tap Up; while walking it jumps that way'],
    ['Brace', 'a tap guards a moment; just before a hit: Perfect'],
    ['Special', 'standing: the plain one; walking: Forward or Back'],
    ['Down moves', 'tap Down, then Heavy or Special at once'],
  ] as const),
  sample(read: PadRead, memo: PadMemo): number {
    if (read.pressed('left')) memo.walk = memo.walk === B_LEFT ? 0 : B_LEFT;
    if (read.pressed('right')) memo.walk = memo.walk === B_RIGHT ? 0 : B_RIGHT;
    if (read.pressed('down')) {
      memo.walk = 0;
      memo.downT = TAP_DOWN_FRAMES;
    }
    if (read.pressed('up')) memo.upT = TAP_UP_FRAMES;
    let buttons = 0;
    for (const key of BUTTON_KEYS) if (read.pressed(key)) buttons |= PAD_BITS[key];
    // Standing still to Brace is what a player means by it.
    if ((buttons & B_BRACE) !== 0 && (buttons & B_SPECIAL) === 0) memo.walk = 0;
    // A button pressed on two steps in a row is two presses: the second waits a frame.
    const again = buttons & memo.last & ALL_BUTTONS;
    const owed = memo.owed;
    memo.owed = again;
    let byte = (buttons & ~again) | owed | memo.walk;
    if (memo.downT > 0) {
      memo.downT--;
      byte |= B_DOWN;
    }
    if (memo.upT > 0) {
      memo.upT--;
      byte |= B_UP;
    }
    memo.last = byte;
    return tidy(byte);
  },
});

/** The scheme for a terminal: hold when it reports key releases, taps when it does not. */
export function schemeFor(caps: Pick<InputCaps, 'releaseEvents'>): ControlScheme {
  return caps.releaseEvents ? HOLD_SCHEME : TAPS_SCHEME;
}
