/**
 * Bread Lobbers' controls (research 04 §5.3).
 *
 * Keys: ←/→ turn the aim a degree (Shift: five), ↑/↓ change the power a point (Shift: five), A/D
 * waddle, 1–6 pick a kind of bread (Tab steps through them), Space or Enter throws. H is the
 * how-to-play card, P pauses, Q quits. Nothing needs a key held: every key works by taps and by the
 * terminal's own auto-repeat, so it plays the same without key-release events.
 *
 * Before the first turn the how-to-play card is also the match setup: ↑/↓ pick a row (ducks, each bot
 * duck's level, the turn limit), ←/→ change it, or click a chip or an arrow; Space, Enter or a click
 * on START starts the match. At the end of a round Space goes on and S goes back to the setup.
 *
 * Mouse: press on the pond, drag back and let go, like a slingshot: the throw goes opposite to the
 * drag, as hard as the drag is long (a dotted arc shows where it starts). Click a kind of bread to
 * pick it, the keys drawn beside the gauges to waddle and to trim the aim, the power gauge to set the
 * power (or drag along it), THROW to throw with the aim as it stands; the wheel trims the power. A
 * right click lets go of a drag without throwing. Cards answer only where something is drawn.
 *
 * `lobInput` is a pure function of the event and the view's size: the layout says which cell is
 * which chip and which map pixel, and the step does the rest.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap, MouseInputEvent, Size } from '../../engine/contracts/index.js';
import { Mod, parseChord } from '../../engine/contracts/index.js';
import { LOB_ID } from './meta.js';
import { MAX_POWER, MIN_POWER, WEAPONS, WEAPON_COUNT } from './rules.js';
import { cardTapAt, inRect, lobLayout, mapAt, powerAt, setupLayout, setupPickAt, type LobLayout } from './surface-layout.js';
import { TAP_ALL, type LobInput } from './types.js';

export const ACTION_AIM_LEFT: ActionId = `${LOB_ID}.aim-left`;
export const ACTION_AIM_RIGHT: ActionId = `${LOB_ID}.aim-right`;
export const ACTION_AIM_LEFT_FAST: ActionId = `${LOB_ID}.aim-left-fast`;
export const ACTION_AIM_RIGHT_FAST: ActionId = `${LOB_ID}.aim-right-fast`;
export const ACTION_POWER_UP: ActionId = `${LOB_ID}.power-up`;
export const ACTION_POWER_DOWN: ActionId = `${LOB_ID}.power-down`;
export const ACTION_POWER_UP_FAST: ActionId = `${LOB_ID}.power-up-fast`;
export const ACTION_POWER_DOWN_FAST: ActionId = `${LOB_ID}.power-down-fast`;
export const ACTION_WALK_LEFT: ActionId = `${LOB_ID}.walk-left`;
export const ACTION_WALK_RIGHT: ActionId = `${LOB_ID}.walk-right`;
export const ACTION_FIRE: ActionId = `${LOB_ID}.fire`;
export const ACTION_NEXT_WEAPON: ActionId = `${LOB_ID}.next-bread`;
export const ACTION_PREV_WEAPON: ActionId = `${LOB_ID}.prev-bread`;
export const ACTION_WEAPON: ActionId = `${LOB_ID}.bread`;
export const ACTION_PULL: ActionId = `${LOB_ID}.slingshot`;
export const ACTION_SETUP: ActionId = `${LOB_ID}.setup`;
export const ACTION_HELP: ActionId = `${LOB_ID}.help`;
export const ACTION_PAUSE: ActionId = `${LOB_ID}.pause`;
export const ACTION_QUIT: ActionId = 'game.quit';
/** One action per kind of bread for the digit keys (`bread-lobbers.bread1` … `bread6`). */
export const WEAPON_ACTIONS: readonly ActionId[] = Object.freeze(Array.from({ length: WEAPON_COUNT }, (_, i) => `${ACTION_WEAPON}${i + 1}`));

/** Degrees or points a Shift+arrow moves the aim by, pixels a waddle key or button asks for, points a wheel notch trims. */
export const FAST_STEP = 5;
export const KEY_WALK = 1;
export const BUTTON_WALK = 4;
export const WHEEL_POWER = 2;

