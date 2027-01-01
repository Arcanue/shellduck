/**
 * Byte Runner's controls: the keymap the host shows as hint chips and lets players remap, the input
 * type a step is told, and the mapping from events and held state to it.
 *
 * Two paths, split by what each needs:
 * - **`sample()`** (before every step) turns held state into running, jumping and dropping. Where
 *   the terminal reports key releases (Tier A) a held arrow runs for exactly as long as it is held
 *   and the robot stops on release. Without releases (Tier B) every press and auto-repeat refreshes
 *   a short run window in logic.ts (the legacy scheme, tuned for exactly that), so the game plays
 *   the same without key-release events. A tap that starts and ends between two steps still counts
 *   (`ctx.pressed`). The mouse lives here too: hold the left button to run towards the pointer;
 *   press it above the robot to jump (again in the air: double jump), below its feet to drop
 *   through a data platform, anywhere on a card to go on.
 * - **`input()`** (per event) takes the discrete keys: Enter (start, next level, play again), P
 *   (pause) and R (restart).
 *
 * The game never looks at raw keys: the host resolves events against this keymap (after remaps).
 */

import type { ActionId, Chord, GlyphTier, InputCodec, InputCtx, InputEvent, KeyChord, Keymap } from '../../engine/contracts/index.js';
import { formatChord, parseChord } from '../../engine/contracts/index.js';
import { BYTE_RUNNER_ID } from './meta.js';
import { simRow } from './surface-layout.js';

/** Input bits. */
export const Btn = Object.freeze({
  /** Run left (held this step, or a press or repeat since the last one). */
  left: 1,
  right: 2,
  /** A fresh jump press (also: start, next level, play again). */
  jump: 4,
  /** Drop through a data platform. */
  down: 8,
  /** The run key (or mouse button) was let go: stop now (only sent where releases are real). */
  stop: 16,
  /** Enter: start, skip the intro, next level, play again. */
  go: 32,
  pause: 64,
  restart: 128,
  /** The mouse button went down this step (with `pt`): jump, drop or go on, by where. */
  press: 256,
} as const);

/** Every bit an input may carry. */
export const BTN_MASK = 511;

