/**
 * Splash Arena's controls: the keymap the host shows as hint chips and lets players remap, the
 * one-byte input codec, and the mapping from actions (and clicks) to that byte.
 *
 * Everything a player does is one byte per tick (rules.ts "The input byte"): the pad (four direction
 * bits, seed, kick) or one command (pause, confirm, how to play, swap the scheme, a click on a card
 * line). `sample` builds it for every step from what is held and what was pressed since the last
 * one, so a lockstep session has an input from every seat on every tick; `input` gives the same
 * byte for a single event, which is what wakes the loop from an idle card.
 */

import type { ActionId, Chord, InputCodec, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { lineAt } from './menu.js';
import { SPLASH_ID } from './meta.js';
import { padFromActions, type PadActions } from './module-controls.js';
import { CMD_CONFIRM, CMD_HELP, CMD_PAUSE, CMD_SCHEME, IN_DOWN, IN_KICK, IN_LEFT, IN_RIGHT, IN_SEED, IN_STOP, IN_TAPS, IN_UP, isSplashInput, pickCommand, type SplashInput } from './rules.js';

export const ACTION_UP: ActionId = `${SPLASH_ID}.up`;
export const ACTION_DOWN: ActionId = `${SPLASH_ID}.down`;
export const ACTION_LEFT: ActionId = `${SPLASH_ID}.left`;
export const ACTION_RIGHT: ActionId = `${SPLASH_ID}.right`;
export const ACTION_SEED: ActionId = `${SPLASH_ID}.seed`;
export const ACTION_KICK: ActionId = `${SPLASH_ID}.kick`;
export const ACTION_STOP: ActionId = `${SPLASH_ID}.stop`;
export const ACTION_CONFIRM: ActionId = `${SPLASH_ID}.confirm`;
export const ACTION_PAUSE: ActionId = `${SPLASH_ID}.pause`;
export const ACTION_HELP: ActionId = `${SPLASH_ID}.help`;
export const ACTION_SCHEME: ActionId = `${SPLASH_ID}.scheme`;
export const ACTION_CLICK: ActionId = `${SPLASH_ID}.click`;
/** The quit key: the host's own id, resolved by the host before `input()`. */
export const ACTION_QUIT: ActionId = 'game.quit';

const PAD: PadActions = Object.freeze({ up: ACTION_UP, right: ACTION_RIGHT, down: ACTION_DOWN, left: ACTION_LEFT, stop: ACTION_STOP });

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const SPLASH_KEYMAP: Keymap = Object.freeze({
  context: `game:${SPLASH_ID}`,
  actions: Object.freeze([
    // One chip stands for all four directions; the other three stay in help only. They repeat, so a
    // terminal without key-release events still sends something while a key is down.
    Object.freeze({ id: ACTION_UP, label: 'Move', description: 'Swim up (in a card: the row above)', group: 'primary' as const, priority: 10, repeat: true, chip: Object.freeze({ ascii: 'Arrows', unicode: '←↑↓→' }) }),
    Object.freeze({ id: ACTION_DOWN, label: 'Down', description: 'Swim down (in a card: the row below)', group: 'primary' as const, priority: 11, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_LEFT, label: 'Left', description: 'Swim left (in a card: the choice before)', group: 'primary' as const, priority: 12, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Swim right (in a card: the next choice)', group: 'primary' as const, priority: 13, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_SEED, label: 'Seed', description: 'Drop a Splash Seed (in a card: pick the row)', group: 'primary' as const, priority: 20 }),
    Object.freeze({ id: ACTION_KICK, label: 'Kick', description: 'With Kick: send the seed in front of you sliding', group: 'primary' as const, priority: 30 }),
    Object.freeze({ id: ACTION_STOP, label: 'Stop', description: 'Stop where you are (for the latched scheme, where a tap keeps you going)', group: 'primary' as const, priority: 40, hint: false }),
    Object.freeze({ id: ACTION_CONFIRM, label: 'Pick', description: 'Pick the highlighted row of a card', group: 'nav' as const, priority: 10, hint: false }),
    Object.freeze({ id: ACTION_CLICK, label: 'Click', description: 'Click a row of a card: left half for the choice before, right half for the next', group: 'nav' as const, priority: 20, hint: false }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume', group: 'context' as const, priority: 20 }),
    Object.freeze({ id: ACTION_HELP, label: 'How to play', description: 'Show how to play', group: 'context' as const, priority: 30 }),
    Object.freeze({ id: ACTION_SCHEME, label: 'Controls', description: 'Swap between hold (move while a key is down) and latch (a tap keeps you going)', group: 'context' as const, priority: 40, hint: false }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    // Arrows, WASD by position (AZERTY and Dvorak keep the shape) and vi keys.
    Object.freeze({ action: ACTION_UP, chords: Object.freeze([parseChord('up'), code('w'), parseChord('k')]) }),
    Object.freeze({ action: ACTION_DOWN, chords: Object.freeze([parseChord('down'), code('s'), parseChord('j')]) }),
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION_SEED, chords: keys('space') }),
    Object.freeze({ action: ACTION_KICK, chords: Object.freeze([code('e')]) }),
    Object.freeze({ action: ACTION_STOP, chords: Object.freeze([code('x')]) }),
    Object.freeze({ action: ACTION_CONFIRM, chords: keys('enter', 'kpenter') }),
    // 'down', not 'click': a card row should answer as the button goes down.
    Object.freeze({ action: ACTION_CLICK, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
    Object.freeze({ action: ACTION_PAUSE, chords: keys('p') }),
    Object.freeze({ action: ACTION_HELP, chords: keys('?', 'f1') }),
    Object.freeze({ action: ACTION_SCHEME, chords: keys('t') }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

/** The byte of a click at view cell (x, y). */
export function clickByte(x: number, y: number, cols: number, rows: number): SplashInput {
  const hit = lineAt(cols, rows, x, y);
  return pickCommand(hit.line, hit.side);
}

/**
 * `GameModule.sample`: the byte of this step. A click or a command key takes the whole byte (a
 * command and the pad never share one); otherwise it is the pad.
 */
export function splashSample(ctx: InputCtx): SplashInput {
  if (ctx.pressed(ACTION_CLICK) && ctx.pointer.known) return clickByte(ctx.pointer.x, ctx.pointer.y, ctx.view.width, ctx.view.height);
  if (ctx.pressed(ACTION_PAUSE)) return CMD_PAUSE;
  if (ctx.pressed(ACTION_HELP)) return CMD_HELP;
  if (ctx.pressed(ACTION_SCHEME)) return CMD_SCHEME;
  if (ctx.pressed(ACTION_CONFIRM)) return CMD_CONFIRM;
  let pad = padFromActions(ctx, ctx.caps, PAD);
  if (ctx.pressed(ACTION_SEED)) pad |= IN_SEED;
  if (ctx.pressed(ACTION_KICK)) pad |= IN_KICK;
  return pad;
}

/**
 * `GameModule.input`: the byte one event stands for, or null when it means nothing to the game. The
 * host steps with `sample`'s byte; what this returns is what tells it that the game has something to
 * do (a key on an idle card).
 */
export function splashInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view' | 'caps'>): SplashInput | null {
  const actions = ctx.actions;
  // A key coming up: the pad at rest, where keys are held at all. A card that sleeps between events
  // steps once on it, so it sees the key go up and takes the next press of the same key as a new one.
  if (ev.type === 'key' && ev.action === 'release') return ctx.caps.releaseEvents ? 0 : null;
  if (actions.includes(ACTION_CLICK) && ev.type === 'mouse') return clickByte(ev.x, ev.y, ctx.view.width, ctx.view.height);
  if (actions.includes(ACTION_PAUSE)) return CMD_PAUSE;
  if (actions.includes(ACTION_HELP)) return CMD_HELP;
  if (actions.includes(ACTION_SCHEME)) return CMD_SCHEME;
  if (actions.includes(ACTION_CONFIRM)) return CMD_CONFIRM;
  let pad = 0;
  if (actions.includes(ACTION_STOP)) pad |= IN_STOP;
  else if (actions.includes(ACTION_UP)) pad |= IN_UP;
  else if (actions.includes(ACTION_RIGHT)) pad |= IN_RIGHT;
  else if (actions.includes(ACTION_DOWN)) pad |= IN_DOWN;
  else if (actions.includes(ACTION_LEFT)) pad |= IN_LEFT;
  if (actions.includes(ACTION_SEED)) pad |= IN_SEED;
  if (actions.includes(ACTION_KICK)) pad |= IN_KICK;
  if (pad === 0) return null;
  return ctx.caps.releaseEvents ? pad : pad | IN_TAPS;
}

/** One byte per input. Anything a peer sends that is not a byte this game knows reads as "pad at rest". */
export const SPLASH_CODEC: InputCodec<SplashInput> = Object.freeze({
  size: 1,
  neutral: 0,
  encode(input: SplashInput, out: DataView, offset: number): number {
    out.setUint8(offset, isSplashInput(input) ? input : 0);
    return 1;
  },
  decode(src: DataView, offset: number): { readonly input: SplashInput; readonly size: number } {
    if (offset < 0 || offset >= src.byteLength) throw new RangeError('splash-arena input: out of bounds');
    const byte = src.getUint8(offset);
    return { input: isSplashInput(byte) ? byte : 0, size: 1 };
  },
});
