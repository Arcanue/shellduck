/**
 * Work counters of a process: instructions retired, cycles, CPU time, how much of that time ran on
 * performance cores, and energy. For the perf gate (scripts/gate/c7-budget.mts).
 *
 * Why not CPU % alone. On a machine with two kinds of cores, CPU % says how long the process ran,
 * not how much it did: the same instructions take more cycles and more seconds on an efficiency
 * core. Measured here (Cloud Hopper, 120×40, 30 fps, 20 s windows, one build, minutes apart): 298 M
 * instructions/s at 62% of the time on performance cores read 4.9% of a core, and 297 M
 * instructions/s at 31% read 6.3%. Phase 0's build ran 327 M instructions/s at 96% and read 3.5%.
 * So "play costs more CPU than it did" was the scheduler's choice of core, not more work: compare
 * instructions per second between builds, and read CPU % against the budget only.
 *
 * macOS only (`proc_pid_rusage`, flavour 6), read through python3's ctypes: the pty harness needs
 * python3 already, and the project takes no native addons. Elsewhere, and on a failure of any kind,
 * the reader gives undefined and the gate reports null.
 */

import { execFile } from 'node:child_process';

/** Totals since the process started. */
export interface WorkCounters {
  /** CPU time, user plus system, in nanoseconds. */
  readonly cpuNs: number;
  /** The part of `cpuNs` spent on performance cores. */
  readonly pCpuNs: number;
  readonly instructions: number;
  readonly cycles: number;
  /** Energy billed to the process, in nanojoules. */
  readonly energyNj: number;
}

/** What a process did between two readings. */
export interface WorkRate {
  /** CPU time as a share of one core, in percent. */
  readonly cpuPct: number;
  /** Share of the CPU time that ran on performance cores, in percent (0 when no time was used). */
  readonly pCorePct: number;
  /** Millions of instructions per second: the figure to compare between builds. */
  readonly mInstructionsPerSec: number;
  /** Millions of cycles per second. */
  readonly mCyclesPerSec: number;
  readonly milliwatts: number;
}

/**
 * Prints the counters of the pid in argv[1] as one JSON object. The buffer is `rusage_info_v6`: a
 * 16-byte uuid, then 64-bit fields; the indices below count from the first field after the uuid
 * (<sys/resource.h>). Times are in Mach time units, turned into nanoseconds here.
 */
const READER = [
  'import ctypes, json, sys',
  "lib = ctypes.CDLL('/usr/lib/libproc.dylib')",
  'buf = (ctypes.c_uint64 * 80)()',
  'if lib.proc_pid_rusage(int(sys.argv[1]), 6, ctypes.byref(buf)) != 0: sys.exit(1)',
  'v = list(buf)[2:]',
  'tb = (ctypes.c_uint32 * 2)()',
  "ctypes.CDLL('/usr/lib/libSystem.dylib').mach_timebase_info(ctypes.byref(tb))",
  'ns = lambda x: x * tb[0] // tb[1]',
  "print(json.dumps({'cpuNs': ns(v[0] + v[1]), 'pCpuNs': ns(v[36] + v[37]), 'instructions': v[29], 'cycles': v[30], 'energyNj': v[40]}))",
].join('\n');

const FIELDS = ['cpuNs', 'pCpuNs', 'instructions', 'cycles', 'energyNj'] as const;

/** The reader's output as counters, or undefined when it is not five non-negative numbers. */
export function parseWorkCounters(text: string): WorkCounters | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null) return undefined;
  const o = raw as Record<string, unknown>;
  const n = (k: (typeof FIELDS)[number]): number | undefined => {
    const v = o[k];
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
  };
  const [cpuNs, pCpuNs, instructions, cycles, energyNj] = FIELDS.map(n);
  if (cpuNs === undefined || pCpuNs === undefined || instructions === undefined || cycles === undefined || energyNj === undefined) return undefined;
  return { cpuNs, pCpuNs, instructions, cycles, energyNj };
}

/** The counters of `pid` now. Undefined off macOS, without python3, or when the process is gone. */
export function readWorkCounters(pid: number, platform: NodeJS.Platform = process.platform): Promise<WorkCounters | undefined> {
  if (platform !== 'darwin') return Promise.resolve(undefined);
  return new Promise((done) => {
    execFile('python3', ['-c', READER, String(pid)], { timeout: 5_000 }, (error, stdout) => {
      done(error ? undefined : parseWorkCounters(stdout));
    });
  });
}

const round = (value: number, digits: number): number => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

/** What happened between reading `a` and reading `b`, `seconds` apart. Undefined when either is missing. */
export function workBetween(a: WorkCounters | undefined, b: WorkCounters | undefined, seconds: number): WorkRate | undefined {
  if (a === undefined || b === undefined || !(seconds > 0)) return undefined;
  const cpuNs = Math.max(0, b.cpuNs - a.cpuNs);
  const pCpuNs = Math.max(0, b.pCpuNs - a.pCpuNs);
  return {
    cpuPct: round((cpuNs / 1e9 / seconds) * 100, 2),
    pCorePct: cpuNs === 0 ? 0 : round(Math.min(100, (pCpuNs / cpuNs) * 100), 0),
    mInstructionsPerSec: round(Math.max(0, b.instructions - a.instructions) / 1e6 / seconds, 1),
    mCyclesPerSec: round(Math.max(0, b.cycles - a.cycles) / 1e6 / seconds, 1),
    milliwatts: round(Math.max(0, b.energyNj - a.energyNj) / 1e6 / seconds, 1),
  };
}
