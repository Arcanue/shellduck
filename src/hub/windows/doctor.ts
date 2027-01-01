/**
 * The first lines of `sudocade doctor` on macOS and Windows: which terminal this is, what works in it, and the one
 * setting that would improve it. Pure: the terminal's capabilities come from the probe, the rest from
 * the environment, with the same rules the hub uses (`matches` of the adapters, `expectedPrecision`).
 */

import type { ColorDepth, TerminalCaps } from '../../engine/contracts/index.js';
import { pickTerminalEnv, type Precision } from '../contracts/index.js';
import { expectedPrecision, olderGhostty } from '../sessions/precision.js';
import { builtinWindowAdapters } from './builtins.js';
import { identifyTerminal, terminalDisplayName, type TerminalId } from './identify.js';

/** What works in this terminal (also under `summary` in `sudocade doctor --json`). */
export interface TerminalSummary {
  /** "Ghostty", "Cursor", "tmux". */
  readonly name: string;
  readonly version?: string;
  /** Where `/play` opens the hub: a window of this terminal, or another terminal. Absent over SSH. */
  readonly hubWindow?: 'here' | 'elsewhere';
  /** What a jump to a session in this terminal reaches. Absent over SSH. */
  readonly jump?: Precision;
  readonly keyReleases: boolean;
  readonly color: ColorDepth;
  readonly mouse: boolean;
  /** The one change that would help most, if there is one. */
  readonly setting?: string;
}

const JUMP_TEXT: Readonly<Record<Precision, string>> = {
  exact: 'reach the exact window and tab',
  tab: 'reach the tab',
  window: 'reach the window',
  app: 'bring the app forward; you pick the window',
  none: 'written directions only',
};

/** The one change worth making, best first. Each names the setting where the terminal shows it. */
function bestSetting(id: TerminalId | undefined, env: Readonly<Record<string, string | undefined>>, caps: TerminalCaps, platform: string): string | undefined {
  const releases = caps.keyboard.releaseEvents;
  if (platform === 'win32') {
    if (id !== 'wt') return 'play in Windows Terminal: mouse, 24-bit colour and key releases';
    return caps.keyboard.kitty ? undefined : 'Windows Terminal 1.25 or later: finer pictures and smoother games';
  }
  switch (id) {
    case 'ghostty':
      return olderGhostty(env['TERM_PROGRAM_VERSION']) ? 'Ghostty 1.4 or later: jumps to the exact tab' : undefined;
    case 'iterm2':
      // https://iterm2.com/documentation-preferences-profiles-keys.html
      return releases ? undefined : 'Settings > Profiles > Keys > "Apps can change how keys are reported": key releases';
    case 'kitty':
      return env['KITTY_LISTEN_ON'] !== undefined ? undefined : '`allow_remote_control socket-only` and `listen_on unix:/tmp/kitty` in kitty.conf: jumps to the exact window';
    case 'wezterm':
      return releases ? undefined : '`config.enable_kitty_keyboard = true` in wezterm.lua: key releases';
    case 'vscode':
    case 'cursor':
    case 'windsurf':
      return releases
        ? '`"terminal.integrated.minimumContrastRatio": 1`: text in its own colours'
        : '`"terminal.integrated.enableKittyKeyboardProtocol": true`: key releases, if this version has it';
    case 'warp':
      // https://docs.warp.dev/terminal/more-features/full-screen-apps
      return 'Settings > Features > Terminal > "Enable Mouse Reporting", if the mouse does nothing in Sudocade';
    case 'terminal-app':
      return caps.colorDepth === 'truecolor' ? HUB_ELSEWHERE : 'macOS 26 or later: 24-bit colour';
    case 'tabby':
    case 'hyper':
    case 'zed':
    case 'jetbrains':
    case 'cmux':
      return HUB_ELSEWHERE;
    default:
      return undefined;
  }
}

const HUB_ELSEWHERE = 'Settings > Window in Sudocade: open the hub in Ghostty, kitty or iTerm2 for key releases';

/** Summarises the terminal of `env`. */
export function terminalSummary(caps: TerminalCaps, env: Readonly<Record<string, string | undefined>>, platform = 'darwin'): TerminalSummary {
  const own = pickTerminalEnv(env);
  const mux = caps.env.mux[0];
  const id = mux === undefined ? identifyTerminal(own) : undefined;
  const remote = caps.env.isSsh;
  // XTVERSION names xterm.js, not the app built on it.
  const version = caps.terminal.xtversion?.startsWith('xterm.js') === true ? env['TERM_PROGRAM_VERSION'] : caps.terminal.version;
  // A session here has a tty on macOS and a known process on Windows.
  const target = { agent: 'claude', id: 'doctor', env: own, ...(platform === 'win32' ? { agentPid: process.pid } : { tty: '/dev/ttys000' }) };
  const opens = builtinWindowAdapters(platform).some((a) => a.openWindow !== undefined && (a.platforms === undefined || a.platforms.includes(platform)) && a.matches?.(target) === true);
  const jump = expectedPrecision({ v: 1, seq: 1, state: 'idle', since: 0, cwd: '/', source: 'hook', ...target }, platform);
  const setting = mux === undefined && !remote ? bestSetting(id, own, caps, platform) : undefined;
  return {
    name: mux ?? terminalDisplayName(own) ?? (platform === 'win32' && caps.terminal.name === 'conhost' ? 'Windows console' : caps.terminal.name),
    ...(version !== undefined ? { version } : {}),
    ...(remote ? {} : { hubWindow: opens ? ('here' as const) : ('elsewhere' as const) }),
    ...(remote || jump === undefined ? {} : { jump }),
    keyReleases: caps.keyboard.releaseEvents,
    color: caps.colorDepth,
    mouse: caps.mouse.sgr,
    ...(setting !== undefined ? { setting } : {}),
  };
}

/** The summary as text: a heading and at most six lines. */
export function formatTerminalSummary(s: TerminalSummary, platform = 'darwin'): string[] {
  const row = (label: string, value: string): string => `  ${label.padEnd(18)}${value}`;
  return [
    `This terminal: ${s.name}${s.version !== undefined ? ` ${s.version}` : ''}`,
    ...(s.hubWindow !== undefined ? [row('Hub window', s.hubWindow === 'here' ? 'opens here, in a window of its own' : platform === 'win32' ? 'opens in Windows Terminal' : 'opens in another terminal (one that is running, else Terminal)')] : []),
    ...(s.jump !== undefined ? [row('Session jumps', JUMP_TEXT[s.jump])] : []),
    row('Key releases', s.keyReleases ? 'yes' : 'no: holding a key is guessed from its repeats'),
    row('Colour', s.color === 'truecolor' ? '24-bit' : s.color === 'mono' ? 'none' : `${s.color} colours`),
    row('Mouse', s.mouse ? 'yes' : 'no'),
    ...(s.setting !== undefined ? [row('To improve it', s.setting)] : []),
  ];
}
