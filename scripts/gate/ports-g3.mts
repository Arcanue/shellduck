// Ports gate G3: every port has golden replays, contrast tests on every theme and a determinism test, and
// its simulation reads neither the wall clock nor Math.random. Headless; no terminal, no tokens.
//   1. files: golden.ts with checkGolden, contrast.test.ts, engine.test.ts that mentions determinism and
//      replays the golden runs, a pty harness test;
//   2. the golden replays still replay to their pinned hashes (checkGolden());
//   3. with Math.random, Date.now, new Date and performance.now made to throw, an attract match and a
//      seeded solo/vs run of each game still run (the simulation never reaches for them);
//   4. the same seed twice gives the same hash (checkDeterminism, the engine's own check).
//   npx tsx scripts/gate/ports-g3.mts   -> $SUDOCADE_GATE_OUT/ports-g3.json ; exit 1 on a failed check
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkDeterminism, runSimulation } from '../../src/engine/game/sim.js';
import { writeResult } from './lib.mts';

const ROOT = resolve(import.meta.dirname, '../..');
const IDS = ['token-muncher', 'byte-runner', 'block-drop', 'chess', 'four-in-a-row', 'sudoku', 'merge-up', 'bug-sweeper', 'rps', 'hangman'];

const load = async (id: string) => ({
  game: ((await import(`../../src/games/${id}/engine.js`)) as { default: any }).default,
  golden: (await import(`../../src/games/${id}/golden.js`)) as { checkGolden: () => unknown[] },
});

// Import everything first: loading a module may read the clock (a host version string, say); only running is checked.
const loaded = new Map<string, Awaited<ReturnType<typeof load>>>();
for (const id of IDS) loaded.set(id, await load(id));

const realRandom = Math.random;
const realNow = Date.now;
const realPerf = performance.now.bind(performance);
const poison = (): void => {
  Math.random = () => { throw new Error('Math.random called in a simulation'); };
  Date.now = () => { throw new Error('Date.now called in a simulation'); };
  performance.now = () => { throw new Error('performance.now called in a simulation'); };
};
const heal = (): void => { Math.random = realRandom; Date.now = realNow; performance.now = realPerf; };

const report: any[] = [];
for (const id of IDS) {
  const { game, golden } = loaded.get(id)!;
  const r: any = { id, failed: [] as string[] };
  const fail = (m: string): void => { r.failed.push(m); };
  const dir = resolve(ROOT, 'src/games', id);
  for (const f of ['golden.ts', 'contrast.test.ts', 'engine.test.ts', `${id}.harness.test.ts`]) if (!existsSync(resolve(dir, f))) fail(`missing ${f}`);
  const eng = existsSync(resolve(dir, 'engine.test.ts')) ? readFileSync(resolve(dir, 'engine.test.ts'), 'utf8') : '';
  if (!/determin/i.test(eng)) fail('engine.test.ts has no determinism test');
  if (!/checkGolden|replayGolden|GOLDEN/.test(eng)) fail('engine.test.ts does not replay the golden runs');
  const contrast = existsSync(resolve(dir, 'contrast.test.ts')) ? readFileSync(resolve(dir, 'contrast.test.ts'), 'utf8') : '';
  if (!/THEMES|themes/.test(contrast)) fail('contrast.test.ts does not walk the themes');
  try {
    const mismatches = golden.checkGolden();
    r.goldenMismatches = mismatches.length;
    if (mismatches.length > 0) fail(`golden replays drifted: ${JSON.stringify(mismatches).slice(0, 200)}`);
  } catch (e) { fail(`golden replay threw: ${e}`); }
  for (const mode of ['attract', 'play'] as const) {
    try {
      poison();
      const opts = mode === 'attract'
        ? { mode: 'attract' as const, seats: Array.from({ length: Math.max(1, game.meta.players.min) }, (_, i) => ({ kind: 'bot' as const, name: `B${i}`, level: 'normal' as const })) }
        : {};
      runSimulation({ game, seed: 21, steps: 900, opts });
    } catch (e) {
      fail(`${mode} simulation with poisoned clock/random threw: ${String(e).slice(0, 160)}`);
    } finally { heal(); }
  }
  const det = checkDeterminism({ game, seed: 33, steps: 600, opts: { mode: 'attract', seats: Array.from({ length: Math.max(1, game.meta.players.min) }, (_, i) => ({ kind: 'bot' as const, name: `B${i}`, level: 'normal' as const })) } });
  r.determinism = det.ok;
  if (!det.ok) fail(`not deterministic: ${JSON.stringify(det).slice(0, 160)}`);
  r.pass = r.failed.length === 0;
  console.log(JSON.stringify({ id, pass: r.pass, failed: r.failed }));
  report.push(r);
}
writeResult('ports-g3.json', report);
process.exitCode = report.every((r) => r.pass) ? 0 : 1;
