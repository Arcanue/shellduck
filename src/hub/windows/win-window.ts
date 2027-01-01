/**
 * What the Windows adapters share, the counterpart of mac-open.ts and the AppleScript adapters: how
 * big to ask the hub window to be, and raising the window (and Windows Terminal tab) a process runs in.
 *
 * Finding that window needs no name to match by hand:
 * - a console process shares its console with everything in its tab. Attached to it for a moment,
 *   `GetConsoleWindow` gives the console's window; under Windows Terminal that one is hidden and
 *   owned by the terminal's own window (`GetAncestor(…, GA_ROOTOWNER)`), and `GetConsoleTitle` is what
 *   the tab shows. Attaching reads; nothing is written to the other session's terminal.
 * - the tab with that title is selected through UI Automation. Two tabs with one title cannot be told
 *   apart, and a split shows only its active pane's title: then the window alone is raised, and the
 *   result says so.
 * - an editor's terminal has no owned window: the nearest ancestor process with a window is raised.
 *
 * Both scripts are constants; their one input is a pid, which arrives in the environment and is parsed
 * as a number.
 */

import { readFile } from 'node:fs/promises';
import type { AdapterContext, AtomicWriter, FocusResult, Precision } from '../contracts/index.js';
import { cellsForScreen, type HubWindowSize } from './mac-open.js';
import { failed } from './types.js';

/** How long the screen query may take before the default size is used. */
const SCREEN_TIMEOUT_MS = 2_500;
/** How long a raise may take (PowerShell compiles a few declarations first). */
export const RAISE_TIMEOUT_MS = 5_000;

/**
 * Prints the work area (without the taskbar) of the screen in use as "left top right bottom".
 * PowerShell does not declare DPI awareness, so Windows gives it sizes with the display scale taken
 * out: the same units as a font's size.
 */
export const WIN_SCREEN_SCRIPT =
  "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms; $a=[Windows.Forms.Screen]::FromPoint([Windows.Forms.Cursor]::Position).WorkingArea; \"$($a.Left) $($a.Top) $($a.Right) $($a.Bottom)\"";

/** Reads $env:SUDOCADE_ARG_PID. Prints "ok tab", "ok window", "ok app" or "missing". */
export const WIN_RAISE_SCRIPT = `$ErrorActionPreference = 'Stop'
$id = [uint32]$env:SUDOCADE_ARG_PID
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class SudocadeWin {
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll")] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint GetConsoleTitleW(StringBuilder s, uint n);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static string Title = "";
  public static IntPtr WindowOf(uint pid) {
    FreeConsole();
    if (!AttachConsole(pid)) return IntPtr.Zero;
    StringBuilder t = new StringBuilder(1024);
    GetConsoleTitleW(t, 1024);
    IntPtr w = GetConsoleWindow();
    IntPtr root = w == IntPtr.Zero ? w : GetAncestor(w, 3);
    FreeConsole();
    Title = t.ToString();
    return root != IntPtr.Zero && IsWindowVisible(root) ? root : IntPtr.Zero;
  }
  public static bool Raise(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    if (GetForegroundWindow() == h) return true;
    if (!SetForegroundWindow(h) || GetForegroundWindow() != h) {
      uint ignored;
      uint front = GetWindowThreadProcessId(GetForegroundWindow(), out ignored);
      uint me = GetCurrentThreadId();
      bool joined = front != 0 && front != me && AttachThreadInput(me, front, true);
      BringWindowToTop(h);
      SetForegroundWindow(h);
      if (joined) AttachThreadInput(me, front, false);
    }
    for (int i = 0; i < 20; i++) {
      if (GetForegroundWindow() == h) return true;
      System.Threading.Thread.Sleep(15);
    }
    return false;
  }
}
'@
$reached = 'window'
$raised = $false
$window = [SudocadeWin]::WindowOf($id)
if ($window -ne [IntPtr]::Zero) {
  # The window first: it is what the player waits for, and the tab takes a moment longer.
  $raised = [SudocadeWin]::Raise($window)
  try {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $root = [Windows.Automation.AutomationElement]::FromHandle($window)
    if ($root.Current.ClassName -eq 'CASCADIA_HOSTING_WINDOW_CLASS') {
      $isTab = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::TabItem)
      $bare = { param($s) ($s -replace '^[^\\p{L}\\p{N}]+', '').Trim() }
      $want = & $bare ([SudocadeWin]::Title)
      $tabs = @($root.FindAll('Descendants', $isTab) | Where-Object { (& $bare $_.Current.Name) -eq $want })
      if ($want -ne '' -and $tabs.Count -eq 1) {
        $tabs[0].GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
        $reached = 'tab'
      }
    }
  } catch { }
} else {
  $reached = 'app'
  $parents = @{}
  Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate | ForEach-Object { $parents[[uint32]$_.ProcessId] = $_ }
  $at = $parents[$id]
  for ($i = 0; $i -lt 16 -and $null -ne $at; $i++) {
    $p = Get-Process -Id $at.ProcessId -ErrorAction SilentlyContinue
    if ($null -ne $p -and $p.ProcessName -eq 'explorer') { break }
    if ($null -ne $p -and $p.MainWindowHandle -ne [IntPtr]::Zero) { $window = $p.MainWindowHandle; break }
    $up = $parents[[uint32]$at.ParentProcessId]
    if ($null -eq $up -or $up.CreationDate -gt $at.CreationDate) { break }
    $at = $up
  }
}
if ($raised -or ($window -ne [IntPtr]::Zero -and [SudocadeWin]::Raise($window))) { "ok $reached" } else { 'missing' }`;

