// Realtime gate G3: Node and Bun produce identical hashes for the fixed-point workload and for the
// recorded Wake Riders matches. Runs both scripts under both runtimes (Bun must be on PATH) from a
// throwaway home, compares the lines, and checks the match hashes against the pins in golden.ts.
//
//   npx tsx scripts/gate/realtime-g3.mts      -> $SUDOCADE_GATE_OUT/realtime-g3.json   (exit 1 on any difference)
import { spawnSync } from 'node:child_process';
import { checkGolden } from '../../src/games/wake-riders/golden.js';
import { REPO, log, makeHome, cleanup, writeResult } from './lib.mts';

const h = makeHome('rtg3');
const run = (command: string, args: string[]): { line: Record<string, unknown>; ms: number } => {
  const t0 = performance.now();
  const r = spawnSync(command, args, { cwd: REPO, env: { ...process.env, ...h.env }, encoding: 'utf8', timeout: 300_000 });
  if (r.status !== 0) throw new Error(`${command} ${args.join(' ')} exited ${r.status}: ${r.stderr.slice(0, 400)}`);
  return { line: JSON.parse(r.stdout.trim()) as Record<string, unknown>, ms: Math.round(performance.now() - t0) };
};
const bun = spawnSync('bun', ['--version'], { encoding: 'utf8' }).status === 0;
const out: Record<string, unknown> = { bun };
let ok = bun;
try {
  for (const [name, script, key] of [
    ['fixed-point workload', 'scripts/gate/realtime-hash.mts', 'hex'],
    ['recorded Wake Riders matches', 'scripts/gate/realtime-match-hash.mts', 'digest'],
  ] as const) {
    const node = run(process.execPath, ['--import', 'tsx', script]);
    if (!bun) {
      log('SKIP', name, 'bun is not on PATH');
      out[name] = { node: node.line[key], bun: 'missing' };
      continue;
    }
    const b = run('bun', [script]);
    // Whole lines but the runtime name must agree (every checkpoint, not only the digest).
    const strip = (l: Record<string, unknown>): string => JSON.stringify({ ...l, runtime: '' });
    const same = strip(node.line) === strip(b.line);
    ok &&= same;
    out[name] = { same, node: { runtime: node.line.runtime, [key]: node.line[key], ms: node.ms }, bun: { runtime: b.line.runtime, [key]: b.line[key], ms: b.ms } };
    log(same ? 'PASS' : 'FAIL', name, JSON.stringify(out[name]));
  }
  const mismatch = checkGolden();
  out.pinnedMatches = mismatch;
  ok &&= mismatch.length === 0;
  log(mismatch.length === 0 ? 'PASS' : 'FAIL', 'recorded matches replay to their pins in this runtime', JSON.stringify(mismatch));
} finally {
  cleanup(h);
}
writeResult('realtime-g3.json', out);
process.exit(ok ? 0 : 1);
