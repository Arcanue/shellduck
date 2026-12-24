/**
 * Built-in TerminalProfiles (contracts/caps.ts): how to recognise each terminal in report 02's
 * matrix, and the facts about it that a probe cannot learn (tofu, sync without a DECRQM reply, a
 * missing COLORTERM, whether DCS/APC queries are safe). Supporting a new terminal means adding a
 * profile, not a code path (decision O11).
 *
 * **Matching precedence.** Environment variables leak: a terminal started from another terminal's
 * shell inherits `TERM_PROGRAM`, `GHOSTTY_RESOURCES_DIR`, `KITTY_WINDOW_ID` and friends, and most
 * terminals only overwrite the variables they set themselves. So every built-in profile ranks the
 * signals the same way and only the strongest one present decides:
 *
 * 1. An XTVERSION reply that some built-in recognises (the terminal answering for itself).
 * 2. A multiplexer's own marker (`TMUX`, `ZELLIJ`, `STY`): the innermost layer is what we talk to.
 * 3. A terminal-specific `$TERM` (`xterm-kitty`, `xterm-ghostty`, `alacritty`, `foot`, `linux`, …):
 *    every terminal sets `TERM`, so it never leaks.
 * 4. A known `TERM_PROGRAM` value (set by Ghostty, iTerm2, Terminal.app, WezTerm, VS Code, Warp, …).
 * 5. Weaker markers (`KITTY_WINDOW_ID`, `WT_SESSION`, `VTE_VERSION`, `KONSOLE_VERSION`, …).
 * 6. DA1/DA2 shapes (Alacritty over SSH: `?6c` with DA2 `>0;…;1c`).
 *
 * A profile that loses at a level returns false even if a weaker signal would have matched it.
 * Multiplexer profiles come first, so inside tmux the identity is 'tmux' (learning the outer
 * terminal needs `tmux display -p '#{client_termtype}'`, a follow-up).
 */

import type { FrameBudgetName, NotificationProtocol, Registry, TerminalIdentity, TerminalProfile, TerminalQuirks } from '../contracts/index.js';
import { isJediTerm, type Env } from './env.js';

/** Kept for callers written before these quirks moved into the TerminalQuirks contract. */
export type ExtendedQuirks = TerminalQuirks;

/** The identity a profile sees while matching (DA2 included; now part of TerminalIdentity). */
export type ProbeIdentity = TerminalIdentity;

/** Which signal a profile matched on (becomes `TerminalIdentity.via`). */
export type MatchSignal = 'xtversion' | 'env' | 'da';

/** A built-in profile: a TerminalProfile plus the hooks identity resolution uses. */
export interface BuiltinTerminalProfile extends TerminalProfile {
  readonly quirks: ExtendedQuirks;
  /** The signal that matched, or undefined when the profile does not match. */
  matchSignal(identity: ProbeIdentity, env: Env): MatchSignal | undefined;
  /** The terminal's version from the environment (`TERM_PROGRAM_VERSION`, `KONSOLE_VERSION`, …). */
  versionFromEnv(env: Env): string | undefined;
}

interface Claim {
  readonly xtversion?: RegExp;
  /**
   * The XTVERSION text names a library several terminals share (xterm.js), so it is ours only
   * together with our `TERM_PROGRAM`.
   */
  readonly sharedXtversion?: boolean;
  readonly strongEnv?: readonly string[];
  /** A marker as good as our own `$TERM`, for a terminal that sets neither that nor `TERM_PROGRAM`. */
  readonly ownEnv?: (env: Env) => boolean;
  readonly term?: RegExp;
  readonly termProgram?: readonly string[];
  readonly envVars?: readonly string[];
  readonly env?: (env: Env) => boolean;
  readonly da?: (identity: ProbeIdentity) => boolean;
  /** Variables holding the version when `TERM_PROGRAM` is not ours. */
  readonly envVersion?: readonly string[];
}

interface ProfileSpec {
  readonly id: string;
  readonly claim: Claim;
  readonly quirks: ExtendedQuirks;
}

const ALL_NOTIFICATIONS: readonly NotificationProtocol[] = ['osc99', 'osc777', 'osc9', 'bel'];
const UNDERLINE_FULL = { styles: true, colors: true } as const;
const GLYPHS_ALL = { braille: true, sextants: true, octants: true } as const;

