/**
 * Sudoku's autopilot, for the picker preview and `GameModule.bot`: it solves the way a person does,
 * by naked singles (a cell with one candidate left) and hidden singles (a digit with one place left
 * in a row, column or box), walking the cursor to the nearest such cell and typing the digit. When
 * no single is left (harder puzzles) it takes the cell with the fewest candidates and writes the
 * solution's digit, so it never makes a mistake and never stalls.
 *
 * Pure: it reads the state and returns one input. Its pacing comes from the state's `sinceAction`
 * counter, so the same state always gives the same move.
 */

import type { BotLevel } from '../../engine/contracts/index.js';
import { PEERS } from './logic.js';
import { UNITS, type SudokuGame, type SudokuInput } from './module-state.js';

/** Steps between two bot actions, per level. */
export const BOT_PACE: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 9, normal: 6, hard: 3 });
/** Steps a solved puzzle lingers before the bot starts the next (attract mode). */
export const ATTRACT_LINGER = 50;

/** A planned entry. */
export interface Plan {
  readonly cell: number;
  readonly digit: number;
  /** How the bot found it. */
  readonly how: 'naked' | 'hidden' | 'fallback';
}

/** Candidate mask (bits 1..9) of open cell `i`. */
export function candidates(values: readonly number[], i: number): number {
  let used = 0;
  for (const p of PEERS[i]!) used |= 1 << values[p]!;
  return 0x3fe & ~used;
}

const wrapDist = (a: number, b: number): number => {
  const d = Math.abs(a - b);
  return Math.min(d, 9 - d);
};

/** Cursor moves (with wrap-around) from `from` to `to`. */
export function distance(from: number, to: number): number {
  return wrapDist(Math.floor(from / 9), Math.floor(to / 9)) + wrapDist(from % 9, to % 9);
}

/** The entry the bot makes next, nearest the cursor first, or undefined when nothing is open. */
export function planFor(state: Pick<SudokuGame, 'values' | 'solution' | 'cursor'>): Plan | undefined {
  const values = state.values;
  const masks = new Array<number>(81).fill(0);
  let best: Plan | undefined;
  let bestDist = 99;
  const consider = (cell: number, digit: number, how: Plan['how']): void => {
    // Only ever a right digit: singles on a mistake-free grid are, and the solution agrees.
    if (state.solution[cell] !== digit) return;
    const d = distance(state.cursor, cell);
    if (d < bestDist || (d === bestDist && best !== undefined && cell < best.cell)) {
      best = { cell, digit, how };
      bestDist = d;
    }
  };
  let open = false;
  for (let i = 0; i < 81; i++) {
    if (values[i] !== 0) continue;
    open = true;
    const m = candidates(values, i);
    masks[i] = m;
    if (m !== 0 && (m & (m - 1)) === 0) consider(i, 31 - Math.clz32(m), 'naked');
  }
  if (!open) return undefined;
  for (const unit of UNITS) {
    for (let d = 1; d <= 9; d++) {
      const bit = 1 << d;
      let where = -1;
      let count = 0;
      for (const i of unit) {
        if (values[i] === d) {
          count = 2;
          break;
        }
        if (values[i] === 0 && masks[i]! & bit) {
          where = i;
          count++;
        }
      }
      if (count === 1) consider(where, d, 'hidden');
    }
  }
  if (best !== undefined) return best;
  // No single: the most constrained open cell, with the solution's digit.
  let pick = -1;
  let fewest = 10;
  for (let i = 0; i < 81; i++) {
    if (values[i] !== 0) continue;
    let n = 0;
    for (let m = masks[i]!; m !== 0; m &= m - 1) n++;
    if (n < fewest) {
      fewest = n;
      pick = i;
    }
  }
  return pick < 0 ? undefined : { cell: pick, digit: state.solution[pick]!, how: 'fallback' };
}

/** One cursor move from `from` toward `to` (shortest way, wrapping; rows first). */
export function stepToward(from: number, to: number): Extract<SudokuInput, { kind: 'move' }> {
  const fr = Math.floor(from / 9);
  const tr = Math.floor(to / 9);
  if (fr !== tr) {
    const down = (tr - fr + 9) % 9;
    return { kind: 'move', dir: down <= 4 ? 'down' : 'up' };
  }
  const right = ((to % 9) - (from % 9) + 9) % 9;
  return { kind: 'move', dir: right <= 4 ? 'right' : 'left' };
}

/** `GameModule.bot`: the autopilot's input for this step, or null to wait. */
export function sudokuBot(state: SudokuGame, _player: number, level: BotLevel): SudokuInput | null {
  if (state.paused) return { kind: 'pause' };
  const pace = BOT_PACE[level] ?? BOT_PACE.normal;
  if (state.phase === 'menu') return state.sinceAction >= pace ? { kind: 'confirm' } : null;
  if (state.phase === 'over') return state.overFrames >= ATTRACT_LINGER ? { kind: 'confirm' } : null;
  if (state.sinceAction < pace) return null;
  if (state.notesMode) return { kind: 'notes' };
  const plan = planFor(state);
  if (plan === undefined) {
    // Every cell filled but one is wrong (someone else's mistake): go and erase it.
    const wrong = state.values.findIndex((v, i) => v !== state.solution[i]);
    if (wrong < 0) return null;
    return state.cursor !== wrong ? stepToward(state.cursor, wrong) : { kind: 'clear' };
  }
  if (state.cursor !== plan.cell) return stepToward(state.cursor, plan.cell);
  return { kind: 'digit', d: plan.digit };
}