/** A key by its place on the keyboard (WASD stays put on AZERTY), whatever modifiers are down. */
const code = (c: string): Chord => Object.freeze(parseChord(`code:${c}`));
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));
const shift = (key: string): Chord => Object.freeze({ kind: 'key' as const, key, mods: Mod.Shift });

export const LOB_KEYMAP: Keymap = Object.freeze({
  context: `game:${LOB_ID}`,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_FIRE, label: 'Throw', description: 'Throw the bread with the aim as it stands; also starts the match and the next round', group: 'primary' as const, priority: 10 }),
    Object.freeze({ id: ACTION_AIM_LEFT, label: 'Aim', description: 'Turn the aim one degree to the left', group: 'nav' as const, priority: 10, repeat: true, chip: Object.freeze({ ascii: 'Left/Right', unicode: '←→' }) }),
    Object.freeze({ id: ACTION_AIM_RIGHT, label: 'Aim right', description: 'Turn the aim one degree to the right', group: 'nav' as const, priority: 11, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_AIM_LEFT_FAST, label: 'Aim left fast', description: `Turn the aim ${FAST_STEP} degrees to the left`, group: 'nav' as const, priority: 12, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_AIM_RIGHT_FAST, label: 'Aim right fast', description: `Turn the aim ${FAST_STEP} degrees to the right`, group: 'nav' as const, priority: 13, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_POWER_UP, label: 'Power', description: 'One point more power', group: 'nav' as const, priority: 20, repeat: true, chip: Object.freeze({ ascii: 'Up/Down', unicode: '↑↓' }) }),
    Object.freeze({ id: ACTION_POWER_DOWN, label: 'Less power', description: 'One point less power', group: 'nav' as const, priority: 21, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_POWER_UP_FAST, label: 'More power fast', description: `${FAST_STEP} points more power`, group: 'nav' as const, priority: 22, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_POWER_DOWN_FAST, label: 'Less power fast', description: `${FAST_STEP} points less power`, group: 'nav' as const, priority: 23, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_WALK_LEFT, label: 'Waddle', description: 'Waddle left (uses fuel)', group: 'nav' as const, priority: 30, repeat: true, chip: 'A/D' }),
    Object.freeze({ id: ACTION_WALK_RIGHT, label: 'Waddle right', description: 'Waddle right (uses fuel)', group: 'nav' as const, priority: 31, repeat: true, hint: false }),
    ...WEAPON_ACTIONS.map((id, i) =>
      Object.freeze({
        id,
        label: i === 0 ? 'Bread' : WEAPONS[i]!.name,
        description: `Pick the ${WEAPONS[i]!.name}`,
        group: 'context' as const,
        priority: 10 + i,
        ...(i === 0 ? { chip: Object.freeze({ ascii: '1-6', unicode: '1–6' }) } : { hint: false }),
      }),
    ),
    Object.freeze({ id: ACTION_NEXT_WEAPON, label: 'Next bread', description: 'Pick the next kind of bread in stock', group: 'context' as const, priority: 20, hint: false }),
    Object.freeze({ id: ACTION_PREV_WEAPON, label: 'Previous bread', description: 'Pick the previous kind of bread in stock', group: 'context' as const, priority: 21, hint: false }),
    Object.freeze({ id: ACTION_PULL, label: 'Slingshot', description: 'Press, drag back and let go to throw; click a chip to pick bread', group: 'context' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_SETUP, label: 'Setup', description: 'After a round: back to the match setup', group: 'context' as const, priority: 35, hint: false }),
    Object.freeze({ id: ACTION_HELP, label: 'How to play', description: 'Show or hide the how-to-play card', group: 'help' as const, priority: 10 }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume (the turn timer stops)', group: 'context' as const, priority: 40, hint: false }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: ACTION_FIRE, chords: keys('space', 'enter', 'kpenter') }),
    Object.freeze({ action: ACTION_AIM_LEFT, chords: keys('left') }),
    Object.freeze({ action: ACTION_AIM_RIGHT, chords: keys('right') }),
    Object.freeze({ action: ACTION_AIM_LEFT_FAST, chords: Object.freeze([shift('left')]) }),
    Object.freeze({ action: ACTION_AIM_RIGHT_FAST, chords: Object.freeze([shift('right')]) }),
    Object.freeze({ action: ACTION_POWER_UP, chords: keys('up') }),
    Object.freeze({ action: ACTION_POWER_DOWN, chords: keys('down') }),
    Object.freeze({ action: ACTION_POWER_UP_FAST, chords: Object.freeze([shift('up'), parseChord('pageup')]) }),
    Object.freeze({ action: ACTION_POWER_DOWN_FAST, chords: Object.freeze([shift('down'), parseChord('pagedown')]) }),
    Object.freeze({ action: ACTION_WALK_LEFT, chords: Object.freeze([code('a')]) }),
    Object.freeze({ action: ACTION_WALK_RIGHT, chords: Object.freeze([code('d')]) }),
    ...WEAPON_ACTIONS.map((action, i) => Object.freeze({ action, chords: keys(String(i + 1), `kp${i + 1}`) })),
    Object.freeze({ action: ACTION_NEXT_WEAPON, chords: keys('tab') }),
    Object.freeze({ action: ACTION_PREV_WEAPON, chords: Object.freeze([shift('tab')]) }),
    Object.freeze({ action: ACTION_PULL, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
    Object.freeze({ action: ACTION_SETUP, chords: keys('s') }),
    Object.freeze({ action: ACTION_HELP, chords: keys('h', '?') }),
    Object.freeze({ action: ACTION_PAUSE, chords: keys('p') }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

/** Aim nudges by action: degrees (left is up the scale: 0 right, 180 left) and power. */
const NUDGES: readonly (readonly [ActionId, number, number])[] = Object.freeze([
  [ACTION_AIM_LEFT_FAST, FAST_STEP, 0],
  [ACTION_AIM_RIGHT_FAST, -FAST_STEP, 0],
  [ACTION_POWER_UP_FAST, 0, FAST_STEP],
  [ACTION_POWER_DOWN_FAST, 0, -FAST_STEP],
  [ACTION_AIM_LEFT, 1, 0],
  [ACTION_AIM_RIGHT, -1, 0],
  [ACTION_POWER_UP, 0, 1],
  [ACTION_POWER_DOWN, 0, -1],
]);

/** A press: the bar's own controls, else the slingshot with whatever a card has at that cell. */
function pressInput(x: number, y: number, view: Size, lay: LobLayout): LobInput | null {
  for (let i = 0; i < lay.chips.length; i++) if (inRect(lay.chips[i], x, y)) return { kind: 'weapon', weapon: i };
  if (inRect(lay.walkLeft, x, y)) return { kind: 'walk', dx: -BUTTON_WALK };
  if (inRect(lay.walkRight, x, y)) return { kind: 'walk', dx: BUTTON_WALK };
  if (inRect(lay.aimLeft, x, y)) return { kind: 'aim', da: 1, dp: 0 };
  if (inRect(lay.aimRight, x, y)) return { kind: 'aim', da: -1, dp: 0 };
  if (inRect(lay.powerDown, x, y)) return { kind: 'aim', da: 0, dp: -1 };
  if (inRect(lay.powerUp, x, y)) return { kind: 'aim', da: 0, dp: 1 };
  if (inRect(lay.fire, x, y)) return { kind: 'throw' };
  const at = mapAt(lay, x, y);
  if (inRect(lay.gauges[2], x, y)) return { kind: 'pull', phase: 'press', ...at, power: powerAt(lay, x)! };
  // The step knows which card is up, if any; the press only says what it would hit on each.
  const pick = setupPickAt(setupLayout(view.width, view.height), x, y);
  const card = cardTapAt(lay, x, y);
  const hits = { ...(pick === undefined ? {} : { pick }), ...(card === 0 ? {} : { card }) };
  if (inRect(lay.world, x, y)) return { kind: 'pull', phase: 'start', ...at, ...hits };
  return pick === undefined && card === 0 ? null : { kind: 'pull', phase: 'press', ...at, ...hits };
}

/** A mouse event as an input. */
function mouseInput(ev: MouseInputEvent, view: Size): LobInput | null {
  if (ev.action === 'wheel') {
    if (ev.wheel !== 'up' && ev.wheel !== 'down') return null;
    const notches = Math.max(1, Math.min(8, Math.round(ev.notches ?? 1)));
    return { kind: 'aim', da: 0, dp: (ev.wheel === 'up' ? WHEEL_POWER : -WHEEL_POWER) * notches };
  }
  const lay = lobLayout(view.width, view.height);
  if (lay.crop) return ev.action === 'down' && ev.button === 'left' ? { kind: 'next' } : null;
  if (ev.action === 'down' && ev.button === 'right') return { kind: 'pull', phase: 'cancel', x: 0, y: 0 };
  if (ev.button !== 'left') return null;
  if (ev.action === 'down') return pressInput(ev.x, ev.y, view, lay);
  if (ev.action !== 'drag' && ev.action !== 'up') return null;
  // What is being dragged, the slingshot or the power gauge, only the step knows: it gets both readings.
  return { kind: 'pull', phase: ev.action === 'drag' ? 'move' : 'end', ...mapAt(lay, ev.x, ev.y), power: powerAt(lay, ev.x)! };
}

/** `GameModule.input`: the input an event stands for, or null. */
export function lobInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): LobInput | null {
  if (ev.type === 'mouse') return mouseInput(ev, ctx.view);
  const actions = ctx.actions;
  if (actions.length === 0) return null;
  if (actions.includes(ACTION_FIRE)) return { kind: 'fire' };
  for (const [action, da, dp] of NUDGES) if (actions.includes(action)) return { kind: 'aim', da, dp };
  if (actions.includes(ACTION_WALK_LEFT)) return { kind: 'walk', dx: -KEY_WALK };
  if (actions.includes(ACTION_WALK_RIGHT)) return { kind: 'walk', dx: KEY_WALK };
  for (let i = 0; i < WEAPON_COUNT; i++) if (actions.includes(WEAPON_ACTIONS[i]!)) return { kind: 'weapon', weapon: i };
  if (actions.includes(ACTION_NEXT_WEAPON)) return { kind: 'cycle', dir: 1 };
  if (actions.includes(ACTION_PREV_WEAPON)) return { kind: 'cycle', dir: -1 };
  if (actions.includes(ACTION_SETUP)) return { kind: 'setup' };
  if (actions.includes(ACTION_HELP)) return { kind: 'help' };
  if (actions.includes(ACTION_PAUSE)) return { kind: 'pause' };
  return null;
}

const PULL_PHASES: ReadonlySet<string> = new Set(['start', 'press', 'move', 'end', 'cancel']);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const optional = (v: unknown, min: number, max: number): boolean => v === undefined || (isInt(v) && v >= min && v <= max);

/** True when `value` is a well-formed LobInput (replays, saves and LAN relays are untrusted). */
export function isLobInput(value: unknown): value is LobInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  switch (v['kind']) {
    case 'aim':
      return isInt(v['da']) && isInt(v['dp']);
    case 'set':
      return isInt(v['angle']) && isInt(v['power']) && (v['weapon'] === undefined || isInt(v['weapon']));
    case 'weapon':
      return isInt(v['weapon']);
    case 'cycle':
      return v['dir'] === 1 || v['dir'] === -1;
    case 'walk':
      return isInt(v['dx']);
    case 'shot':
      return isInt(v['angle']) && isInt(v['power']) && isInt(v['weapon']);
    case 'pull':
      return typeof v['phase'] === 'string' && PULL_PHASES.has(v['phase']) && isInt(v['x']) && isInt(v['y']) && optional(v['pick'], 0, Infinity) && optional(v['card'], 0, TAP_ALL) && optional(v['power'], MIN_POWER, MAX_POWER);
    case 'fire':
    case 'throw':
    case 'pass':
    case 'next':
    case 'setup':
    case 'pause':
    case 'help':
      return true;
    default:
      return false;
  }
}
