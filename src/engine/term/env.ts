/**
 * The environment half of terminal detection (report 02 §2.1, §2.4): everything that can be learned
 * without writing a byte. It decides what the probe may send (no DCS where a terminal prints it, a
 * DA1-only probe on the Linux console), how long to wait (250 ms locally, 1500 ms over SSH or a
 * multiplexer) and the facts a probe can never learn (multiplexers, SSH, CI, ConPTY).
 *
 * Terminal *identity* is not decided here: that is the job of the TerminalProfiles (profiles.ts),
 * which see the environment and the probe replies together.
 */

import type { CapsOverrides, ColorDepth, EnvCaps, Multiplexer, TermIO, Tier } from '../contracts/index.js';

/** Read-only environment map, as `process.env` or a test fixture. */
export type Env = Readonly<Record<string, string | undefined>>;

/** What the environment says, beyond the EnvCaps record the engine consumes. */
export interface EnvFingerprint {
  readonly caps: EnvCaps;
  /** `$TERM`, if set. */
  readonly term: string | undefined;
  /** `TERM=dumb`: no escape sequences at all (Tier D). */
  readonly dumb: boolean;
  /**
   * Send only DA1 when probing: terminals that misparse DECRQM (`$p`), XTVERSION (`>q`) or OSC
   * queries and may print the leftovers (the Linux console, vt100-class `TERM`s, JetBrains IDEs).
   */
  readonly minimalProbe: boolean;
  /** `COLORTERM` is `truecolor` or `24bit`. */
  readonly colorterm: boolean;
  /** Colour depth implied by `$TERM` alone (`*-256color`, `*-direct`, `*color*`), if any. */
  readonly termColors: ColorDepth | undefined;
  /** Dark background according to `COLORFGBG` (rxvt, Konsole), when set and parseable. */
  readonly darkHint: boolean | undefined;
}

/** Probe timeout on a local terminal (report 02 §3.2: replies normally take a few ms). */
export const PROBE_TIMEOUT_LOCAL_MS = 250;
/** Probe timeout over SSH or through a multiplexer (extra round trips, report 02 §2.4). */
export const PROBE_TIMEOUT_REMOTE_MS = 1500;
/** Lone-ESC timeout for the decoder, locally and remotely (report 02 §7 #5). */
export const ESC_TIMEOUT_LOCAL_MS = 30;
export const ESC_TIMEOUT_REMOTE_MS = 100;

const CI_VARS = ['GITHUB_ACTIONS', 'GITLAB_CI', 'BUILDKITE', 'CIRCLECI', 'TRAVIS', 'TF_BUILD', 'JENKINS_URL', 'TEAMCITY_VERSION', 'CONTINUOUS_INTEGRATION'];

/** `TERM`s whose terminals misparse private-parameter queries (`CSI ? … $ p`, `CSI > 0 q`). */
const MINIMAL_PROBE_TERM = /^(linux|vt[0-9]+|ansi|cons[0-9]+|pcansi|sun|wsvt)/;

function set(env: Env, name: string): boolean {
  const v = env[name];
  return v !== undefined && v !== '';
}

/**
 * A JetBrains IDE's terminal (JediTerm). It sets `TERMINAL_EMULATOR` and no `TERM_PROGRAM`, so
 * another terminal started from it inherits the marker but names itself, and an IDE started from
 * another terminal's shell inherits that one's `TERM_PROGRAM` but not its bundle id.
 */
export function isJediTerm(env: Env): boolean {
  if (env['TERMINAL_EMULATOR'] !== 'JetBrains-JediTerm' || !/^xterm(-256color)?$/.test(env['TERM'] ?? 'xterm')) return false;
  if (set(env, 'TMUX') || set(env, 'ZELLIJ') || set(env, 'STY')) return false;
  return !set(env, 'TERM_PROGRAM') || /^com\.(jetbrains\.|google\.android\.studio)/.test(env['__CFBundleIdentifier'] ?? '');
}

function truthy(value: string | undefined): boolean {
  if (value === undefined) return false;
  const v = value.trim().toLowerCase();
  return v !== '' && v !== '0' && v !== 'false' && v !== 'no' && v !== 'off';
}

