/**
 * Beak Brawl's keys, and how they become the one number a step is given per seat.
 *
 * An input is a number: the player's byte of buttons, a second byte for a second player on the same
 * keyboard, and at most one command with its argument (a click, a menu move, pause):
 *
 *   input = buttons | buttons2 << 8 | (command + argument × 32) × 65536
 *
 * Everything a step needs from outside rides in it, the size of the seat's view and what its
 * terminal can do included, so the menus hit-test clicks inside the simulation and two machines
 * agree on every frame. `input()` only notes what happened; `sample()` hands out one input per step.
 *
 * Two sides of the keyboard: W A S D with F G H T (and R Y V for the two-button presses), and the
 * arrows with J K L I (and U O M). One player may use either or both (no couch mode: DECISIONS O5).
 */

import type { ActionId, Binding, ActionSpec, Chord, InputCodec, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { PAD_KEYS, newPadMemo, schemeFor, type PadKey, type PadMemo } from './controls.js';
import { BEAK_BRAWL_ID } from './meta.js';

// ─── The input number ────────────────────────────────────────────────────────────────────────────

export type BrawlInput = number;

export const Cmd = Object.freeze({
  NONE: 0,
  /** Argument: width | height << 12, in cells. */
  VIEW: 1,
  /** Argument: bit 0 key releases are reported, bit 1 the mouse is. */
  CAPS: 2,
  /** Argument: x | y << 12, in cells of the seat's view. */
  CLICK: 3,
  HOVER: 4,
  PAUSE: 5,
  /** Argument: 0 for the key, BACK_CLICK for the right mouse button. */
  BACK: 6,
  /** Argument: which side's Light button (0 or 1) chose, CONFIRM_KEY for Enter, or CONFIRM_SPACE. */
  CONFIRM: 7,
  HELP: 8,
  /** Argument: direction (0 up, 1 down, 2 left, 3 right) | side << 2. */
  NAV: 9,
  /** Tactics: a pick. Argument: the option (0..7) | tactics/mode.ts `TacticArg` flags. */
  TACTIC: 10,
} as const);
export const CMD_COUNT = 11;
/** The argument of `Cmd.CONFIRM` from Enter or the keypad Enter, and from Space (the Light buttons send 0 or 1). */
export const CONFIRM_KEY = 2;
export const CONFIRM_SPACE = 3;
/** The argument of `Cmd.BACK` from the right mouse button (Backspace sends 0). */
export const BACK_CLICK = 1;

/** Largest argument (a view of 4095 × 4095 cells). */
export const ARG_MAX = 0xffffff;
export const VIEW_MAX = 0xfff;

export function packInput(buttons: number, buttons2 = 0, cmd = 0, arg = 0): BrawlInput {
  return (buttons & 0xff) + (buttons2 & 0xff) * 256 + (cmd + arg * 32) * 65536;
}
export function buttonsOfInput(input: BrawlInput): number {
  return input & 0xff;
}
export function buttons2OfInput(input: BrawlInput): number {
  return (input >>> 8) & 0xff;
}
export function cmdOfInput(input: BrawlInput): number {
  return Math.trunc(input / 65536) % 32;
}
export function argOfInput(input: BrawlInput): number {
  return Math.trunc(input / (65536 * 32));
}
export function packXY(x: number, y: number): number {
  return Math.max(0, Math.min(VIEW_MAX, x)) + Math.max(0, Math.min(VIEW_MAX, y)) * 4096;
}

/** True for a number `packInput` could have made. */
export function isBrawlInput(value: unknown): value is BrawlInput {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return false;
  return cmdOfInput(value) < CMD_COUNT && argOfInput(value) <= ARG_MAX;
}

/** Six bytes: buttons, buttons of the second side, command, and a 24-bit argument. */
export const BRAWL_CODEC: InputCodec<BrawlInput> = Object.freeze({
  size: 6,
  neutral: 0,
  encode(input: BrawlInput, out: DataView, offset: number): number {
    const arg = argOfInput(input);
    out.setUint8(offset, buttonsOfInput(input));
    out.setUint8(offset + 1, buttons2OfInput(input));
    out.setUint8(offset + 2, cmdOfInput(input));
    out.setUint8(offset + 3, arg & 0xff);
    out.setUint8(offset + 4, (arg >>> 8) & 0xff);
    out.setUint8(offset + 5, (arg >>> 16) & 0xff);
    return 6;
  },
  decode(src: DataView, offset: number): { readonly input: BrawlInput; readonly size: number } {
    if (offset < 0 || offset + 6 > src.byteLength) throw new RangeError('beak-brawl input: truncated');
    const cmd = src.getUint8(offset + 2);
    if (cmd >= CMD_COUNT) throw new RangeError(`beak-brawl input: unknown command ${cmd}`);
    const arg = src.getUint8(offset + 3) | (src.getUint8(offset + 4) << 8) | (src.getUint8(offset + 5) << 16);
    return { input: packInput(src.getUint8(offset), src.getUint8(offset + 1), cmd, arg), size: 6 };
  },
});

// ─── Actions and keys ────────────────────────────────────────────────────────────────────────────

const id = (name: string): ActionId => `${BEAK_BRAWL_ID}.${name}`;
/** The action of a pad key on one side of the keyboard (0: W A S D, 1: the arrows). */
export function padAction(side: number, key: PadKey): ActionId {
  return id(`${side === 0 ? 'a' : 'b'}.${key}`);
}
export const ACTION_CONFIRM = id('confirm');
export const ACTION_BACK = id('back');
export const ACTION_PAUSE = id('pause');
export const ACTION_HELP = id('help');
export const ACTION_POINT = id('point');
/** Tactics: pick option 1..8 by its number. */
export const ACTION_TACTICS: readonly ActionId[] = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8].map((n) => id(`tactic.${n}`)));
/** The quit key: the host's own id, resolved by the host before `input()`. */
export const ACTION_QUIT: ActionId = 'game.quit';

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const key = (spec: string): Chord => parseChord(spec);

