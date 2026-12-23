/**
 * Bug Sweeper's boards on the engine: the three classic sizes of the legacy game plus a scrolling
 * "Monorepo" board that only big windows show whole. Frozen: a change here changes recorded runs
 * (bump `SWEEP_SIM_ABI`).
 *
 * Scoring: a cleared board is worth its `base` plus 2 points for every second under `par`, so a
 * harder board always outscores an easier one and a faster clear outscores a slower one. A lost
 * board scores a quarter of `base` in proportion to the safe tiles opened.
 */

export interface SweepDifficulty {
  readonly id: 'beginner' | 'intermediate' | 'expert' | 'monorepo';
  readonly label: string;
  readonly w: number;
  readonly h: number;
  readonly bugs: number;
  readonly blurb: string;
  /** Seconds a clear may take before the time bonus runs out. */
  readonly par: number;
  /** Points for a clear before the time bonus. */
  readonly base: number;
}

export const DIFFICULTIES: readonly SweepDifficulty[] = Object.freeze([
  Object.freeze({ id: 'beginner' as const, label: 'Beginner', w: 9, h: 9, bugs: 10, blurb: 'A tidy little script', par: 90, base: 100 }),
  Object.freeze({ id: 'intermediate' as const, label: 'Intermediate', w: 16, h: 16, bugs: 40, blurb: 'A growing codebase', par: 300, base: 400 }),
  Object.freeze({ id: 'expert' as const, label: 'Expert', w: 30, h: 16, bugs: 99, blurb: 'Legacy monolith', par: 900, base: 1000 }),
  Object.freeze({ id: 'monorepo' as const, label: 'Monorepo', w: 48, h: 30, bugs: 280, blurb: 'Scrolls in small windows', par: 2400, base: 2500 }),
]);

/** The largest board (saves and inputs are range-checked against it). */
export const MAX_W = 48;
export const MAX_H = 30;

/** Index of a difficulty id, or -1. */
export function difficultyIndex(id: unknown): number {
  return DIFFICULTIES.findIndex((d) => d.id === id);
}

/** Points for clearing difficulty `d` in `seconds`. */
export function clearScore(d: SweepDifficulty, seconds: number): number {
  return d.base + 2 * Math.max(0, d.par - Math.floor(seconds));
}

/** Points for a lost board that opened `opened` of its safe tiles. */
export function lossScore(d: SweepDifficulty, opened: number): number {
  const safe = d.w * d.h - d.bugs;
  return Math.floor((d.base * Math.max(0, Math.min(opened, safe))) / (4 * safe));
}
