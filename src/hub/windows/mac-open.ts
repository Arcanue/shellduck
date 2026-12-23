/**
 * What the macOS adapters share: starting an app through LaunchServices, how big to ask the hub
 * window to be, and raising one process when several copies of an app run. Everything here is a
 * query or an `open`; nothing sends an Apple Event, so macOS never asks for permission.
 */

import { HUB_WINDOW_CELLS, type AdapterContext, type OpenWindowResult, type OpenWindowSpec } from '../contracts/index.js';
import { isProcessRunning } from './applescript.js';
import { TERMINALS, type TerminalId } from './identify.js';
import { findProgram, spawnWindow } from './launch.js';

/** How long the screen query may take before the default size is used. */
const SCREEN_TIMEOUT_MS = 1_500;

/** Prints the visible frame of the screen in use as "left top right bottom" (top-left origin). */
export const SCREEN_SCRIPT = `function run() {
  ObjC.import('AppKit');
  const f = $.NSScreen.mainScreen.visibleFrame;
  const full = $.NSScreen.screens.objectAtIndex(0).frame;
  const top = full.size.height - (f.origin.y + f.size.height);
  return [f.origin.x, top, f.origin.x + f.size.width, top + f.size.height].map(Math.round).join(' ');
}`;

/** The size to ask for, and the screen it has to fit on. */
export interface HubWindowSize {
  readonly columns: number;
  readonly rows: number;
  /** "left top right bottom" in points, or "" when the screen is unknown. */
  readonly screen: string;
}

/** Cells of a typical 13 pt terminal font, rounded up: a bigger font still fits most screens. */
const CELL = { width: 8.5, height: 18 } as const;
/** Room for a title bar and a tab bar. */
const CHROME_HEIGHT = 40;

/** HUB_WINDOW_CELLS, or less when the screen is too small for it. */
export function cellsForScreen(screen: string): HubWindowSize {
  const m = /^(-?\d{1,6}) (-?\d{1,6}) (-?\d{1,6}) (-?\d{1,6})$/.exec(screen.trim());
  if (m === null) return { ...HUB_WINDOW_CELLS, screen: '' };
  const width = Number(m[3]) - Number(m[1]);
  const height = Number(m[4]) - Number(m[2]);
  if (width < 320 || height < 200) return { ...HUB_WINDOW_CELLS, screen: '' };
  return {
    columns: Math.min(HUB_WINDOW_CELLS.columns, Math.max(80, Math.floor(width / CELL.width))),
    rows: Math.min(HUB_WINDOW_CELLS.rows, Math.max(24, Math.floor((height - CHROME_HEIGHT) / CELL.height))),
    screen: m[0],
  };
}

/** The size for a new hub window on the screen in use. */
export async function hubWindowSize(ctx: AdapterContext): Promise<HubWindowSize> {
  const r = await ctx.runner.run(['osascript', '-l', 'JavaScript', '-e', SCREEN_SCRIPT], { timeoutMs: SCREEN_TIMEOUT_MS, cleanEnv: true });
  return cellsForScreen(r.code === 0 && !r.timedOut ? r.stdout : '');
}

/** The size as the arguments of an open script: columns, rows, then the screen's four edges when known. */
export function sizeArgs(size: HubWindowSize): string[] {
  return [String(size.columns), String(size.rows), ...(size.screen !== '' ? size.screen.split(' ') : [])];
}

/**
 * Starts a separate copy of the app: `open -n -b <bundle> --args …`. Going through LaunchServices
 * (and not running the binary) gives the new window the focus and its own bundle id. `binary` is run
 * instead when `open` fails, for a build that was never registered with LaunchServices.
 */
export async function openMacApp(ctx: AdapterContext, terminal: TerminalId, args: readonly string[], spec: OpenWindowSpec, binary?: string): Promise<OpenWindowResult> {
  const { bundleId, name } = TERMINALS[terminal];
  if (bundleId === undefined) return { ok: false, detail: `${name} has no bundle id` };
  const r = await ctx.runner.run(['open', '-n', '-b', bundleId, '--args', ...args], { timeoutMs: 5_000, cleanEnv: true });
  if (r.code === 0 && !r.timedOut) return { ok: true, detail: `new ${name} window (open -n)` };
  if (binary !== undefined) return spawnWindow(ctx, [binary, ...args], spec, `new ${name} process`);
  return { ok: false, detail: `${name}: open -n failed` };
}

/**
 * Whether the platform default may be this terminal: true when it runs, 'installed' when it only
 * could be started (the chain tries those after every terminal that runs).
 */
export async function macDefaultUsable(ctx: AdapterContext, terminal: TerminalId, programs: readonly string[]): Promise<boolean | 'installed'> {
  const process = TERMINALS[terminal].macProcess;
  if (process !== undefined && (await isProcessRunning(ctx, process)) === true) return true;
  return (await findProgram(ctx, programs)) !== undefined ? 'installed' : false;
}

/** How many copies of the app with `bundle` run (LaunchServices; undefined when it cannot be told). */
export async function appInstances(ctx: AdapterContext, bundle: string): Promise<number | undefined> {
  const r = await ctx.runner.run(['lsappinfo', 'find', `bundleid=${bundle}`], { timeoutMs: 1_500, cleanEnv: true });
  if (r.code !== 0 || r.timedOut) return undefined;
  return r.stdout.match(/ASN:/g)?.length ?? 0;
}

/** argv: pid. Asks macOS to bring that one process forward. Prints "ok" or "missing". */
export const ACTIVATE_PID_SCRIPT = `function run(argv) {
  ObjC.import('AppKit');
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(argv[0]));
  if (app.isNil()) return 'missing';
  app.activateWithOptions(3);
  delay(0.15);
  return 'ok';
}`;

/** The pid of the app in front (`lsappinfo`), or undefined. */
export async function frontPid(ctx: AdapterContext): Promise<number | undefined> {
  const front = await ctx.runner.run(['lsappinfo', 'front'], { timeoutMs: 1_500, cleanEnv: true });
  const asn = front.code === 0 ? /^ASN:0x[0-9a-f]+-0x[0-9a-f]+:/i.exec(front.stdout.trim())?.[0] : undefined;
  if (asn === undefined) return undefined;
  const info = await ctx.runner.run(['lsappinfo', 'info', '-only', 'pid', asn], { timeoutMs: 1_500, cleanEnv: true });
  const pid = info.code === 0 ? /\bpid\s*=\s*(\d+)/.exec(info.stdout)?.[1] : undefined;
  return pid === undefined ? undefined : Number(pid);
}

/**
 * Brings the process `pid` forward and checks that it is in front afterwards: macOS may refuse an
 * activation asked for by a background process, so only the check says it worked.
 */
export async function raiseProcess(ctx: AdapterContext, pid: number): Promise<boolean> {
  const r = await ctx.runner.run(['osascript', '-l', 'JavaScript', '-e', ACTIVATE_PID_SCRIPT, String(pid)], { timeoutMs: 2_000, cleanEnv: true });
  if (r.code !== 0 || r.timedOut || r.stdout.trim() !== 'ok') return false;
  return (await frontPid(ctx)) === pid;
}