/** A mouse position carried by an input: the view cell and the view's size (the camera needs both). */
export interface RunnerPointer {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * What a step is told: a bit set (`Btn`) and, while the mouse button is held in the world, where.
 * Carrying the view size makes a recorded run self-contained: replaying it needs no window.
 */
export interface RunnerInput {
  readonly b: number;
  readonly pt?: RunnerPointer;
}

export const ACTION_LEFT: ActionId = `${BYTE_RUNNER_ID}.left`;
export const ACTION_RIGHT: ActionId = `${BYTE_RUNNER_ID}.right`;
export const ACTION_JUMP: ActionId = `${BYTE_RUNNER_ID}.jump`;
export const ACTION_DOWN: ActionId = `${BYTE_RUNNER_ID}.down`;
export const ACTION_GO: ActionId = `${BYTE_RUNNER_ID}.go`;
export const ACTION_POINT: ActionId = `${BYTE_RUNNER_ID}.point`;
export const ACTION_PAUSE: ActionId = `${BYTE_RUNNER_ID}.pause`;
export const ACTION_RESTART: ActionId = `${BYTE_RUNNER_ID}.restart`;
/** The quit key: the host's own id, resolved by the host before `input()` (see cloud-hopper). */
export const ACTION_QUIT: ActionId = 'game.quit';

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const BYTE_RUNNER_KEYMAP: Keymap = Object.freeze({
  context: `game:${BYTE_RUNNER_ID}`,
  actions: Object.freeze([
    // One chip stands for both run directions; the other stays in help only. Run keys repeat: on
    // terminals without key releases each auto-repeat keeps the robot running.
    Object.freeze({ id: ACTION_LEFT, label: 'Run', description: 'Run left (hold)', group: 'primary' as const, priority: 10, repeat: true, chip: Object.freeze({ ascii: 'Left/Right', unicode: '←→' }) }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Run right (hold)', group: 'primary' as const, priority: 11, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_JUMP, label: 'Jump', description: 'Jump; press again in the air for a double jump. Also starts and goes on', group: 'primary' as const, priority: 12 }),
    Object.freeze({ id: ACTION_DOWN, label: 'Drop', description: 'Drop through a data platform', group: 'primary' as const, priority: 13 }),
    Object.freeze({ id: ACTION_GO, label: 'Start', description: 'Start, skip the intro, next level, play again', group: 'primary' as const, priority: 20, hint: false }),
    Object.freeze({ id: ACTION_POINT, label: 'Mouse', description: 'Hold to run towards the pointer; click above the robot to jump, below it to drop', group: 'nav' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume', group: 'context' as const, priority: 20 }),
    Object.freeze({ id: ACTION_RESTART, label: 'Restart', description: 'Start a new run from level 1', group: 'context' as const, priority: 30 }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    // Arrows, WASD by position (AZERTY and Dvorak keep the shape) and vi keys, as the legacy game.
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION_JUMP, chords: Object.freeze([parseChord('space'), parseChord('up'), code('w'), parseChord('k')]) }),
    Object.freeze({ action: ACTION_DOWN, chords: Object.freeze([parseChord('down'), code('s'), parseChord('j')]) }),
    Object.freeze({ action: ACTION_GO, chords: keys('enter', 'kpenter') }),
    // 'down', not 'click': a real-time game should not wait for the button to come back up.
    Object.freeze({ action: ACTION_POINT, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
    Object.freeze({ action: ACTION_PAUSE, chords: keys('p') }),
    Object.freeze({ action: ACTION_RESTART, chords: keys('r') }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

const GO: RunnerInput = Object.freeze({ b: Btn.go });
const PAUSE: RunnerInput = Object.freeze({ b: Btn.pause });
const RESTART: RunnerInput = Object.freeze({ b: Btn.restart });

/** `GameModule.input`: Enter, P and R; everything held goes through `sample`. */
export function runnerInput(_ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): RunnerInput | null {
  const actions = ctx.actions;
  if (actions.includes(ACTION_GO)) return GO;
  if (actions.includes(ACTION_PAUSE)) return PAUSE;
  if (actions.includes(ACTION_RESTART)) return RESTART;
  return null;
}

/** `GameModule.sample`: running, jumping, dropping and the mouse, from held state and this step's taps. */
export function runnerSample(ctx: Pick<InputCtx, 'isHeld' | 'pressed' | 'released' | 'pointer' | 'view' | 'caps'>): RunnerInput | null {
  const exact = ctx.caps.releaseEvents;
  let b = 0;
  const left = ctx.pressed(ACTION_LEFT) || (exact && ctx.isHeld(ACTION_LEFT));
  const right = ctx.pressed(ACTION_RIGHT) || (exact && ctx.isHeld(ACTION_RIGHT));
  if (left) b |= Btn.left;
  if (right) b |= Btn.right;
  if (ctx.pressed(ACTION_JUMP)) b |= Btn.jump;
  if (ctx.pressed(ACTION_DOWN)) b |= Btn.down;
  if (exact && !left && !right && (ctx.released(ACTION_LEFT) || ctx.released(ACTION_RIGHT))) b |= Btn.stop;
  let pt: RunnerPointer | undefined;
  const ptr = ctx.pointer;
  if (ptr.known) {
    const held = ptr.buttons.has('left');
    const fresh = ctx.pressed(ACTION_POINT);
    if ((held || fresh) && ptr.inside) {
      const { width: w, height: h } = ctx.view;
      pt = Object.freeze({ x: Math.floor(ptr.x), y: simRow(w, h, Math.floor(ptr.y)), w, h });
      if (fresh) b |= Btn.press;
    } else if (!held && ctx.released(ACTION_POINT) && !left && !right) {
      // Mouse buttons always report their release: the run stops with it.
      b |= Btn.stop;
    }
  }
  if (b === 0 && pt === undefined) return null;
  return pt === undefined ? { b } : { b, pt };
}

const VIEW_MAX = 4096;

function okInt(v: unknown, lo: number, hi: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
}

/** True when `value` is a well-formed RunnerInput (replays and saves are untrusted). */
export function isRunnerInput(value: unknown): value is RunnerInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { b?: unknown; pt?: unknown };
  if (!okInt(v.b, 0, BTN_MASK)) return false;
  if (v.pt === undefined) return true;
  if (v.pt === null || typeof v.pt !== 'object') return false;
  const p = v.pt as { x?: unknown; y?: unknown; w?: unknown; h?: unknown };
  return okInt(p.w, 1, VIEW_MAX) && okInt(p.h, 1, VIEW_MAX) && okInt(p.x, 0, p.w - 1) && okInt(p.y, 0, p.h - 1);
}

/**
 * Binary encoding for recorded runs (the future best-run ghost): u16 bits, u8 pointer flag, then
 * four u16 (x, y, w, h) when the flag is 1. Decoding range-checks everything.
 */
export const RUNNER_CODEC: InputCodec<RunnerInput> = Object.freeze({
  size: 0,
  neutral: Object.freeze({ b: 0 }),
  encode(input: RunnerInput, out: DataView, offset: number): number {
    out.setUint16(offset, input.b & BTN_MASK, true);
    const pt = input.pt;
    out.setUint8(offset + 2, pt === undefined ? 0 : 1);
    if (pt === undefined) return 3;
    out.setUint16(offset + 3, pt.x, true);
    out.setUint16(offset + 5, pt.y, true);
    out.setUint16(offset + 7, pt.w, true);
    out.setUint16(offset + 9, pt.h, true);
    return 11;
  },
  decode(src: DataView, offset: number): { readonly input: RunnerInput; readonly size: number } {
    if (offset < 0 || offset + 3 > src.byteLength) throw new RangeError('byte-runner input: truncated');
    const b = src.getUint16(offset, true);
    const flag = src.getUint8(offset + 2);
    if (b > BTN_MASK || flag > 1) throw new RangeError('byte-runner input: bad bits');
    if (flag === 0) return { input: { b }, size: 3 };
    if (offset + 11 > src.byteLength) throw new RangeError('byte-runner input: truncated pointer');
    const pt = { x: src.getUint16(offset + 3, true), y: src.getUint16(offset + 5, true), w: src.getUint16(offset + 7, true), h: src.getUint16(offset + 9, true) };
    const input = { b, pt };
    if (!isRunnerInput(input)) throw new RangeError('byte-runner input: bad pointer');
    return { input, size: 11 };
  },
});

/**
 * Keycap legends for an action's default key chords (`['Space', '↑', 'W', 'K']`), so the in-game
 * cards name the same keys the hint bar does.
 */
export function keyLegends(action: ActionId, tier: GlyphTier): string[] {
  const binding = BYTE_RUNNER_KEYMAP.bindings.find((b) => b.action === action);
  if (binding === undefined) return [];
  const ks = binding.chords.filter((c): c is KeyChord => c.kind === 'key' || c.kind === 'code' || c.kind === 'text');
  return ks.map((c) => formatChord(c, tier));
}