/**
 * Multiplexers in the environment, innermost first. The environment cannot tell how they nest, so
 * the one `$TERM` names (`tmux-256color`, `screen.xterm-256color`) is taken as the innermost.
 */
function multiplexers(env: Env, term: string | undefined): readonly Multiplexer[] {
  const found: Multiplexer[] = [];
  if (set(env, 'TMUX') || env['TERM_PROGRAM'] === 'tmux') found.push('tmux');
  if (set(env, 'ZELLIJ') || set(env, 'ZELLIJ_SESSION_NAME')) found.push('zellij');
  // tmux sets TERM=screen* when its terminfo is missing, so screen needs STY or a screen TERM
  // without TMUX.
  if (set(env, 'STY') || (term?.startsWith('screen') === true && !found.includes('tmux'))) found.push('screen');
  const innermost = term?.startsWith('tmux') === true ? 'tmux' : term?.startsWith('screen') === true && set(env, 'STY') ? 'screen' : undefined;
  if (innermost !== undefined && found[0] !== innermost) {
    return [innermost, ...found.filter((m) => m !== innermost)];
  }
  return found;
}

function termColorDepth(term: string | undefined): ColorDepth | undefined {
  if (term === undefined || term === '') return undefined;
  if (/-direct|truecolor|24bit/.test(term)) return 'truecolor';
  if (/256/.test(term)) return '256';
  if (term === 'dumb') return 'mono';
  if (/color|^xterm|^linux|^rxvt|^screen|^tmux|^vt|^ansi|^cygwin/.test(term)) return '16';
  return undefined;
}

/** `COLORFGBG="15;0"` (fg;bg, sometimes fg;default;bg): background index 0–6 or 8 is dark. */
function colorFgBgDark(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const parts = value.split(';');
  const bg = Number.parseInt(parts[parts.length - 1] ?? '', 10);
  if (!Number.isInteger(bg) || bg < 0 || bg > 15) return undefined;
  return bg <= 6 || bg === 8;
}

/**
 * Fingerprints the environment. `io` supplies the env map, TTY state, platform and VT-input state;
 * nothing is read from `process`.
 */
export function fingerprintEnvironment(io: Pick<TermIO, 'env' | 'isTTY' | 'platform' | 'vtInput'>): EnvFingerprint {
  const env = io.env;
  const term = env['TERM'] === '' ? undefined : env['TERM'];
  const platform = io.platform;
  const mux = multiplexers(env, term);
  const isWsl = set(env, 'WSL_DISTRO_NAME') || set(env, 'WSL_INTEROP');
  const isCi = truthy(env['CI']) || CI_VARS.some((name) => set(env, name));
  // Only an explicit TERM=dumb (Emacs shell-mode, some IDE consoles). An unset TERM is common on
  // Windows and in stripped launch environments; the probe finds out whether anything answers.
  const dumb = term === 'dumb';
  const caps: EnvCaps = {
    isTty: io.isTTY,
    isTmux: mux.includes('tmux'),
    isZellij: mux.includes('zellij'),
    isScreen: mux.includes('screen'),
    isSsh: set(env, 'SSH_CONNECTION') || set(env, 'SSH_TTY') || set(env, 'SSH_CLIENT'),
    // mosh sets no variable of its own and answers DA1 like a terminal, so it cannot be detected;
    // SUDOCADE_MOSH=1 is the escape hatch (report 02 §2.4 treats mosh as Tier C).
    isMosh: truthy(env['SUDOCADE_MOSH']),
    // Native Windows always runs behind the console host; WSL inside Windows Terminal goes through
    // ConPTY too (wsl.exe is a console client).
    isConpty: platform === 'win32' || (isWsl && set(env, 'WT_SESSION')),
    vtInput: platform === 'win32' ? io.vtInput : true,
    platform,
    isCi,
    mux,
  };
  const colorterm = /^(truecolor|24bit)$/i.test(env['COLORTERM'] ?? '');
  return {
    caps,
    term,
    dumb,
    // JediTerm before October 2025 prints the `$` of every DECRQM query, and answers none of them in
    // any version (github.com/JetBrains/jediterm, ControlSequence.java, commit 0c4524f297).
    minimalProbe: dumb || (term !== undefined && MINIMAL_PROBE_TERM.test(term)) || isJediTerm(env),
    colorterm,
    termColors: termColorDepth(term),
    darkHint: colorFgBgDark(env['COLORFGBG']),
  };
}

