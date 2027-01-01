/**
 * Featherstorm's controls: the keymap, the two control schemes and the mouse.
 *
 * Everything is produced in `sample()`, once per fixed step, from the host's action state: the
 * game never sees a raw key, so user remaps and layouts (WASD by position) cost nothing here.
 *
 * **Two schemes, chosen from what the terminal can report** (`InputCaps.releaseEvents`):
 * - `hold`: the terminal reports key releases (kitty protocol, win32 input). Movement keys act
 *   while they are down, like any first-person game.
 * - `latch`: the terminal reports presses only, and only one key auto-repeats. Holding W and an
 *   arrow together cannot work there, so W latches walking until X (or S) stops it, and turns and
 *   sidesteps are taps that auto-repeat extends. The latches live in the simulation state (they are
 *   part of what a replay must reproduce); this file only says "this key was tapped".
 *
 * A turn step (5.6°) is too coarse to put the crosshair on something across a room, and so is a
 * frame of a held arrow, so both schemes have a pair of aim keys, J and L: a slow turn while held,
 * a quarter of a turn step per tap.
 *
 * **What the engine does.** `FEATHERSTORM_CONTROLS` declares the two schemes and mouse look, so the
 * host picks the scheme (the player's setting, else what the terminal calls for) and turns pointer
 * motion into `ctx.controls.lookX` (engine/input/schemes/look.ts: pixels where the terminal reports
 * them, edge zones that go on turning, the player's sensitivity). What a key does in each scheme is
 * this game's own: turns and sidesteps are not directions of one stick.
 *
 * **Mouse.** Moving the pointer left and right turns the view, and so does a sideways swipe with two
 * fingers; up and down does nothing (the view is level), and neither does the wheel: on a trackpad it
 * is a slip of the fingers, not a wish for the other blaster. WASD walks. The left button fires while
 * it is down on the 3D view, the right one uses what is in front. Where only drags are reported (or mouse look is off) a drag looks, and the right
 * button does nothing else. The pad in the panel gives a mouse-only player the rest: turn, walk, Use,
 * swap weapon and the map. Mouse buttons report their release on every terminal, so the pad's buttons
 * are true holds under both schemes. A click also says when it is on one of the pause card's
 * buttons; the step takes that only while the card is up.
 */

import type { ActionId, ActionState, Chord, ControlSchemeId, ControlsSpec, InputCaps, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { FEATHERSTORM_ID } from './meta.js';
import { PLAYER } from './sim-tuning.js';
import { BTN, SCHEME_HOLD, SCHEME_LATCH, SCHEME_MOUSE, type FsInput } from './sim-types.js';
import { featherstormLayout, padButtonAt, pauseChipAt } from './surface-layout.js';

const id = (verb: string): ActionId => `${FEATHERSTORM_ID}.${verb}`;

export const ACTION = Object.freeze({
  forward: id('forward'),
  back: id('back'),
  left: id('left'),
  right: id('right'),
  turnLeft: id('turn-left'),
  turnRight: id('turn-right'),
  aimLeft: id('aim-left'),
  aimRight: id('aim-right'),
  stop: id('stop'),
  fire: id('fire'),
  use: id('use'),
  weapon1: id('weapon-1'),
  weapon2: id('weapon-2'),
  weaponNext: id('weapon-next'),
  map: id('map'),
  pause: id('pause'),
  restart: id('restart'),
  /** The left mouse button: fire on the view, or press a pad button. */
  point: id('point'),
  /** The right mouse button: Use, or look around without firing where only drags are reported. */
  look: id('look'),
  /** The host's own id, resolved by the host before the game sees the key (cloud-hopper does the same). */
  quit: 'game.quit' as ActionId,
});

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));
const mouse = (button: 'left' | 'right'): Chord => Object.freeze({ kind: 'mouse' as const, button, action: 'down' as const });

