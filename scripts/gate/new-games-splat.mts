// Gate G1 (play part): Splat Standoff plays a whole best-of-three match against every bot level, by
// keys and by mouse, at 80x24, 120x40 and 200x60 (18 matches, one pty each, about ten minutes).
//
// The matches are the harness test src/games/splat-standoff/splat-standoff.harness.test.ts run in its
// "matrix" mode (SPLAT_FULL=matrix): a driver that reads only the screen (spots, pellets, cursor, the
// cards) and decides every move, so it does not know what the bot will do. Each match must end on the
// match card with somebody on two sets, restore the terminal, and leave no protocol violation.
// The hub launch itself is checked by new-games-picker.mts.
//
//   npx tsx scripts/gate/new-games-splat.mts     -> $SUDOCADE_GATE_OUT/new-games-splat.json
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { REPO, log, writeResult } from './lib.mts';

const tmp = mkdtempSync(join(tmpdir(), 'sudocade-ng-splat-'));
const json = join(tmp, 'vitest.json');
const run = spawnSync('npx', ['vitest', 'run', 'src/games/splat-standoff/splat-standoff.harness.test.ts', '--maxWorkers=1', '--reporter=json', `--outputFile=${json}`], {
  cwd: REPO,
  env: { ...process.env, SPLAT_FULL: 'matrix', HOME: tmp },
  stdio: ['ignore', 'inherit', 'inherit'],
  timeout: 1_500_000,
});
let report: any;
try {
  report = JSON.parse(readFileSync(json, 'utf8'));
} catch {
  report = undefined;
}
rmSync(tmp, { recursive: true, force: true });
const tests: any[] = report?.testResults?.flatMap((f: any) => f.assertionResults) ?? [];
const matches = tests.filter((t) => /plays a whole match/.test(t.title)).map((t) => ({ match: t.title.replace('plays a whole match (best of three) against ', ''), status: t.status, ms: t.duration, ...(t.status === 'failed' ? { failure: String(t.failureMessages?.[0] ?? '').slice(0, 12_000) } : {}) }));
const extra = tests.filter((t) => !/plays a whole match/.test(t.title)).map((t) => ({ test: t.title, status: t.status }));
const pass = matches.length === 18 && matches.every((m) => m.status === 'passed') && extra.every((t) => t.status === 'passed');
log(`${matches.filter((m) => m.status === 'passed').length}/${matches.length} matches passed; ${extra.filter((t) => t.status === 'passed').length}/${extra.length} other harness tests`);
writeResult('new-games-splat.json', { pass, matches, extra, exitStatus: run.status });
process.exit(pass ? 0 : 1);
