/**
 * Recorded command output, in the exact formats the tools print (values are synthetic: no real
 * machine's windows, ttys or processes). Adapter tests answer the fake runner with these.
 */

/** osascript stderr lines (macOS 15/26), as `osascript -e …` prints them on failure (exit 1). */
export const OSASCRIPT = Object.freeze({
  denied: '36:120: execution error: Not authorized to send Apple events to Ghostty. (-1743)\n',
  deniedIterm: '42:188: execution error: Not authorized to send Apple events to iTerm2. (-1743)\n',
  consentNeeded: '0:41: execution error: Ghostty got an error: Not authorized to send Apple events. (-1744)\n',
  notRunning: '0:56: execution error: Ghostty got an error: Application isn’t running. (-600)\n',
  appleEventTimeout: '412:440: execution error: Ghostty got an error: AppleEvent timed out. (-1712)\n',
  /** Ghostty 1.3: `tty` is not in the preview dictionary. */
  noTtyProperty: '271:274: syntax error: Expected end of line but found identifier. (-2741)\n',
  unknownError: '12:30: execution error: Something odd happened. (-2700)\n',
});

/** `plutil -extract CFBundleShortVersionString raw` output. */
export const GHOSTTY_VERSIONS = Object.freeze({ old: '1.3.1\n', current: '1.4.0\n', tip: '1.4.1-main+4c2b1f7\n' });

/** `lsappinfo find bundleid=…` when the app runs (empty output when it does not). */
export const LSAPPINFO_RUNNING = 'ASN:0x0-0x2e02e:"Ghostty":\n';

/** `ps -A -o pid=,ppid=,comm=` on Linux (comm truncated to 15 chars). */
export const PS_LINUX = [
  '    1     0 systemd',
  ' 1200     1 Hyprland',
  ' 4242  1200 ghostty',
  ' 4300  4242 zsh',
  ' 4321  4300 claude',
  ' 5000  1200 alacritty',
  ' 5010  5000 bash',
  ' 5020  5010 tmux: client',
  ' 6000     1 tmux: server',
  ' 6010  6000 zsh',
  ' 6020  6010 codex',
  ' 7000  1200 gnome-terminal-',
  ' 7010  7000 bash',
].join('\n');

/** `ps -A -o pid=,ppid=,comm=` on macOS (full executable paths). */
export const PS_MAC = [
  '    1     0 /sbin/launchd',
  '  812     1 /Applications/Ghostty.app/Contents/MacOS/ghostty',
  '  900   812 /usr/bin/login',
  '  901   900 -zsh',
  '  950   901 /Users/u/.local/bin/claude',
].join('\n');

/** `hyprctl -j version` (Hyprland 0.55, Lua config). */
export const HYPR_VERSION_055 = JSON.stringify({ branch: 'main', commit: '0000000', version: '0.55.0', dirty: false, tag: 'v0.55.0', flags: [] });
/** `hyprctl -j version` (Hyprland 0.50, hyprlang config; no `version` field). */
export const HYPR_VERSION_050 = JSON.stringify({ branch: 'main', commit: '0000000', dirty: false, tag: 'v0.50.1', flags: [] });

function hyprClient(address: string, pid: number, cls: string, title: string, focusHistoryID: number): Record<string, unknown> {
  return {
    address,
    mapped: true,
    hidden: false,
    at: [0, 0],
    size: [1280, 720],
    workspace: { id: 2, name: '2' },
    floating: false,
    monitor: 0,
    class: cls,
    title,
    initialClass: cls,
    initialTitle: title,
    pid,
    xwayland: false,
    pinned: false,
    fullscreen: 0,
    grouped: [],
    tags: [],
    swallowing: '0x0',
    focusHistoryID,
  };
}

/** `hyprctl -j clients`: one Ghostty window, two Alacritty windows, the hub, a browser. */
export const HYPR_CLIENTS = JSON.stringify([
  hyprClient('0x55d0c5d8a0b0', 4242, 'com.mitchellh.ghostty', '✳ api-server', 1),
  hyprClient('0x55d0c5e00010', 5000, 'Alacritty', 'tmux', 2),
  hyprClient('0x55d0c5e00020', 5000, 'Alacritty', '~/notes', 3),
  hyprClient('0x55d0c5f00030', 8800, 'dev.sudocade.hub', 'Sudocade', 4),
  hyprClient('0x55d0c6000040', 9900, 'firefox', 'Docs', 0),
]);

