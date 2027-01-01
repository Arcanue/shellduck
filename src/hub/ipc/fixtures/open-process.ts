/**
 * A stand-in `sudocade open` for the race tests (run with `node --import tsx`): the real open flow
 * (claim, probe, request) whose "window" is a detached hub-process.ts started in the background.
 * Prints the OpenResult as JSON on stdout. Every window it opens appends "window <pid>" to
 * FIXTURE_LOG.
 *
 * Environment: SUDOCADE_HOME, FIXTURE_LOG, FIXTURE_VERSION (both for this client and the hub it starts).
 */

import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimLaunch, currentUid, ensureHome, pathsFor, releaseLaunch } from '../../home/index.js';
import { runOpenFlow } from '../open-flow.js';

const env = process.env;
const home = env.SUDOCADE_HOME;
if (home === undefined) throw new Error('SUDOCADE_HOME is required');
const uid = currentUid();
const paths = pathsFor({ env, platform: process.platform, homedir: home });
const owner = { platform: process.platform, ...(uid !== undefined ? { uid } : {}) };
const log = (line: string): void => {
  if (env.FIXTURE_LOG !== undefined) appendFileSync(env.FIXTURE_LOG, `${line}\n`);
};

const result = await runOpenFlow(
  { from: 'shell', json: true, here: false },
  {
    paths,
    owner,
    version: env.FIXTURE_VERSION ?? '0.3.0',
    interactive: false,
    remote: false,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    async claim() {
      await ensureHome(paths, owner);
      return claimLaunch(paths.launchLock, { pid: process.pid, now: Date.now });
    },
    async release() {
      await releaseLaunch(paths.launchLock, process.pid);
    },
    async openWindow() {
      const child = spawn(process.execPath, ['--import', 'tsx', join(import.meta.dirname, 'hub-process.ts')], { detached: true, stdio: 'ignore', env, windowsHide: true });
      child.unref();
      log(`window ${child.pid ?? 0}`);
      return { ok: true, adapter: 'fixture' };
    },
    async runHere() {
      return 1;
    },
  },
);
process.stdout.write(`${JSON.stringify(result)}\n`);
