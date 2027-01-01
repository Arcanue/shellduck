/**
 * Splat Standoff's controls (catalog §2.3).
 *
 * Keys: ←/→ or A/D move the cursor on the focused bank (your spot on the near bank, the target on
 * the far one), 1–5 pick a spot there directly, Tab switches banks (↑/W far, ↓/S near), Shift+←/→
 * aims the move two spots over (a Dive). F or Space Shoot, B Brace, R Reload, L Lob; picking Shoot
 * or Lob moves the cursor to the far bank. Enter locks in, and continues on every card. H or ? shows
 * the rules, X skips the practice drill, Q quits.
 *
 * Mouse: click a cover on your bank to move there, a cover on the far bank to target it, a button
 * on the action bar, or LOCK IN; a click anywhere continues on a card. The drill's first card has two
 * chips, Drill and Skip it, and its lessons one in the header. Right-click drops the target.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { SPLAT_ID } from './meta.js';
import { DRAFT_ACTIONS, type DraftAction, type DrillChip, type SplatInput, type TapZone } from './module-state.js';
import { ACTIONS, SPOTS, planCode, planFromCode } from './rules.js';
import { zoneAtView } from './surface-layout.js';

const id = (name: string): ActionId => `${SPLAT_ID}.${name}`;

export const ACTION_LEFT = id('left');
export const ACTION_RIGHT = id('right');
export const ACTION_DIVE_LEFT = id('dive-left');
export const ACTION_DIVE_RIGHT = id('dive-right');
export const ACTION_FAR = id('far');
export const ACTION_NEAR = id('near');
export const ACTION_SWITCH = id('switch');
export const ACTION_SHOOT = id('shoot');
export const ACTION_BRACE = id('brace');
export const ACTION_RELOAD = id('reload');
export const ACTION_LOB = id('lob');
export const ACTION_PRIMARY = id('primary');
export const ACTION_LOCK = id('lock');
export const ACTION_HELP = id('help');
export const ACTION_SKIP = id('skip');
export const ACTION_CLICK = id('click');
export const ACTION_CLEAR = id('clear');
export const ACTION_QUIT: ActionId = 'game.quit';
/** One action per spot for the digit keys (`splat-standoff.spot1` … `spot5`). */
export const SPOT_ACTIONS: readonly ActionId[] = Object.freeze(Array.from({ length: SPOTS }, (_, i) => id(`spot${i + 1}`)));

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));
const mouse = (button: 'left' | 'right'): Chord => Object.freeze({ kind: 'mouse' as const, button, action: 'down' as const });
const arrows = Object.freeze({ ascii: '<- ->', unicode: '←→' });

