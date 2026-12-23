/**
 * Room for shared machines in tests that measure time. CI runners are slower per core, differ from run
 * to run and are preempted at any moment; the budgets themselves are for a developer's machine and stay
 * strict there. Byte budgets need none of this: they are the same everywhere.
 */

import { DEMO_FRAME_BUDGET_MS, DEMO_WARMUP_FRAMES, type HeadlessDemoResult } from '../game/demo.js';

/** Multiplies a time limit. */
export const TIME_SLACK = process.env['CI'] === undefined ? 1 : 4;

/** A demo run's frames over the budget, warm-up excluded: `overBudget`, with the slack in it. */
export function framesOver(run: Pick<HeadlessDemoResult, 'frameMs'>): number {
  return run.frameMs.slice(DEMO_WARMUP_FRAMES).filter((ms) => ms > DEMO_FRAME_BUDGET_MS * TIME_SLACK).length;
}
