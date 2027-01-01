/**
 * Quack Bluff's controls (report 04 §5.5): ↑/↓ change the quantity, ←/→ the face, Enter bids what the
 * wheel shows, B calls Bluff!, E makes the exact call, digits 1–6 pick the face, ? shows how to play,
 * Q goes to the hub's menu (or quits under `sudocade play`). With the mouse: the wheel's arrows, the
 * scroll wheel over the quantity or the face (anywhere else on the wheel spins the quantity), and the
 * BID, BLUFF! and SPOT ON buttons; a click on the pond moves on after a reveal. Before the first
 * roll of a local match the match-setup card (setup.ts) takes the same keys (↑/↓ row, ←/→ choice,
 * Enter start) and clicks on its choices. With the rules open, a click beside the bid wheel closes them.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { hitAt, inside, qbLayout } from './layout.js';
import { SETUP_DOWN, qbSetupCard, setupChipAt } from './setup.js';
import { QB_ID } from './meta.js';
import type { QbInput } from './state.js';

export const ACTION_MORE: ActionId = `${QB_ID}.more`;
export const ACTION_LESS: ActionId = `${QB_ID}.less`;
export const ACTION_FACE_UP: ActionId = `${QB_ID}.face-up`;
export const ACTION_FACE_DOWN: ActionId = `${QB_ID}.face-down`;
export const ACTION_BID: ActionId = `${QB_ID}.bid`;
export const ACTION_BLUFF: ActionId = `${QB_ID}.bluff`;
export const ACTION_EXACT: ActionId = `${QB_ID}.exact`;
export const ACTION_HELP: ActionId = `${QB_ID}.help`;
export const ACTION_CLICK: ActionId = `${QB_ID}.click`;
export const ACTION_QUIT: ActionId = 'game.quit';
/** One action per face for the digit keys (`quack-bluff.face1` … `face6`). */
export const FACE_ACTIONS: readonly ActionId[] = Object.freeze(Array.from({ length: 6 }, (_, i) => `${QB_ID}.face${i + 1}`));

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const QB_KEYMAP: Keymap = Object.freeze({
  context: `game:${QB_ID}`,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_MORE, label: 'Qty', description: 'Raise the quantity on the bid wheel', group: 'nav' as const, priority: 10, chip: Object.freeze({ ascii: 'Up/Dn', unicode: '↑↓' }) }),
    Object.freeze({ id: ACTION_LESS, label: 'Less', description: 'Lower the quantity on the bid wheel', group: 'nav' as const, priority: 11, hint: false }),
    Object.freeze({ id: ACTION_FACE_UP, label: 'Face', description: 'Next face on the bid wheel', group: 'nav' as const, priority: 12, chip: Object.freeze({ ascii: 'L/R', unicode: '←→' }) }),
    Object.freeze({ id: ACTION_FACE_DOWN, label: 'Prev face', description: 'Previous face on the bid wheel', group: 'nav' as const, priority: 13, hint: false }),
    Object.freeze({ id: ACTION_BID, label: 'Bid', description: 'Bid what the wheel shows; after a reveal, go on', group: 'primary' as const, priority: 10 }),
    Object.freeze({ id: ACTION_BLUFF, label: 'Bluff!', description: 'Call Bluff! on the last bid', group: 'primary' as const, priority: 11 }),
    Object.freeze({ id: ACTION_EXACT, label: 'Spot on', description: 'Claim the last bid is exactly right (when the match allows it)', group: 'primary' as const, priority: 12 }),
    ...FACE_ACTIONS.map((id, i) =>
      Object.freeze({
        id,
        label: i === 0 ? 'Face' : `Face ${i + 1}`,
        description: `Set the wheel's face to ${i + 1}`,
        group: 'primary' as const,
        priority: 20 + i,
        ...(i === 0 ? { chip: Object.freeze({ ascii: '1-6', unicode: '1–6' }) } : { hint: false }),
      }),
    ),
    Object.freeze({ id: ACTION_HELP, label: 'How to play', description: 'Show or hide how to play', group: 'context' as const, priority: 10 }),
    Object.freeze({ id: ACTION_CLICK, label: 'Click', description: 'Use the bid wheel and buttons with the mouse', group: 'nav' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: ACTION_MORE, chords: Object.freeze([parseChord('up'), code('w'), parseChord('k'), parseChord('+')]) }),
    Object.freeze({ action: ACTION_LESS, chords: Object.freeze([parseChord('down'), code('s'), parseChord('j'), parseChord('-')]) }),
    Object.freeze({ action: ACTION_FACE_UP, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION_FACE_DOWN, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION_BID, chords: keys('enter', 'space', 'kpenter') }),
    Object.freeze({ action: ACTION_BLUFF, chords: Object.freeze([code('b')]) }),
    Object.freeze({ action: ACTION_EXACT, chords: Object.freeze([code('e')]) }),
    ...FACE_ACTIONS.map((action, i) => Object.freeze({ action, chords: keys(String(i + 1), `kp${i + 1}`) })),
    Object.freeze({ action: ACTION_HELP, chords: keys('?', 'f1') }),
    Object.freeze({
      action: ACTION_CLICK,
      chords: Object.freeze([
        Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const }),
        Object.freeze({ kind: 'wheel' as const, direction: 'up' as const }),
        Object.freeze({ kind: 'wheel' as const, direction: 'down' as const }),
      ]),
    }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

