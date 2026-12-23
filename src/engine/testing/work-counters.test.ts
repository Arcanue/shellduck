import { describe, expect, it } from 'vitest';
import { parseWorkCounters, readWorkCounters, workBetween, type WorkCounters } from './work-counters.js';

const at = (cpuNs: number, pCpuNs: number, instructions: number, cycles: number, energyNj = 0): WorkCounters => ({ cpuNs, pCpuNs, instructions, cycles, energyNj });

describe('work counters', () => {
  it('reads the reader output and refuses anything that is not five non-negative numbers', () => {
    expect(parseWorkCounters('{"cpuNs": 5, "pCpuNs": 2, "instructions": 100, "cycles": 40, "energyNj": 7}\n')).toEqual(at(5, 2, 100, 40, 7));
    expect(parseWorkCounters('')).toBeUndefined();
    expect(parseWorkCounters('{}')).toBeUndefined();
    expect(parseWorkCounters('null')).toBeUndefined();
    expect(parseWorkCounters('[1,2,3,4,5]')).toBeUndefined();
    expect(parseWorkCounters('{"cpuNs": 5, "pCpuNs": 2, "instructions": "100", "cycles": 40, "energyNj": 7}')).toBeUndefined();
    expect(parseWorkCounters('{"cpuNs": -1, "pCpuNs": 2, "instructions": 100, "cycles": 40, "energyNj": 7}')).toBeUndefined();
  });

  it('gives rates over the window', () => {
    const rate = workBetween(at(1e9, 5e8, 1e9, 4e8, 1e9), at(2e9, 1e9, 7e9, 2.4e9, 5e9), 20);
    expect(rate).toEqual({ cpuPct: 5, pCorePct: 50, mInstructionsPerSec: 300, mCyclesPerSec: 100, milliwatts: 200 });
  });

  it('shows the same work as a different CPU % when the core changes: the case the gate met', () => {
    // 20 s of Cloud Hopper at 120×40, one build, two runs: 298 M and 297 M instructions/s.
    const onFastCores = workBetween(at(0, 0, 0, 0), at(0.98e9, 0.61e9, 5.968e9, 2.074e9), 20)!;
    const onSlowCores = workBetween(at(0, 0, 0, 0), at(1.258e9, 0.39e9, 5.936e9, 2.478e9), 20)!;
    expect(onFastCores.cpuPct).toBe(4.9);
    expect(onSlowCores.cpuPct).toBe(6.29);
    expect(onFastCores.pCorePct).toBe(62);
    expect(onSlowCores.pCorePct).toBe(31);
    // CPU % differs by more than a quarter; the work differs by half a percent.
    expect(onSlowCores.cpuPct / onFastCores.cpuPct).toBeGreaterThan(1.25);
    expect(Math.abs(onSlowCores.mInstructionsPerSec - onFastCores.mInstructionsPerSec) / onFastCores.mInstructionsPerSec).toBeLessThan(0.01);
  });

  it('gives nothing without both readings or a window, and never a negative rate', () => {
    expect(workBetween(undefined, at(1, 1, 1, 1), 1)).toBeUndefined();
    expect(workBetween(at(1, 1, 1, 1), undefined, 1)).toBeUndefined();
    expect(workBetween(at(1, 1, 1, 1), at(2, 2, 2, 2), 0)).toBeUndefined();
    expect(workBetween(at(1, 1, 1, 1), at(2, 2, 2, 2), Number.NaN)).toBeUndefined();
    // A pid that was reused reads lower than before.
    expect(workBetween(at(9e9, 9e9, 9e9, 9e9, 9e9), at(1, 1, 1, 1, 1), 10)).toEqual({ cpuPct: 0, pCorePct: 0, mInstructionsPerSec: 0, mCyclesPerSec: 0, milliwatts: 0 });
    // No CPU time used: no share to speak of.
    expect(workBetween(at(5, 5, 5, 5), at(5, 5, 5, 5), 10)!.pCorePct).toBe(0);
  });

  it('is undefined off macOS and for a process that does not exist', async () => {
    expect(await readWorkCounters(process.pid, 'linux')).toBeUndefined();
    expect(await readWorkCounters(process.pid, 'win32')).toBeUndefined();
    if (process.platform === 'darwin') expect(await readWorkCounters(0x7ffffff0)).toBeUndefined();
  });

  it.skipIf(process.platform !== 'darwin')('counts the work of this process on macOS', async () => {
    const before = await readWorkCounters(process.pid);
    // No python3, or a kernel without the counters: nothing to check (the gate then reports null).
    if (before === undefined || before.instructions === 0) return;
    let x = 0;
    for (let i = 0; i < 30_000_000; i++) x = (x + i * 7) % 1_000_003;
    expect(x).toBeGreaterThanOrEqual(0);
    const after = await readWorkCounters(process.pid);
    expect(after).toBeDefined();
    // Thirty million turns of the loop are far more than thirty million instructions.
    expect(after!.instructions - before.instructions).toBeGreaterThan(30_000_000);
    expect(after!.cycles).toBeGreaterThan(before.cycles);
    expect(after!.cpuNs).toBeGreaterThan(before.cpuNs);
    expect(after!.pCpuNs).toBeLessThanOrEqual(after!.cpuNs);
    const rate = workBetween(before, after, 1)!;
    expect(rate.mInstructionsPerSec).toBeGreaterThan(30);
    expect(rate.pCorePct).toBeGreaterThanOrEqual(0);
    expect(rate.pCorePct).toBeLessThanOrEqual(100);
  });
});
