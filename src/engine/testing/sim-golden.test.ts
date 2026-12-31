// scripts/harness/sim-golden.ts is what CI runs under Bun to prove every engine game's simulation
// computes the same hashes as under Node. Running it here (under Node, through tsx) keeps it honest:
// it must cover every game with golden replays, not only Cloud Hopper, and it must fail loudly.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { HARNESS_DIR, REPO_ROOT } from './paths.js';

const SCRIPT = join(HARNESS_DIR, 'sim-golden.ts');

describe('scripts/harness/sim-golden.ts', () => {
  it('checks the golden replays of every engine game and exits 0 when they hold', () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000 });
    expect(r.error).toBeUndefined();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/beamcatcher golden replays hold under node v[\d.]+ \(2 runs\)/);
    expect(r.stdout).toMatch(/cloud-hopper golden replays hold under node v[\d.]+ \(2 runs\)/);
    expect(r.stdout).toMatch(/puddleton-caper golden replays hold under node v[\d.]+ \(4 runs\)/);
    expect(r.stdout).toMatch(/snake golden replays hold under node v[\d.]+ \(3 runs\)/);
    expect(r.stdout).toMatch(/tic-tac-toe golden replays hold under node v[\d.]+ \(2 runs\)/);
    expect(r.stdout).toMatch(/all golden replays hold under node v[\d.]+ \(5 games\)/);
  });

  it('prints every game\'s current hashes for re-pinning', () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT, '--print'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000 });
    expect(r.status, r.stderr).toBe(0);
    const games = new Set(r.stdout.trim().split('\n').map((line) => line.split(' / ')[0]));
    expect([...games]).toEqual(['beamcatcher', 'cloud-hopper', 'puddleton-caper', 'snake', 'tic-tac-toe']);
  });
});
