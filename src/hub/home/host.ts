/**
 * The process facts the home contract needs (contracts/home.ts `HomeEnv`), read from a command's
 * injected host instead of the real process wherever a caller gives them, so tests never see the
 * owner's real home.
 */

import { homedir, userInfo } from 'node:os';
import { cleanUntrustedText } from '../contracts/text.js';
import { duckyPaths, resolveDuckyHome, type DuckyPaths, type HomeEnv } from '../contracts/home.js';

/** What resolving the home needs; `homedir`, `uid` and `username` default to the real process. */
export interface HomeHost {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** `process.platform`. */
  readonly platform: string;
  readonly homedir?: string;
  readonly uid?: number;
  readonly username?: string;
}

/** This process's uid (undefined on Windows). */
export function currentUid(): number | undefined {
  return typeof process.getuid === 'function' ? process.getuid() : undefined;
}

function safeHomedir(env: Readonly<Record<string, string | undefined>>): string {
  try {
    return homedir();
  } catch {
    return env.HOME ?? env.USERPROFILE ?? '/';
  }
}

function safeUsername(): string | undefined {
  try {
    return userInfo().username;
  } catch {
    return undefined;
  }
}

/** The HomeEnv for `host`, filling what it leaves out from the real process. */
export function homeEnvOf(host: HomeHost): HomeEnv {
  const uid = host.uid ?? currentUid();
  const username = host.username ?? safeUsername();
  return {
    env: host.env,
    platform: host.platform,
    homedir: host.homedir ?? safeHomedir(host.env),
    ...(uid !== undefined ? { uid } : {}),
    ...(username !== undefined ? { username } : {}),
  };
}

/** Every Shellduck path for `host` (contracts/home.ts `duckyPaths`). */
export function pathsFor(host: HomeHost): DuckyPaths {
  return duckyPaths(homeEnvOf(host));
}

/**
 * The one line to print when DUCKY_HOME was set but ignored (relative or empty: the default home is
 * used instead, contracts/home.ts `resolveDuckyHome`), or undefined. `ducky open`, `ducky status`
 * and `ducky hub` print it once to stderr, and the hub logs it, so a script that meant another home
 * is told instead of silently using the real one. The value is cleaned (it is the user's own, but
 * may hold control characters).
 */
export function homeWarningOf(home: HomeEnv): string | undefined {
  const warning = resolveDuckyHome(home).warning;
  return warning === undefined ? undefined : `Shellduck: ${cleanUntrustedText(warning, 300)}`;
}
