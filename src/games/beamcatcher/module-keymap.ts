/**
 * Beamcatcher's controls. Moving comes through the engine's control schemes: *hold* where the
 * terminal reports key releases, *latch* (a tap sets off, another stops) where it does not. Shield
 * and blast are single presses and the gun fires by itself, so no scheme needs two keys at once.
 *
 * Presses and the mouse leave through `input`, the way to move through `sample`, once a step.
 */

import type { ActionId, ControlSchemeId, ControlsSpec, InputCtx, InputEvent, Keymap, ScreenKey } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { BEAMCATCHER_ID } from './meta.js';
import { cardAt, worldX } from './surface-layout.js';
import { B, Phase, type BeamInput, type BeamState } from './types.js';

const own = (name: string): ActionId => `${BEAMCATCHER_ID}.${name}`;
export const ACTION = Object.freeze({
  left: own('left'),
  right: own('right'),
  up: own('up'),
  down: own('down'),
  stop: own('stop'),
  shield: own('shield'),
  blast: own('blast'),
  card1: own('card1'),
  card2: own('card2'),
  card3: own('card3'),
  point: own('point'),
  guard: own('guard'),
  pause: own('pause'),
  restart: own('restart'),
  controls: own('controls'),
  /** The host's own id: it answers this key before the game sees it. */
  quit: 'game.quit' as ActionId,
});

const chords = (...specs: string[]) => Object.freeze(specs.map((s) => parseChord(s)));
const code = (c: string) => Object.freeze({ kind: 'code' as const, code: c });
const mouse = (button: 'left' | 'right') => Object.freeze({ kind: 'mouse' as const, button, action: 'down' as const });

