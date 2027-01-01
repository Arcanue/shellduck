/**
 * Liveness: is a session's agent process still running, and is it still the same process (pids are
 * reused)? Research 06 §4.1 and 07 §2.3: keep the agent's pid plus its start time and compare both.
 *
 * Probes, one per platform, all behind `ProcessProbe` so the registry is tested with a fake table:
 * - macOS / BSD: one `ps -o pid=,ppid=,tty=,lstart=,comm= -p <pids>` (LC_ALL=C, TZ=UTC0: lstart is
 *   wall-clock text, so it is pinned to UTC or a time-zone change would make every process look
 *   new), ~5 ms;
 * - Linux: `/proc/<pid>/stat` (ppid, tty_nr, start ticks, comm), no process at all;
 * - Windows: one PowerShell `Get-CimInstance Win32_Process` call (a constant script; the pids travel
 *   in `$env:SUDOCADE_ARG_PIDS`), 0.3 s to over 2 s. Its answers are kept for `WINDOWS_FACTS_MS`; in between, signal 0
 *   says whether a pid still runs, so the registry polls as often as elsewhere.
 * Start times are only compared with values from the same kind of probe (`compareStart`), and two
 * lstart texts a whole number of quarter hours apart count as one instant seen in two time zones.
 */

import { Buffer } from 'node:buffer';
import { promises as fsp } from 'node:fs';
import { normalizeTty, type AgentId } from '../contracts/sessions.js';
import type { CommandRunner } from '../contracts/runner.js';
import { PS_COLUMNS, parsePs } from '../windows/procinfo.js';
import { errorCode } from './fsutil.js';

/** What a probe knows about one live process. */
export interface ProcInfo {
  readonly pid: number;
  readonly ppid?: number;
  /** Start time in the probe's own format (lstart text in UTC, boot ticks, ISO time in UTC). */
  readonly start?: string;
  /** Controlling tty (`/dev/ttys004`, `/dev/pts/3`), when it has one. */
  readonly tty?: string;
  /** Executable name (basename, as the OS reports it). */
  readonly comm?: string;
}

/** Looks up processes. */
export interface ProcessProbe {
  readonly kind: 'ps' | 'proc' | 'windows' | 'none' | (string & {});
  /**
   * Facts for the given pids that are alive: a pid missing from the map is not running. Undefined
   * when the probe could not tell (ps missing, timeout): callers then change nothing.
   */
  inspect(pids: readonly number[]): Promise<ReadonlyMap<number, ProcInfo> | undefined>;
}

/** Largest pid that can exist per platform; a larger recorded pid is simply dead. */
export function maxPid(platform: string): number {
  if (platform === 'darwin') return 99_999;
  if (platform === 'win32') return 0xffff_fffc;
  return 4_194_304;
}

function validPids(pids: readonly number[], platform: string): number[] {
  const max = maxPid(platform);
  return [...new Set(pids)].filter((p) => Number.isInteger(p) && p > 0 && p <= max);
}

// ─── ps (macOS, BSD) ─────────────────────────────────────────────────────────────────────────────

/**
 * `ps -o pid=,ppid=,tty=,lstart=,comm=` output as process facts. The parsing is the hub's one ps
 * parser (windows/procinfo.ts `parsePs`: lines that do not parse are skipped, and a tty column that
 * is no safe device path gives no tty at all); here `comm` is cut to the executable's base name.
 */
export function parsePsOutput(stdout: string): Map<number, ProcInfo> {
  const out = new Map<number, ProcInfo>();
  for (const row of parsePs(stdout, 'process').values()) {
    out.set(row.pid, {
      pid: row.pid,
      ppid: row.ppid,
      ...(row.start !== undefined ? { start: row.start } : {}),
      ...(row.tty !== undefined ? { tty: row.tty } : {}),
      comm: baseName(row.comm),
    });
  }
  return out;
}

/**
 * The probe's environment: the C locale (English day and month names) and UTC, so the lstart text of
 * a process stays the same when the system time zone changes (travel, a manual change).
 */
export const PS_ENV: Readonly<Record<string, string>> = Object.freeze({ LC_ALL: 'C', TZ: 'UTC0' });

