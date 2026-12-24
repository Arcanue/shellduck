/**
 * Terminals that can open the hub window but have no focus API of their own (research 07 §3.1 and
 * §6.2): Alacritty (`alacritty msg create-window`, else a new process), Rio, foot (`footclient` when a
 * server runs, else `foot`), GNOME Terminal, Ptyxis, xterm, and the Linux defaults
 * `xdg-terminal-exec --app-id=dev.ducky.hub --title="Shellduck"` (Omarchy's own launcher path),
 * `$TERMINAL` and `x-terminal-emulator`. The other Linux terminals are rows of linux-openers.ts. Their
 * windows are raised by the compositor layer. Konsole also selects a session over D-Bus (an in-window
 * step; KWin raises the window).
 */

import { HUB_APP_ID, terminalEnvArg, type AdapterContext, type FocusResult, type OpenWindowResult, type OpenWindowSpec } from '../../contracts/index.js';
import { identifyTerminal, type TerminalId } from '../identify.js';
import { detachedOptions, envPrefixedArgv, findProgram, spawnWindow } from '../launch.js';
import { LINUX_WINDOW_CELLS, LINUX_WINDOW_GEOMETRY, oneCommand } from '../linux-open.js';
import { hubWindowSize, macDefaultUsable, openMacApp } from '../mac-open.js';
import { failed, type DuckyWindowAdapter } from '../types.js';

/** Linux and the BSDs. */
export const LINUX = ['linux', 'freebsd', 'openbsd', 'netbsd'];

/** A terminal that only opens windows. */
export interface OpenerSpec {
  readonly id: string;
  readonly label: string;
  readonly order: number;
  readonly platforms?: readonly string[];
  /** The invoking terminal this opener serves. */
  readonly terminal?: TerminalId;
  /** Candidates for the program (names on PATH or absolute paths). */
  readonly programs: (ctx: AdapterContext) => readonly string[];
  /** Platform default order ('auto' when `ducky open` ran elsewhere); undefined: only when invoked from it. */
  readonly defaultOrder?: number;
  open(program: string, spec: OpenWindowSpec, ctx: AdapterContext): Promise<OpenWindowResult>;
}

/** The adapter for a terminal that only opens windows. */
export function opener(o: OpenerSpec): DuckyWindowAdapter {
  const find = (ctx: AdapterContext) => findProgram(ctx, o.programs(ctx));
  return {
    id: o.id,
    label: o.label,
    layer: 'terminal',
    order: o.order,
    ...(o.platforms !== undefined ? { platforms: o.platforms } : {}),
    ...(o.defaultOrder !== undefined
      ? {
          defaultOpen: {
            order: o.defaultOrder,
            usable: async (ctx: AdapterContext) => (ctx.platform === 'darwin' && o.terminal !== undefined ? macDefaultUsable(ctx, o.terminal, o.programs(ctx)) : (await find(ctx)) !== undefined),
          },
        }
      : {}),
    async detect(ctx) {
      return (await find(ctx)) === undefined ? { available: false, reason: `${o.label} is not installed` } : { available: true };
    },
    ...(o.terminal !== undefined ? { matches: (target) => identifyTerminal(target.env) === o.terminal } : { matches: () => false }),
    async openWindow(spec, ctx) {
      const program = await find(ctx);
      if (program === undefined) return { ok: false, detail: `${o.label} is not installed` };
      return o.open(program, spec, ctx);
    },
  };
}

const appId = (spec: OpenWindowSpec): string => spec.appId || HUB_APP_ID;

/** Alacritty: a window in the running instance over its IPC socket, else a new process. */
export function createAlacrittyAdapter(): DuckyWindowAdapter {
  return opener({
    id: 'alacritty',
    label: 'Alacritty',
    order: 70,
    terminal: 'alacritty',
    defaultOrder: 50,
    programs: (ctx) => ['alacritty', ...(ctx.platform === 'darwin' ? ['/Applications/Alacritty.app/Contents/MacOS/alacritty'] : [])],
    async open(program, spec, ctx) {
      const socket = terminalEnvArg(spec.invoking, 'ALACRITTY_SOCKET');
      // `-o` works for both (`alacritty msg create-window --option`: alacritty.org/config-alacritty.html).
      const cells = ctx.platform === 'darwin' ? await hubWindowSize(ctx) : ctx.platform === 'win32' ? undefined : LINUX_WINDOW_CELLS;
      const size = cells !== undefined ? ['-o', `window.dimensions.columns=${cells.columns}`, '-o', `window.dimensions.lines=${cells.rows}`] : [];
      if (ctx.platform !== 'win32' && (socket !== undefined || identifyTerminal(spec.invoking) === 'alacritty')) {
        const r = await ctx.runner.run(
          [program, 'msg', ...(socket !== undefined && socket.startsWith('/') ? ['--socket', socket] : []), 'create-window', '--title', spec.title, '--class', appId(spec), '--working-directory', spec.cwd, ...size, '-e', ...envPrefixedArgv(spec)],
          { timeoutMs: 3_000, cleanEnv: true },
        );
        if (r.code === 0 && !r.timedOut) return { ok: true, detail: 'new window in the running Alacritty' };
      }
      if (ctx.platform === 'darwin') return openMacApp(ctx, 'alacritty', ['--title', spec.title, '--working-directory', spec.cwd, ...size, '-e', ...envPrefixedArgv(spec)], spec, program);
      return spawnWindow(ctx, [program, '--title', spec.title, '--class', appId(spec), '--working-directory', spec.cwd, ...size, '-e', ...spec.argv], spec, 'new Alacritty process');
    },
  });
}