/** PowerShell: Windows' own first (always there), then PowerShell 7. */
export async function powershellOf(ctx: AdapterContext): Promise<string | undefined> {
  return (await ctx.runner.which('powershell')) ?? (await ctx.runner.which('pwsh'));
}

/** The argv that runs a constant script; its values go in `env`, never in the text. */
export function powershellArgv(program: string, script: string): string[] {
  return [program, '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

async function askScreen(ctx: AdapterContext): Promise<string> {
  const program = await powershellOf(ctx);
  if (program === undefined) return '';
  const r = await ctx.runner.run(powershellArgv(program, WIN_SCREEN_SCRIPT), { timeoutMs: SCREEN_TIMEOUT_MS, cleanEnv: true });
  return r.code === 0 && !r.timedOut ? cellsForScreen(r.stdout).screen : '';
}

/**
 * The size for a new hub window on the screen in use (the macOS rule, `cellsForScreen`). PowerShell
 * takes a second to say how big the screen is, which would be a second more to wait for the window:
 * so the last hub's answer in `file` (`rememberScreen`) is used when there is one.
 */
export async function winHubWindowSize(ctx: AdapterContext, file?: string): Promise<HubWindowSize> {
  const known = file === undefined ? '' : cellsForScreen(await readFile(file, 'utf8').catch(() => '')).screen;
  return cellsForScreen(known !== '' ? known : await askScreen(ctx));
}

/** Writes down the screen in use for the next `sudocade open` (the hub does it in the background). */
export async function rememberScreen(ctx: AdapterContext, file: string, writer: Pick<AtomicWriter, 'writeFile'>): Promise<void> {
  const screen = await askScreen(ctx);
  if (screen !== '') await writer.writeFile(file, screen, { mode: 0o600 });
}

const REACHED: Readonly<Record<string, { readonly precision: Precision; readonly detail: string }>> = {
  'ok tab': { precision: 'tab', detail: 'selected its Windows Terminal tab' },
  'ok window': { precision: 'window', detail: 'raised the window it runs in' },
  'ok app': { precision: 'app', detail: 'raised the app it runs in' },
};

/** Raises the window `pid` runs in, and selects its tab in Windows Terminal. */
export async function raiseWindowOf(ctx: AdapterContext, pid: number | undefined): Promise<FocusResult> {
  if (pid === undefined || !Number.isInteger(pid) || pid <= 0 || pid > 0xffff_fffc) return failed('the session has no known process');
  const program = await powershellOf(ctx);
  if (program === undefined) return failed('PowerShell is missing');
  const r = await ctx.runner.run(powershellArgv(program, WIN_RAISE_SCRIPT), { timeoutMs: RAISE_TIMEOUT_MS, cleanEnv: true, env: { SUDOCADE_ARG_PID: String(pid) } });
  if (r.timedOut) return failed('PowerShell timed out');
  const reached = r.code === 0 ? REACHED[r.stdout.trim()] : undefined;
  if (reached === undefined) return failed(`no window found for process ${pid}`);
  return { ok: true, precision: reached.precision, detail: reached.detail };
}