/** A probe running `ps` through the injected runner (never a shell). */
export function createPsProbe(runner: CommandRunner, platform: string, timeoutMs = 2_000): ProcessProbe {
  return {
    kind: 'ps',
    async inspect(pids) {
      const list = validPids(pids, platform);
      if (list.length === 0) return new Map();
      const r = await runner.run(['ps', '-o', PS_COLUMNS.process, '-p', list.join(',')], { timeoutMs, cleanEnv: true, env: PS_ENV });
      if (r.error !== undefined || r.timedOut) return undefined;
      // ps exits 1 when none of the pids exists; that is an answer, not a failure.
      if (r.code !== 0 && !(r.code === 1 && r.stderr.trim() === '')) return undefined;
      return parsePsOutput(r.stdout);
    },
  };
}

// ─── /proc (Linux) ───────────────────────────────────────────────────────────────────────────────

/** Parses `/proc/<pid>/stat`: comm may hold spaces and parentheses, so split after the last ')'. */
export function parseProcStat(pid: number, stat: string): ProcInfo | undefined {
  const open = stat.indexOf('(');
  const close = stat.lastIndexOf(')');
  if (open < 0 || close < open) return undefined;
  const rest = stat.slice(close + 2).trim().split(/\s+/);
  // rest[0] is field 3 (state): ppid is field 4, tty_nr field 7, starttime field 22.
  const ppid = Number(rest[1]);
  const ttyNr = Number(rest[4]);
  const start = rest[19];
  if (!Number.isFinite(ppid) || start === undefined || !/^\d+$/.test(start)) return undefined;
  const nr = ttyFromNr(ttyNr);
  const tty = nr === undefined ? undefined : normalizeTty(nr);
  return { pid, ppid, start, comm: stat.slice(open + 1, close), ...(tty !== undefined ? { tty } : {}) };
}

/** The device path of a Linux `tty_nr` (pts and virtual consoles), or undefined. */
export function ttyFromNr(nr: number): string | undefined {
  if (!Number.isInteger(nr) || nr <= 0) return undefined;
  const major = (nr >> 8) & 0xfff;
  const minor = (nr & 0xff) | ((nr >> 12) & 0xfff00);
  if (major >= 136 && major <= 143) return `/dev/pts/${(major - 136) * 256 + minor}`;
  if (major === 4 && minor < 64) return `/dev/tty${minor}`;
  return undefined;
}

/** Reads a /proc file: its text, 'missing' (no such process) or 'denied' (exists, not ours). */
export type ProcReader = (path: string) => Promise<string | 'missing' | 'denied'>;

const readProcFile: ProcReader = async (path) => {
  try {
    return await fsp.readFile(path, 'utf8');
  } catch (error) {
    const code = errorCode(error);
    return code === 'EACCES' || code === 'EPERM' ? 'denied' : 'missing';
  }
};

/** A probe reading `/proc` directly (no child process). */
export function createProcProbe(read: ProcReader = readProcFile): ProcessProbe {
  return {
    kind: 'proc',
    async inspect(pids) {
      const out = new Map<number, ProcInfo>();
      await Promise.all(
        validPids(pids, 'linux').map(async (pid) => {
          const text = await read(`/proc/${pid}/stat`);
          if (text === 'missing') return;
          const info = text === 'denied' ? undefined : parseProcStat(pid, text);
          out.set(pid, info ?? { pid });
        }),
      );
      return out;
    },
  };
}

// ─── Windows ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The PowerShell probe script: a constant. Pids arrive in `$env:SUDOCADE_ARG_PIDS` and are re-checked
 * as integers before they reach the WQL filter. Output: `pid<TAB>ppid<TAB>start-ISO<TAB>name`.
 */
export const WINDOWS_PROBE_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$ids = @($env:SUDOCADE_ARG_PIDS -split ',' | Where-Object { $_ -match '^[0-9]{1,10}$' } | ForEach-Object { [uint32]$_ })",
  'if ($ids.Count -eq 0) { exit 0 }',
  "$filter = ($ids | ForEach-Object { 'ProcessId=' + $_ }) -join ' OR '",
  'Get-CimInstance -ClassName Win32_Process -Filter $filter | ForEach-Object {',
  "  $start = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { '' }",
  '  @($_.ProcessId, $_.ParentProcessId, $start, $_.Name) -join "`t"',
  '}',
].join('\n');