export const BEAMCATCHER_KEYMAP: Keymap = Object.freeze({
  context: `game:${BEAMCATCHER_ID}`,
  actions: Object.freeze([
    // One chip stands for both ways. `repeat` lets key repeat reach the hold inference (Tier B).
    Object.freeze({ id: ACTION.left, label: 'Move', description: 'Fly left', group: 'primary' as const, priority: 10, repeat: true, chip: Object.freeze({ ascii: 'Arrows', unicode: '←→' }) }),
    Object.freeze({ id: ACTION.right, label: 'Right', description: 'Fly right', group: 'primary' as const, priority: 11, repeat: true, hint: false }),
    Object.freeze({ id: ACTION.shield, label: 'Shield', description: 'Raise the shield: it catches beams and charges the blast', group: 'primary' as const, priority: 20 }),
    Object.freeze({ id: ACTION.blast, label: 'Blast', description: 'Throw back everything you caught', group: 'primary' as const, priority: 30 }),
    Object.freeze({ id: ACTION.up, label: 'Halt', description: 'Tap controls: stand still', group: 'context' as const, priority: 40, repeat: true, hint: false }),
    Object.freeze({ id: ACTION.down, label: 'Halt', description: 'Tap controls: stand still', group: 'context' as const, priority: 41, repeat: true, hint: false }),
    Object.freeze({ id: ACTION.stop, label: 'Stop', description: 'Stand still', group: 'context' as const, priority: 42, hint: false }),
    Object.freeze({ id: ACTION.card1, label: 'Card 1', description: 'Take the first card', group: 'nav' as const, priority: 10, hint: false }),
    Object.freeze({ id: ACTION.card2, label: 'Card 2', description: 'Take the second card', group: 'nav' as const, priority: 11, hint: false }),
    Object.freeze({ id: ACTION.card3, label: 'Card 3', description: 'Take the third card', group: 'nav' as const, priority: 12, hint: false }),
    Object.freeze({ id: ACTION.point, label: 'Click', description: 'Fly there, or take that card', group: 'nav' as const, priority: 20, hint: false }),
    Object.freeze({ id: ACTION.guard, label: 'Right click', description: 'Raise the shield', group: 'nav' as const, priority: 21, hint: false }),
    Object.freeze({ id: ACTION.pause, label: 'Pause', description: 'Pause or go on', group: 'context' as const, priority: 10 }),
    Object.freeze({ id: ACTION.restart, label: 'Restart', description: 'Start a new run', group: 'context' as const, priority: 20, hint: false }),
    Object.freeze({ id: ACTION.controls, label: 'Controls', description: 'Switch between holding and tapping to move', group: 'context' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION.quit, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In ducky play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    // Arrows, and WASD by position (AZERTY and Dvorak keep the shape).
    Object.freeze({ action: ACTION.left, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION.right, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION.up, chords: Object.freeze([parseChord('up'), code('w')]) }),
    Object.freeze({ action: ACTION.down, chords: Object.freeze([parseChord('down'), code('s')]) }),
    Object.freeze({ action: ACTION.stop, chords: chords('x') }),
    Object.freeze({ action: ACTION.shield, chords: chords('space') }),
    Object.freeze({ action: ACTION.blast, chords: chords('f', 'enter', 'kpenter') }),
    Object.freeze({ action: ACTION.card1, chords: chords('1') }),
    Object.freeze({ action: ACTION.card2, chords: chords('2') }),
    Object.freeze({ action: ACTION.card3, chords: chords('3') }),
    // 'down', not 'click': a real-time game does not wait for the button to come back up.
    Object.freeze({ action: ACTION.point, chords: Object.freeze([mouse('left')]) }),
    Object.freeze({ action: ACTION.guard, chords: Object.freeze([mouse('right')]) }),
    Object.freeze({ action: ACTION.pause, chords: chords('p') }),
    Object.freeze({ action: ACTION.restart, chords: chords('r') }),
    Object.freeze({ action: ACTION.controls, chords: chords('c') }),
    Object.freeze({ action: ACTION.quit, chords: chords('q') }),
  ]),
});

/** `GameModule.controls`. */
export const BEAMCATCHER_CONTROLS: ControlsSpec = Object.freeze({
  schemes: Object.freeze(['hold', 'latch'] as const),
  tierB: 'latch' as const,
  actions: Object.freeze({ up: ACTION.up, down: ACTION.down, left: ACTION.left, right: ACTION.right, stop: ACTION.stop, cycle: ACTION.controls }),
  help: (scheme: ControlSchemeId, keys: (action: ActionId) => string): string =>
    scheme === 'latch'
      ? `Tap ${keys(ACTION.left)} or ${keys(ACTION.right)} to set off, ${keys(ACTION.down)} to stop. The gun fires by itself.`
      : `Hold ${keys(ACTION.left)} or ${keys(ACTION.right)} to fly. The gun fires by itself.`,
});

const PRESS: ReadonlyMap<ActionId, number> = new Map([
  [ACTION.shield, B.Shield],
  [ACTION.guard, B.Shield],
  [ACTION.blast, B.Blast],
  [ACTION.pause, B.Pause],
  [ACTION.restart, B.Restart],
  [ACTION.card1, B.Card1],
  [ACTION.card2, B.Card2],
  [ACTION.card3, B.Card3],
]);

/** `GameModule.input`: presses, clicks and drags. */
export function beamInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): BeamInput | null {
  let b = 0;
  let x = -1;
  let c = -1;
  for (const a of ctx.actions) b |= PRESS.get(a) ?? 0;
  if (ev.type === 'mouse' && ev.button === 'left') {
    const down = ctx.actions.includes(ACTION.point);
    if (down || ev.action === 'drag') {
      x = worldX(ev.x, ctx.view.width);
      if (down) {
        b |= B.Click;
        // Which card lies there is settled here, where the size of the view is known.
        c = cardAt(ctx.view.width, ctx.view.height, ev.x, ev.y);
      }
    }
  }
  return b === 0 && x < 0 ? null : { b, m: 0, x, c };
}

/** `GameModule.sample`: the way to move this step, and which scheme says so. */
export function beamSample(ctx: Pick<InputCtx, 'controls' | 'caps' | 'isHeld' | 'pressed'>): BeamInput {
  const pad = ctx.controls;
  if (pad === undefined) {
    const on = (a: ActionId): boolean => ctx.isHeld(a) || ctx.pressed(a);
    const m = on(ACTION.left) === on(ACTION.right) ? 0 : on(ACTION.left) ? -1 : 1;
    const taps = (ctx.pressed(ACTION.left) ? B.Left : 0) | (ctx.pressed(ACTION.right) ? B.Right : 0);
    return { b: taps | (ctx.caps.releaseEvents ? B.Hold : B.Latch), m, x: -1, c: -1 };
  }
  let b: number = pad.scheme === 'latch' ? B.Latch : B.Hold;
  if (pad.taps?.includes('left') === true) b |= B.Left;
  if (pad.taps?.includes('right') === true) b |= B.Right;
  return { b, m: pad.moveX, x: -1, c: -1 };
}

const READY_KEYS: readonly ScreenKey[] = Object.freeze([Object.freeze({ action: ACTION.shield, label: 'Start' })]);
const CARD_KEYS: readonly ScreenKey[] = Object.freeze([Object.freeze({ action: ACTION.left, label: 'Choose' }), Object.freeze({ action: ACTION.shield, label: 'Take' })]);
const OVER_KEYS: readonly ScreenKey[] = Object.freeze([Object.freeze({ action: ACTION.shield, label: 'Again' })]);

/** `GameModule.screenKeys`. */
export function beamScreenKeys(state: BeamState): readonly ScreenKey[] | undefined {
  return state.phase === Phase.Ready ? READY_KEYS : state.phase === Phase.Cards ? CARD_KEYS : state.phase === Phase.Over ? OVER_KEYS : undefined;
}
