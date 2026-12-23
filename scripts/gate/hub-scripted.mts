/**
 * A gate-only hub entry (used by c4-jump.mts): the real hub (runHubMain) with a scripted
 * CommandRunner instead of the recording fake, so the window chain sees a running Ghostty 1.4 and the
 * Ghostty focus AppleScript "succeeds" without any program being started (createFakeRunner never
 * spawns). Only read-only `ps` lookups other than the scripted one go to the real runner; every
 * spawn is refused. Every call is appended to $GATE_RUNS as NDJSON.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { processHost } from '../../src/commands/io.ts';
import { createFakeRunner } from '../../src/hub/contracts/testing.ts';
import { runHubMain } from '../../src/hub/main.ts';
import { GHOSTTY_FOCUS_SCRIPT } from '../../src/hub/windows/adapters/ghostty-mac.ts';
import { createNodeRunner } from '../../src/hub/windows/index.ts';
import { REPO } from './lib.mts';

const runsLog = process.env.GATE_RUNS;
if (runsLog === undefined) {
  console.error('hub-scripted: set GATE_RUNS (c4-jump.mts does)');
  process.exit(2);
}
const isFocus = (argv: readonly string[]): boolean => argv[0] === 'osascript' && argv[1] === '-e' && argv[2] === GHOSTTY_FOCUS_SCRIPT;
const scripted = createFakeRunner(
  [
    { match: ['pgrep', '-a', '-x', 'ghostty'], result: { code: 0, stdout: '812\n' } },
    { match: ['ps', '-o', 'comm=', '-p', '812'], result: { stdout: '/Applications/Ghostty.app/Contents/MacOS/ghostty\n' } },
    { match: ['plutil', '-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', '/Applications/Ghostty.app/Contents/Info.plist'], result: { stdout: '1.4.0\n' } },
    { match: isFocus, result: { stdout: 'ok 7A1F0C9E-4B6D-4D2A-9E55-0123456789AB\n' } },
  ],
  { platform: 'darwin', programs: { osascript: '/usr/bin/osascript', open: '/usr/bin/open', pgrep: '/usr/bin/pgrep', plutil: '/usr/bin/plutil', lsappinfo: '/usr/bin/lsappinfo' } },
);
const real = createNodeRunner({ platform: 'darwin' });
const isScriptedPs = (argv: readonly string[]): boolean => argv[0] === 'ps' && argv.join(' ') === 'ps -o comm= -p 812';
const runner = {
  async run(argv: readonly string[], opts?: unknown) {
    appendFileSync(runsLog, `${JSON.stringify({ kind: 'run', argv: argv.map((a) => (a.length > 80 ? `<${a.length} chars>` : a)), focus: isFocus(argv) })}\n`);
    if (argv[0] === 'ps' && !isScriptedPs(argv)) return real.run(argv, opts as never);
    return scripted.run(argv, opts as never);
  },
  async spawnDetached(argv: readonly string[]) {
    appendFileSync(runsLog, `${JSON.stringify({ kind: 'spawn', argv })}\n`);
    return { ok: false, error: 'spawn-failed', detail: 'gate: no spawns' } as const;
  },
  async which(program: string) {
    return scripted.which(program);
  },
};
const version = (JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { version: string }).version;
const ctx = { ...processHost(), io: { out: (s: string) => process.stdout.write(`${s}\n`), err: (s: string) => process.stderr.write(`${s}\n`) }, version };
const code = await runHubMain({ window: false } as never, ctx as never, { runner: runner as never });
process.exit(code);