/** `-EncodedCommand` form of a script (UTF-16LE base64): no quoting rules can touch it. */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/** Parses the Windows probe's output lines. */
export function parseWindowsProbeOutput(stdout: string): Map<number, ProcInfo> {
  const out = new Map<number, ProcInfo>();
  for (const line of stdout.split(/\r?\n/)) {
    const [pidText, ppidText, start, name] = line.split('\t');
    if (pidText === undefined || !/^\d{1,10}$/.test(pidText.trim())) continue;
    const pid = Number(pidText.trim());
    const ppid = Number((ppidText ?? '').trim());
    out.set(pid, {
      pid,
      ...(Number.isInteger(ppid) && ppid > 0 ? { ppid } : {}),
      ...(start !== undefined && start.trim() !== '' ? { start: start.trim() } : {}),
      ...(name !== undefined && name.trim() !== '' ? { comm: name.trim() } : {}),
    });
  }
  return out;
}

/** How long what PowerShell said about a process is reused while that pid stays alive. */
export const WINDOWS_FACTS_MS = 10_000;

/** Whether `pid` runs: signal 0 only looks (Windows says ESRCH for one that exited). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * A probe asking PowerShell (Windows has no ps and no /proc). That takes half a second of CPU, so its
 * answer is kept for WINDOWS_FACTS_MS and only "is it still there" is asked in between, which costs
 * nothing: the registry can look as often as on macOS and a session that ended goes as soon.
 */
export function createWindowsProbe(runner: CommandRunner, timeoutMs = 4_000, alive: (pid: number) => boolean = pidAlive, now: () => number = Date.now): ProcessProbe {
  const encoded = encodePowerShell(WINDOWS_PROBE_SCRIPT);
  const known = new Map<number, { readonly at: number; readonly info: ProcInfo }>();
  return {
    kind: 'windows',
    async inspect(pids) {
      const list = validPids(pids, 'win32');
      if (list.length === 0) return new Map();
      const asked = now();
      for (const [pid, k] of known) if (asked - k.at >= WINDOWS_FACTS_MS) known.delete(pid);
      if (list.every((pid) => known.has(pid))) return new Map(list.filter(alive).map((pid) => [pid, known.get(pid)!.info]));
      const r = await runner.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
        timeoutMs,
        cleanEnv: true,
        env: { SUDOCADE_ARG_PIDS: list.join(',') },
      });
      if (r.error !== undefined || r.timedOut || r.code !== 0) return undefined;
      const table = parseWindowsProbeOutput(r.stdout);
      for (const pid of list) {
        const info = table.get(pid);
        if (info === undefined) known.delete(pid);
        else known.set(pid, { at: asked, info });
      }
      return table;
    },
  };
}

/** The probe for `platform`. */
export function createProcessProbe(platform: string, runner: CommandRunner): ProcessProbe {
  if (platform === 'linux') return createProcProbe();
  if (platform === 'win32') return createWindowsProbe(runner);
  if (platform === 'darwin' || platform.endsWith('bsd') || platform === 'sunos' || platform === 'aix') return createPsProbe(runner, platform);
  return { kind: 'none', inspect: async () => undefined };
}

// ─── Comparing and walking ───────────────────────────────────────────────────────────────────────

type StartShape = 'ticks' | 'lstart' | 'iso';

function startShape(s: string): StartShape | undefined {
  if (/^\d+$/.test(s)) return 'ticks';
  if (/^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d{1,2}:\d{2}:\d{2} \d{4}$/.test(s)) return 'lstart';
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return 'iso';
  return undefined;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** An lstart text as seconds, read as if it were UTC (only the difference of two of them means anything). */
function lstartSeconds(s: string): number | undefined {
  const m = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) (\d{1,2}) (\d{1,2}):(\d{2}):(\d{2}) (\d{4})$/.exec(s);
  if (m === null) return undefined;
  const month = MONTHS.indexOf(m[1]!);
  if (month < 0) return undefined;
  return Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])) / 1000;
}

/** Zone offsets are whole quarter hours, and two zones are at most 26 hours apart (UTC−12 to UTC+14). */
const ZONE_STEP_S = 15 * 60;
const MAX_ZONE_SHIFT_S = 26 * 3600;

/**
 * True when two lstart texts can be one instant printed in two time zones: a record written before
 * the probe pinned TZ=UTC0, or by a ps that ran in another zone. A reused pid whose new process
 * started a whole number of quarter hours (to the second) after the old one is too unlikely to matter.
 */
export function lstartZoneShift(a: string, b: string): boolean {
  const x = lstartSeconds(a);
  const y = lstartSeconds(b);
  if (x === undefined || y === undefined) return false;
  const d = Math.abs(x - y);
  return d > 0 && d <= MAX_ZONE_SHIFT_S && d % ZONE_STEP_S === 0;
}

