/**
 * Picking the right OS window from a compositor's window list (research 07 §4, "Matching a session
 * to a compositor window"): by the emulator's pid; when the terminal owns several windows, by the
 * urgent flag a terminal just set, the window title the terminal reported, or the session title; a
 * title is matched literally, never as a pattern. The hub's own window is found by app id or its
 * forced title "Ducky Games".
 */

import { cleanUntrustedText, type FocusTarget, type SelfTarget } from '../../contracts/index.js';
import { extrasOf } from '../types.js';

/** A window as a compositor lists it, normalized. */
export interface CompositorWindow {
  /** The compositor's handle (Hyprland address, sway con_id, niri id, …) as text. */
  readonly id: string;
  readonly pid?: number;
  /** App ids / classes, current first (Hyprland also reports the initial class). */
  readonly appIds: readonly string[];
  /** Titles, current first. */
  readonly titles: readonly string[];
  readonly focused?: boolean;
  readonly urgent?: boolean;
}

/** The outcome of choosing. */
export type WindowChoice =
  | { readonly window: CompositorWindow; readonly why: string }
  | { readonly window?: undefined; readonly why: string; readonly tryUrgent: boolean };

const MIN_TITLE = 4;

function unique<T>(list: readonly T[]): T | undefined {
  return list.length === 1 ? list[0] : undefined;
}

/** Chooses the window showing `target` (cached handle first when it is still that terminal's). */
export function chooseSessionWindow(windows: readonly CompositorWindow[], target: FocusTarget, adapterId: string): WindowChoice {
  const extras = extrasOf(target);
  const pid = target.emulatorPid;
  const cached = target.target?.adapter === adapterId ? windows.find((w) => w.id === target.target?.id) : undefined;
  if (cached !== undefined && (pid === undefined || cached.pid === pid)) return { window: cached, why: 'cached window' };

  const pool = pid !== undefined ? windows.filter((w) => w.pid === pid) : [];
  if (pid !== undefined && pool.length === 0) return { why: 'no window belongs to the terminal process', tryUrgent: false };
  const one = unique(pool);
  if (one !== undefined) return { window: one, why: 'the terminal has one window' };

  const search = pool.length > 0 ? pool : windows;
  const urgent = unique(search.filter((w) => w.urgent === true));
  if (urgent !== undefined && (pool.length > 0 || extras.urgent === true)) return { window: urgent, why: 'the urgent window' };
  if (extras.windowTitle !== undefined) {
    const byTitle = unique(search.filter((w) => w.titles[0] === extras.windowTitle));
    if (byTitle !== undefined) return { window: byTitle, why: 'the window title the terminal reported' };
  }
  const title = cleanUntrustedText(target.title ?? '', 120);
  if (pool.length > 0 && title.length >= MIN_TITLE) {
    const byTitle = unique(pool.filter((w) => (w.titles[0] ?? '').includes(title)));
    if (byTitle !== undefined) return { window: byTitle, why: 'the window titled like the session' };
  }
  if (pid === undefined) return { why: 'the terminal process is unknown', tryUrgent: extras.urgent === true };
  return { why: `the terminal has ${pool.length} windows`, tryUrgent: extras.urgent === true };
}

/** Finds the hub's own window: app id, then the forced title, then the hub terminal's only window. */
export function chooseSelfWindow(windows: readonly CompositorWindow[], self: SelfTarget): CompositorWindow | undefined {
  const byApp = windows.filter((w) => w.appIds.includes(self.appId));
  if (byApp.length > 0) return byApp.find((w) => w.titles.includes(self.windowTitle)) ?? byApp[0];
  const byTitle = windows.filter((w) => w.titles.includes(self.windowTitle));
  if (byTitle.length > 0) return byTitle.find((w) => w.pid === self.emulatorPid) ?? byTitle[0];
  return self.emulatorPid !== undefined ? unique(windows.filter((w) => w.pid === self.emulatorPid)) : undefined;
}

/** Parses JSON without throwing. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** A field as a string, or undefined. */
export function str(o: Record<string, unknown>, key: string): string | undefined {
  const v = o[key];
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/** A field as a positive integer, or undefined. */
export function int(o: Record<string, unknown>, key: string): number | undefined {
  const v = o[key];
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined;
}

/** True for a plain object. */
export function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
