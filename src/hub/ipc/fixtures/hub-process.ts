/**
 * A stand-in hub process for the multi-process tests (run with `node --import tsx`): it starts the
 * real IPC server in `$DUCKY_HOME` with the fake handler and stays up until asked to restart (exit
 * 75, like the real hub) or quit (exit 0), or SIGTERM.
 *
 * Environment: DUCKY_HOME (required); FIXTURE_VERSION or FIXTURE_VERSION_FILE (the version to
 * report, read at start, so a restart can come back newer); FIXTURE_LOG (a file that gets one line
 * per start: "<kind> <pid> <version>"). Prints the same line on stdout.
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { duckyPaths } from '../../contracts/home.js';
import { HUB_RESTART_EXIT_CODE } from '../../contracts/ipc.js';
import { currentUid } from '../../home/index.js';
import { startHubServer } from '../server.js';
import { fakeHandler } from '../testing/helpers.js';

const env = process.env;
const home = env.DUCKY_HOME;
if (home === undefined) throw new Error('DUCKY_HOME is required');
const uid = currentUid();
const paths = duckyPaths({ env, platform: process.platform, homedir: home, ...(uid !== undefined ? { uid } : {}) });
const version = env.FIXTURE_VERSION_FILE !== undefined ? readFileSync(env.FIXTURE_VERSION_FILE, 'utf8').trim() : (env.FIXTURE_VERSION ?? '0.3.0');

const start = await startHubServer({
  paths,
  platform: process.platform,
  version,
  handler: fakeHandler(version),
  ...(uid !== undefined ? { uid } : {}),
  onShutdownRequested: (reason, server) => {
    void server.close(reason).then(() => process.exit(reason === 'restart' ? HUB_RESTART_EXIT_CODE : 0));
  },
});
const record = `${start.kind} ${process.pid} ${version}`;
if (env.FIXTURE_LOG !== undefined) appendFileSync(env.FIXTURE_LOG, `${record}\n`);
process.stdout.write(`${record}\n`);
if (start.kind === 'started') {
  process.on('SIGTERM', () => void start.server.close('quit').then(() => process.exit(143)));
} else {
  if (start.kind === 'failed') process.stderr.write(`${start.message}\n`);
  process.exit(start.kind === 'duplicate' ? 0 : 1);
}