/**
 * Compares a recorded start time with one a probe just saw: 'same', 'different' (the pid was
 * reused), or 'unknown' when they come in different formats, or are lstart texts of what may be one
 * instant in two time zones (`lstartZoneShift`), and so cannot be compared.
 */
export function compareStart(known: string, seen: string): 'same' | 'different' | 'unknown' {
  const a = known.trim().replace(/\s+/g, ' ');
  const b = seen.trim().replace(/\s+/g, ' ');
  if (a === b) return 'same';
  const shape = startShape(a);
  if (shape === undefined || shape !== startShape(b)) return 'unknown';
  if (shape === 'lstart' && lstartZoneShift(a, b)) return 'unknown';
  return 'different';
}

/** Executable names of each agent's own process. */
export const AGENT_PROCESS_NAMES: Readonly<Record<string, RegExp>> = Object.freeze({
  claude: /^claude(?:\.exe)?$/i,
  codex: /^codex(?:\.exe)?$/i,
});

/** JS runtimes an npm-installed agent runs as (accepted only as the hook's direct parent). */
export const RUNTIME_NAMES = /^(?:node|bun|deno)(?:\.exe)?$/i;

/**
 * Shells and console hosts a hook runs under (Codex on Windows runs every hook through cmd.exe).
 * Never the agent: the hub never adopts one, whatever the walk or the writer says.
 */
export const WRAPPER_NAMES = /^(?:cmd|conhost|openconsole|powershell|pwsh|sh|dash|bash|zsh|fish|ksh|tcsh|csh)(?:\.exe)?$/i;

/** The executable's base name (`/opt/codex/bin/codex` → `codex`, `C:\\x\\codex.exe` → `codex.exe`). */
export function baseName(path: string): string {
  const trimmed = path.trim();
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1);
}

/** True for a shell or console host (WRAPPER_NAMES). */
export function isWrapperProcess(comm: string | undefined): boolean {
  return comm !== undefined && WRAPPER_NAMES.test(baseName(comm));
}

/**
 * Whether a process name can be `agent`'s own process: its executable name, or a JS runtime (npm
 * installs). Undefined when it cannot tell (no name, or an agent whose executable is not known).
 */
export function looksLikeAgent(agent: AgentId, comm: string | undefined): boolean | undefined {
  if (comm === undefined || comm.trim() === '') return undefined;
  const name = baseName(comm);
  if (WRAPPER_NAMES.test(name)) return false;
  const named = AGENT_PROCESS_NAMES[agent];
  if (named === undefined) return undefined;
  return named.test(name) || RUNTIME_NAMES.test(name);
}

/** A probe's start text as epoch ms, when its format says when (lstart in UTC, ISO); undefined for boot ticks. */
export function startEpochMs(start: string | undefined): number | undefined {
  if (start === undefined) return undefined;
  const s = start.trim().replace(/\s+/g, ' ');
  const shape = startShape(s);
  if (shape === 'lstart') {
    const sec = lstartSeconds(s);
    return sec === undefined ? undefined : sec * 1000;
  }
  if (shape === 'iso') {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : undefined;
  }
  return undefined;
}

/** Slack for `startedAfter`: lstart has whole seconds, and an event's seq may come from a file name. */
export const START_SLACK_MS = 2_000;

/**
 * True when `info` started after `at` (epoch ms): it cannot be the process a hook saw at `at`, so
 * its pid was reused. False when it cannot tell (boot ticks, no start).
 */
export function startedAfter(info: Pick<ProcInfo, 'start'>, at: number): boolean {
  const started = startEpochMs(info.start);
  return started !== undefined && started > at + START_SLACK_MS;
}

/**
 * Whether `info` (a process seen under a recorded agent pid) is still the recorded agent, given the
 * start times known for it: 'different' when a start differs (the pid was reused), or when the only
 * clue is two lstart texts a whole number of quarter hours apart (`lstartZoneShift`: one instant in
 * two time zones, or a new process started exactly that much later) and the process is no longer
 * named like the agent; 'same' when a start matches; else 'unknown'.
 */
export function startVerdictFor(agent: AgentId, known: readonly (string | undefined)[], info: Pick<ProcInfo, 'start' | 'comm'>): 'same' | 'different' | 'unknown' {
  if (info.start === undefined) return 'unknown';
  let verdict: 'same' | 'different' | 'unknown' = 'unknown';
  for (const k of known) {
    if (k === undefined) continue;
    const v = compareStart(k, info.start);
    if (v === 'different') return 'different';
    if (v === 'same') verdict = 'same';
    else if (lstartZoneShift(k.trim().replace(/\s+/g, ' '), info.start.trim().replace(/\s+/g, ' ')) && looksLikeAgent(agent, info.comm) === false) return 'different';
  }
  return verdict;
}

