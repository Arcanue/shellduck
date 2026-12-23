/** Motion for screens: numbers that glide to their targets, on the UI root's frame clock. */

import { useEffect, useRef, useState } from 'react';

import { useFrame, useReducedMotion, useUiEnv } from '../../../tui/index.js';
import { clamp01, easeOut } from '../../../tui/pixel/index.js';

/** Frames of a running animation: the hub's frame cap. */
const FRAME_MS = 33;

/**
 * `target`, eased towards over `ms` whenever it changes (a second change starts from where it is).
 * With reduced motion it is always the target.
 */
export function useGlide(target: number, ms = 240, ease: (t: number) => number = easeOut): number {
  const env = useUiEnv();
  const reduced = useReducedMotion();
  const ref = useRef({ from: target, to: target, start: Number.NEGATIVE_INFINITY });
  const now = env.now();
  const at = (t: number): number => {
    const r = ref.current;
    const k = clamp01((t - r.start) / ms);
    return k >= 1 ? r.to : r.from + (r.to - r.from) * ease(k);
  };
  if (ref.current.to !== target) ref.current = { from: at(now), to: target, start: now };
  const running = !reduced && now - ref.current.start < ms;
  useFrame(FRAME_MS, running);
  return running ? at(now) : target;
}

/**
 * Ms since `key` last changed, up to `total` (then it stays there and nothing ticks): the clock of a
 * sequence that plays once. With reduced motion the sequence is over at once.
 */
export function useSequence(key: unknown, total: number): number {
  const env = useUiEnv();
  const reduced = useReducedMotion();
  const ref = useRef<{ key: unknown; start: number } | undefined>(undefined);
  if (ref.current === undefined || !Object.is(ref.current.key, key)) ref.current = { key, start: env.now() };
  const elapsed = Math.max(0, env.now() - ref.current.start);
  const running = !reduced && elapsed < total;
  useFrame(FRAME_MS, running);
  return running ? elapsed : total;
}

/** Calls `done` once, `ms` after mounting or after `key` changed (at once with reduced motion). */
export function useAfter(ms: number, done: () => void, key: unknown = undefined, active = true): void {
  const reduced = useReducedMotion();
  const ref = useRef(done);
  ref.current = done;
  const [wait] = useState(ms);
  useEffect(() => {
    if (!active) return undefined;
    const id = setTimeout(() => ref.current(), reduced ? 0 : wait);
    return () => clearTimeout(id);
  }, [key, active, reduced, wait]);
}