/** True when the probe may run and modes may be set (a TTY, not CI, not `TERM=dumb`). */
export function isInteractive(fp: EnvFingerprint): boolean {
  return passiveReason(fp) === undefined;
}

/** Why a session on this environment stays passive (`isInteractive` is false). */
export type PassiveReason = 'not-a-tty' | 'ci' | 'dumb';

/**
 * Why a session stays passive here (no probe, no modes, nothing written), or undefined when it is
 * interactive. An app that needs a full screen refuses with one plain line on any reason
 * (DEC-22): a passive session would otherwise keep a UI that never draws and never reads a key.
 */
export function passiveReason(fp: EnvFingerprint): PassiveReason | undefined {
  if (!fp.caps.isTty) return 'not-a-tty';
  if (fp.dumb) return 'dumb';
  if (fp.caps.isCi) return 'ci';
  return undefined;
}

/** Sentinel timeout for this environment (synthesis §3.8). */
export function probeTimeoutMs(env: EnvCaps): number {
  return env.isSsh || env.isMosh || env.mux.length > 0 ? PROBE_TIMEOUT_REMOTE_MS : PROBE_TIMEOUT_LOCAL_MS;
}

/** Lone-ESC timeout for the decoder in this environment. */
export function escTimeoutMs(env: EnvCaps): number {
  return env.isSsh || env.isMosh ? ESC_TIMEOUT_REMOTE_MS : ESC_TIMEOUT_LOCAL_MS;
}

const TIERS: readonly Tier[] = ['A', 'B', 'C', 'D'];

/**
 * Overrides from the environment (report 02 recommendation 12):
 * - `SUDOCADE_TIER=A|B|C|D` caps the tier.
 * - `NO_COLOR` (any non-empty value, no-color.org) forces monochrome.
 * - `FORCE_COLOR` (the supports-color convention, which takes precedence over NO_COLOR): `0`/`false`
 *   mono, `1`/`true`/empty 16 colours, `2` 256 colours, `3` truecolor.
 * - `SUDOCADE_FULL_REPAINT=1|0` forces full repaints or cell diffs.
 */
export function overridesFromEnv(env: Env): CapsOverrides {
  let colorDepth: ColorDepth | undefined;
  if (set(env, 'NO_COLOR')) colorDepth = 'mono';
  const force = env['FORCE_COLOR'];
  if (force !== undefined) {
    const v = force.trim().toLowerCase();
    if (v === '0' || v === 'false') colorDepth = 'mono';
    else if (v === '' || v === '1' || v === 'true') colorDepth = '16';
    else if (v === '2') colorDepth = '256';
    else if (v === '3') colorDepth = 'truecolor';
  }
  const tierValue = env['SUDOCADE_TIER']?.trim().toUpperCase();
  const tier = TIERS.find((t) => t === tierValue);
  const repaintValue = env['SUDOCADE_FULL_REPAINT'];
  const repaint = repaintValue === undefined || repaintValue.trim() === '' ? undefined : truthy(repaintValue) ? 'full' : 'diff';
  return {
    ...(tier !== undefined ? { tier } : {}),
    ...(colorDepth !== undefined ? { colorDepth } : {}),
    ...(repaint !== undefined ? { repaint } : {}),
  };
}

/** Merges overrides, later ones winning field by field (undefined fields never clear earlier ones). */
export function mergeOverrides(...layers: readonly (CapsOverrides | undefined)[]): CapsOverrides {
  const out: Record<string, unknown> = {};
  for (const layer of layers) {
    if (layer === undefined) continue;
    for (const [key, value] of Object.entries(layer)) {
      if (value !== undefined) out[key] = value;
    }
  }
  return out as CapsOverrides;
}
