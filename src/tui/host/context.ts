/**
 * What components read from their UI root: theme tokens, glyph tier, size, reduced motion, the
 * animation clock, focus and the hint chips of the focus chain. Each is a small external store read
 * with `useSyncExternalStore`, so a change re-renders only the components that read it.
 */

import { createContext, createElement, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import type { ColorDepth, GlyphMeasure, GlyphTier, HintChip, InputEvent, Rect, Size, ThemeTokens } from '../../engine/contracts/index.js';
import type { ScreenTransition } from '../../hub/contracts/index.js';
import { picturesWork } from './paint.js';

/** A value that changes over time, with change notification. */
export class Store<T> {
  #value: T;
  readonly #listeners = new Set<() => void>();

  constructor(value: T) {
    this.#value = value;
  }

  get = (): T => this.#value;

  set(value: T): void {
    if (Object.is(value, this.#value)) return;
    this.#value = value;
    for (const l of [...this.#listeners]) l();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** Listeners attached (animations use this to know whether anyone is watching). */
  get listeners(): number {
    return this.#listeners.size;
  }
}

/** Everything one root shares with its components. */
export interface UiEnv {
  readonly theme: Store<ThemeTokens>;
  readonly tier: Store<GlyphTier>;
  /** Colours the terminal can show. */
  readonly colors: Store<ColorDepth>;
  readonly size: Store<Size>;
  readonly reducedMotion: Store<boolean>;
  /** The focused element's focusId (undefined when it has none or nothing is focused). */
  readonly focusedId: Store<string | undefined>;
  /** Hint chips for the focused element's keymap chain. */
  readonly hints: Store<readonly HintChip[]>;
  /** The time animations draw at (ms, the root's clock), advanced by the root while any runs. */
  readonly frameTime: Store<number>;
  /** Registers an animation that wants frames every `intervalMs`; returns its unregister. */
  animate(intervalMs: number): () => void;
  /**
   * The next change of screen ripples: call it right before the state change that shows the new one
   * (it keeps the cells on screen now). Does nothing with reduced motion.
   */
  transition(spec: ScreenTransition): void;
  /** Where the focused element is (root cells). */
  focusRect(): Rect | undefined;
  /** Moves focus to a focusId. */
  focus(id: string): boolean;
  /** Fires an action through the focus chain, as if its key were pressed. */
  fire(action: string): boolean;
  /** The root's clock. */
  now(): number;
  /** The portal target for overlays rendered at the root (see `Portal`). */
  readonly portal: unknown;
  /** Cell widths as the terminal draws them (wide characters, emoji, graphemes). */
  readonly measure: GlyphMeasure;
  /**
   * Calls `listener` with every key, mouse and paste event the root is given, before it is handled
   * (idle timers such as the attract reel); returns the unsubscribe function.
   */
  onInput(listener: (event: InputEvent) => void): () => void;
}

/** The env of the nearest UI root. */
export const UiEnvContext = createContext<UiEnv | null>(null);

/** Wraps a tree in its root's env. */
export function withEnv(env: UiEnv, element: ReactNode): ReactNode {
  return createElement(UiEnvContext.Provider, { value: env }, element);
}

/** The nearest UI root's env (throws outside a UI root). */
export function useUiEnv(): UiEnv {
  const env = useContext(UiEnvContext);
  if (env === null) throw new Error('Shellduck UI hooks must be used inside a tree rendered by createUiRoot');
  return env;
}

function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** The current theme tokens. */
export function useTheme(): ThemeTokens {
  return useStore(useUiEnv().theme);
}

/** The current glyph tier (0 ASCII, 1 box drawing and arrows, 2+ blocks and Braille). */
export function useGlyphTier(): GlyphTier {
  return useStore(useUiEnv().tier);
}

/** Colours the terminal can show: pictures may pick others for its 256 than for 24-bit colour. */
export function useColorDepth(): ColorDepth {
  return useStore(useUiEnv().colors);
}

/** True where pixel pictures draw (half blocks and RGB colours); false: show text instead. */
export function usePictures(): boolean {
  return picturesWork(useGlyphTier(), useTheme());
}

/** The root size in cells. */
export function useUiSize(): Size {
  return useStore(useUiEnv().size);
}

/** True when animations should stay still (setting, or NO_MOTION). */
export function useReducedMotion(): boolean {
  return useStore(useUiEnv().reducedMotion);
}

/** The focused element's focusId. */
export function useFocusedId(): string | undefined {
  return useStore(useUiEnv().focusedId);
}

/** The hint chips of the focused element's keymap chain (sorted, unfitted). */
export function useHints(): readonly HintChip[] {
  return useStore(useUiEnv().hints);
}

/**
 * A frame counter for animations: `floor(time / intervalMs)`, advancing while the component is
 * mounted and `active` is true. With reduced motion it stays at 0. Only components that call it
 * re-render on ticks; the root reports `animating` while any is active.
 */
export function useFrame(intervalMs: number, active = true): number {
  const env = useUiEnv();
  const reduced = useStore(env.reducedMotion);
  const running = active && !reduced && intervalMs > 0;
  useEffect(() => (running ? env.animate(intervalMs) : undefined), [env, intervalMs, running]);
  const getSnapshot = (): number => (running ? Math.floor(env.frameTime.get() / intervalMs) : 0);
  return useSyncExternalStore(env.frameTime.subscribe, getSnapshot, getSnapshot);
}

/** Milliseconds since the component mounted, advancing every `intervalMs` (0 with reduced motion). */
export function useElapsed(intervalMs: number, active = true): number {
  const env = useUiEnv();
  const [start] = useState(() => env.now());
  useFrame(intervalMs, active);
  const reduced = useStore(env.reducedMotion);
  return reduced || !active ? 0 : Math.max(0, env.frameTime.get() - start);
}

/** True while the element with `focusId` has focus (re-renders only when that changes). */
export function useIsFocused(focusId: string | undefined): boolean {
  const env = useUiEnv();
  const get = (): boolean => focusId !== undefined && env.focusedId.get() === focusId;
  return useSyncExternalStore(env.focusedId.subscribe, get, get);
}

/**
 * Calls `listener` with every key, mouse and paste event this UI root gets (before it is handled),
 * while `active`. The listener is read through a ref: changing it does not resubscribe.
 */
export function useInputListener(listener: (event: InputEvent) => void, active = true): void {
  const env = useUiEnv();
  const ref = useRef(listener);
  ref.current = listener;
  useEffect(() => (active ? env.onInput((e) => ref.current(e)) : undefined), [env, active]);
}

/** Measures text in cells the way the terminal draws it. */
export function useMeasure(): GlyphMeasure {
  return useUiEnv().measure;
}