/**
 * Rio. It has no IPC and its window size is a setting in pixels, so the hub gets a copy (on Linux a
 * process) of its own at the user's size. Only `--working-dir` and `-e` are passed: `--title` changed its name
 * between releases (raphamorim/rio CHANGELOG.md), and the hub sets its title itself.
 */
export function createRioAdapter(): DuckyWindowAdapter {
  return opener({
    id: 'rio',
    label: 'Rio',
    order: 72,
    platforms: ['darwin', ...LINUX],
    terminal: 'rio',
    defaultOrder: 65,
    programs: (ctx) => ['rio', ...(ctx.platform === 'darwin' ? ['/Applications/rio.app/Contents/MacOS/rio', '/Applications/Rio.app/Contents/MacOS/rio'] : [])],
    open: (program, spec, ctx) =>
      ctx.platform === 'darwin'
        ? openMacApp(ctx, 'rio', ['--working-dir', spec.cwd, '-e', ...envPrefixedArgv(spec)], spec, program)
        : spawnWindow(ctx, [program, '--working-dir', spec.cwd, '-e', ...spec.argv], spec, 'new Rio process'),
  });
}

/** foot: `footclient` when `foot --server` runs (it passes our environment with -E), else `foot`. */
export function createFootAdapter(): DuckyWindowAdapter {
  return opener({
    id: 'foot',
    label: 'foot',
    order: 75,
    platforms: LINUX,
    terminal: 'foot',
    defaultOrder: 55,
    programs: () => ['foot'],
    async open(program, spec, ctx) {
      const size = ['--window-size-chars', LINUX_WINDOW_GEOMETRY];
      const client = await ctx.runner.which('footclient');
      if (client !== undefined) {
        const r = await ctx.runner.run([client, '--no-wait', '--client-environment', '--title', spec.title, '--app-id', appId(spec), '--working-directory', spec.cwd, ...size, ...spec.argv], {
          timeoutMs: 3_000,
          ...detachedOptions(spec, ctx.platform),
        });
        if (r.code === 0 && !r.timedOut) return { ok: true, detail: 'new foot window (footclient)' };
      }
      return spawnWindow(ctx, [program, '--title', spec.title, '--app-id', appId(spec), '--working-directory', spec.cwd, ...size, ...spec.argv], spec, 'new foot process');
    },
  });
}

/** GNOME Terminal (a new window; its server keeps the window's environment from our call). */
export function createGnomeTerminalAdapter(): DuckyWindowAdapter {
  return opener({
    id: 'gnome-terminal',
    label: 'GNOME Terminal',
    order: 80,
    platforms: LINUX,
    terminal: 'gnome-terminal',
    defaultOrder: 70,
    programs: () => ['gnome-terminal'],
    open: (program, spec, ctx) => spawnWindow(ctx, [program, '--window', `--working-directory=${spec.cwd}`, `--geometry=${LINUX_WINDOW_GEOMETRY}`, '--', ...spec.argv], spec, 'new GNOME Terminal window'),
  });
}

/** Ptyxis (GNOME's newer terminal). */
export function createPtyxisAdapter(): DuckyWindowAdapter {
  return opener({
    id: 'ptyxis',
    label: 'Ptyxis',
    order: 81,
    platforms: LINUX,
    terminal: 'ptyxis',
    defaultOrder: 72,
    programs: () => ['ptyxis'],
    open: (program, spec, ctx) => spawnWindow(ctx, [program, '--new-window', `--working-directory=${spec.cwd}`, '--', ...spec.argv], spec, 'new Ptyxis window'),
  });
}

/** xterm. */
export function createXtermAdapter(): DuckyWindowAdapter {
  return opener({
    id: 'xterm',
    label: 'xterm',
    order: 90,
    platforms: LINUX,
    terminal: 'xterm',
    defaultOrder: 90,
    programs: () => ['xterm'],
    open: (program, spec, ctx) => spawnWindow(ctx, [program, '-T', spec.title, '-class', appId(spec), '-geometry', LINUX_WINDOW_GEOMETRY, '-e', ...spec.argv], spec, 'new xterm'),
  });
}

/** `xdg-terminal-exec`: the desktop's default terminal (Omarchy defaults it to Alacritty). */
export function createXdgTerminalExecAdapter(): DuckyWindowAdapter {
  return opener({
    id: 'xdg-terminal-exec',
    label: 'Default terminal (xdg-terminal-exec)',
    order: 900,
    platforms: LINUX,
    defaultOrder: 10,
    programs: () => ['xdg-terminal-exec'],
    open: (program, spec, ctx) => spawnWindow(ctx, [program, `--app-id=${appId(spec)}`, `--title=${spec.title}`, '--', ...spec.argv], spec, 'xdg-terminal-exec'),
  });
}