/** The keys of each side, by pad key. */
export const SIDE_KEYS: readonly Readonly<Record<PadKey, string>>[] = Object.freeze([
  Object.freeze({ up: 'w', down: 's', left: 'a', right: 'd', light: 'f', heavy: 'g', special: 'h', brace: 't', throw: 'r', ex: 'y', super: 'v' }),
  Object.freeze({ up: 'up', down: 'down', left: 'left', right: 'right', light: 'j', heavy: 'k', special: 'l', brace: 'i', throw: 'u', ex: 'o', super: 'm' }),
]);

const PAD_LABEL: Readonly<Record<PadKey, readonly [label: string, description: string]>> = Object.freeze({
  up: ['Jump', 'Jump (with a direction to jump that way)'],
  down: ['Down', 'Down: with Heavy a sweep, with Special the down special'],
  left: ['Left', 'Walk left'],
  right: ['Right', 'Walk right'],
  light: ['Light', 'Light attack: fast, short, chains into Heavy'],
  heavy: ['Heavy', 'Heavy attack: slower, hurts more, cancels into a Special'],
  special: ['Special', 'Special: alone, or with Forward, Back or Down for the other three'],
  brace: ['Brace', 'Brace: guard; just before a hit it is a Perfect Brace'],
  throw: ['Throw', 'Throw (Light + Heavy): beats a Brace'],
  ex: ['EX', 'EX Special (Special + Brace, one bar); while being hit with two bars, the Feather Burst'],
  super: ['Super', 'Super (Special + Heavy, three bars)'],
});

function padActions(side: number): ActionSpec[] {
  const who = side === 0 ? '' : ' (arrow side)';
  return PAD_KEYS.map((k, i) => {
    const [label, description] = PAD_LABEL[k];
    const base = { id: padAction(side, k), label, description: `${description}${who}`, group: 'primary' as const, priority: 10 + side * 20 + i };
    // The hint bar shows one chip for moving and the four buttons of the left side; help lists all.
    if (side === 0 && k === 'up') return Object.freeze({ ...base, label: 'Move', chip: 'WASD' });
    if (side === 0 && (k === 'light' || k === 'heavy' || k === 'special' || k === 'brace')) return Object.freeze(base);
    return Object.freeze({ ...base, hint: false });
  });
}

function padBindings(side: number): Binding[] {
  return PAD_KEYS.map((k) => {
    const name = SIDE_KEYS[side]![k];
    // Letters by position, so the shape survives AZERTY and Dvorak; arrows by name.
    return Object.freeze({ action: padAction(side, k), chords: Object.freeze([name.length === 1 ? code(name) : key(name)]) });
  });
}

