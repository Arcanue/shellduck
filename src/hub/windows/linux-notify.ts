/**
 * A desktop notification on Linux, for a terminal that shows none for OSC 9, 99 or 777: Alacritty, xterm
 * and everything built on VTE among them. `notify-send` (libnotify) shows it. Where that is missing or no
 * notification service answers, the terminal's bell rings instead, so an alert is never lost.
 */

import type { AdapterContext } from '../contracts/index.js';

/** A service that does not answer holds `notify-send` for 25 s; the bell must not come that late. */
export const NOTIFY_SEND_TIMEOUT_MS = 3_000;

/** The body is markup to many notification services. */
const markup = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** `--` ends the options: a project's name may begin with a dash. */
export function notifySendArgv(program: string, title: string, body: string): string[] {
  return [program, '-a', 'Shellduck', '--', title.slice(0, 60), markup(body.slice(0, 200))];
}

/** Shows notifications for the hub; `bell` rings when one could not be shown. Never throws. */
export function createLinuxNotifier(ctx: AdapterContext, bell: () => void): (title: string, body: string) => void {
  const show = async (title: string, body: string): Promise<string | undefined> => {
    const program = await ctx.runner.which('notify-send');
    if (program === undefined) return 'notify-send is missing';
    const r = await ctx.runner.run(notifySendArgv(program, title, body), { timeoutMs: NOTIFY_SEND_TIMEOUT_MS, cleanEnv: true });
    return r.code === 0 ? undefined : (r.error ?? (r.timedOut ? 'no answer' : r.stderr.trim().slice(0, 200) || `exit ${String(r.code)}`));
  };
  return (title, body) =>
    void show(title, body)
      .catch((error: unknown) => String(error))
      .then((problem) => {
        if (problem === undefined) return;
        ctx.log?.(`notify: ${problem}`);
        bell();
      });
}
