// The Beak Brawl unit and table tests, run per gate criterion with a count of tests each.
//
//   npx tsx scripts/gate/fighter-units.mts   -> $SUDOCADE_GATE_OUT/fighter-units.json
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO, log, writeResult } from './lib.mts';

const B = 'src/games/beak-brawl';
const GROUPS: Record<string, string[]> = {
  'G2 fighters, frame data and rules tables': [`${B}/fighters.test.ts`, `${B}/sim.test.ts`, `${B}/bot.test.ts`, `${B}/tactics/tactics.test.ts`],
  'G3 determinism and golden replays': [`${B}/determinism.test.ts`, `${B}/golden.test.ts`],
  'G4 tactics (excluding the pty file)': [`${B}/tactics/tactics.test.ts`],
  'G5 arcade, training, lesson': [`${B}/arcade/arcade.test.ts`, `${B}/arcade/view.test.ts`, `${B}/training/training.test.ts`, `${B}/training/lesson.test.ts`],
  'G1 and G6 module, rendering, preview, contrast, bytes': [`${B}/engine.test.ts`, `${B}/preview.test.ts`, `${B}/surface-render.test.ts`, `${B}/surface-render.bytes.test.ts`, `${B}/contrast.test.ts`, `${B}/taps.test.ts`],
  'pty harness (menu, mouse, taps, NO_COLOR, tactics, arcade)': [`${B}/beak-brawl.harness.test.ts`, `${B}/tactics/tactics.harness.test.ts`, `${B}/arcade/arcade.harness.test.ts`],
};
const results: any[] = [];
for (const [name, files] of Object.entries(GROUPS)) {
  const dir = mkdtempSync(join(tmpdir(), 'sudocade-fighter-units-'));
  const json = join(dir, 'r.json');
  const r = spawnSync('npx', ['vitest', 'run', ...files, '--maxWorkers=2', '--reporter=json', `--outputFile=${json}`], { cwd: REPO, encoding: 'utf8' });
  let total = 0;
  let passed = 0;
  let failed = 0;
  try {
    const j = JSON.parse(readFileSync(json, 'utf8'));
    total = j.numTotalTests;
    passed = j.numPassedTests;
    failed = j.numFailedTests;
  } catch {
    failed = -1;
  }
  rmSync(dir, { recursive: true, force: true });
  results.push({ group: name, files, total, passed, failed, ok: r.status === 0 && failed === 0 });
  log(name, `${passed}/${total}`, r.status === 0 ? 'ok' : 'FAIL');
}
writeResult('fighter-units.json', { results, allOk: results.every((r) => r.ok) });
process.exit(results.every((r) => r.ok) ? 0 : 1);