/** How each terminal takes a command, when it is not `-e` and the command's words. */
const EXEC_FLAGS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  kitty: [],
  foot: [],
  footclient: [],
  'xdg-terminal-exec': [],
  wezterm: ['start', '--'],
  'gnome-terminal': ['--'],
  kgx: ['--'],
  ptyxis: ['--'],
  'cosmic-term': ['--'],
  contour: ['terminal', '--'],
  'xfce4-terminal': ['-x'],
  'mate-terminal': ['-x'],
  terminator: ['-x'],
});

/** The argv for `$TERMINAL` (split on whitespace, never through a shell) running `command`. */
export function terminalVarArgv(value: string, command: readonly string[]): string[] | undefined {
  const words = value.trim().split(/\s+/).filter((w) => w !== '');
  if (words.length === 0) return undefined;
  if (words.length > 1) return [...words, ...command];
  const name = words[0]!.replace(/^.*\//, '');
  if (name === 'terminology') return [words[0]!, '-e', oneCommand(command)];
  return [words[0]!, ...(EXEC_FLAGS[name] ?? ['-e']), ...command];
}

/** `$TERMINAL`. */
export function createEnvTerminalAdapter(): DuckyWindowAdapter {
  return opener({
    id: 'env-terminal',
    label: '$TERMINAL',
    order: 910,
    platforms: LINUX,
    defaultOrder: 20,
    programs: (ctx) => {
      const first = (ctx.env.TERMINAL ?? '').trim().split(/\s+/)[0] ?? '';
      return first !== '' ? [first] : [];
    },
    async open(_program, spec, ctx) {
      const argv = terminalVarArgv(ctx.env.TERMINAL ?? '', spec.argv);
      if (argv === undefined) return { ok: false, detail: '$TERMINAL is empty' };
      return spawnWindow(ctx, argv, spec, `$TERMINAL (${argv[0]})`);
    },
  });
}

/** Debian's `x-terminal-emulator` alternative. */
export function createXTerminalEmulatorAdapter(): DuckyWindowAdapter {
  return opener({
    id: 'x-terminal-emulator',
    label: 'x-terminal-emulator',
    order: 920,
    platforms: LINUX,
    defaultOrder: 30,
    programs: () => ['x-terminal-emulator'],
    open: (program, spec, ctx) => spawnWindow(ctx, [program, '-e', ...spec.argv], spec, 'x-terminal-emulator'),
  });
}

// ─── Konsole ─────────────────────────────────────────────────────────────────────────────────────

/** Konsole: select the session over D-Bus (`setCurrentSession`), then KWin raises the window. */
export function createKonsoleAdapter(): DuckyWindowAdapter {
  const base = opener({
    id: 'konsole',
    label: 'Konsole',
    order: 60,
    platforms: LINUX,
    terminal: 'konsole',
    defaultOrder: 65,
    programs: () => ['konsole'],
    open: (program, spec, ctx) => spawnWindow(ctx, [program, '--workdir', spec.cwd, '-p', `tabtitle=${spec.title}`, '-p', `TerminalColumns=${LINUX_WINDOW_CELLS.columns}`, '-p', `TerminalRows=${LINUX_WINDOW_CELLS.rows}`, '-e', ...spec.argv], spec, 'new Konsole window'),
  });
  const select = async (env: Parameters<typeof terminalEnvArg>[0], ctx: AdapterContext): Promise<FocusResult> => {
    const service = terminalEnvArg(env, 'KONSOLE_DBUS_SERVICE');
    const window = terminalEnvArg(env, 'KONSOLE_DBUS_WINDOW');
    const session = terminalEnvArg(env, 'KONSOLE_DBUS_SESSION');
    if (service === undefined || !/^org\.kde\.konsole(?:-\d{1,10})?$/.test(service) || window === undefined || session === undefined) return failed('no Konsole D-Bus ids');
    const number = session.slice(session.lastIndexOf('/') + 1);
    const gdbus = await ctx.runner.which('gdbus');
    const argv = gdbus !== undefined
      ? [gdbus, 'call', '--session', '--dest', service, '--object-path', window, '--method', 'org.kde.konsole.Window.setCurrentSession', number]
      : ['qdbus', service, window, 'setCurrentSession', number];
    const r = await ctx.runner.run(argv, { timeoutMs: 2_000, cleanEnv: true });
    if (r.code !== 0) return failed('Konsole did not select the session');
    return { ok: true, precision: 'tab', stop: false, detail: `selected Konsole session ${number}`, resolved: { kind: 'konsole', id: session, precision: 'tab', adapter: 'konsole' } };
  };
  return { ...base, promises: 'tab', focusTarget: (target, ctx) => select(target.env, ctx), focusSelf: (self, ctx) => select(self.env, ctx) };
}
