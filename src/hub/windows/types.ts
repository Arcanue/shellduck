/**
 * Helpers of `src/hub/windows`. The adapter and target extras (FocusTargetExtras, DefaultOpener and
 * WindowAdapter's `promises`, `raises`, `defaultOpen`) are part of the contract (contracts/windows.ts),
 * so a plugin adapter can declare them too; the names below stay for older imports.
 */

import {
  CLEAN_ENV_KEYS,
  TERMINAL_ENV_KEYS,
  type FocusResult,
  type FocusTarget,
  type FocusTargetExtras,
  type PermissionHint,
  type WindowAdapter,
} from '../contracts/index.js';

export type { DefaultOpener, FocusTargetExtras } from '../contracts/index.js';

/** What the process tree says about a terminal no list here knows (Linux; chain.ts, self.ts). */
export interface UnknownTerminal {
  /**
   * The processes above the session or the hub, nearest first, when none of them is a terminal known by
   * name. The nearest one that owns a window is the terminal: a jump works in one nobody has heard of.
   */
  readonly ancestorPids?: readonly number[];
}

/** A FocusTarget (its extras are in the contract now), with what this folder adds to it. */
export type ChainTarget = FocusTarget & UnknownTerminal;

/** The processes that may own the window of `target`, best first: its terminal, else its ancestors. */
export function ownerPids(target: FocusTarget): readonly number[] {
  return target.emulatorPid !== undefined ? [target.emulatorPid] : ((target as ChainTarget).ancestorPids ?? []);
}

/** The extras of a target (empty when it has none). */
export function extrasOf(target: FocusTarget): FocusTargetExtras {
  return target;
}

/** A built-in adapter: the contract's WindowAdapter (its optional facts are in the contract now). */
export type DuckyWindowAdapter = WindowAdapter;

/** The facts of any adapter (undefined fields for plugin adapters that set none). */
export function adapterFacts(adapter: WindowAdapter): DuckyWindowAdapter {
  return adapter;
}

/** A failed attempt. */
export function failed(detail: string, permission?: PermissionHint): FocusResult {
  return { ok: false, precision: 'none', detail, ...(permission !== undefined ? { permission } : {}) };
}

/** Variables the adapters may read from the hub's environment (AdapterContext.env). */
export const ADAPTER_ENV_KEYS: readonly string[] = Object.freeze([
  ...new Set([
    ...CLEAN_ENV_KEYS.posix,
    ...CLEAN_ENV_KEYS.win32,
    ...TERMINAL_ENV_KEYS,
    'TERMINAL',
    'XDG_SESSION_DESKTOP',
    'DESKTOP_SESSION',
    'WSL_DISTRO_NAME',
    'DUCKY_HOME',
    'DUCKY_HUB',
    'DUCKY_WT_WINDOW',
  ]),
]);

/**
 * The hub's environment cut to ADAPTER_ENV_KEYS. On Windows, names are matched case-insensitively and
 * stored under the whitelist's spelling, so adapters can read `env.PATH` on every platform.
 */
export function adapterEnv(env: Readonly<Record<string, string | undefined>>, platform: string): Record<string, string | undefined> {
  const win = platform === 'win32';
  const byKey = new Map(ADAPTER_ENV_KEYS.map((k) => [win ? k.toUpperCase() : k, k] as const));
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    const name = byKey.get(win ? k.toUpperCase() : k);
    if (name !== undefined) out[name] = v;
  }
  return out;
}

/** The message of an unknown thrown value, one line. */
export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\s+/g, ' ').trim().slice(0, 200) || 'unknown error';
}