function gpu(budget: FrameBudgetName = 'gpu'): Pick<ExtendedQuirks, 'gpuTerminal' | 'truecolor' | 'budget'> {
  return { gpuTerminal: true, truecolor: true, budget };
}

/**
 * The built-ins, in match order (first match wins). Facts are from report 02 §2 and §6; each tip is
 * one line `ducky doctor` can show.
 */
const SPECS: readonly ProfileSpec[] = [
  // ── Multiplexers first: they answer DA1 themselves and decide what reaches the outer terminal.
  {
    id: 'tmux',
    claim: { xtversion: /^tmux\b/i, strongEnv: ['TMUX'], term: /^tmux/, termProgram: ['tmux'] },
    quirks: {
      dcsSafe: false,
      apcSafe: false,
      budget: 'mux',
      notifications: ['bel'],
      progress: true,
      clipboard: true,
      tips: [
        'tmux never forwards key-release events, so real-time games use Tier B controls; run ducky outside tmux for Tier A.',
        'Images need `set -g allow-passthrough on`; hyperlinks need `terminal-features` with `hyperlinks`.',
      ],
    },
  },
  {
    id: 'zellij',
    claim: { xtversion: /^zellij\b/i, strongEnv: ['ZELLIJ', 'ZELLIJ_SESSION_NAME'] },
    quirks: {
      dcsSafe: false,
      apcSafe: false,
      budget: 'mux',
      notifications: ['osc777', 'osc9', 'bel'],
      hyperlinks: true,
      clipboard: true,
      tips: ['zellij forwards only the kitty disambiguate flag (no key releases): real-time games use Tier B controls.'],
    },
  },
  {
    id: 'screen',
    claim: { strongEnv: ['STY'], term: /^screen/ },
    quirks: {
      dcsSafe: false,
      apcSafe: false,
      budget: 'slow',
      maxTier: 'C',
      notifications: ['bel'],
      tips: ['GNU screen limits colours to 256 unless `truecolor on` is set, and has no key releases or sync.'],
    },
  },
  // ── Terminals with their own TERM.
  {
    id: 'kitty',
    claim: { xtversion: /^kitty\b/i, term: /^xterm-kitty$/, envVars: ['KITTY_WINDOW_ID', 'KITTY_PID'] },
    quirks: {
      ...gpu(),
      dcsSafe: true,
      apcSafe: true,
      builtinGlyphs: GLYPHS_ALL,
      notifications: ALL_NOTIFICATIONS,
      progress: true,
      hyperlinks: true,
      clipboard: true,
      underline: UNDERLINE_FULL,
      kittyPlaceholders: true,
      expect: { kittyKeyboard: true, sync: true },
    },
  },
  {
    id: 'ghostty',
    claim: { xtversion: /^ghostty\b/i, term: /^xterm-ghostty$/, termProgram: ['ghostty'], envVars: ['GHOSTTY_RESOURCES_DIR', 'GHOSTTY_BIN_DIR'] },
    quirks: {
      ...gpu(),
      dcsSafe: true,
      apcSafe: true,
      builtinGlyphs: GLYPHS_ALL,
      // OSC 99 is parsed but not shown (report 02 §0 #1).
      notifications: ['osc777', 'osc9', 'bel'],
      progress: true,
      hyperlinks: true,
      clipboard: true,
      underline: UNDERLINE_FULL,
      kittyPlaceholders: true,
      expect: { kittyKeyboard: true, sync: true },
      tips: ['On macOS, Option types characters unless `macos-option-as-alt` is set; Shellduck never binds Alt.'],
    },
  },
  {
    id: 'foot',
    claim: { xtversion: /^foot\b/i, term: /^foot(-extra)?$/ },
    quirks: {
      ...gpu(),
      dcsSafe: true,
      apcSafe: false,
      builtinGlyphs: GLYPHS_ALL,
      notifications: ALL_NOTIFICATIONS,
      hyperlinks: true,
      clipboard: true,
      underline: UNDERLINE_FULL,
      expect: { kittyKeyboard: true, sync: true },
    },
  },
  {
    // Built on Alacritty's library: the same DA1 and DA2, and it sets ALACRITTY_WINDOW_ID, always to 0.
    // It has no kitty keyboard, and draws blocks from the font instead of by itself.
    id: 'cosmic-term',
    claim: { env: (env) => env['ALACRITTY_WINDOW_ID'] === '0' && !isSet(env, 'ALACRITTY_SOCKET') },
    quirks: {
      ...gpu(),
      dcsSafe: false,
      apcSafe: false,
      notifications: ['bel'],
      hyperlinks: true,
      underline: UNDERLINE_FULL,
      expect: { kittyKeyboard: false, sync: true },
    },
  },
  {
    id: 'alacritty',
    claim: {
      term: /^alacritty(-direct)?$/,
      envVars: ['ALACRITTY_WINDOW_ID', 'ALACRITTY_SOCKET', 'ALACRITTY_LOG'],
      // Over SSH: DA1 `?6c` together with DA2 `>0;version;1c` (report 02 §6).
      da: (id) => id.da1?.length === 1 && id.da1[0] === 6 && id.da2?.[0] === 0 && id.da2[2] === 1,
    },
    quirks: {
      ...gpu(),
      // Alacritty answers neither XTGETTCAP nor DECRQSS; nothing is gained by risking DCS.
      dcsSafe: false,
      apcSafe: false,
      builtinGlyphs: { braille: false, sextants: true, octants: false },
      notifications: ['bel'],
      hyperlinks: true,
      clipboard: true,
      underline: UNDERLINE_FULL,
      expect: { kittyKeyboard: true, sync: true },
    },
  },
  {
    id: 'linux-console',
    claim: { term: /^linux$/ },
    quirks: {
      dcsSafe: false,
      apcSafe: false,
      budget: 'slow',
      maxTier: 'C',
      mouse: false,
      notifications: ['bel'],
      tips: ['The Linux console has 16 colours and no mouse reporting; turn-based games play best here.'],
    },
  },
  {
    // JediTerm: IntelliJ IDEA, PyCharm, WebStorm, …, Android Studio (github.com/JetBrains/jediterm).
    id: 'jetbrains',
    claim: { ownEnv: isJediTerm },
    quirks: {
      gpuTerminal: false,
      truecolor: true,
      // DCS strings are swallowed unanswered; APC is unknown to it and prints.
      dcsSafe: false,
      apcSafe: false,
      budget: 'noSync',
      notifications: ['bel'],
      hyperlinks: true,
      expect: { kittyKeyboard: false, sync: false },
      tips: ['JetBrains terminals have no key releases (Tier B controls). `/play` opens Shellduck in a window of its own instead.'],
    },
  },
  // ── Terminals named by TERM_PROGRAM.
  {
    id: 'rio',
    claim: { xtversion: /^rio\b/i, term: /^(xterm-)?rio$/, termProgram: ['rio'] },
    quirks: {
      ...gpu(),
      dcsSafe: true,
      apcSafe: true,
      builtinGlyphs: GLYPHS_ALL,
      notifications: ['osc777', 'osc9', 'bel'],
      progress: true,
      hyperlinks: true,
      clipboard: true,
      underline: UNDERLINE_FULL,
      kittyPlaceholders: true,
      itermImages: true,
      expect: { kittyKeyboard: true, sync: true },
    },
  },
  {
    // alacritty_terminal inside the editor; its kitty keyboard protocol is off and has no setting.
    id: 'zed',
    claim: { termProgram: ['zed'] },
    quirks: {
      ...gpu('noSync'),
      dcsSafe: false,
      apcSafe: false,
      // Draws blocks, quadrants and sextants itself (crates/terminal_view/src/terminal_element.rs).
      builtinGlyphs: { braille: false, sextants: true, octants: false },
      notifications: ['bel'],
      hyperlinks: true,
      underline: { styles: true, colors: false },
      expect: { kittyKeyboard: false, sync: true },
      tips: ['The terminal in Zed has no key releases (Tier B controls). `/play` opens Shellduck in a window of its own instead.'],
    },
  },
  {
    // xterm.js 6 without its kitty keyboard option.
    id: 'tabby',
    claim: { xtversion: /^xterm\.js\b/i, sharedXtversion: true, termProgram: ['Tabby'] },
    quirks: {
      ...gpu('noSync'),
      dcsSafe: false,
      apcSafe: false,
      notifications: ['bel'],
      hyperlinks: true,
      underline: UNDERLINE_FULL,
      expect: { kittyKeyboard: false, sync: true },
      tips: ['Tabby has no key releases (Tier B controls). `/play` opens Shellduck in a terminal that has them when one is running.'],
    },
  },
  {
    // xterm.js 5.3: no synchronized output either. Unmaintained since 2023.
    id: 'hyper',
    claim: { xtversion: /^xterm\.js\b/i, sharedXtversion: true, termProgram: ['Hyper'] },
    quirks: {
      gpuTerminal: false,
      truecolor: true,
      budget: 'noSync',
      dcsSafe: false,
      apcSafe: false,
      notifications: ['bel'],
      hyperlinks: true,
      underline: UNDERLINE_FULL,
      expect: { kittyKeyboard: false, sync: false },
      tips: ['Hyper has no key releases or synchronized output (Tier B controls, some tearing). Any terminal under "Terminals" in the README does better.'],
    },
  },
  {
    id: 'wezterm',
    claim: { xtversion: /^wezterm\b/i, term: /^wezterm$/, termProgram: ['WezTerm'], envVars: ['WEZTERM_PANE', 'WEZTERM_EXECUTABLE', 'WEZTERM_UNIX_SOCKET'] },
    quirks: {
      ...gpu(),
      dcsSafe: true,
      apcSafe: true,
      // Octants only in nightlies (report 02 §2.3).
      builtinGlyphs: { braille: true, sextants: true, octants: false },
      notifications: ['osc777', 'osc9', 'bel'],
      hyperlinks: true,
      clipboard: true,
      underline: UNDERLINE_FULL,
      itermImages: true,
      expect: { kittyKeyboard: false, sync: true },
      tips: ['Add `config.enable_kitty_keyboard = true` to your WezTerm config for Tier A controls (key releases).'],
    },
  },
  {
    id: 'iterm2',
    claim: {
      xtversion: /^iTerm2\b/i,
      termProgram: ['iTerm.app'],
      envVars: ['ITERM_SESSION_ID'],
      // LC_TERMINAL survives SSH through AcceptEnv LC_* (report 02 §2.1).
      env: (env) => env['LC_TERMINAL'] === 'iTerm2',
      envVersion: ['LC_TERMINAL_VERSION'],
    },
    quirks: {
      ...gpu(),
      dcsSafe: true,
      apcSafe: true,
      notifications: ['osc9', 'bel'],
      hyperlinks: true,
      // Off until "Applications in terminal may access clipboard" is enabled.
      clipboard: false,
      underline: UNDERLINE_FULL,
      kittyPlaceholders: true,
      itermImages: true,
      expect: { kittyKeyboard: true, sync: true },
      tips: ['Enable Settings › General › Selection › "Applications in terminal may access clipboard" to copy friend codes.'],
    },
  },
  {
    id: 'vscode',
    claim: { xtversion: /^xterm\.js\b/i, termProgram: ['vscode'] },
    quirks: {
      // xterm.js shares the editor's renderer process: keep it at 30 fps (report 02 §6).
      ...gpu('noSync'),
      dcsSafe: false,
      // Images need `terminal.integrated.enableImages` (off by default).
      apcSafe: false,
      notifications: ['bel'],
      hyperlinks: true,
      underline: UNDERLINE_FULL,
      expect: { kittyKeyboard: true, sync: true },
      tips: [
        'Key releases need `terminal.integrated.enableKittyKeyboardProtocol` (on by default in current VS Code; editors built on an older one lack it).',
        'For exact text colours set `terminal.integrated.minimumContrastRatio` to 1 (the default, 4.5, recolours text).',
      ],
    },
  },
  {
    id: 'warp',
    claim: { xtversion: /^warp/i, termProgram: ['WarpTerminal'] },
    quirks: {
      // Answers DECRQM for 2026 and says nothing about any other mode; older versions answered none.
      ...gpu('noSync'),
      dcsSafe: false,
      apcSafe: true,
      notifications: ['bel'],
      expect: { kittyKeyboard: true, sync: true },
      tips: ['Turn on mouse reporting in Warp (Settings › Features › Terminal) to play with the mouse; Shift bypasses it.'],
    },
  },
  {
    id: 'apple-terminal',
    claim: { termProgram: ['Apple_Terminal'] },
    quirks: {
      // Prints DCS queries as text (report 02 §0 #4) and probably mishandles APC.
      dcsSafe: false,
      apcSafe: false,
      gpuTerminal: false,
      printsModeQueries: true,
      // Seen in 2.15 on macOS 27 with its default profile (Clear Dark, SF Mono 12): 5 of 30 pixels.
      blocksLeaveTopGap: true,
      budget: 'appleTerminal',
      notifications: ['bel'],
      expect: { kittyKeyboard: false, sync: false },
      tips: ['Terminal.app has no key-release events (Tier B controls). Ghostty, kitty or iTerm2 give Tier A.'],
    },
  },
  // ── Terminals named by weaker markers.
  {
    id: 'konsole',
    claim: { xtversion: /^konsole\b/i, envVars: ['KONSOLE_VERSION', 'KONSOLE_DBUS_SESSION'], envVersion: ['KONSOLE_VERSION'] },
    quirks: {
      // 2026 is implemented but DECRQM is not, so the allowlist stands in for the reply. Tier A
      // still needs the kitty read-back, which only Konsole ≥ 26.08 passes.
      ...gpu('noSync'),
      dcsSafe: false,
      apcSafe: false,
      notifications: ['osc99', 'osc777', 'bel'],
      progress: true,
      // OSC 8 is off by default.
      hyperlinks: false,
      clipboard: true,
      expect: { kittyKeyboard: true, sync: true },
    },
  },
  {
    id: 'vte',
    claim: { xtversion: /^vte\b/i, envVars: ['VTE_VERSION'], envVersion: ['VTE_VERSION'] },
    quirks: {
      // DEC 2026 is known to VTE but not implemented: expect tearing (report 02 §6).
      gpuTerminal: false,
      truecolor: true,
      dcsSafe: true,
      apcSafe: false,
      budget: 'noSync',
      // Only Fedora's own VTE shows OSC 777; the rest drop it without a word (0.80 and 0.84, asked one by
      // one). As BEL the hub shows the notification itself (hub/windows/linux-notify.ts).
      notifications: ['bel'],
      hyperlinks: true,
      underline: UNDERLINE_FULL,
      expect: { kittyKeyboard: false, sync: false },
      tips: ['GNOME Terminal and other VTE terminals have no key-release events or synchronized output (Tier B).'],
    },
  },
  {
    id: 'windows-terminal',
    claim: { envVars: ['WT_SESSION'] },
    quirks: {
      // Sets no COLORTERM although truecolor works (report 02 §6).
      ...gpu('noSync'),
      dcsSafe: false,
      apcSafe: false,
      fullRepaint: true,
      // 1.25 and later (it sends no XTVERSION, but it answers the kitty query): its ConPTY passes our
      // bytes on instead of drawing them again, it has mode 2026, and it draws block, sextant, octant
      // and braille glyphs itself (seen in 1.25.3131). So it is driven like the other GPU terminals.
      whenKitty: { budget: 'gpu', builtinGlyphs: GLYPHS_ALL, fullRepaint: false },
      notifications: ['bel'],
      progress: true,
      hyperlinks: true,
      clipboard: true,
      underline: UNDERLINE_FULL,
      expect: { kittyKeyboard: true, sync: true },
    },
  },
  {
    id: 'contour',
    claim: { xtversion: /^contour\b/i, term: /^contour/, termProgram: ['contour'] },
    quirks: {
      ...gpu(),
      dcsSafe: true,
      apcSafe: false,
      builtinGlyphs: { braille: true, sextants: true, octants: false },
      notifications: ALL_NOTIFICATIONS,
      expect: { kittyKeyboard: true, sync: true },
    },
  },
  {
    id: 'terminology',
    claim: { xtversion: /^terminology\b/i, termProgram: ['terminology'] },
    quirks: { gpuTerminal: false, dcsSafe: false, apcSafe: false, budget: 'noSync', notifications: ['bel'], expect: { kittyKeyboard: false, sync: false } },
  },
  {
    // urxvt and st set no COLORTERM that says so, but paint 24-bit colour exactly (9.31 and 0.9.2).
    id: 'urxvt',
    claim: { term: /^rxvt-unicode/ },
    quirks: { gpuTerminal: false, truecolor: true, dcsSafe: false, apcSafe: false, budget: 'noSync', notifications: ['bel'], expect: { kittyKeyboard: false, sync: false } },
  },
  {
    id: 'st',
    claim: { term: /^st(-|$)/ },
    quirks: { gpuTerminal: false, truecolor: true, dcsSafe: false, apcSafe: false, budget: 'noSync', notifications: ['bel'], expect: { kittyKeyboard: false, sync: false } },
  },
  {
    id: 'xterm',
    claim: { xtversion: /^xterm\(/i, envVars: ['XTERM_VERSION'], envVersion: ['XTERM_VERSION'] },
    quirks: {
      gpuTerminal: false,
      // TERM=xterm reads as 16 colours, and only some builds answer the RGB query (414 does, Debian's 398
      // does not); both paint 24-bit colour, which xterm has had since before it answered XTVERSION.
      truecolor: true,
      dcsSafe: true,
      apcSafe: false,
      budget: 'noSync',
      notifications: ['bel'],
      expect: { kittyKeyboard: false, sync: false },
    },
  },
  {
    // Native Windows console without Windows Terminal: no TERM, no TERM_PROGRAM, no WT_SESSION.
    id: 'conhost',
    claim: {
      env: (env) =>
        env['OS'] === 'Windows_NT' && !isSet(env, 'WT_SESSION') && !isSet(env, 'TERM_PROGRAM') && !isSet(env, 'TERM') && !isSet(env, 'ConEmuANSI'),
    },
    quirks: {
      dcsSafe: false,
      apcSafe: false,
      budget: 'slow',
      fullRepaint: true,
      maxTier: 'C',
      notifications: ['bel'],
      tips: ['The classic Windows console is Tier C; Windows Terminal gives colour, mouse and key releases.'],
    },
  },
];

function isSet(env: Env, name: string): boolean {
  const v = env[name];
  return v !== undefined && v !== '';
}

/** The recognised values at each level, across every built-in (what makes a signal "decisive"). */
const KNOWN = {
  xtversions: SPECS.flatMap((s) => (s.claim.xtversion !== undefined ? [s.claim.xtversion] : [])),
  ownEnvs: SPECS.flatMap((s) => (s.claim.ownEnv !== undefined ? [s.claim.ownEnv] : [])),
  terms: SPECS.flatMap((s) => (s.claim.term !== undefined ? [s.claim.term] : [])),
  termPrograms: new Set(SPECS.flatMap((s) => s.claim.termProgram ?? [])),
};

function claimSignal(claim: Claim, identity: ProbeIdentity, env: Env): MatchSignal | undefined {
  const xt = identity.xtversion;
  if (xt !== undefined && xt !== '' && KNOWN.xtversions.some((r) => r.test(xt))) {
    if (claim.xtversion?.test(xt) !== true) return undefined;
    return claim.sharedXtversion === true && claim.termProgram?.includes(env['TERM_PROGRAM'] ?? '') !== true ? undefined : 'xtversion';
  }
  if (claim.strongEnv?.some((v) => isSet(env, v)) === true) return 'env';
  if (KNOWN.ownEnvs.some((f) => f(env))) return claim.ownEnv?.(env) === true ? 'env' : undefined;
  const term = env['TERM'] !== undefined && env['TERM'] !== '' ? env['TERM'] : identity.term;
  if (term !== undefined && KNOWN.terms.some((r) => r.test(term))) {
    return claim.term?.test(term) === true ? 'env' : undefined;
  }
  const program = env['TERM_PROGRAM'];
  if (program !== undefined && KNOWN.termPrograms.has(program)) {
    return claim.termProgram?.includes(program) === true ? 'env' : undefined;
  }
  if (claim.envVars?.some((v) => isSet(env, v)) === true) return 'env';
  if (claim.env?.(env) === true) return 'env';
  if (claim.da?.(identity) === true) return 'da';
  return undefined;
}

function makeProfile(spec: ProfileSpec): BuiltinTerminalProfile {
  const { claim } = spec;
  return Object.freeze({
    id: spec.id,
    quirks: Object.freeze(spec.quirks),
    matches: (identity: TerminalIdentity, env: Env) => claimSignal(claim, identity, env) !== undefined,
    matchSignal: (identity: ProbeIdentity, env: Env) => claimSignal(claim, identity, env),
    versionFromEnv(env: Env): string | undefined {
      const program = env['TERM_PROGRAM'];
      if (program !== undefined && claim.termProgram?.includes(program) === true && isSet(env, 'TERM_PROGRAM_VERSION')) {
        return env['TERM_PROGRAM_VERSION'];
      }
      const name = claim.envVersion?.find((v) => isSet(env, v));
      return name === undefined ? undefined : env[name];
    },
  });
}

/** The built-in profiles, in match order. */
export const BUILTIN_TERMINAL_PROFILES: readonly BuiltinTerminalProfile[] = Object.freeze(SPECS.map(makeProfile));

/** Registers every built-in profile (in match order); returns a function that removes them all. */
export function registerBuiltinTerminalProfiles(registry: Registry<TerminalProfile>): () => void {
  const removers = BUILTIN_TERMINAL_PROFILES.map((p) => registry.register(p));
  return () => {
    for (const remove of removers) remove();
  };
}

function isBuiltin(profile: TerminalProfile): profile is BuiltinTerminalProfile {
  return typeof (profile as Partial<BuiltinTerminalProfile>).matchSignal === 'function';
}

/** A profile's quirks with the extended fields (absent fields stay undefined). */
export function extendedQuirks(profile: TerminalProfile | undefined): ExtendedQuirks {
  return profile?.quirks ?? {};
}

/** Splits an XTVERSION reply into name and version: `kitty(0.51.1)`, `ghostty 1.4.0`, `tmux 3.8a`. */
export function parseXtversion(text: string): { readonly name: string; readonly version?: string } {
  const m = /^\s*([^\s(]+)(?:\s*\(([^)]*)\)|\s+(\S+))?/.exec(text);
  if (m === null) return { name: text.trim() };
  const version = m[2] ?? m[3];
  return version !== undefined && version !== '' ? { name: m[1] ?? '', version } : { name: m[1] ?? '' };
}

/** Raw identity facts before a profile has named the terminal. */
export interface RawIdentity {
  readonly xtversion?: string | undefined;
  readonly da1?: readonly number[] | undefined;
  readonly da2?: readonly number[] | undefined;
  readonly term?: string | undefined;
}

/** A resolved identity and the profile that produced it. */
export interface IdentityMatch {
  readonly identity: TerminalIdentity;
  readonly profile: TerminalProfile | undefined;
}

/**
 * Names the terminal: the first profile in `profiles` whose `matches()` is true wins (contract).
 * `via` comes from the built-ins' own signal ranking; for plugin profiles it is approximated from
 * what was available (XTVERSION, otherwise DA when the profile matches without any environment).
 */
export function resolveIdentity(raw: RawIdentity, env: Env, profiles: readonly TerminalProfile[] = BUILTIN_TERMINAL_PROFILES): IdentityMatch {
  const probe: ProbeIdentity = {
    name: 'unknown',
    via: 'none',
    ...(raw.xtversion !== undefined ? { xtversion: raw.xtversion } : {}),
    ...(raw.da1 !== undefined ? { da1: raw.da1 } : {}),
    ...(raw.da2 !== undefined ? { da2: raw.da2 } : {}),
    ...(raw.term !== undefined ? { term: raw.term } : {}),
  };
  const profile = profiles.find((p) => p.matches(probe, env));
  let via: TerminalIdentity['via'] = 'none';
  let version: string | undefined;
  if (profile !== undefined) {
    if (isBuiltin(profile)) {
      via = profile.matchSignal(probe, env) ?? 'env';
    } else if (raw.xtversion !== undefined) {
      via = 'xtversion';
    } else {
      const withoutEnv: ProbeIdentity = { ...probe };
      delete (withoutEnv as { term?: string }).term;
      via = profile.matches(withoutEnv, {}) ? 'da' : 'env';
    }
    if (via === 'xtversion' && raw.xtversion !== undefined) version = parseXtversion(raw.xtversion).version;
    if (version === undefined && isBuiltin(profile)) version = profile.versionFromEnv(env);
  }
  const identity: TerminalIdentity = {
    name: profile?.id ?? 'unknown',
    via,
    ...(version !== undefined ? { version } : {}),
    ...(raw.xtversion !== undefined ? { xtversion: raw.xtversion } : {}),
    ...(raw.da1 !== undefined ? { da1: raw.da1 } : {}),
    ...(raw.term !== undefined ? { term: raw.term } : {}),
  };
  return { identity, profile };
}
