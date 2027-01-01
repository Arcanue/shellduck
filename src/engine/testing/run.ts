/**
 * One scripted run, end to end: spawn the command in an impersonated terminal (ptyrun.py in script
 * mode), replay the recording, and leave a text dump, an HTML page, a PNG and stats next to the
 * recording. scripts/harness/run.mjs is its command line; agents use it to SEE the app.
 */

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { htmlToPng } from './chrome.js';
import { htmlPageSize, screenToHtml } from './html.js';
import { PTYRUN_PATH, REPO_ROOT, pythonCommand } from './paths.js';
import { frameText, type TerminalProfileName } from './pty.js';
import { parseRecording, recordingStats, formatStats, type NoteEvent, type RecordingStats, type ViolationEvent } from './recording.js';
import { formatReplayPoint, replay, resolveReplayPoint, type ReplayPoint } from './replay.js';
import { checkRestore, type RestoreReport } from './restore.js';
import type { ScreenSnapshot } from './screen.js';

/** What to run and what to keep. */
export interface RunOptions {
  readonly argv: readonly string[];
  readonly cols?: number;
  readonly rows?: number;
  readonly px?: { readonly width: number; readonly height: number };
  readonly profile?: TerminalProfileName;
  /** DSL script (scripts/harness/README.md). */
  readonly keys?: string;
  /** Directory for the outputs (created). */
  readonly outDir: string;
  /** Base name of the output files. */
  readonly name: string;
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Give the app a fresh, empty SUDOCADE_HOME / CLAUDE_GAME_HOME and SUDOCADE_NO_WINDOWS=1 (default true),
   * so a run never touches the user's real progress or opens, focuses or queries desktop windows.
   */
  readonly isolate?: boolean;
  readonly cwd?: string;
  /** Hard limit for the run in ms (default 120 s). */
  readonly timeoutMs?: number;
  /** How the run ends after the script (default 'term': SIGTERM, then SIGKILL after the grace). */
  readonly end?: 'term' | 'wait' | 'hangup' | 'kill';
  readonly graceS?: number;
  /** DSL run after the keys and before the final mark (default: wait until quiet, at most 3 s). */
  readonly settle?: string;
  /** Which moment to show (default 'auto': the final mark, else the last frame). */
  readonly at?: ReplayPoint;
  /** Make a PNG with headless Chrome (default true). */
  readonly png?: boolean;
  readonly scale?: number;
  readonly replyDelayMs?: number;
  /**
   * 'forbid': any ESC byte the app writes is a violation and the run's status is 5; 'allow': never.
   * Default: the profile decides (forbidden for 'dumb').
   */
  readonly escapes?: 'forbid' | 'allow';
}

/** What a run produced. */
export interface RunResult {
  /**
   * ptyrun.py's exit status: 0 ok, 2 bad script, 3 failed waitfor/expect-exit, 4 spawn failure, 5 the
   * app wrote an ESC byte where escapes are forbidden (profile 'dumb' or `escapes: 'forbid'`).
   */
  readonly status: number;
  readonly hostErrors: string;
  readonly recordingPath: string;
  readonly textPath: string;
  readonly htmlPath: string;
  readonly pngPath?: string;
  readonly pngError?: string;
  /** The moment shown, e.g. 'mark:final' or 'frame:-1'. */
  readonly at: string;
  readonly screen: ScreenSnapshot;
  readonly stats: RecordingStats;
  readonly restore: RestoreReport;
  readonly violations: readonly ViolationEvent[];
  readonly notes: readonly NoteEvent[];
  readonly profile: string;
}

/** Runs ptyrun.py with arguments; resolves with its status and stderr. */
function runHost(args: readonly string[]): Promise<{ status: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonCommand(), [PTYRUN_PATH, ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d: string) => {
      stderr += d;
    });
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ status: code ?? (signal ? 128 : 1), stderr }));
  });
}

/** A file-name-safe version of a label (no separators, and no leading dots, so never '..'). */
export function safeName(text: string): string {
  return text.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '').slice(0, 60) || 'run';
}

