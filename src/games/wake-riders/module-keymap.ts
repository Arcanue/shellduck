/**
 * Wake Riders' controls: the keymap the host shows as hint chips and lets players remap, the control
 * schemes it offers, and the pad, which turns keys and clicks into one input per step.
 *
 * Steering is taps, never holds, so it plays the same on terminals without key-release events:
 * - **Latch** (the default everywhere): a direction key heads the rider that way. It keeps going, as
 *   riders do, so there is nothing to hold.
 * - **Cruise**: Left and Right turn the rider relative to its heading, Up opens the throttle (boost
 *   while the tank lasts) and Down closes it.
 * Space boosts in both: a tap is a short burst, holding it burns the tank.
 *
 * Every input leaves through `sample`, once per step (the rollback core wants exactly one input per
 * seat per step); `input()` only notes what was pressed, in order (see WakePad). A click is resolved
 * against the card layouts of menu.ts on this side; the step only learns which control was clicked.
 */

import type { ActionId, Chord, ControlSchemeId, ControlsSpec, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { endHit, setupHit } from './menu.js';
import { WAKE_ID } from './meta.js';
import {
  IN_BOOST,
  IN_CLICK,
  IN_DOWN,
  IN_GO,
  IN_HOLD,
  IN_LEFT,
  IN_PAUSE,
  IN_REL,
  IN_RIGHT,
  IN_STEER_LEFT,
  IN_STEER_RIGHT,
  IN_UP,
  withEndCommand,
  withSetupCommand,
  type WakeInput,
} from './module-input.js';

export const ACTION_UP: ActionId = `${WAKE_ID}.up`;
export const ACTION_DOWN: ActionId = `${WAKE_ID}.down`;
export const ACTION_LEFT: ActionId = `${WAKE_ID}.left`;
export const ACTION_RIGHT: ActionId = `${WAKE_ID}.right`;
export const ACTION_BOOST: ActionId = `${WAKE_ID}.boost`;
export const ACTION_GO: ActionId = `${WAKE_ID}.go`;
export const ACTION_PAUSE: ActionId = `${WAKE_ID}.pause`;
export const ACTION_CONTROLS: ActionId = `${WAKE_ID}.controls`;
export const ACTION_CLICK: ActionId = `${WAKE_ID}.click`;
/** The quit key: the host's own id, resolved by the host before the game sees it. */
export const ACTION_QUIT: ActionId = 'game.quit';

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const WAKE_KEYMAP: Keymap = Object.freeze({
  context: `game:${WAKE_ID}`,
  actions: Object.freeze([
    // One chip stands for all four directions. `repeat` lets key repeat reach the control schemes'
    // hold inference on terminals without key releases.
    Object.freeze({ id: ACTION_UP, label: 'Steer', description: 'Head up (Cruise: open the throttle)', group: 'primary' as const, priority: 10, repeat: true, chip: Object.freeze({ ascii: 'Arrows', unicode: '←↑↓→' }) }),
    Object.freeze({ id: ACTION_DOWN, label: 'Down', description: 'Head down (Cruise: close the throttle)', group: 'primary' as const, priority: 11, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_LEFT, label: 'Left', description: 'Head left (Cruise: turn left)', group: 'primary' as const, priority: 12, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Head right (Cruise: turn right)', group: 'primary' as const, priority: 13, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_BOOST, label: 'Boost', description: 'Boost: tap for a burst, hold to burn the tank', group: 'primary' as const, priority: 20 }),
    Object.freeze({ id: ACTION_GO, label: 'Start', description: 'Start the match, skip to the next round, play again', group: 'primary' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_CLICK, label: 'Click', description: 'Click a choice on a card', group: 'nav' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume the match', group: 'context' as const, priority: 20 }),
    Object.freeze({ id: ACTION_CONTROLS, label: 'Controls', description: 'Switch between Latch and Cruise steering', group: 'context' as const, priority: 30 }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    // Arrows, WASD by position (AZERTY and Dvorak keep the shape) and vi keys.
    Object.freeze({ action: ACTION_UP, chords: Object.freeze([parseChord('up'), code('w'), parseChord('k')]) }),
    Object.freeze({ action: ACTION_DOWN, chords: Object.freeze([parseChord('down'), code('s'), parseChord('j')]) }),
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION_BOOST, chords: keys('space') }),
    Object.freeze({ action: ACTION_GO, chords: keys('enter', 'kpenter') }),
    // 'down', not 'click': a click is synthesized after the button comes back up, a full press later.
    Object.freeze({ action: ACTION_CLICK, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
    Object.freeze({ action: ACTION_PAUSE, chords: keys('p') }),
    Object.freeze({ action: ACTION_CONTROLS, chords: keys('c') }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

/**
 * `GameModule.controls`. Latch first, so it is the default with and without key releases (nothing
 * in this game is held); Cruise's speed level is the throttle: 0 cruising, 1 boosting. Both work on
 * terminals without key releases: every control is a tap.
 */
export const WAKE_CONTROLS: ControlsSpec = Object.freeze({
  schemes: Object.freeze(['latch', 'cruise'] as const),
  tierB: 'latch' as const,
  actions: Object.freeze({ up: ACTION_UP, down: ACTION_DOWN, left: ACTION_LEFT, right: ACTION_RIGHT, cycle: ACTION_CONTROLS }),
  cruise: Object.freeze({ min: 0, max: 1 }),
  // Riders never stop, so the default sentences ("tap it again to stop", "change speed") do not fit.
  help: (scheme: ControlSchemeId, keys: (action: ActionId) => string): string | undefined =>
    scheme === 'latch'
      ? `Tap ${[ACTION_LEFT, ACTION_UP, ACTION_DOWN, ACTION_RIGHT].map(keys).join(' ')} to turn that way. ${keys(ACTION_BOOST)} boosts.`
      : scheme === 'cruise'
        ? `${keys(ACTION_LEFT)} ${keys(ACTION_RIGHT)} turn the rider left and right. ${keys(ACTION_UP)} speeds up, ${keys(ACTION_DOWN)} slows down. ${keys(ACTION_BOOST)} boosts.`
        : undefined,
});

/** What `input` reads of its context. */
export type WakeEventCtx = Pick<InputCtx, 'actions' | 'view' | 'pauses' | 'frame'>;
/** What `sample` reads of its context. */
export type WakeSampleCtx = Pick<InputCtx, 'isHeld' | 'controls' | 'pauses' | 'frame'>;

/** The most presses that wait for their step. Older ones than these are no longer what the player means. */
export const PAD_QUEUE_MAX = 6;

/** The input bit of each key that is a press (Space also counts as held: IN_HOLD, read every step). */
const PRESS_OF: ReadonlyMap<ActionId, WakeInput> = new Map([
  [ACTION_UP, IN_UP],
  [ACTION_RIGHT, IN_RIGHT],
  [ACTION_DOWN, IN_DOWN],
  [ACTION_LEFT, IN_LEFT],
  [ACTION_BOOST, IN_BOOST],
  [ACTION_GO, IN_GO],
  [ACTION_PAUSE, IN_PAUSE],
]);
const DIR_BITS = IN_UP | IN_RIGHT | IN_DOWN | IN_LEFT;
/** Bits the simulation takes as presses (it acts when one appears): everything but the two levels. */
const PRESS_BITS = DIR_BITS | IN_STEER_LEFT | IN_STEER_RIGHT | IN_BOOST | IN_GO | IN_PAUSE | IN_CLICK;

/**
 * The local keyboard and mouse as the game reads them.
 *
 * Presses are kept in the order they were made and go out one step at a time. A step carries one
 * input, and the simulation acts on a bit when it appears, so two presses that reach the same step
 * (a quick up-then-left for a U-turn while a frame was late, a second click) would otherwise lose
 * their order, or one of them. Here the first goes out now and the next a step later; the same key
 * twice gets an empty step between, so it is two presses to the simulation as well. Keys that do
 * not depend on each other (a turn and the boost) share a step.
 */
export interface WakePad {
  /** `GameModule.input`: notes what one event pressed. Inputs leave through `sample` only. */
  input(ev: InputEvent, ctx: WakeEventCtx): null;
  /** `GameModule.sample`: this step's input for the local seat (0 when nothing happened). */
  sample(ctx: WakeSampleCtx): WakeInput;
  /** Presses still waiting for their step. */
  readonly waiting: number;
}

export function createWakePad(): WakePad {
  /** Presses in the order made, one input word each. */
  const presses: WakeInput[] = [];
  /** Cruise turns in the order tapped (the control scheme reports them at sample time). */
  const turns: WakeInput[] = [];
  /** The press bits of the step before. */
  let last = 0;
  /** The host's count of interruptions and the step, as last seen. */
  let pauses: number | undefined;
  let frame = -1;

  /**
   * The player was away (the host's menu, another window), or this is another match: what waited is
   * not meant for now. Checked on events as well as on steps: a host that sleeps while the game is
   * idle (the setup card) sends the first key before the first step.
   */
  const sync = (ctx: Pick<InputCtx, 'pauses' | 'frame'>): void => {
    if (ctx.pauses !== pauses || ctx.frame < frame) {
      presses.length = 0;
      turns.length = 0;
      last = 0;
    }
    pauses = ctx.pauses;
    frame = ctx.frame;
  };

  const queue = (list: WakeInput[], word: WakeInput): void => {
    if (list.length >= PAD_QUEUE_MAX) list.shift();
    list.push(word);
  };

  return {
    get waiting() {
      return presses.length + turns.length;
    },

    input(ev, ctx) {
      sync(ctx);
      for (const action of ctx.actions) {
        const bit = PRESS_OF.get(action);
        if (bit !== undefined) queue(presses, bit);
        else if (action === ACTION_CLICK && ev.type === 'mouse') {
          // Which control was clicked is settled here, where the card layouts are known.
          let word: WakeInput = IN_CLICK;
          const { width, height } = ctx.view;
          if (ev.x >= 0 && ev.y >= 0 && ev.x < width && ev.y < height) {
            const setup = setupHit(width, height, ev.x, ev.y);
            if (setup !== 0) word = withSetupCommand(word, setup);
            const end = endHit(width, height, ev.x, ev.y);
            if (end !== 0) word = withEndCommand(word, end);
          }
          queue(presses, word);
        }
      }
      return null;
    },

    sample(ctx) {
      sync(ctx);
      let v = 0;
      if (presses.length > 0 && (presses[0]! & last & PRESS_BITS) === 0) {
        v = presses.shift()!;
        while (presses.length > 0) {
          const next = presses[0]!;
          if (((next | v) & IN_CLICK) !== 0) break;
          if ((next & DIR_BITS) !== 0 && (v & DIR_BITS) !== 0) break;
          if ((next & (v | last) & PRESS_BITS) !== 0) break;
          v |= next;
          presses.shift();
        }
      }
      // The arrow bits go out in every scheme: the cards are walked with them, and in a race the
      // simulation reads them only when the input is not relative.
      const c = ctx.controls;
      if (c !== undefined && c.scheme === 'cruise') {
        // One turn per tap. `taps` never counts an auto-repeat (a held key must not spin the rider), and
        // it sees a quick second tap where `steer` would still be on from the first.
        for (const tap of c.taps ?? []) {
          if (tap === 'left') queue(turns, IN_STEER_LEFT);
          else if (tap === 'right') queue(turns, IN_STEER_RIGHT);
        }
        v |= IN_REL;
        if (turns.length > 0 && (turns[0]! & last) === 0) v |= turns.shift()!;
        if (c.speed > 0) v |= IN_HOLD;
      } else turns.length = 0;
      if (ctx.isHeld(ACTION_BOOST)) v |= IN_HOLD;
      last = v & PRESS_BITS;
      return v;
    },
  };
}
