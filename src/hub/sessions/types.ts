/**
 * Local helpers of the sessions service. The registry's extras (BackfillFields, EmitOptions,
 * BuiltinSourceContext, RecordFileSource, JumpEvent, HubSessionRegistry) live in the contract
 * (src/hub/contracts/session-registry.ts) so a plug-in author can declare them; they are re-exported
 * here under the names the rest of the hub already imports.
 */

import type { BuiltinSourceContext, RecordFileSource, SessionSource, SessionSourceContext } from '../contracts/session-registry.js';

export type { BackfillFields, BuiltinSourceContext, EmitOptions, HubSessionRegistry, JumpEvent, RecordFileSource } from '../contracts/session-registry.js';

/** True when `ctx` is the registry's own context (it has `backfill`). */
export function isBuiltinContext(ctx: SessionSourceContext): ctx is BuiltinSourceContext {
  return typeof (ctx as Partial<BuiltinSourceContext>).backfill === 'function';
}

/** True for a source that reads `sessions/*.json` (RecordFileSource). */
export function readsRecordFiles(source: SessionSource): boolean {
  return (source as Partial<RecordFileSource>).recordFiles === true;
}

/** Timers, injectable so tests drive them by hand. Handles are opaque. */
export interface Scheduler {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The real timers, unref'd so they never keep a process alive on their own. */
export const realScheduler: Scheduler = {
  setInterval(fn, ms) {
    const h = setInterval(fn, ms);
    h.unref?.();
    return h;
  },
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  setTimeout(fn, ms) {
    const h = setTimeout(fn, ms);
    h.unref?.();
    return h;
  },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};
