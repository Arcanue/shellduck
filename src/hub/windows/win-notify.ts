/**
 * A desktop notification on Windows, whose terminal shows none for OSC 9, 99 or 777. A constant
 * PowerShell script shows it from the notification area; its text arrives in the environment. A click
 * brings the hub forward, as clicking a terminal's own notification does on macOS.
 */

import { WT_WINDOW_NAME, type AdapterContext } from '../contracts/index.js';
import { powershellArgv, powershellOf } from './win-window.js';

/** Reads $env:SUDOCADE_ARG_TITLE, SUDOCADE_ARG_BODY and SUDOCADE_ARG_WT (wt.exe, or empty). Ends after 8 s. */
export const WIN_NOTIFY_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$icon = New-Object Windows.Forms.NotifyIcon
$icon.Icon = [Drawing.SystemIcons]::Information
$icon.Text = $env:SUDOCADE_ARG_TITLE
$icon.Visible = $true
$script:clicked = $false
$icon.add_BalloonTipClicked({ $script:clicked = $true })
$icon.ShowBalloonTip(8000, $env:SUDOCADE_ARG_TITLE, $env:SUDOCADE_ARG_BODY, 'None')
$until = [DateTime]::UtcNow.AddSeconds(8)
while (-not $script:clicked -and [DateTime]::UtcNow -lt $until) { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 50 }
$icon.Dispose()
if ($script:clicked -and $env:SUDOCADE_ARG_WT) { & $env:SUDOCADE_ARG_WT -w ${WT_WINDOW_NAME} focus-tab -t 0 }`;

/** Shows notifications for the hub. Never throws; a failure is one log line. */
export function createWinNotifier(ctx: AdapterContext): (title: string, body: string) => void {
  const show = async (title: string, body: string): Promise<void> => {
    const program = await powershellOf(ctx);
    if (program === undefined) return ctx.log?.('notify: PowerShell is missing');
    // Only the hub's own named window can be asked for: any other name would open a new one.
    const wt = ctx.env['SUDOCADE_WT_WINDOW'] === WT_WINDOW_NAME ? await ctx.runner.which('wt') : undefined;
    const r = await ctx.runner.spawnDetached(powershellArgv(program, WIN_NOTIFY_SCRIPT), {
      cleanEnv: true,
      env: { SUDOCADE_ARG_TITLE: title.slice(0, 60), SUDOCADE_ARG_BODY: body.slice(0, 200) || ' ', SUDOCADE_ARG_WT: wt ?? '' },
    });
    if (!r.ok) ctx.log?.(`notify: ${r.error}`);
  };
  return (title, body) => void show(title, body).catch((error: unknown) => ctx.log?.(`notify: ${String(error)}`));
}
