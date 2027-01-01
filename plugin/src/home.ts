/**
 * Where the mod finds the Sudocade home, resolved as every other Sudocade writer does
 * (src/hub/contracts/home.ts `resolveSudocadeHome`), from the session's own environment.
 */

import type { ModIo } from './api.js';
import { isAbsolutePath, joinPath, resolveSudocadeHome } from './contracts.js';

/** The paths the mod uses. */
export interface ModHome {
  /** `darwin`, `linux` or `win32`. */
  readonly platform: string;
  readonly home: string;
  /** `<home>/sessions`: SessionRecords. */
  readonly sessions: string;
  /** `<home>/run/raise`: raise requests from the hub. */
  readonly raise: string;
}

/** Claude Code's platform word as a Node `process.platform`. */
export function nodePlatform(platform: string | undefined): string | undefined {
  switch (platform) {
    case 'macos':
      return 'darwin';
    case 'windows':
      return 'win32';
    case 'linux':
    case 'wsl':
      return 'linux';
    default:
      return undefined;
  }
}

/** The variables home resolution reads (each read by a literal name, as `$.env.get` requires). */
export interface HomeVars {
  readonly SUDOCADE_HOME?: string | undefined;
  /** The name from before the rename. */
  readonly DUCKY_HOME?: string | undefined;
  readonly HOME?: string | undefined;
  readonly USERPROFILE?: string | undefined;
  readonly LOCALAPPDATA?: string | undefined;
  readonly XDG_STATE_HOME?: string | undefined;
}

/** The home for `platform` and `vars`, or undefined when no absolute home can be found. */
export function modHomeFor(platform: string, vars: HomeVars): ModHome | undefined {
  const user = platform === 'win32' ? (vars.USERPROFILE ?? vars.HOME) : vars.HOME;
  const explicit = vars.SUDOCADE_HOME || vars.DUCKY_HOME;
  const override = explicit !== undefined && isAbsolutePath(explicit, platform);
  if (!override && (user === undefined || !isAbsolutePath(user, platform))) return undefined;
  const env: Record<string, string | undefined> = { SUDOCADE_HOME: explicit, LOCALAPPDATA: vars.LOCALAPPDATA, XDG_STATE_HOME: vars.XDG_STATE_HOME };
  const home = resolveSudocadeHome({ env, platform, homedir: user ?? '/' }).path;
  return { platform, home, sessions: joinPath(platform, home, 'sessions'), raise: joinPath(platform, home, 'run', 'raise') };
}

/** Resolves the home from the session; undefined on an unknown platform or without a home folder. */
export async function resolveModHome(io: ModIo): Promise<ModHome | undefined> {
  const info = await io.info().catch(() => undefined);
  const platform = nodePlatform(info?.platform);
  if (platform === undefined) return undefined;
  const vars = await io.homeVars().catch(() => undefined);
  return vars !== undefined ? modHomeFor(platform, vars) : undefined;
}

/** `<dir>/<name>` with the platform's separator. */
export function inDir(home: ModHome, dir: string, name: string): string {
  return joinPath(home.platform, dir, name);
}
