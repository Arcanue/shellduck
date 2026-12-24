/**
 * Picking the right OS window from a compositor's window list (research 07 §4, "Matching a session
 * to a compositor window"): by the emulator's pid; when the terminal owns several windows, by the
 * urgent flag a terminal just set, the window title the terminal reported, or the session title; a
 * title is matched literally, never as a pattern. The hub's own window is found by app id or its
 * forced title "Shellduck". Many Linux terminals run every window in one process, so a session's
 * terminal and the hub share a pid: the hub's own window is never what a session jump looks for.
 *
 * A terminal no list here knows is found all the same: it is the nearest process above the session that
 * owns a window (`ownerPids`). A known one whose process owns none (Ptyxis starts its shells through an
 * agent, a Flatpak through a portal) is found by its app id.
 */

import { cleanUntrustedText, HUB_APP_ID, HUB_WINDOW_TITLE, type FocusTarget, type SelfTarget } from '../../contracts/index.js';
import { identifyTerminal, TERMINALS } from '../identify.js';
import { extrasOf, ownerPids } from '../types.js';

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

/** The hub's title, alone or with the terminal's name around it ("Shellduck — Konsole", "Tilix: Shellduck"). */
const HUB_TITLE = new RegExp(`^(?:Tilix: )?${HUB_WINDOW_TITLE}(?: [-–—] .{1,40})?$`);

/** Whether a window of the hub's own terminal is the hub's (only sure for windows of that process). */
export function titledLikeHub(window: Pick<CompositorWindow, 'titles'>): boolean {
  return HUB_TITLE.test(window.titles[0] ?? '');
}

function unique<T>(list: readonly T[]): T | undefined {
  return list.length === 1 ? list[0] : undefined;
}

/** The windows of the first of `pids` that owns any. */
function ownedBy(windows: readonly CompositorWindow[], pids: readonly number[]): readonly CompositorWindow[] {
  for (const pid of pids) {
    const own = windows.filter((w) => w.pid === pid);
    if (own.length > 0) return own;
  }
  return [];
}

/** The windows with the app id of the terminal `env` names. */
function ofItsApp(windows: readonly CompositorWindow[], target: FocusTarget): readonly CompositorWindow[] {
  const id = identifyTerminal(target.env);
  const app = id !== undefined ? TERMINALS[id].appClass?.toLowerCase() : undefined;
  return app === undefined ? [] : windows.filter((w) => w.appIds.some((a) => a.toLowerCase() === app));
}

/** Chooses the window showing `target` (cached handle first when it is still that terminal's). */
export function chooseSessionWindow(windows: readonly CompositorWindow[], target: FocusTarget, adapterId: string): WindowChoice {
  const extras = extrasOf(target);
  const pids = ownerPids(target);
  const own = ownedBy(windows, pids);
  const owned = own.length > 0 || pids.length === 0 ? own : ofItsApp(windows, target);
  const cached = target.target?.adapter === adapterId ? windows.find((w) => w.id === target.target?.id) : undefined;
  if (cached !== undefined && (pids.length === 0 || owned.includes(cached))) return { window: cached, why: 'cached window' };

  if (pids.length > 0 && owned.length === 0) return { why: 'no window belongs to the terminal process', tryUrgent: false };
  const others = owned.length > 1 ? owned.filter((w) => !w.appIds.includes(HUB_APP_ID) && !titledLikeHub(w)) : owned;
  const pool = others.length > 0 ? others : owned;
  const one = unique(pool);
  if (one !== undefined) return { window: one, why: owned.length > 1 ? 'the terminal has one window besides the hub' : 'the terminal has one window' };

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
  if (pids.length === 0) return { why: 'the terminal process is unknown', tryUrgent: extras.urgent === true };
  return { why: `the terminal has ${pool.length} windows`, tryUrgent: extras.urgent === true };
}

/**
 * Finds the hub's own window: app id, then the forced title, then among its terminal's windows the one
 * with the title and the terminal's name around it, or the only one.
 */
export function chooseSelfWindow(windows: readonly CompositorWindow[], self: SelfTarget): CompositorWindow | undefined {
  const byApp = windows.filter((w) => w.appIds.includes(self.appId));
  if (byApp.length > 0) return byApp.find((w) => w.titles.includes(self.windowTitle)) ?? byApp[0];
  const byTitle = windows.filter((w) => w.titles.includes(self.windowTitle));
  const own = ownedBy(windows, ownerPids(self));
  if (byTitle.length > 0) return byTitle.find((w) => own.includes(w)) ?? byTitle[0];
  return own.find(titledLikeHub) ?? unique(own);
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
