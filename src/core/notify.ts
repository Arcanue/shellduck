import { hasCommand, spawnDetached } from './shell.js';

/** Best-effort desktop notification (Linux notify-send, macOS osascript). */
export function desktopNotify(title: string, body: string): void {
  if (process.platform === 'darwin') {
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    spawnDetached('osascript', ['-e', `display notification "${esc(body)}" with title "${esc(title)}"`]);
  } else if (hasCommand('notify-send')) {
    spawnDetached('notify-send', ['-a', 'Ducky Games', '-u', 'normal', title, body]);
  }
}
