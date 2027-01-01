/**
 * `sudocade status [--json]`: the hub and every agent session, at a glance (docs/architecture/hub.md
 * §10). Works without a hub: then it reads the session files read-only (the sessions module's
 * `readSessionSnapshot`). `--json` prints the contract's `StatusReport` on one line (notes go to
 * stderr so stdout stays parseable); no token or payload ever appears in either form.
 *
 * Exit code: 0, or 1 when something holds the hub endpoint but does not answer (or is not ours).
 */

import type { ReadSessionSnapshot } from '../hub/contracts/session-registry.js';
import { sudocadePaths } from '../hub/contracts/home.js';
import { currentUid, homeEnvOf, homeWarningOf, type HomeHost } from '../hub/home/index.js';
import { collectStatus, formatStatus, wantsUnicode } from '../hub/ipc/index.js';
import type { CommandContext } from './io.js';

/** What `runStatus` lets tests replace. */
export interface StatusCommandDeps {
  /** The sessions module's snapshot reader (default `loadSnapshotReader`). */
  readonly loadSnapshot?: () => Promise<ReadSessionSnapshot | undefined>;
  readonly now?: () => number;
  readonly uid?: number;
  readonly homedir?: string;
  readonly connectTimeoutMs?: number;
}

/**
 * The read-only session snapshot (src/hub/sessions `readSessionSnapshot`: reads the record files,
 * folds the inbox in memory, writes nothing). Loaded lazily; undefined if the module cannot load,
 * and then `sudocade status` without a hub reports the hub only.
 */
export async function loadSnapshotReader(): Promise<ReadSessionSnapshot | undefined> {
  try {
    const sessions = await import('../hub/sessions/index.js');
    const read: ReadSessionSnapshot = (paths, now, options) => sessions.readSessionSnapshot(paths, now, options);
    return read;
  } catch {
    return undefined;
  }
}

/** Runs `sudocade status`; resolves to the exit code. */
export async function runStatus(args: { readonly json: boolean }, ctx: CommandContext, deps: StatusCommandDeps = {}): Promise<number> {
  const uid = deps.uid ?? currentUid();
  const host: HomeHost = { env: ctx.env, platform: ctx.platform, ...(deps.homedir !== undefined ? { homedir: deps.homedir } : {}), ...(uid !== undefined ? { uid } : {}) };
  const homeEnv = homeEnvOf(host);
  const paths = sudocadePaths(homeEnv);
  const warning = homeWarningOf(homeEnv);
  if (warning !== undefined) ctx.io.err(warning);
  const now = deps.now ?? Date.now;
  const readSnapshot = await (deps.loadSnapshot ?? loadSnapshotReader)();
  const outcome = await collectStatus({
    paths,
    owner: { platform: ctx.platform, ...(uid !== undefined ? { uid } : {}) },
    now,
    ...(readSnapshot !== undefined ? { readSnapshot } : {}),
    ...(deps.connectTimeoutMs !== undefined ? { connectTimeoutMs: deps.connectTimeoutMs } : {}),
  });
  if (args.json) {
    ctx.io.out(JSON.stringify(outcome.report));
    for (const note of outcome.notes) ctx.io.err(note);
  } else {
    for (const line of formatStatus(outcome, { now: now(), glyphs: wantsUnicode(ctx.env, ctx.platform) ? 1 : 0 })) ctx.io.out(line);
  }
  return outcome.problem ? 1 : 0;
}
