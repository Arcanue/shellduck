/**
 * React glue between the shell and the injected services (`HubServices`): each hook subscribes to
 * one service and re-renders only its caller when that service changes. The services stay the
 * single source of truth; the shell never copies session or settings data into its own state.
 */

import { createContext, useContext, useEffect, useMemo, useReducer, useRef, useSyncExternalStore } from 'react';

import type { HubSettings, HubServices, SessionCounts, SessionView, ShelfContext } from '../contracts/index.js';

/** The services, for components deep in the tree. */
export const ServicesContext = createContext<HubServices | null>(null);

/** The injected services (throws outside `HubShell`). */
export function useServices(): HubServices {
  const s = useContext(ServicesContext);
  if (s === null) throw new Error('useServices must be used inside HubShell');
  return s;
}

/** A counter that bumps whenever `subscribe`'s callback fires. */
export function useVersion(subscribe: (listener: () => void) => () => void): number {
  const [version, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribe(() => bump()), [subscribe]);
  return version;
}

/** The current settings (re-renders on every change). */
export function useSettings(services: HubServices): HubSettings {
  const store = services.settings;
  const subscribe = useMemo(() => (cb: () => void) => store.subscribe(() => cb()), [store]);
  return useSyncExternalStore(subscribe, store.get, store.get);
}

/** What the screens read from the session registry. */
export interface SessionsSnapshot {
  readonly version: number;
  /** Shown sessions (not hidden, not gone), in display order. */
  readonly views: readonly SessionView[];
  readonly counts: SessionCounts;
  readonly urgent: SessionView | undefined;
}

/** The registry's sessions, re-read after every registry change. */
export function useSessions(services: HubServices): SessionsSnapshot {
  const reg = services.sessions;
  const subscribe = useMemo(() => (cb: () => void) => reg.subscribe(() => cb()), [reg]);
  const version = useVersion(subscribe);
  return useMemo(() => ({ version, views: reg.list(), counts: reg.counts(), urgent: reg.mostUrgent() }), [reg, version]);
}

/** The library's shelves (favourites, recent, Continue), re-read after every change. */
export function useLibrary(services: HubServices): { readonly version: number; readonly shelves: ShelfContext } {
  const lib = services.library;
  const subscribe = useMemo(() => (cb: () => void) => lib.subscribe(cb), [lib]);
  const version = useVersion(subscribe);
  return useMemo(() => ({ version, shelves: lib.shelfContext() }), [lib, version]);
}

/**
 * A clock that ticks every `intervalMs` while `active` (relative times in the Sessions screen and
 * the sidebar). Plain timers, not the animation clock: reduced motion must not freeze "12s ago".
 */
export function useTicker(intervalMs: number, active = true): number {
  const [tick, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!active || intervalMs <= 0) return undefined;
    const id = setInterval(bump, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, active]);
  return tick;
}

/** A ref that always holds the latest value (for handlers registered once). */
export function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}