/**
 * `GameModule.input`: the input an event's resolved actions stand for, or null. The controls a click
 * can hit (wheel, buttons, help chip, pond) sit where they sit whatever the table size.
 */
export function qbInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view' | 'player'>): QbInput | null {
  const a = ctx.actions;
  if (a.includes(ACTION_MORE)) return { kind: 'adjust', dq: 1, df: 0 };
  if (a.includes(ACTION_LESS)) return { kind: 'adjust', dq: -1, df: 0 };
  if (a.includes(ACTION_FACE_UP)) return { kind: 'adjust', dq: 0, df: 1 };
  if (a.includes(ACTION_FACE_DOWN)) return { kind: 'adjust', dq: 0, df: -1 };
  if (a.includes(ACTION_BID)) return { kind: 'confirm' };
  if (a.includes(ACTION_BLUFF)) return { kind: 'call' };
  if (a.includes(ACTION_EXACT)) return { kind: 'exact' };
  if (a.includes(ACTION_HELP)) return { kind: 'help' };
  for (let i = 0; i < 6; i++) if (a.includes(FACE_ACTIONS[i]!)) return { kind: 'pick', face: i + 1 };
  if (ev.type === 'mouse' && (a.includes(ACTION_CLICK) || ev.action === 'wheel')) return mouseInput(ev, ctx);
  return null;
}

function mouseInput(ev: Extract<InputEvent, { type: 'mouse' }>, ctx: Pick<InputCtx, 'view' | 'player'>): QbInput | null {
  const lay = qbLayout(ctx.view.width, ctx.view.height, 2, ctx.player);
  if (ev.action === 'wheel') {
    const wh = lay.wheel;
    if (wh === undefined || !inside(wh.rect, ev.x, ev.y)) return null;
    const steps = Math.max(1, Math.min(6, Math.round(ev.notches ?? 1)));
    const dir = ev.wheel === 'up' ? 1 : ev.wheel === 'down' ? -1 : 0;
    if (dir === 0) return null;
    const onFace = ev.x >= wh.face.x - 1 && ev.x < wh.face.x + wh.face.width + 1;
    return onFace ? { kind: 'adjust', dq: 0, df: dir * steps, by: 'wheel' } : { kind: 'adjust', dq: dir * steps, df: 0, by: 'wheel' };
  }
  if (ev.action !== 'down' || ev.button !== 'left') return null;
  const hit = hitAt(lay, ev.x, ev.y);
  // The setup card's choices sit clear of the wheel, so the step can tell them apart: while the card
  // is up they change the setup; once it is gone they are the click on the pond they cover.
  if (hit === undefined || hit === 'pond') {
    const chip = setupChipAt(qbSetupCard(ctx.view.width, ctx.view.height, lay.wheel?.rect.y, lay.pond.y), ev.x, ev.y);
    if (chip !== undefined) return { kind: 'setup', item: chip.item, value: chip.value, ...(hit === 'pond' ? { pond: true } : {}) };
  }
  switch (hit) {
    case 'qty-up':
      return { kind: 'adjust', dq: 1, df: 0, by: 'click' };
    case 'qty-down':
      return { kind: 'adjust', dq: -1, df: 0, by: 'click' };
    case 'face-up':
      return { kind: 'adjust', dq: 0, df: 1, by: 'click' };
    case 'face-down':
      return { kind: 'adjust', dq: 0, df: -1, by: 'click' };
    case 'bid':
      return { kind: 'confirm', by: 'click' };
    case 'bluff':
      return { kind: 'call', by: 'click' };
    case 'exact':
      return { kind: 'exact', by: 'click' };
    case 'wide':
      return { kind: 'wide' };
    case 'help':
      return { kind: 'help', by: 'click' };
    case 'pond':
      return { kind: 'next' };
    default:
      return { kind: 'tap' };
  }
}

/** True when `value` is a well-formed QbInput (replays, saves and LAN relays are untrusted). */
export function isQbInput(value: unknown): value is QbInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const int = (k: string, min: number, max: number): boolean => Number.isInteger(v[k]) && (v[k] as number) >= min && (v[k] as number) <= max;
  const optInt = (k: string, min: number, max: number): boolean => v[k] === undefined || int(k, min, max);
  if (v['by'] !== undefined && v['by'] !== 'click' && !(v['by'] === 'wheel' && v['kind'] === 'adjust')) return false;
  switch (v['kind']) {
    case 'bid':
      return int('qty', 1, 30) && int('face', 1, 6) && optInt('line', 0, 1000);
    case 'call':
    case 'exact':
      return optInt('line', 0, 1000);
    case 'adjust':
      return int('dq', -30, 30) && int('df', -6, 6);
    case 'pick':
      return optInt('qty', 1, 30) && optInt('face', 1, 6);
    case 'say':
      return int('line', 0, 1000);
    case 'quip':
      return typeof v['text'] === 'string' && (v['text'] as string).length <= 400;
    case 'confirm':
    case 'next':
    case 'help':
    case 'wide':
    case 'tap':
      return true;
    case 'setup':
      return int('item', 0, SETUP_DOWN) && int('value', 0, 30) && (v['pond'] === undefined || typeof v['pond'] === 'boolean');
    default:
      return false;
  }
}
