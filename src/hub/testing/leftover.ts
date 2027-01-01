/**
 * Finds processes a test left running. A test that starts a fake program out of its temporary
 * directory can pass while that program stays: the launcher tests once left six fake hubs looping
 * for 14 hours after an interrupted run, and nothing reported it. A test file that starts such
 * programs checks with `waitForNoneUnder` in `afterAll` that none is left.
 */

import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

/**
 * The `pid command` lines of running processes whose command line names one of `dirs` (a program
 * run as `<dir>/fake-sudocade`, or given a path under it). Empty on Windows and when `ps` fails.
 */
export function processesUnder(dirs: readonly string[]): string[] {
  if (process.platform === 'win32' || dirs.length === 0) return [];
  const ps = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  if (ps.status !== 0 || typeof ps.stdout !== 'string') return [];
  return ps.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && dirs.some((dir) => line.includes(dir)));
}

/**
 * Waits up to `limitMs` for every process under `dirs` to be gone (a killed process group goes
 * within milliseconds) and returns the lines of those still running: empty when all is well.
 */
export async function waitForNoneUnder(dirs: readonly string[], limitMs: number = 2_000): Promise<string[]> {
  const until = Date.now() + limitMs;
  let left = processesUnder(dirs);
  while (left.length > 0 && Date.now() < until) {
    await delay(50);
    left = processesUnder(dirs);
  }
  return left;
}
