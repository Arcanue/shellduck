/**
 * The cross-runtime determinism check (roadmap Phase 4, risk R6): the million-operation workload
 * must give the golden digest in this process, in a separate Node process, and under Bun when `bun`
 * is on PATH (skipped, with a note, when it is not; CI installs it: see scripts/gate/realtime-hash.mts).
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { WORKLOAD_OPS, WORKLOAD_SEED, runWorkload } from './workload.js';

/**
 * The digest of the default run. Recorded on Node 24.20.0 and Bun 1.4.4 (macOS arm64), identical.
 * It changes only when the workload, a table, a rounding rule or the hash encoding changes: then
 * every netplay game's simAbi must change too.
 */
// 9e4d…: gridRaycast decides on exact crossing times (finish; was 2eed7bc8be9ea779). No game's
// simulation calls gridRaycast yet, so no simAbi changes with it.
const GOLDEN_WORKLOAD_HEX = '9e4d0602f039c47e';

const ROOT = resolve(import.meta.dirname, '../../..');
const SCRIPT = join(ROOT, 'scripts/gate/realtime-hash.mts');
const home = mkdtempSync(join(tmpdir(), 'sudocade-fixed-'));
const env = { ...process.env, HOME: home, SUDOCADE_HOME: join(home, '.sudocade') };
afterAll(() => rmSync(home, { recursive: true, force: true }));

interface GateLine {
  runtime: string;
  ops: number;
  seed: number;
  hex: string;
}

function runGate(command: string, args: string[]): GateLine {
  const r = spawnSync(command, [...args, SCRIPT], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) throw new Error(`${command} exited ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout.trim()) as GateLine;
}

const bunAvailable = spawnSync('bun', ['--version'], { env, encoding: 'utf8' }).status === 0;

describe('cross-runtime workload', () => {
  it('gives the golden digest in this process', () => {
    expect(runWorkload().hex).toBe(GOLDEN_WORKLOAD_HEX);
  });

  it('is sensitive to its input (a different seed or length changes the digest)', () => {
    const short = runWorkload(10_000);
    expect(short.hex).not.toBe(GOLDEN_WORKLOAD_HEX);
    expect(runWorkload(10_000, WORKLOAD_SEED + 1).hex).not.toBe(short.hex);
    expect(runWorkload(10_000).hex).toBe(short.hex);
  });

  it('gives the same digest in a separate Node process', () => {
    const line = runGate(process.execPath, ['--import', 'tsx']);
    expect(line).toMatchObject({ ops: WORKLOAD_OPS, seed: WORKLOAD_SEED, hex: GOLDEN_WORKLOAD_HEX });
    expect(line.runtime).toMatch(/^node /);
  }, 60_000);

  it.skipIf(!bunAvailable)('gives the same digest under Bun', () => {
    const line = runGate('bun', []);
    expect(line).toMatchObject({ ops: WORKLOAD_OPS, seed: WORKLOAD_SEED, hex: GOLDEN_WORKLOAD_HEX });
    expect(line.runtime).toMatch(/^bun /);
  }, 60_000);
});
