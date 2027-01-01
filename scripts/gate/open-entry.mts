/**
 * A gate-only `sudocade open` (used by c1-open.mts): the real open command (openHub: launch claim,
 * launcher, window spec, socket poll, focus) with one stand-in window adapter whose "new terminal
 * window" is a detached harness pty (ptyrun.py) running the spec's argv. Nothing touches a real
 * window: the hub inside gets SUDOCADE_NO_WINDOWS=1.
 *
 * Prints the OpenResult as JSON (plus `ms`); appends `window <pid> <ms>` to $GATE_WINDOWS and
 * records each stand-in window into $GATE_RECDIR/window-<pid>.ndjson.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { openHub } from '../../src/commands/open.ts';
import { DIST, REPO } from './lib.mts';

const t0 = Date.now();
const winLog = process.env.GATE_WINDOWS;
const recDir = process.env.GATE_RECDIR;
if (winLog === undefined || recDir === undefined) {
  console.error('open-entry: set GATE_WINDOWS and GATE_RECDIR (c1-open.mts does)');
  process.exit(2);
}

const opener = {
  async openWindow(spec: { argv: readonly string[]; env: Record<string, string>; cwd: string }) {
    const rec = join(recDir, `window-${process.pid}.ndjson`);
    const out = openSync(rec, 'a');
    const args = [join(REPO, 'scripts/harness/ptyrun.py'), '--cols', '120', '--rows', '40', '--profile', 'ghostty', '--end', 'wait', '--timeout', '90', '--record', rec];
    for (const [k, v] of Object.entries({ ...spec.env, SUDOCADE_NO_WINDOWS: '1' })) args.push('--env', `${k}=${v}`);
    args.push('--', ...spec.argv);
    const child = spawn('python3', args, { detached: true, stdio: ['ignore', out, out], cwd: spec.cwd });
    child.unref();
    appendFileSync(winLog, `window ${child.pid} ${Date.now() - t0}\n`);
    return { ok: true, adapter: 'gate-pty-window' };
  },
};

const version = (JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { version: string }).version;
const args = { from: (process.env.GATE_FROM ?? 'claude') as 'claude', json: true, here: false, ...(process.env.GATE_SESSION ? { session: process.env.GATE_SESSION } : {}) };
const ctx = {
  env: process.env,
  platform: process.platform,
  cwd: process.cwd(),
  self: [process.execPath, join(DIST, 'main.js')],
  io: { out: (s: string) => process.stdout.write(`${s}\n`), err: (s: string) => process.stderr.write(`${s}\n`) },
  version,
};
const result = await openHub(args as never, ctx as never, { windows: async () => opener as never, interactive: false });
process.stdout.write(`${JSON.stringify({ ...result, ms: Date.now() - t0 })}\n`);
process.exit(result.exitCode);