/** Runs one scenario and writes `<name>.ndjson`, `.txt`, `.html` and `.png` into outDir. */
export async function runScenario(o: RunOptions): Promise<RunResult> {
  await mkdir(o.outDir, { recursive: true });
  const base = join(o.outDir, o.name);
  const recordingPath = `${base}.ndjson`;
  const isolate = o.isolate !== false;
  const home = isolate ? await mkdtemp(join(tmpdir(), 'sudocade-harness-home-')) : undefined;
  // SUDOCADE_NO_WINDOWS: the hub and `sudocade open` run no window commands (no osascript, no new windows).
  const env: Record<string, string> = { ...(home ? { SUDOCADE_HOME: home, CLAUDE_GAME_HOME: home, SUDOCADE_NO_WINDOWS: '1' } : {}), ...o.env };
  const settle = o.settle ?? 'idle 250ms max 3s';
  const script = `${o.keys ?? ''}\n${settle}\nmark final\n`;
  const args = [
    '--cols', String(o.cols ?? 120),
    '--rows', String(o.rows ?? 40),
    '--profile', o.profile ?? 'ghostty',
    '--record', recordingPath,
    '--script', script,
    '--end', o.end ?? 'term',
    '--timeout', String((o.timeoutMs ?? 120_000) / 1000),
    '--cwd', o.cwd ?? REPO_ROOT,
  ];
  if (o.px) args.push('--px', `${o.px.width}x${o.px.height}`);
  if (o.graceS !== undefined) args.push('--grace', String(o.graceS));
  if (o.replyDelayMs) args.push('--reply-delay', String(o.replyDelayMs));
  if (o.escapes === 'forbid') args.push('--expect-no-escapes');
  else if (o.escapes === 'allow') args.push('--allow-escapes');
  for (const [k, v] of Object.entries(env)) args.push('--env', `${k}=${v}`);
  args.push('--', ...o.argv);
  let host: { status: number; stderr: string };
  try {
    host = await runHost(args);
  } finally {
    if (home) await rm(home, { recursive: true, force: true }).catch(() => undefined);
  }
  const rec = parseRecording(await readFile(recordingPath, 'utf8'));
  const point = resolveReplayPoint(rec, o.at ?? 'auto');
  const screen = await replay(rec, point);
  const stats = recordingStats(rec);
  const restore = checkRestore(rec);
  const at = formatReplayPoint(point);
  const caption = `${rec.start.argv.join(' ')} · ${rec.start.cols}×${rec.start.rows} · ${rec.start.profile} · ${at}`;
  const htmlOpts = { title: o.name, fg: rec.start.fg, bg: rec.start.bg, caption };
  const textPath = `${base}.txt`;
  const htmlPath = `${base}.html`;
  await writeFile(textPath, `${screen.lines.join('\n')}\n`);
  await writeFile(htmlPath, screenToHtml(screen, htmlOpts));
  let pngPath: string | undefined;
  let pngError: string | undefined;
  if (o.png !== false) {
    const size = htmlPageSize(screen.cols, screen.rows, htmlOpts);
    const shot = await htmlToPng(htmlPath, `${base}.png`, { ...size, scale: o.scale ?? 1 });
    if (shot.ok) pngPath = shot.png;
    else pngError = shot.reason;
  }
  return {
    status: host.status,
    hostErrors: host.stderr.trim(),
    recordingPath,
    textPath,
    htmlPath,
    ...(pngPath !== undefined ? { pngPath } : {}),
    ...(pngError !== undefined ? { pngError } : {}),
    at,
    screen,
    stats,
    restore,
    violations: rec.events.filter((e): e is ViolationEvent => e.type === 'violation'),
    notes: rec.events.filter((e): e is NoteEvent => e.type === 'note'),
    profile: rec.start.profile,
  };
}

/** The run CLI's report: the screen, the files, the numbers, the restore check. */
export function formatRunSummary(r: RunResult): string {
  const lines: string[] = [];
  lines.push(`screen at ${r.at} (${r.screen.cols}×${r.screen.rows}, ${r.profile}, ${r.screen.buffer} buffer):`);
  lines.push(frameText(r.screen));
  lines.push('');
  lines.push(`recording    ${r.recordingPath}`);
  lines.push(`text         ${r.textPath}`);
  lines.push(`html         ${r.htmlPath}`);
  lines.push(r.pngPath ? `png          ${r.pngPath}` : `png          (none: ${r.pngError ?? 'disabled'})`);
  lines.push(formatStats(r.stats));
  lines.push(r.restore.ok ? 'restore      ok' : `restore      NOT RESTORED\n${r.restore.problems.map((p) => `  - ${p}`).join('\n')}`);
  for (const v of r.violations) lines.push(`violation    ${v.what.toUpperCase()} at ${v.t} ms: ${JSON.stringify(v.detail.slice(0, 60))}`);
  for (const n of r.notes) lines.push(`${n.level.padEnd(12)} ${n.msg}`);
  if (r.hostErrors) lines.push(`host stderr  ${r.hostErrors.split('\n').join('\n             ')}`);
  return lines.join('\n');
}