/** The outcome of looking for a session's agent process. */
export type AgentLookup =
  | { readonly kind: 'found'; readonly info: ProcInfo }
  /** The probe answered: no agent there (the start is gone, reused, or nothing above it matches). */
  | { readonly kind: 'none'; readonly why: string }
  /** The probe could not tell (ps missing, timeout): worth another try later. */
  | { readonly kind: 'unknown' };

/** Options of `lookupAgentProcess`. */
export interface AgentLookupOptions {
  /** Levels to walk up (default 6). */
  readonly maxDepth?: number;
  /**
   * Accept a JS runtime (`node`) when it is `from` itself (npm installs). Off where the hook's parent
   * is always a wrapper (Windows: cmd.exe), where a runtime under that pid can only be a reused pid.
   * Default true.
   */
  readonly runtimeFallback?: boolean;
  /** The hook ran at this epoch ms: a start process that began later is a reused pid. */
  readonly seenAt?: number;
}

/**
 * The agent process a hook ran under: walks up from `from` (the hook's `$PPID`) at most `maxDepth`
 * levels to the first process named like the agent. A shell or console host (WRAPPER_NAMES) is never
 * the agent. A JS runtime (`node`) is accepted when it is `from` itself and `runtimeFallback` allows.
 */
export async function lookupAgentProcess(probe: ProcessProbe, agent: AgentId, from: number, options: AgentLookupOptions = {}): Promise<AgentLookup> {
  const named = AGENT_PROCESS_NAMES[agent];
  const maxDepth = options.maxDepth ?? 6;
  let pid = from;
  let first: ProcInfo | undefined;
  for (let depth = 0; depth < maxDepth && pid > 1; depth++) {
    const table = await probe.inspect([pid]);
    if (table === undefined && depth === 0) return { kind: 'unknown' };
    const info = table?.get(pid);
    if (info === undefined && depth === 0) return { kind: 'none', why: `${from} is not running` };
    // Above the start, a missing or unreadable parent ends the walk (the runtime fallback still applies).
    if (info === undefined) break;
    if (depth === 0) {
      if (options.seenAt !== undefined && startedAfter(info, options.seenAt)) return { kind: 'none', why: `${from} started after the hook ran (a reused pid)` };
      first = info;
    }
    const comm = baseName(info.comm ?? '');
    if (named !== undefined && named.test(comm) && !WRAPPER_NAMES.test(comm)) return { kind: 'found', info };
    if (info.ppid === undefined || info.ppid === pid) break;
    pid = info.ppid;
  }
  const name = baseName(first?.comm ?? '');
  if (first !== undefined && options.runtimeFallback !== false && RUNTIME_NAMES.test(name) && !WRAPPER_NAMES.test(name)) return { kind: 'found', info: first };
  return { kind: 'none', why: 'no agent process above the hook' };
}

/**
 * Checks a pid a hook writer named as the agent (`agentpid=`): accepted only when it runs, is named
 * like the agent or a JS runtime (never a shell or console host), and did not start after the hook.
 */
export async function checkAgentPid(probe: ProcessProbe, agent: AgentId, pid: number, seenAt?: number): Promise<AgentLookup> {
  const table = await probe.inspect([pid]);
  if (table === undefined) return { kind: 'unknown' };
  const info = table.get(pid);
  if (info === undefined) return { kind: 'none', why: `${pid} is not running` };
  if (seenAt !== undefined && startedAfter(info, seenAt)) return { kind: 'none', why: `${pid} started after the hook ran (a reused pid)` };
  const like = looksLikeAgent(agent, info.comm);
  // An agent whose executable is unknown (a plugin's) is taken on the writer's word unless it is a shell.
  if (like === false || (like === undefined && isWrapperProcess(info.comm))) return { kind: 'none', why: `${pid} is not ${agent} (${baseName(info.comm ?? '?')})` };
  return { kind: 'found', info };
}

/**
 * The agent process a hook ran under (`lookupAgentProcess`), or undefined when none was found or
 * the probe could not tell.
 */
export async function findAgentProcess(probe: ProcessProbe, agent: AgentId, from: number, maxDepth = 6): Promise<ProcInfo | undefined> {
  const r = await lookupAgentProcess(probe, agent, from, { maxDepth });
  return r.kind === 'found' ? r.info : undefined;
}