/** `hyprctl -j activewindow` (the browser). */
export const HYPR_ACTIVE = JSON.stringify(hyprClient('0x55d0c6000040', 9900, 'firefox', 'Docs', 0));

/** `swaymsg -t get_tree -r` (trimmed to the fields sway always prints). */
export const SWAY_TREE = JSON.stringify({
  id: 1,
  type: 'root',
  name: 'root',
  nodes: [
    {
      id: 3,
      type: 'output',
      name: 'eDP-1',
      nodes: [
        {
          id: 4,
          type: 'workspace',
          name: '1',
          nodes: [
            { id: 10, type: 'con', name: 'api-server', app_id: 'foot', pid: 3100, focused: false, urgent: false, nodes: [], floating_nodes: [] },
            { id: 11, type: 'con', name: 'Sudocade', app_id: 'dev.sudocade.hub', pid: 3200, focused: true, urgent: false, nodes: [], floating_nodes: [] },
          ],
          floating_nodes: [
            { id: 12, type: 'floating_con', name: 'xterm', app_id: null, window_properties: { class: 'XTerm', instance: 'xterm' }, pid: 3300, focused: false, urgent: true, nodes: [], floating_nodes: [] },
          ],
        },
      ],
      floating_nodes: [],
    },
  ],
  floating_nodes: [],
});

/** `niri msg --json windows`. */
export const NIRI_WINDOWS = JSON.stringify([
  { id: 21, title: 'api-server', app_id: 'com.mitchellh.ghostty', pid: 4242, workspace_id: 1, is_focused: false, is_floating: false, is_urgent: false },
  { id: 22, title: 'Sudocade', app_id: 'dev.sudocade.hub', pid: 4400, workspace_id: 1, is_focused: true, is_floating: false, is_urgent: false },
]);

/** `wezterm cli list --format json`: two windows, the session in pane 7. */
export const WEZTERM_LIST = JSON.stringify([
  { window_id: 0, tab_id: 0, pane_id: 0, workspace: 'default', size: { rows: 40, cols: 120 }, title: 'zsh', cwd: 'file://host/home/u', tab_title: '', window_title: 'zsh', is_active: true, is_zoomed: false, tty_name: '/dev/pts/2' },
  { window_id: 1, tab_id: 3, pane_id: 7, workspace: 'default', size: { rows: 40, cols: 120 }, title: 'claude', cwd: 'file://host/home/u/code/api', tab_title: '', window_title: 'claude — api', is_active: false, is_zoomed: false, tty_name: '/dev/pts/5' },
]);

/** `tmux list-clients -F <TMUX_CLIENT_FORMAT>`: two clients (unit-separated fields). */
export function tmuxClients(rows: readonly (readonly [string, number, string, number, string, string])[]): string {
  return rows.map((r) => r.join('\u001f')).join('\n') + '\n';
}

/** GNOME "Window Calls" `List` reply through gdbus (a GVariant tuple holding JSON). */
export const WINDOW_CALLS_LIST =
  `('[{"in_current_workspace":true,"wm_class":"org.gnome.Terminal","wm_class_instance":"gnome-terminal-server","pid":7000,"id":3141592653,"frame_type":0,"window_type":0,"focus":false,"title":"api-server \\u2014 claude"},` +
  `{"in_current_workspace":true,"wm_class":"dev.sudocade.hub","wm_class_instance":"sudocade","pid":7100,"id":2718281828,"frame_type":0,"window_type":0,"focus":true,"title":"Sudocade"}]',)\n`;

/** `kitten @` with remote control off (stderr, exit 1). */
export const KITTEN_RC_OFF = 'Error: Remote control is disabled. Add allow_remote_control to your kitty.conf\n';
/** `kitten @ focus-window` for a window that closed. */
export const KITTEN_NO_MATCH = 'Error: No matching windows for expression: id:9\n';
