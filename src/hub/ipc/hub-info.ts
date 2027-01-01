/**
 * `run/hub.json` (contracts/ipc.ts `HubInfo`): the hub's metadata and its token. Written atomically
 * with mode 0600 once the endpoint is bound, removed on exit (only when it is still this hub's).
 * Clients read it fresh before every connection: liveness is "does the endpoint answer", never this
 * file's pid. The token never leaves this file and the hub's memory (no logs, no output).
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { FILE_MODE, type AtomicWriter, type SudocadePaths } from '../contracts/home.js';
import { HUB_TOKEN_BYTES, parseHubInfo, type HubInfo } from '../contracts/ipc.js';
import { readJsonFile } from '../home/index.js';

/** A fresh hub token: HUB_TOKEN_BYTES random bytes as lowercase hex. */
export function createHubToken(): string {
  return randomBytes(HUB_TOKEN_BYTES).toString('hex');
}

/** Constant-time token comparison (false for different lengths or empty tokens). */
export function tokensEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  if (x.length !== y.length || x.length === 0) {
    // Compare anyway so the time does not depend on where the length check happened.
    timingSafeEqual(x, x);
    return false;
  }
  return timingSafeEqual(x, y);
}

/** Reads and validates `run/hub.json`; undefined when missing or unusable. Never throws. */
export async function readHubInfo(paths: Pick<SudocadePaths, 'hubInfo'>): Promise<HubInfo | undefined> {
  const r = await readJsonFile(paths.hubInfo, 64 * 1024);
  return r.ok ? parseHubInfo(r.value) : undefined;
}

/** Writes `run/hub.json` (0600, atomic). */
export async function writeHubInfo(paths: Pick<SudocadePaths, 'hubInfo'>, info: HubInfo, writer: AtomicWriter): Promise<void> {
  await writer.writeJson(paths.hubInfo, info, { mode: FILE_MODE });
}

/**
 * Removes `run/hub.json` if it still holds `token` (a newer hub may have replaced it); true when it
 * did. Never throws.
 */
export async function removeHubInfo(paths: Pick<SudocadePaths, 'hubInfo'>, token: string): Promise<boolean> {
  const current = await readHubInfo(paths);
  if (current === undefined || !tokensEqual(current.token, token)) return false;
  return rm(paths.hubInfo, { force: true }).then(
    () => true,
    () => false,
  );
}