export const FEATHERSTORM_KEYMAP: Keymap = Object.freeze({
  context: `game:${FEATHERSTORM_ID}`,
  actions: Object.freeze([
    // One chip stands for the four movement keys; the rest are in help.
    Object.freeze({ id: ACTION.forward, label: 'Move', description: 'Walk forward (latches on terminals without key release)', group: 'primary' as const, priority: 10, repeat: true, chip: 'WASD' }),
    Object.freeze({ id: ACTION.back, label: 'Back', description: 'Walk backwards (stops a latched walk first)', group: 'primary' as const, priority: 11, hint: false, repeat: true }),
    Object.freeze({ id: ACTION.left, label: 'Step left', description: 'Sidestep left', group: 'primary' as const, priority: 12, hint: false, repeat: true }),
    Object.freeze({ id: ACTION.right, label: 'Step right', description: 'Sidestep right', group: 'primary' as const, priority: 13, hint: false, repeat: true }),
    Object.freeze({ id: ACTION.turnLeft, label: 'Turn', description: 'Turn left (or move the mouse)', group: 'primary' as const, priority: 14, repeat: true, chip: Object.freeze({ ascii: '< >', unicode: '← →' }) }),
    Object.freeze({ id: ACTION.turnRight, label: 'Turn right', description: 'Turn right (or move the mouse)', group: 'primary' as const, priority: 15, hint: false, repeat: true }),
    Object.freeze({ id: ACTION.aimLeft, label: 'Aim left', description: 'Turn left slowly, to aim at something far away', group: 'primary' as const, priority: 16, hint: false, repeat: true }),
    Object.freeze({ id: ACTION.aimRight, label: 'Aim right', description: 'Turn right slowly, to aim at something far away', group: 'primary' as const, priority: 17, hint: false, repeat: true }),
    Object.freeze({ id: ACTION.fire, label: 'Fire', description: 'Fire the blaster in hand', group: 'primary' as const, priority: 20, repeat: true }),
    Object.freeze({ id: ACTION.use, label: 'Use', description: 'Open a door, turn the sluice gate, leave by the hatch', group: 'primary' as const, priority: 30 }),
    Object.freeze({ id: ACTION.stop, label: 'Stop', description: 'Stop walking (a latched walk)', group: 'nav' as const, priority: 10, hint: false }),
    Object.freeze({ id: ACTION.weapon1, label: 'Popper', description: 'Take the Crumb Popper', group: 'nav' as const, priority: 20, hint: false }),
    Object.freeze({ id: ACTION.weapon2, label: 'Cannon', description: 'Take the Squirt Cannon', group: 'nav' as const, priority: 21, hint: false }),
    Object.freeze({ id: ACTION.weaponNext, label: 'Swap', description: 'Swap blasters', group: 'nav' as const, priority: 22, hint: false }),
    Object.freeze({ id: ACTION.map, label: 'Map', description: 'Show or hide the map of what you have seen', group: 'context' as const, priority: 10 }),
    Object.freeze({ id: ACTION.pause, label: 'Pause', description: 'Pause or resume, and show the controls', group: 'context' as const, priority: 20 }),
    Object.freeze({ id: ACTION.restart, label: 'Restart', description: 'Start the level again (from the pause card or after a run)', group: 'context' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION.point, label: 'Click', description: 'Fire at the view, or press a button of the pad', group: 'nav' as const, priority: 40, hint: false, chip: 'Click' }),
    Object.freeze({ id: ACTION.look, label: 'Right click', description: 'Use what is in front of you, like E', group: 'nav' as const, priority: 41, hint: false }),
    Object.freeze({ id: ACTION.quit, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    // WASD by position, so AZERTY and Dvorak keep the shape; the arrows walk and turn.
    Object.freeze({ action: ACTION.forward, chords: Object.freeze([code('w'), parseChord('up')]) }),
    Object.freeze({ action: ACTION.back, chords: Object.freeze([code('s'), parseChord('down')]) }),
    Object.freeze({ action: ACTION.left, chords: Object.freeze([code('a')]) }),
    Object.freeze({ action: ACTION.right, chords: Object.freeze([code('d')]) }),
    Object.freeze({ action: ACTION.turnLeft, chords: Object.freeze([parseChord('left')]) }),
    Object.freeze({ action: ACTION.turnRight, chords: Object.freeze([parseChord('right')]) }),
    Object.freeze({ action: ACTION.aimLeft, chords: keys('j') }),
    Object.freeze({ action: ACTION.aimRight, chords: keys('l') }),
    Object.freeze({ action: ACTION.stop, chords: Object.freeze([code('x')]) }),
    Object.freeze({ action: ACTION.fire, chords: keys('space', 'f') }),
    Object.freeze({ action: ACTION.use, chords: Object.freeze([code('e'), parseChord('enter'), parseChord('kpenter')]) }),
    Object.freeze({ action: ACTION.weapon1, chords: keys('1') }),
    Object.freeze({ action: ACTION.weapon2, chords: keys('2') }),
    Object.freeze({ action: ACTION.weaponNext, chords: Object.freeze([code('c')]) }),
    Object.freeze({ action: ACTION.map, chords: keys('m', 'tab') }),
    Object.freeze({ action: ACTION.pause, chords: keys('p') }),
    Object.freeze({ action: ACTION.restart, chords: keys('r') }),
    // 'down', not 'click': a real-time game must not wait for the button to come back up.
    Object.freeze({ action: ACTION.point, chords: Object.freeze([mouse('left')]) }),
    Object.freeze({ action: ACTION.look, chords: Object.freeze([mouse('right')]) }),
    Object.freeze({ action: ACTION.quit, chords: keys('q') }),
  ]),
});

// ─── Control schemes ─────────────────────────────────────────────────────────────────────────────

/** A key as the cards print it (`◄ ►` is `< >` on ASCII terminals), and what it does in a word. */
export type KeyHint = readonly [key: string, does: string];

/** How a terminal's keys become movement. */
export interface ControlScheme {
  readonly id: 'hold' | 'latch';
  /** The value `FsState.scheme` takes while this scheme is in use. */
  readonly state: number;
  /** How the keys behave, in a sentence (the debug HUD shows it; the player's card shows `keys`). */
  readonly summary: string;
  /** The few keys a run starts with, on the ready card and on the pause card. All the others are in the keymap. */
  readonly keys: readonly KeyHint[];
  /** What the ready card says starts the run. */
  readonly start: string;
  /** Movement and fire bits for this step. `tapped`: walk keys that went down since the last step (no repeats). */
  buttons(input: ActionState, tapped: (action: ActionId) => boolean): number;
}

const HOLD: ControlScheme = Object.freeze({
  id: 'hold' as const,
  state: SCHEME_HOLD,
  summary: 'Hold the keys to move.',
  keys: Object.freeze([['WASD', 'move'], ['◄ ►', 'turn'], ['Space', 'fire'], ['E', 'open']] as const),
  start: 'Space',
  buttons(input: ActionState): number {
    // `pressed` as well as `isHeld`: a tap that starts and ends between two steps still counts once.
    const on = (action: ActionId): boolean => input.isHeld(action) || input.pressed(action);
    let b = 0;
    if (on(ACTION.forward)) b |= BTN.FWD;
    if (on(ACTION.back)) b |= BTN.BACK;
    if (on(ACTION.left)) b |= BTN.LEFT;
    if (on(ACTION.right)) b |= BTN.RIGHT;
    if (on(ACTION.turnLeft)) b |= BTN.TURN_L;
    if (on(ACTION.turnRight)) b |= BTN.TURN_R;
    if (on(ACTION.aimLeft)) b |= BTN.AIM_L;
    if (on(ACTION.aimRight)) b |= BTN.AIM_R;
    if (on(ACTION.fire)) b |= BTN.FIRE;
    return b;
  },
});

const LATCH: ControlScheme = Object.freeze({
  id: 'latch' as const,
  state: SCHEME_LATCH,
  summary: 'This terminal reports no key release: W keeps walking until X.',
  keys: Object.freeze([['W', 'walk'], ['X', 'stop'], ['◄ ►', 'turn'], ['Space', 'fire'], ['E', 'open']] as const),
  start: 'W',
  buttons(input: ActionState, tapped: (action: ActionId) => boolean): number {
    // Presses only: a hold is something this terminal cannot tell us about. Turn, sidestep and
    // fire are `repeat` actions, so the terminal's auto-repeat keeps them coming while a key is down.
    let b = BTN.LATCH;
    // The walk keys count once per press: a held S stops the walk, and must not turn round after it.
    // Stop comes the same way, so that it stays behind the walk it is to end.
    if (tapped(ACTION.forward)) b |= BTN.TAP_FWD;
    if (tapped(ACTION.back)) b |= BTN.TAP_BACK;
    if (tapped(ACTION.stop)) b |= BTN.TAP_STOP;
    if (input.pressed(ACTION.left)) b |= BTN.TAP_LEFT;
    if (input.pressed(ACTION.right)) b |= BTN.TAP_RIGHT;
    if (input.pressed(ACTION.turnLeft)) b |= BTN.TAP_TURN_L;
    if (input.pressed(ACTION.turnRight)) b |= BTN.TAP_TURN_R;
    if (input.pressed(ACTION.aimLeft)) b |= BTN.TAP_AIM_L;
    if (input.pressed(ACTION.aimRight)) b |= BTN.TAP_AIM_R;
    if (input.pressed(ACTION.fire)) b |= BTN.TAP_FIRE;
    return b;
  },
});

/** The same scheme while the pointer turns the view too: the cards name the mouse first, and the keys that go on working. */
const withMouse = (s: ControlScheme): ControlScheme =>
  Object.freeze({
    ...s,
    state: s.state | SCHEME_MOUSE,
    keys: Object.freeze(s.keys.map(([key, does]): KeyHint => (does === 'turn' ? [`Mouse/${key}`, 'look'] : does === 'fire' ? [`Click/${key}`, 'fire'] : [key, does]))),
    start: 'Click/Space',
  });

/** Every scheme, indexed by `FsState.scheme`: both, then both with the mouse. */
export const SCHEMES: readonly ControlScheme[] = Object.freeze([HOLD, LATCH, withMouse(HOLD), withMouse(LATCH)]);

/** The scheme for a terminal: `hold` when it reports key releases, else `latch`. */
export function schemeFor(caps: Pick<InputCaps, 'releaseEvents'>): ControlScheme {
  return caps.releaseEvents ? HOLD : LATCH;
}

/** `GameModule.controls` (see the file comment). */
export const FEATHERSTORM_CONTROLS: ControlsSpec = Object.freeze({
  schemes: Object.freeze(['hold', 'latch'] as const),
  tierB: 'latch' as const,
  actions: Object.freeze({ up: ACTION.forward, down: ACTION.back, left: ACTION.left, right: ACTION.right, stop: ACTION.stop }),
  mouse: Object.freeze({ look: 'sideways' as const }),
  help: (scheme: ControlSchemeId, keys: (action: ActionId) => string): string =>
    `${scheme === 'latch' ? `${keys(ACTION.forward)} walks on, ${keys(ACTION.stop)} stops.` : `${[ACTION.forward, ACTION.left, ACTION.back, ACTION.right].map(keys).join(' ')} walk.`} Turn with the mouse or ${keys(ACTION.turnLeft)} ${keys(ACTION.turnRight)}.`,
});

/** The scheme a state was last driven with (for the cards). */
export function schemeOf(state: number): ControlScheme {
  return SCHEMES[state] ?? HOLD;
}

// ─── Sampling ────────────────────────────────────────────────────────────────────────────────────

/** What `sample` reads from its context (tests build this by hand). */
export type SampleCtx = Pick<InputCtx, 'isHeld' | 'pressed' | 'released' | 'pointer' | 'caps' | 'view' | 'frame' | 'controls'>;

/**
 * `GameModule.sample`: this step's input, or null when there is nothing to say.
 *
 * The first step always says something, even with no key down: the input carries the scheme, and
 * the ready card must show the right keys before the player has pressed any.
 */
export function featherstormSample(ctx: SampleCtx): FsInput | null {
  const { controls } = ctx;
  const scheme = controls === undefined ? schemeFor(ctx.caps) : controls.scheme === 'latch' ? LATCH : HOLD;
  const mouse = controls !== undefined && ctx.caps.mouseMotion;
  const idle = (scheme === LATCH ? BTN.LATCH : 0) | (mouse ? BTN.MOUSE : 0);
  const tapped = (action: ActionId): boolean =>
    controls === undefined ? ctx.pressed(action) : action === ACTION.stop ? controls.stopped === true : controls.taps?.includes(action === ACTION.forward ? 'up' : 'down') === true;
  let b = idle | scheme.buttons(ctx, tapped);
  if (ctx.pressed(ACTION.use)) b |= BTN.USE;
  if (ctx.pressed(ACTION.weapon1)) b |= BTN.WEAPON_1;
  if (ctx.pressed(ACTION.weapon2)) b |= BTN.WEAPON_2;
  if (ctx.pressed(ACTION.weaponNext)) b |= BTN.WEAPON_NEXT;
  if (ctx.pressed(ACTION.map)) b |= BTN.MAP;
  if (ctx.pressed(ACTION.pause)) b |= BTN.PAUSE;
  if (ctx.pressed(ACTION.restart)) b |= BTN.RESTART;

  let t = 0;
  const pointer = ctx.pointer;
  if (pointer.known) {
    const layout = featherstormLayout(ctx.view.width, ctx.view.height);
    const onView = pointer.y < layout.viewRows;
    const button = padButtonAt(layout, pointer.x, pointer.y);
    if (pointer.buttons.has('left')) {
      if (button === undefined) {
        if (onView && pointer.inside) b |= BTN.FIRE;
      } else if (button.id === 'forward') b |= BTN.FWD;
      else if (button.id === 'back') b |= BTN.BACK;
      else if (button.id === 'turn-left') b |= BTN.TURN_L;
      else if (button.id === 'turn-right') b |= BTN.TURN_R;
    }
    if (button !== undefined && ctx.pressed(ACTION.point)) {
      if (button.id === 'use') b |= BTN.USE;
      else if (button.id === 'swap') b |= BTN.WEAPON_NEXT;
      else if (button.id === 'map') b |= BTN.MAP;
    }
    if (onView && ctx.pressed(ACTION.point)) {
      const chip = pauseChipAt(layout, pointer.x, pointer.y);
      if (chip === 0) b |= BTN.CLICK_GO;
      else if (chip === 1) b |= BTN.CLICK_AGAIN;
    }
    if (mouse && onView && pointer.inside && ctx.pressed(ACTION.look)) b |= BTN.USE;
    // Mouse look, only away from the pad: holding a pad button with a shaky hand does not turn the view.
    if (onView && controls !== undefined) t = clampTurn(controls.lookX);
  }
  // A new match starts with the scheme's announcement (ctx.frame is -1 before the first step).
  if (b === idle && t === 0 && ctx.frame > 0) return null;
  return { b, t };
}

/** A turn in angle units, clamped to what one step may turn. */
const clampTurn = (turn: number): number => Math.max(-PLAYER.turnInputMax, Math.min(PLAYER.turnInputMax, turn));

/** `GameModule.input`: nothing is event-driven here; `sample` reads the action state every step. */
export function featherstormInput(_ev: InputEvent, _ctx: Pick<InputCtx, 'actions'>): FsInput | null {
  return null;
}
