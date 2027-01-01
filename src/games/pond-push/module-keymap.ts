/**
 * Pond Push's controls (catalog report 04 §5.4):
 * - Keyboard: Tab (Shift+Tab) cycles your ducks, 1–4 picks one, ←/→ turn its arrow one of 16
 *   directions, ↑/↓ set its power (0 = stay, up to 5), Enter or Space locks your plan in. P pauses,
 *   Enter starts the next match once one has ended, Q quits to the hub.
 * - Mouse: press on one of your ducks and drag; its arrow goes the way the pointer went (how far
 *   sets the power; back where it was pressed means "stay"). A plain click on a duck, or on its number
 *   in the controls, only selects it. Click LOCK IN to lock, the pause card to go on, and anywhere
 *   after a match for the next.
 * - Before the first plan of a local match the setup card (setup.ts) takes ↑/↓ or Tab (row), ←/→
 *   (choice), Enter (start) and clicks on its choices and its arrows. Nothing else answers then.
 *
 * The host resolves keys against the keymap (after remaps); mouse drags arrive as raw events, which
 * `pondInput` turns into floe units with the layout the renderer uses for the same view size.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { Mod, parseChord, toFixed } from '../../engine/contracts/index.js';
import { POND_PUSH_ID } from './meta.js';
import type { PondInput } from './module-state.js';
import { pondSetupCard, setupChipAt } from './setup.js';
import { cellToWorld, duckBox, duckNumberAt, inRect, lastDrawn, pausePanel, pondLayout } from './surface-layout.js';

export const ACTION_NEXT_DUCK: ActionId = `${POND_PUSH_ID}.next-duck`;
export const ACTION_PREV_DUCK: ActionId = `${POND_PUSH_ID}.prev-duck`;
export const ACTION_LEFT: ActionId = `${POND_PUSH_ID}.turn-left`;
export const ACTION_RIGHT: ActionId = `${POND_PUSH_ID}.turn-right`;
export const ACTION_UP: ActionId = `${POND_PUSH_ID}.power-up`;
export const ACTION_DOWN: ActionId = `${POND_PUSH_ID}.power-down`;
export const ACTION_LOCK: ActionId = `${POND_PUSH_ID}.lock`;
export const ACTION_DUCK: ActionId = `${POND_PUSH_ID}.duck`;
export const ACTION_PAUSE: ActionId = `${POND_PUSH_ID}.pause`;
export const ACTION_DRAG: ActionId = `${POND_PUSH_ID}.drag`;
export const ACTION_QUIT: ActionId = 'game.quit';
/** One action per duck number (`pond-push.duck1` … `duck4`). */
export const DUCK_ACTIONS: readonly ActionId[] = Object.freeze(Array.from({ length: 4 }, (_, i) => `${ACTION_DUCK}${i + 1}`));

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const POND_KEYMAP: Keymap = Object.freeze({
  context: `game:${POND_PUSH_ID}`,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_NEXT_DUCK, label: 'Duck', description: 'Select your next duck', group: 'primary' as const, repeat: true, priority: 10, chip: Object.freeze({ ascii: 'Tab', unicode: 'Tab' }) }),
    Object.freeze({ id: ACTION_PREV_DUCK, label: 'Previous duck', description: 'Select your previous duck', group: 'primary' as const, repeat: true, priority: 11, hint: false }),
    Object.freeze({ id: ACTION_LEFT, label: 'Turn', description: "Turn the selected duck's arrow anticlockwise", group: 'primary' as const, repeat: true, priority: 12, chip: Object.freeze({ ascii: 'Left/Right', unicode: '←→' }) }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Turn right', description: "Turn the selected duck's arrow clockwise", group: 'primary' as const, repeat: true, priority: 13, hint: false }),
    Object.freeze({ id: ACTION_UP, label: 'Power', description: 'More push for the selected duck (up to 5)', group: 'primary' as const, repeat: true, priority: 14, chip: Object.freeze({ ascii: 'Up/Down', unicode: '↑↓' }) }),
    Object.freeze({ id: ACTION_DOWN, label: 'Less power', description: 'Less push for the selected duck (0 stays put)', group: 'primary' as const, repeat: true, priority: 15, hint: false }),
    Object.freeze({ id: ACTION_LOCK, label: 'Lock in', description: 'Lock your plan in (or start the next match)', group: 'primary' as const, priority: 16 }),
    ...DUCK_ACTIONS.map((id, i) =>
      Object.freeze({ id, label: `Duck ${i + 1}`, description: `Select your duck number ${i + 1}`, group: 'nav' as const, priority: 20 + i, hint: false }),
    ),
    Object.freeze({ id: ACTION_DRAG, label: 'Drag to aim', description: 'Press on one of your ducks and drag: direction and length set its slide', group: 'nav' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume (not over LAN)', group: 'context' as const, priority: 20 }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: ACTION_NEXT_DUCK, chords: keys('tab') }),
    Object.freeze({ action: ACTION_PREV_DUCK, chords: Object.freeze([Object.freeze({ kind: 'key' as const, key: 'tab', mods: Mod.Shift })]) }),
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION_UP, chords: Object.freeze([parseChord('up'), code('w'), parseChord('k')]) }),
    Object.freeze({ action: ACTION_DOWN, chords: Object.freeze([parseChord('down'), code('s'), parseChord('j')]) }),
    Object.freeze({ action: ACTION_LOCK, chords: keys('enter', 'space', 'kpenter') }),
    ...DUCK_ACTIONS.map((action, i) => Object.freeze({ action, chords: keys(String(i + 1)) })),
    Object.freeze({ action: ACTION_DRAG, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
    Object.freeze({ action: ACTION_PAUSE, chords: keys('p') }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

/** `GameModule.input`: the input an event's resolved actions (or a mouse drag) stand for, or null. */
export function pondInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): PondInput | null {
  const a = ctx.actions;
  if (a.includes(ACTION_PREV_DUCK)) return { kind: 'cycle', delta: -1 };
  if (a.includes(ACTION_NEXT_DUCK)) return { kind: 'cycle', delta: 1 };
  if (a.includes(ACTION_LEFT)) return { kind: 'rotate', delta: -1 };
  if (a.includes(ACTION_RIGHT)) return { kind: 'rotate', delta: 1 };
  if (a.includes(ACTION_UP)) return { kind: 'power', delta: 1 };
  if (a.includes(ACTION_DOWN)) return { kind: 'power', delta: -1 };
  // Lock doubles as "next match" on the result card (the step knows which applies).
  if (a.includes(ACTION_LOCK)) return { kind: 'lock' };
  for (let i = 0; i < DUCK_ACTIONS.length; i++) if (a.includes(DUCK_ACTIONS[i]!)) return { kind: 'select', duck: i };
  if (a.includes(ACTION_PAUSE)) return { kind: 'pause' };
  if (ev.type === 'mouse' && ev.button === 'left' && (ev.action === 'down' || ev.action === 'drag' || ev.action === 'up')) {
    const lay = pondLayout(ctx.view.width, ctx.view.height);
    if (ev.action === 'down' && inRect(lay.lock, ev.x, ev.y)) return { kind: 'lock', by: 'click' };
    const w = cellToWorld(lay, ev.x, ev.y);
    const stage = ev.action === 'down' ? 'start' : ev.action === 'drag' ? 'move' : 'end';
    const at = { kind: 'drag' as const, stage, x: toFixed(clampWorld(w.x)), y: toFixed(clampWorld(w.y)) } as const;
    if (ev.action !== 'down') return at;
    // This has no state to ask, so a press carries everything it may have hit: how large the ducks are
    // drawn, a choice of the setup card, a duck's number, the pause card. The step takes what is up.
    const chip = setupChipAt(pondSetupCard(lay.pond), ev.x, ev.y);
    const number = duckNumberAt(lay, ev.x, ev.y);
    return { ...at, ...(lastDrawn.figures ? { duck: duckBox(lay) } : {}), ...(chip !== undefined ? { pick: chip.pick } : {}), ...(number !== undefined ? { number } : {}), ...(inRect(pausePanel(lay), ev.x, ev.y) ? { resume: true as const } : {}) };
  }
  return null;
}

function clampWorld(v: number): number {
  return Math.max(-60, Math.min(60, v));
}
