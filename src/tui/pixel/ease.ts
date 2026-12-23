/** Easing curves on 0..1 and small helpers for time-driven scenes. */

export const clamp01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t);
export const linear = (t: number): number => clamp01(t);
export const easeOut = (t: number): number => 1 - (1 - clamp01(t)) ** 3;
export const easeIn = (t: number): number => clamp01(t) ** 3;
export const easeInOut = (t: number): number => (clamp01(t) < 0.5 ? 4 * clamp01(t) ** 3 : 1 - (-2 * clamp01(t) + 2) ** 3 / 2);
/** Goes a little past the end and settles: things that land. */
export const easeOutBack = (t: number): number => 1 + 2.4 * (clamp01(t) - 1) ** 3 + 1.4 * (clamp01(t) - 1) ** 2;
export const easeOutBounce = (t: number): number => {
  t = clamp01(t);
  if (t < 1 / 2.75) return 7.5625 * t * t;
  if (t < 2 / 2.75) return 7.5625 * (t - 1.5 / 2.75) ** 2 + 0.75;
  if (t < 2.5 / 2.75) return 7.5625 * (t - 2.25 / 2.75) ** 2 + 0.9375;
  return 7.5625 * (t - 2.625 / 2.75) ** 2 + 0.984375;
};
/** Progress of a beat that starts at `from` ms and lasts `ms`, 0..1. */
export const beat = (t: number, from: number, ms: number): number => clamp01((t - from) / ms);
/** A repeatable pseudo-random number in 0..1 for (`i`, `salt`): scenery that never changes between frames. */
export const noise = (i: number, salt = 0): number => {
  let n = (Math.imul(i | 0, 374761393) + Math.imul(salt | 0, 668265263)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};
