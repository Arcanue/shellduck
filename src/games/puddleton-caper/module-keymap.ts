/**
 * Puddleton Caper's controls: the keys, the two schemes, and the pad that turns keys and clicks into
 * one input per step.
 *
 * - **Hold**: a direction counts while its key is down. Needs a terminal that reports key releases.
 * - **Cruise**, the default elsewhere (Terminal.app): everything is a tap. Up and Down pick a gear
 *   that stays, Left and Right turn the vehicle an eighth; on foot a tap sets off that way and the
 *   same tap again stops. Nothing has to be held, and key repeat never counts as more taps.
 *
 * Direction keys come through the engine's `controls` binding. Taps are sent in both schemes, for
 * what is chosen rather than driven (the map, the market). Presses keep their order: a step carries
 * one word, the rules act on a bit when it appears, so the same key twice gets an empty step between.
 */

import type { ActionId, Chord, ControlSchemeId, ControlsSpec, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { CAPER_ID } from './meta.js';
import { TOP_GEAR } from './sim-player.js';
import { GOODS } from './sim-trade.js';
import { BTN, type CaperInput } from './sim-types.js';
import { mapLayout, marketBox } from './surface-hud.js';
import { mapPoint } from './surface-map.js';

export const ACTION_UP: ActionId = `${CAPER_ID}.up`;
export const ACTION_DOWN: ActionId = `${CAPER_ID}.down`;
export const ACTION_LEFT: ActionId = `${CAPER_ID}.left`;
export const ACTION_RIGHT: ActionId = `${CAPER_ID}.right`;
export const ACTION_USE: ActionId = `${CAPER_ID}.use`;
export const ACTION_BRAKE: ActionId = `${CAPER_ID}.brake`;
export const ACTION_BOOST: ActionId = `${CAPER_ID}.boost`;
export const ACTION_HONK: ActionId = `${CAPER_ID}.honk`;
export const ACTION_MAP: ActionId = `${CAPER_ID}.map`;
export const ACTION_LOG: ActionId = `${CAPER_ID}.log`;
export const ACTION_STOP: ActionId = `${CAPER_ID}.stop`;
export const ACTION_RETRY: ActionId = `${CAPER_ID}.retry`;
export const ACTION_BACK: ActionId = `${CAPER_ID}.back`;
export const ACTION_PAUSE: ActionId = `${CAPER_ID}.pause`;
export const ACTION_CONTROLS: ActionId = `${CAPER_ID}.controls`;
export const ACTION_CLICK: ActionId = `${CAPER_ID}.click`;
/** The quit key: the host's own id, resolved by the host before the game sees it. */
export const ACTION_QUIT: ActionId = 'game.quit';

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const CAPER_KEYMAP: Keymap = Object.freeze({
  context: `game:${CAPER_ID}`,
  actions: Object.freeze([
    // One chip stands for all four directions. `repeat` lets key repeat reach the control schemes'
    // hold inference on terminals without key releases.
    Object.freeze({ id: ACTION_UP, label: 'Drive', description: 'Go, or walk up (Cruise: a gear up)', group: 'primary' as const, priority: 10, repeat: true, chip: Object.freeze({ ascii: 'Arrows', unicode: '←↑↓→' }) }),
    Object.freeze({ id: ACTION_DOWN, label: 'Brake', description: 'Brake and back up, or walk down (Cruise: a gear down)', group: 'primary' as const, priority: 11, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_LEFT, label: 'Left', description: 'Turn or walk left', group: 'primary' as const, priority: 12, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Turn or walk right', group: 'primary' as const, priority: 13, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_USE, label: 'Use', description: 'Get in or out, talk, trade, pick a lock', group: 'primary' as const, priority: 20 }),
    Object.freeze({ id: ACTION_BRAKE, label: 'Slide', description: 'Handbrake: hold it in a bend to drift', group: 'primary' as const, priority: 30 }),
    Object.freeze({ id: ACTION_BOOST, label: 'Boost', description: 'Boost while the tank lasts', group: 'primary' as const, priority: 40 }),
    Object.freeze({ id: ACTION_HONK, label: 'Honk', description: 'Honk: the slow ones make room', group: 'primary' as const, priority: 50, hint: false }),
    Object.freeze({ id: ACTION_STOP, label: 'Stop', description: 'Cruise: stop at once', group: 'primary' as const, priority: 60, hint: false }),
    Object.freeze({ id: ACTION_MAP, label: 'Map', description: 'The city, and a mark of your own', group: 'nav' as const, priority: 10 }),
    Object.freeze({ id: ACTION_LOG, label: 'Jobs', description: 'Jobs done and medals won', group: 'nav' as const, priority: 20 }),
    Object.freeze({ id: ACTION_CLICK, label: 'Click', description: 'Mark a place on the map, pick a row of the market', group: 'nav' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_RETRY, label: 'Again', description: 'Try the last job again', group: 'context' as const, priority: 10, hint: false }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or go on', group: 'context' as const, priority: 20, hint: false }),
    Object.freeze({ id: ACTION_CONTROLS, label: 'Controls', description: 'Switch between Hold and Cruise', group: 'context' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_BACK, label: 'Back', description: 'Close the map, the jobs or the market', group: 'back' as const, priority: 20, hint: false }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    // Arrows, and WASD by position (AZERTY and Dvorak keep the shape).
    Object.freeze({ action: ACTION_UP, chords: Object.freeze([parseChord('up'), code('w')]) }),
    Object.freeze({ action: ACTION_DOWN, chords: Object.freeze([parseChord('down'), code('s')]) }),
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d')]) }),
    Object.freeze({ action: ACTION_USE, chords: keys('e', 'enter', 'kpenter') }),
    Object.freeze({ action: ACTION_BRAKE, chords: keys('space') }),
    Object.freeze({ action: ACTION_BOOST, chords: keys('f') }),
    Object.freeze({ action: ACTION_HONK, chords: keys('h') }),
    Object.freeze({ action: ACTION_STOP, chords: keys('x') }),
    Object.freeze({ action: ACTION_MAP, chords: keys('m') }),
    Object.freeze({ action: ACTION_LOG, chords: keys('tab') }),
    // 'down', not 'click': a click is synthesized after the button comes back up, a full press later.
    Object.freeze({ action: ACTION_CLICK, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
    Object.freeze({ action: ACTION_RETRY, chords: keys('r') }),
    Object.freeze({ action: ACTION_PAUSE, chords: keys('p') }),
    Object.freeze({ action: ACTION_CONTROLS, chords: keys('c') }),
    Object.freeze({ action: ACTION_BACK, chords: keys('backspace') }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

/** `GameModule.controls`. */
export const CAPER_CONTROLS: ControlsSpec = Object.freeze({
  schemes: Object.freeze(['hold', 'cruise'] as const),
  tierB: 'cruise' as const,
  actions: Object.freeze({ up: ACTION_UP, down: ACTION_DOWN, left: ACTION_LEFT, right: ACTION_RIGHT, stop: ACTION_STOP, cycle: ACTION_CONTROLS }),
  // The game keeps its own gears (a new vehicle starts in neutral); the range says what they are.
  cruise: Object.freeze({ min: -1, max: TOP_GEAR }),
  help: (scheme: ControlSchemeId, legend: (action: ActionId) => string): string | undefined =>
    scheme === 'hold'
      ? `Hold ${legend(ACTION_UP)} to go and ${legend(ACTION_DOWN)} to brake; ${legend(ACTION_LEFT)} / ${legend(ACTION_RIGHT)} turn. ${legend(ACTION_BRAKE)} in a bend slides.`
      : scheme === 'cruise'
        ? `Tap ${legend(ACTION_UP)} / ${legend(ACTION_DOWN)} for a gear up or down and ${legend(ACTION_LEFT)} / ${legend(ACTION_RIGHT)} to turn an eighth. ${legend(ACTION_STOP)} stops.`
        : undefined,
});

export type CaperEventCtx = Pick<InputCtx, 'actions' | 'view' | 'pauses' | 'frame'>;
export type CaperSampleCtx = Pick<InputCtx, 'isHeld' | 'controls' | 'pauses' | 'frame'>;

/** The most presses that wait for their step. */
export const PAD_QUEUE_MAX = 6;

const PRESS_OF: ReadonlyMap<ActionId, number> = new Map([
  [ACTION_USE, BTN.USE],
  [ACTION_BRAKE, BTN.BRAKE],
  [ACTION_BOOST, BTN.BOOST],
  [ACTION_HONK, BTN.HONK],
  [ACTION_MAP, BTN.MAP],
  [ACTION_LOG, BTN.LOG],
  [ACTION_STOP, BTN.STOP],
  [ACTION_RETRY, BTN.RETRY],
  [ACTION_PAUSE, BTN.PAUSE],
  [ACTION_BACK, BTN.BACK],
]);
const TAP_OF = Object.freeze({ up: BTN.TAP_UP, down: BTN.TAP_DOWN, left: BTN.TAP_LEFT, right: BTN.TAP_RIGHT } as const);

/** The local keyboard and mouse as the game reads them. */
export interface CaperPad {
  /** `GameModule.input`: notes what one event pressed. Inputs leave through `sample` only. */
  input(ev: InputEvent, ctx: CaperEventCtx): null;
  /** `GameModule.sample`: this step's input. */
  sample(ctx: CaperSampleCtx): CaperInput;
  /** Presses still waiting for their step. */
  readonly waiting: number;
}

export function createCaperPad(): CaperPad {
  const presses: CaperInput[] = [];
  const taps: number[] = [];
  /** The press bits of the step before. */
  let last = 0;
  let pauses: number | undefined;
  let frame = -1;
  /** The player was away: the next step says so. */
  let away = false;

  const sync = (ctx: Pick<InputCtx, 'pauses' | 'frame'>): void => {
    if (ctx.pauses !== pauses || ctx.frame < frame) {
      presses.length = 0;
      taps.length = 0;
      last = 0;
      away = pauses !== undefined;
    }
    pauses = ctx.pauses;
    frame = ctx.frame;
  };

  return {
    get waiting() {
      return presses.length + taps.length;
    },

    input(ev, ctx) {
      sync(ctx);
      for (const action of ctx.actions) {
        let word: CaperInput | undefined;
        const bit = PRESS_OF.get(action);
        if (bit !== undefined) word = { b: bit };
        else if (action === ACTION_CLICK && ev.type === 'mouse') {
          // What lies under the pointer is settled here, where the layouts are known: a place on the
          // map and a row of the market. The rules take the one that is on screen.
          const { width, height } = ctx.view;
          const at = mapPoint(mapLayout(width, height), ev.x, ev.y * 2);
          const box = marketBox(width, height);
          const row = ev.x >= box.x && ev.x < box.x + box.w ? ev.y - box.y - 3 : -1;
          const inRow = row >= 0 && row < GOODS.length;
          word = { b: BTN.CLICK | (inRow ? BTN.ROW : 0), ...(at !== undefined ? { x: at.x, y: at.y } : {}), ...(inRow ? { r: row } : {}) };
        }
        if (word === undefined) continue;
        if (presses.length >= PAD_QUEUE_MAX) presses.shift();
        presses.push(word);
      }
      return null;
    },

    sample(ctx) {
      sync(ctx);
      let b = 0;
      let word: CaperInput | undefined;
      if (presses.length > 0 && (presses[0]!.b & last) === 0) {
        word = presses.shift()!;
        b = word.b;
      }
      const c = ctx.controls;
      if (c !== undefined) {
        for (const tap of c.taps ?? []) {
          if (taps.length >= PAD_QUEUE_MAX) taps.shift();
          taps.push(TAP_OF[tap]);
        }
        if (taps.length > 0 && (taps[0]! & last) === 0) b |= taps.shift()!;
      }
      last = b;
      if (c !== undefined && c.scheme === 'cruise') {
        b |= BTN.CRUISE;
        if (c.steer < 0) b |= BTN.LEFT;
        else if (c.steer > 0) b |= BTN.RIGHT;
      } else {
        const x = c !== undefined ? c.moveX : (ctx.isHeld(ACTION_RIGHT) ? 1 : 0) - (ctx.isHeld(ACTION_LEFT) ? 1 : 0);
        const y = c !== undefined ? c.moveY : (ctx.isHeld(ACTION_DOWN) ? 1 : 0) - (ctx.isHeld(ACTION_UP) ? 1 : 0);
        b |= (x < 0 ? BTN.LEFT : x > 0 ? BTN.RIGHT : 0) | (y < 0 ? BTN.UP : y > 0 ? BTN.DOWN : 0);
      }
      if (ctx.isHeld(ACTION_BRAKE)) b |= BTN.BRAKE;
      if (ctx.isHeld(ACTION_BOOST)) b |= BTN.BOOST;
      if (away) b |= BTN.RESET;
      away = false;
      return word === undefined ? { b } : { ...word, b };
    },
  };
}
