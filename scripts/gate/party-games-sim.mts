// Party-games gate G2 (determinism, golden replays, integer maths, save and continue, contrast on every
// theme), G3 (hidden information), G4 (LAN class seams) and the unit-level half of G5 (frame bytes and
// CPU of a play frame at 120x40 and 200x60): runs the test files that prove each one and reports per
// criterion. These are the same tests `npm test` runs; this tool only groups them by gate criterion.
//
//   npx tsx scripts/gate/party-games-sim.mts        -> $SUDOCADE_GATE_OUT/party-games-sim.json
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { OUT, REPO, log, writeResult } from './lib.mts';

const G = ['bread-lobbers', 'quack-bluff', 'pond-push', 'splash-arena'] as const;
const per = (names: readonly string[]): string[] => G.flatMap((g) => names.map((n) => `src/games/${g}/${n}`)).filter((f) => existsSync(join(REPO, f)));

const CRITERIA: Record<string, readonly string[]> = {
  'G2 determinism, golden replays, integer or fixed-point simulation': per(['determinism.test.ts', 'engine.test.ts', 'rules.test.ts', 'physics.test.ts', 'arena.test.ts', 'terrain.test.ts']),
  'G2 pause, save, continue': per(['module-save.test.ts', 'setup.test.ts']).concat(['src/games/quack-bluff/engine.test.ts', 'src/games/pond-push/engine.test.ts']),
  'G2 contrast on every theme': per(['contrast.test.ts']),
  'G3 hidden information': per(['hidden.test.ts', 'module-agent.test.ts']),
  'G4 LAN class seams': per(['module-net.test.ts', 'sync.test.ts', 'determinism.test.ts']).concat(['src/games/party-games.integration.test.ts']),
  'G5 bytes and CPU per frame': per(['budget.test.ts', 'surface-render.bytes.test.ts', 'demo.test.ts', 'surface-render.test.ts', 'render.test.ts']),
  'G1/G6 catalog and shared files': ['src/games/catalog.test.ts', 'src/hub/catalog.test.ts', 'src/games/party-games.integration.test.ts'],
};

const out: Record<string, unknown> = {};
let failed = 0;
for (const [name, files] of Object.entries(CRITERIA)) {
  const uniq = [...new Set(files)];
  const jsonPath = join(OUT, `party-games-sim-${name.slice(0, 2)}-${Math.abs([...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7))}.json`);
  let status = 'pass';
  let detail = '';
  try {
    execFileSync('npx', ['vitest', 'run', ...uniq, '--maxWorkers=2', '--reporter=json', `--outputFile=${jsonPath}`], { cwd: REPO, stdio: ['ignore', 'ignore', 'pipe'], timeout: 600_000 });
  } catch (e) {
    status = 'fail';
    detail = String((e as { stderr?: Buffer }).stderr ?? e).slice(-400);
  }
  let tests = 0;
  let bad = 0;
  if (existsSync(jsonPath)) {
    const j = JSON.parse(readFileSync(jsonPath, 'utf8')) as { numTotalTests: number; numFailedTests: number; testResults: { name: string; assertionResults: { status: string; fullName: string }[] }[] };
    tests = j.numTotalTests;
    bad = j.numFailedTests;
    const failedNames = j.testResults.flatMap((t) => t.assertionResults.filter((a) => a.status === 'failed').map((a) => a.fullName));
    if (bad > 0) { status = 'fail'; detail = failedNames.slice(0, 6).join(' | '); }
  }
  if (status !== 'pass') failed++;
  out[name] = { status, files: uniq.length, tests, failed: bad, detail };
  log(status.toUpperCase(), name, `${tests} tests in ${uniq.length} files`, detail);
}
writeResult('party-games-sim.json', out);
if (failed > 0) process.exitCode = 1;