export const SPLAT_KEYMAP: Keymap = Object.freeze({
  context: `game:${SPLAT_ID}`,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_LOCK, label: 'Lock in', description: 'Lock your plan in, or continue', group: 'primary' as const, priority: 10 }),
    Object.freeze({ id: ACTION_SHOOT, label: 'Shoot', description: 'Shoot a far spot (1 pellet)', group: 'primary' as const, priority: 20 }),
    Object.freeze({ id: ACTION_BRACE, label: 'Brace', description: 'Brace behind your cover (earns the Charge)', group: 'primary' as const, priority: 21 }),
    Object.freeze({ id: ACTION_RELOAD, label: 'Reload', description: 'Refill your three pellets (earns the Charge)', group: 'primary' as const, priority: 22 }),
    Object.freeze({ id: ACTION_LOB, label: 'Lob', description: 'Lob over cover at a far spot (uses the Charge)', group: 'primary' as const, priority: 23 }),
    Object.freeze({ id: ACTION_PRIMARY, label: 'Shoot', description: 'Shoot, or continue on a card', group: 'primary' as const, priority: 24, hint: false }),
    Object.freeze({ id: ACTION_LEFT, label: 'Spot', description: 'Move the cursor left on the focused bank', group: 'nav' as const, priority: 10, repeat: true, chip: arrows }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Move the cursor right on the focused bank', group: 'nav' as const, priority: 11, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_SWITCH, label: 'Aim', description: 'Switch between your bank (your spot) and the far bank (the target)', group: 'nav' as const, priority: 12 }),
    Object.freeze({ id: ACTION_FAR, label: 'Far bank', description: 'Cursor to the far bank: choose the target', group: 'nav' as const, priority: 13, hint: false }),
    Object.freeze({ id: ACTION_NEAR, label: 'Near bank', description: 'Cursor to your bank: choose your spot', group: 'nav' as const, priority: 14, hint: false }),
    Object.freeze({ id: ACTION_DIVE_LEFT, label: 'Dive', description: 'Aim your move two spots to the left (a Dive: no action that round)', group: 'nav' as const, priority: 15, hint: false }),
    Object.freeze({ id: ACTION_DIVE_RIGHT, label: 'Dive right', description: 'Aim your move two spots to the right (a Dive: no action that round)', group: 'nav' as const, priority: 16, hint: false }),
    ...SPOT_ACTIONS.map((action, i) =>
      Object.freeze({
        id: action,
        label: i === 0 ? 'Pick' : `Spot ${i + 1}`,
        description: `Pick spot ${i + 1} on the focused bank`,
        group: 'nav' as const,
        priority: 20 + i,
        ...(i === 0 ? { chip: Object.freeze({ ascii: '1-5', unicode: '1–5' }) } : { hint: false }),
      }),
    ),
    Object.freeze({ id: ACTION_CLICK, label: 'Click', description: 'Click a cover, an action or LOCK IN', group: 'nav' as const, priority: 40, hint: false }),
    Object.freeze({ id: ACTION_CLEAR, label: 'Drop target', description: 'Right-click: drop the target', group: 'nav' as const, priority: 41, hint: false }),
    Object.freeze({ id: ACTION_HELP, label: 'Rules', description: 'Show or hide the rules card', group: 'help' as const, priority: 10 }),
    Object.freeze({ id: ACTION_SKIP, label: 'Skip drill', description: 'Skip the practice drill', group: 'help' as const, priority: 11, hint: false }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d')]) }),
    Object.freeze({ action: ACTION_DIVE_LEFT, chords: keys('shift+left') }),
    Object.freeze({ action: ACTION_DIVE_RIGHT, chords: keys('shift+right') }),
    Object.freeze({ action: ACTION_FAR, chords: Object.freeze([parseChord('up'), code('w')]) }),
    Object.freeze({ action: ACTION_NEAR, chords: Object.freeze([parseChord('down'), code('s')]) }),
    Object.freeze({ action: ACTION_SWITCH, chords: keys('tab') }),
    Object.freeze({ action: ACTION_SHOOT, chords: keys('f') }),
    Object.freeze({ action: ACTION_BRACE, chords: keys('b') }),
    Object.freeze({ action: ACTION_RELOAD, chords: keys('r') }),
    Object.freeze({ action: ACTION_LOB, chords: keys('l') }),
    Object.freeze({ action: ACTION_PRIMARY, chords: keys('space') }),
    Object.freeze({ action: ACTION_LOCK, chords: keys('enter', 'kpenter') }),
    ...SPOT_ACTIONS.map((action, i) => Object.freeze({ action, chords: keys(String(i + 1), `kp${i + 1}`) })),
    Object.freeze({ action: ACTION_HELP, chords: Object.freeze([parseChord('h'), Object.freeze({ kind: 'text' as const, text: '?' })]) }),
    Object.freeze({ action: ACTION_SKIP, chords: keys('x') }),
    Object.freeze({ action: ACTION_CLICK, chords: Object.freeze([mouse('left')]) }),
    Object.freeze({ action: ACTION_CLEAR, chords: Object.freeze([mouse('right')]) }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

const DRAFT_KEYS: readonly (readonly [ActionId, DraftAction])[] = Object.freeze([
  [ACTION_SHOOT, 'shoot'],
  [ACTION_BRACE, 'brace'],
  [ACTION_RELOAD, 'reload'],
  [ACTION_LOB, 'lob'],
]);

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function splatInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): SplatInput | null {
  const a = ctx.actions;
  if (a.length === 0) return null;
  // Shift+arrow resolves to the dive action alone (a plain arrow chord wants no modifier).
  if (a.includes(ACTION_DIVE_LEFT)) return { kind: 'dive', dir: -1 };
  if (a.includes(ACTION_DIVE_RIGHT)) return { kind: 'dive', dir: 1 };
  if (a.includes(ACTION_LEFT)) return { kind: 'cursor', dir: -1 };
  if (a.includes(ACTION_RIGHT)) return { kind: 'cursor', dir: 1 };
  if (a.includes(ACTION_LOCK)) return { kind: 'lock' };
  if (a.includes(ACTION_PRIMARY)) return { kind: 'primary' };
  for (const [action, draft] of DRAFT_KEYS) if (a.includes(action)) return { kind: 'action', action: draft };
  if (a.includes(ACTION_SWITCH)) return { kind: 'focus', bank: 'toggle' };
  if (a.includes(ACTION_FAR)) return { kind: 'focus', bank: 'far' };
  if (a.includes(ACTION_NEAR)) return { kind: 'focus', bank: 'near' };
  for (let i = 0; i < SPOTS; i++) if (a.includes(SPOT_ACTIONS[i]!)) return { kind: 'digit', spot: i };
  if (a.includes(ACTION_HELP)) return { kind: 'help', cmd: 'toggle' };
  if (a.includes(ACTION_SKIP)) return { kind: 'help', cmd: 'skip' };
  if (ev.type === 'mouse') {
    if (a.includes(ACTION_CLEAR)) return { kind: 'clear' };
    if (a.includes(ACTION_CLICK)) return { kind: 'tap', ...zoneAtView(ctx.view.width, ctx.view.height, ev.x, ev.y) };
  }
  return null;
}

const ZONES: readonly TapZone[] = Object.freeze(['near', 'far', 'action', 'lock', 'none']);
const CHIPS: readonly DrillChip[] = Object.freeze(['drill', 'skip', 'leave']);
const BANKS = Object.freeze(['near', 'far', 'toggle'] as const);

/** True when `value` is a well-formed SplatInput (replays, saves and LAN relays are untrusted). */
export function isSplatInput(value: unknown): value is SplatInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { kind?: unknown; spot?: unknown; dir?: unknown; bank?: unknown; action?: unknown; zone?: unknown; index?: unknown; chip?: unknown; plan?: unknown; cmd?: unknown };
  const spot = (s: unknown): boolean => Number.isInteger(s) && (s as number) >= 0 && (s as number) < SPOTS;
  switch (v.kind) {
    case 'digit':
      return spot(v.spot);
    case 'cursor':
    case 'dive':
      return v.dir === -1 || v.dir === 1;
    case 'focus':
      return BANKS.some((b) => b === v.bank);
    case 'action':
      return DRAFT_ACTIONS.some((d) => d === v.action);
    case 'tap':
      return ZONES.some((z) => z === v.zone) && spot(v.index) && (v.chip === undefined || CHIPS.some((c) => c === v.chip));
    case 'commit': {
      if (v.plan === null || typeof v.plan !== 'object') return false;
      const p = v.plan as { spot?: unknown; action?: unknown; target?: unknown };
      return spot(p.spot) && ACTIONS.some((k) => k === p.action) && (p.target === -1 || spot(p.target));
    }
    case 'help':
      return v.cmd === 'toggle' || v.cmd === 'skip';
    case 'primary':
    case 'clear':
    case 'lock':
    case 'next':
    case 'seal':
      return true;
    default:
      return false;
  }
}

/**
 * Two bytes for the three inputs a LAN peer relays (the draft edits stay on the machine that made
 * them): `next`, `seal`, and `commit` with its plan code (rules.ts `planCode`). The net layer sends
 * the commit's hash first and these bytes as the reveal.
 */
export function encodeRelay(input: SplatInput): Uint8Array | undefined {
  if (input.kind === 'next') return Uint8Array.of(1, 0);
  if (input.kind === 'seal') return Uint8Array.of(2, 0);
  if (input.kind === 'commit') return Uint8Array.of(3, planCode(input.plan));
  return undefined;
}

/** The input two relayed bytes stand for, or undefined when they are none (peers are untrusted). */
export function decodeRelay(bytes: Uint8Array): SplatInput | undefined {
  if (bytes.length !== 2) return undefined;
  if (bytes[0] === 1 && bytes[1] === 0) return { kind: 'next' };
  if (bytes[0] === 2 && bytes[1] === 0) return { kind: 'seal' };
  if (bytes[0] === 3) {
    const plan = planFromCode(bytes[1]!);
    return plan === undefined ? undefined : { kind: 'commit', plan };
  }
  return undefined;
}