export const BEAK_BRAWL_KEYMAP: Keymap = Object.freeze({
  context: `game:${BEAK_BRAWL_ID}`,
  actions: Object.freeze([
    ...padActions(0),
    ...padActions(1),
    Object.freeze({ id: ACTION_CONFIRM, label: 'Select', description: 'Choose the highlighted item', group: 'nav' as const, priority: 10, hint: false }),
    Object.freeze({ id: ACTION_BACK, label: 'Back', description: 'Back one screen; in a pause, back to the fight', group: 'nav' as const, priority: 20, hint: false }),
    Object.freeze({ id: ACTION_POINT, label: 'Click', description: 'Click a menu item, a fighter or a stage to choose it', group: 'nav' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume the fight', group: 'context' as const, priority: 20 }),
    Object.freeze({ id: ACTION_HELP, label: 'Controls', description: 'Show the controls for this terminal', group: 'help' as const, priority: 10 }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
    ...ACTION_TACTICS.map((action, i) =>
      Object.freeze({ id: action, label: `Pick ${i + 1}`, description: `Tactics: lock in move ${i + 1}`, group: 'context' as const, priority: 40 + i, hint: false }),
    ),
  ]),
  bindings: Object.freeze([
    ...padBindings(0),
    ...padBindings(1),
    Object.freeze({ action: ACTION_CONFIRM, chords: Object.freeze([key('enter'), key('space'), key('kpenter')]) }),
    Object.freeze({ action: ACTION_BACK, chords: Object.freeze([key('backspace'), Object.freeze({ kind: 'mouse' as const, button: 'right' as const, action: 'down' as const })]) }),
    // 'down', not 'click': nothing in a fighter waits for the button to come back up.
    Object.freeze({ action: ACTION_POINT, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
    Object.freeze({ action: ACTION_PAUSE, chords: Object.freeze([key('p')]) }),
    Object.freeze({ action: ACTION_HELP, chords: Object.freeze([Object.freeze({ kind: 'text' as const, text: '?' })]) }),
    Object.freeze({ action: ACTION_QUIT, chords: Object.freeze([key('q')]) }),
    ...ACTION_TACTICS.map((action, i) => Object.freeze({ action, chords: Object.freeze([Object.freeze({ kind: 'text' as const, text: String(i + 1) })]) })),
  ]),
});

/** The key legend of a pad key on one side, for the help card ('W', 'Up', 'F'). */
export function keyLegend(side: number, k: PadKey): string {
  const name = SIDE_KEYS[side]![k];
  return name.length === 1 ? name.toUpperCase() : name[0]!.toUpperCase() + name.slice(1);
}

// ─── The input side ──────────────────────────────────────────────────────────────────────────────

/** What the input side keeps between events and steps. It is no part of the game's state. */
interface Desk {
  /** Commands waiting for a step, oldest first: `[cmd, arg]` pairs. */
  readonly queue: number[];
  readonly memo: readonly [PadMemo, PadMemo];
  viewW: number;
  viewH: number;
  caps: number;
  lastFrame: number;
  /** Steps since the view and the terminal were last announced. */
  quiet: number;
}

/** One desk per session: the host makes one held-keys object for each. */
const DESKS = new WeakMap<object, Desk>();
/** The view and the terminal are said again this often, for a peer or a replay that joined late. */
const ANNOUNCE_EVERY = 180;
/** Commands kept waiting at most; older moves and hovers are dropped first. */
const QUEUE_MAX = 12;

function deskOf(ctx: Pick<InputCtx, 'held'>): Desk {
  let desk = DESKS.get(ctx.held);
  if (desk === undefined) {
    desk = { queue: [], memo: [newPadMemo(), newPadMemo()], viewW: -1, viewH: -1, caps: -1, lastFrame: -2, quiet: 0 };
    DESKS.set(ctx.held, desk);
  }
  return desk;
}

function push(desk: Desk, cmd: number, arg: number): void {
  const q = desk.queue;
  if (cmd === Cmd.HOVER) {
    // Only where the pointer is now matters.
    for (let i = 0; i < q.length; i += 2) {
      if (q[i] === Cmd.HOVER) {
        q[i + 1] = arg;
        return;
      }
    }
  }
  if (q.length >= QUEUE_MAX * 2) {
    const at = q.findIndex((c, i) => i % 2 === 0 && (c === Cmd.HOVER || c === Cmd.NAV));
    q.splice(at >= 0 ? at : 0, 2);
  }
  q.push(cmd, arg);
}

/** The pad buttons that pick a Tactics move: Heavy, Throw, Brace and Special (Light is the confirm above). */
const TACTICS_PAD: readonly (readonly [PadKey, number])[] = Object.freeze([
  ['heavy', 1],
  ['throw', 2],
  ['brace', 3],
  ['special', 5],
] as const);

const NAV_KEYS: readonly PadKey[] = Object.freeze(['up', 'down', 'left', 'right']);

/**
 * `GameModule.input`: notes what the event asks for and returns the neutral input, which wakes a
 * paused match so the next step can hand the command over. Buttons are read in `sample`.
 */
export function brawlInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'held' | 'view'>): BrawlInput | null {
  const desk = deskOf(ctx);
  const before = desk.queue.length;
  if (ev.type === 'mouse') {
    if (ev.action === 'move' || ev.action === 'drag') push(desk, Cmd.HOVER, packXY(ev.x, ev.y));
    else if (ev.action === 'down' && ev.button === 'left') push(desk, Cmd.CLICK, packXY(ev.x, ev.y));
  }
  const actions = ctx.actions;
  if (actions.length > 0) {
    if (actions.includes(ACTION_PAUSE)) push(desk, Cmd.PAUSE, 0);
    if (actions.includes(ACTION_HELP)) push(desk, Cmd.HELP, 0);
    if (actions.includes(ACTION_BACK)) push(desk, Cmd.BACK, ev.type === 'mouse' ? BACK_CLICK : 0);
    if (actions.includes(ACTION_CONFIRM)) push(desk, Cmd.CONFIRM, ev.type === 'key' && ev.key === 'space' ? CONFIRM_SPACE : CONFIRM_KEY);
    for (let side = 0; side < 2; side++) {
      NAV_KEYS.forEach((k, dir) => {
        if (actions.includes(padAction(side, k))) push(desk, Cmd.NAV, dir | (side << 2));
      });
      // In a menu the Light button chooses, as on a pad.
      if (actions.includes(padAction(side, 'light'))) push(desk, Cmd.CONFIRM, side);
      // In Tactics the buttons of the hint bar pick the moves they are named for (tactics/mode.ts).
      for (const [k, opt] of TACTICS_PAD) if (actions.includes(padAction(side, k))) push(desk, Cmd.TACTIC, opt);
    }
    ACTION_TACTICS.forEach((action, opt) => {
      if (actions.includes(action)) push(desk, Cmd.TACTIC, opt);
    });
  }
  return desk.queue.length !== before ? 0 : null;
}

/** `GameModule.sample`: this step's input for the local seat. Never null: a peer would wait for it. */
export function brawlSample(ctx: Pick<InputCtx, 'isHeld' | 'pressed' | 'held' | 'view' | 'caps' | 'frame'>): BrawlInput {
  const desk = deskOf(ctx);
  const scheme = schemeFor(ctx.caps);
  const caps = (ctx.caps.releaseEvents ? 1 : 0) | (ctx.caps.mouse ? 2 : 0);
  const w = Math.min(VIEW_MAX, Math.max(0, ctx.view.width));
  const h = Math.min(VIEW_MAX, Math.max(0, ctx.view.height));
  // A new match (the frame went back), a new size or a new terminal: say so first.
  const again = ctx.frame < desk.lastFrame || ++desk.quiet >= ANNOUNCE_EVERY;
  desk.lastFrame = ctx.frame;
  if (again || caps !== desk.caps || w !== desk.viewW || h !== desk.viewH) {
    desk.caps = caps;
    desk.viewW = w;
    desk.viewH = h;
    desk.quiet = 0;
    desk.queue.unshift(Cmd.CAPS, caps, Cmd.VIEW, w | (h << 12));
  }
  const bytes = [0, 0];
  for (let side = 0; side < 2; side++) {
    bytes[side] = scheme.sample(
      {
        held: (k) => ctx.isHeld(padAction(side, k)),
        pressed: (k) => ctx.pressed(padAction(side, k)),
      },
      desk.memo[side]!,
    );
  }
  const cmd = desk.queue.shift() ?? Cmd.NONE;
  const arg = cmd === Cmd.NONE ? 0 : (desk.queue.shift() ?? 0);
  return packInput(bytes[0]!, bytes[1]!, cmd, arg);
}
