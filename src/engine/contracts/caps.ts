/**
 * Terminal capabilities: what the startup probe found (report 02 §3) and the tier summary built
 * from it (report 02 §4, synthesis §3.8).
 *
 * The engine reads the individual axes (colour, keyboard, mouse, sync, Unicode, graphics, budget).
 * The tier is only a summary for players and presets: a Tier A terminal inside tmux keeps truecolor
 * but loses release events, and the axes say so even though the tier drops to B.
 *
 * Detection rules the probe follows (owned by `src/engine/term`):
 * - DA1 (`CSI c`) is the sentinel sent last; once it answers, every earlier query has answered or is
 *   unsupported.
 * - A missing DECRQM reply means **unknown**, never "no" (Terminal.app, Konsole, Warp, zellij).
 * - DCS and APC queries are never sent to Terminal.app, conhost, GNU screen or `TERM=linux`.
 * - Kitty keyboard flags are pushed and then read back: the read-back is what the terminal honours.
 * - What a probe cannot learn (tofu, sync that works without a DECRQM reply, a missing COLORTERM)
 *   comes from TerminalProfiles: data entries in a registry, so supporting a new terminal is a new
 *   profile rather than a code change (decision O11).
 */

import type { ColorDepth } from './color.js';
import type { Size } from './geometry.js';
import type { GlyphTier, PixelMode } from './glyph.js';

/**
 * Terminal tier (synthesis §3.8):
 * - **A** truecolor, key-release events, SGR mouse with motion, DEC 2026 sync (Ghostty, kitty, foot,
 *   iTerm2 ≥3.5.5, Windows Terminal ≥1.25, Konsole ≥26.08, VS Code, Alacritty when probed).
 * - **B** 256 or 24-bit colour and SGR mouse, but keys are press/repeat only (Terminal.app, VTE,
 *   WezTerm by default, anything inside tmux or zellij). Holds are inferred from autorepeat.
 * - **C** 16/256 colours, mouse maybe, no sync guarantee, weak Unicode (old xterm, unknown terminals
 *   over SSH, conhost, mosh, the Linux console).
 * - **D** not a TTY, `TERM=dumb`, or no reply at all: CLI output and turn-based games only.
 */
export type Tier = 'A' | 'B' | 'C' | 'D';

/** Tri-state for things a terminal may support but cannot always be asked about. */
export type Support = 'yes' | 'no' | 'unknown';

/** Terminal multiplexers that sit between us and the real terminal. */
export type Multiplexer = 'tmux' | 'zellij' | 'screen';

/** Desktop-notification escape sequences, in preference order for the notification ladder. */
export type NotificationProtocol = 'osc99' | 'osc777' | 'osc9' | 'bel';

/** Where a capability record came from. */
export type CapsSource = 'probe' | 'cache' | 'env' | 'override' | 'default';

/** Who the terminal is. Names are normalized ids so allowlists and caches can key on them. */
export interface TerminalIdentity {
  /**
   * Normalized id: 'ghostty', 'kitty', 'iterm2', 'apple-terminal', 'wezterm', 'alacritty', 'foot',
   * 'konsole', 'vte', 'windows-terminal', 'conhost', 'warp', 'vscode' (and the editors built on it),
   * 'rio', 'tabby', 'hyper', 'zed', 'jetbrains', 'xterm', 'linux-console', or 'unknown'. Inside a multiplexer this is the outer terminal when it could be learned.
   */
  readonly name: string;
  /** Version string as reported (XTVERSION or TERM_PROGRAM_VERSION), if any. */
  readonly version?: string;
  /** How the identity was learned. Environment fingerprints are lost over SSH (report 02 §2.4). */
  readonly via: 'xtversion' | 'env' | 'da' | 'none';
  /** Raw XTVERSION reply, for `sudocade doctor` and bug reports. */
  readonly xtversion?: string;
  /** Raw DA1 attributes (`CSI ? 62;22;52 c` → [62, 22, 52]); 4 means sixel. */
  readonly da1?: readonly number[];
  /**
   * Raw DA2 parameters (`CSI > 0;10;1 c` → [0, 10, 1]). Some terminals can only be told apart by
   * their DA1 and DA2 shapes (Alacritty over SSH: DA1 `?6` plus DA2 `>0;v;1`).
   */
  readonly da2?: readonly number[];
  /** `$TERM` at startup. */
  readonly term?: string;
}

/** Keyboard protocol support (kitty keyboard protocol, report 02 §3.3). */
export interface KeyboardCaps {
  /** The terminal answered `CSI ? u`, so the kitty protocol can be pushed. */
  readonly kitty: boolean;
  /**
   * Flags the terminal honours in **game mode** (KITTY_FLAGS_GAME pushed, then read back with
   * `CSI ? u`; refreshed on the alternate screen); 0 = legacy keys. Read-backs after switching to
   * text mode do not change it: caps describe what games get.
   */
  readonly flags: number;
  /**
   * Press, repeat **and release** for every key: kitty flags 2 (event types) and 8 (all keys)
   * honoured, or win32-input-mode in use where the kitty protocol is missing.
   */
  readonly releaseEvents: boolean;
  /** Flag 4 honoured: events carry the base-layout key, so WASD binds by position on AZERTY. */
  readonly baseLayoutKeys: boolean;
  /**
   * win32-input-mode (9001) is available: Windows Terminal before 1.25 and ConPTY hosts send key down
   * and key up through it, so it stands in for the kitty protocol there (decision O6).
   */
  readonly win32Input: boolean;
}

/** Mouse reporting support. SGR press and release work in every GUI terminal (report 02 §0 #3). */
export interface MouseCaps {
  /** SGR extended coordinates (1006) with press and release. */
  readonly sgr: boolean;
  /** Any-motion tracking (1003) for hover. */
  readonly motion: boolean;
  /** Pixel coordinates (1016), only when confirmed by DECRQM **and** the cell size is known. */
  readonly pixels: boolean;
}

/** Image protocols. Optional Tier A enhancements; cells are always the fallback. */
export interface GraphicsCaps {
  /** Kitty graphics protocol answered the `a=q` query. */
  readonly kitty: boolean;
  /** Kitty Unicode placeholders (images that lay out as text). */
  readonly kittyPlaceholders: boolean;
  /** Sixel (DA1 attribute 4). */
  readonly sixel: boolean;
  /** iTerm2 inline images (OSC 1337). */
  readonly iterm: boolean;
  /** File / shared-memory transfer is usable: the terminal is on this machine (not over SSH). */
  readonly localTransfer: boolean;
}

/** Underline extensions (`4:3` curly, `58` colour); old terminals misread colon sub-parameters. */
export interface UnderlineCaps {
  /** Styled underlines (double, curly, dotted, dashed) render. Otherwise they degrade to single. */
  readonly styles: boolean;
  /** Underline colour (SGR 58) renders. Otherwise it is omitted. */
  readonly colors: boolean;
}

/** Unicode width findings from the CPR probe (report 02 §3.3) plus the drawing allowlist. */
export interface UnicodeCaps {
  /** East-Asian-Ambiguous glyphs (`▀ ─ ● →`) take two cells: borders go ASCII, pixels go 'cell'. */
  readonly ambiguousWide: boolean;
  /** Emoji such as U+1F986 take two cells (as string-width assumes). */
  readonly emojiWide: boolean;
  /** VS16 sequences (`❤️`) take two cells. */
  readonly vs16Wide: boolean;
  /** ZWJ sequences render as one glyph of the expected width. */
  readonly zwjJoined: boolean;
  /** Grapheme clustering mode 2027 is on. */
  readonly graphemeClustering: boolean;
  /** Braille U+2800–28FF draws correctly (allowlist; tofu cannot be probed). */
  readonly braille: boolean;
  /** Sextants U+1FB00–1FB3B draw correctly (allowlist). */
  readonly sextants: boolean;
  /** Octants U+1CD00–1CDE5 draw correctly (allowlist). */
  readonly octants: boolean;
  /**
   * Block glyphs (U+2580–259F) stop short of the top of their cell, because the terminal takes them
   * from its font. The presenter then sends `▀` as `▄` with the colours swapped, and `█` as a space on
   * the glyph's colour, so pictures have no gaps between rows.
   */
  readonly blocksLeaveTopGap?: boolean;
}

/** Facts about the environment the terminal runs in. */
export interface EnvCaps {
  /** stdin and stdout are both TTYs. */
  readonly isTty: boolean;
  /** Running inside tmux (no release events; graphics need passthrough). */
  readonly isTmux: boolean;
  /** Running inside zellij. */
  readonly isZellij: boolean;
  /** Running inside GNU screen. */
  readonly isScreen: boolean;
  /** Over SSH (`SSH_CONNECTION`/`SSH_TTY`): longer probe timeouts, remote budgets, hub runs inline. */
  readonly isSsh: boolean;
  /** Over mosh (treated as Tier C: no kitty keyboard, no sync, frames are dropped by mosh). */
  readonly isMosh: boolean;
  /**
   * Windows ConPTY sits between us and the terminal. It re-renders its own buffer, and cell diffs can
   * leave stale fragments there, so the presenter defaults to full repaints (report 01 §3.3, decision
   * O6; `CapsOverrides.repaint` overrides it).
   */
  readonly isConpty: boolean;
  /**
   * stdin carries the terminal's own VT input sequences. Always true on POSIX. On Windows it is true
   * only when the console is in VT input mode (ENABLE_VIRTUAL_TERMINAL_INPUT); libuv's translated raw
   * mode turns key records into a few legacy sequences and drops mouse, focus, paste and kitty
   * reports, so the caps must then say no mouse and no release events (report 02 §7 #10).
   */
  readonly vtInput: boolean;
  /** `process.platform` ('darwin', 'linux', 'win32', …). */
  readonly platform: string;
  /** Running in CI (never probe, never enable modes). */
  readonly isCi: boolean;
  /** Multiplexers from innermost to outermost. */
  readonly mux: readonly Multiplexer[];
}

/** Default colours and palette, for theme matching and 16-colour fitting. */
export interface PaletteCaps {
  /** Default foreground as 0xRRGGBB (OSC 10), when the terminal answered. */
  readonly defaultFg?: number;
  /** Default background as 0xRRGGBB (OSC 11), when the terminal answered. */
  readonly defaultBg?: number;
  /** Dark background (from OSC 11 luminance, mode 2031 reports, or a dark-by-default guess). */
  readonly dark: boolean;
  /** The 16 theme colours as 0xRRGGBB (OSC 4), when read. */
  readonly ansi16?: readonly number[];
}

/**
 * Frame budget for presenting: a starting point the adaptive ladder tunes (report 02 §4.3,
 * synthesis §3.8).
 */
export interface FrameBudget {
  /** Default render rate for animated content. */
  readonly fps: number;
  /** Highest rate the ladder may climb to (60 only on local GPU terminals). */
  readonly maxFps: number;
  /**
   * Bytes a frame may carry at `fps`. Several larger frames in a row are pressure for the quality
   * ladder even when the terminal keeps up; at a slower rung a frame may carry proportionally more
   * (loop/ladder.ts `frameTarget`).
   */
  readonly bytesPerFrame: number;
  /** Bytes per frame that are pressure at every frame rate. */
  readonly hardCapBytes: number;
}

/** Budget presets by context. `term/` picks one from the caps; the ladder adjusts from there. */
export const FRAME_BUDGETS = Object.freeze({
  /** Local GPU terminals: Ghostty, kitty, WezTerm, foot, Alacritty, iTerm2. */
  gpu: { fps: 30, maxFps: 60, bytesPerFrame: 64 * 1024, hardCapBytes: 200 * 1024 },
  /** No or unreliable sync, or a shared renderer: VS Code, Warp, Windows Terminal, Konsole, VTE. */
  noSync: { fps: 30, maxFps: 30, bytesPerFrame: 48 * 1024, hardCapBytes: 120 * 1024 },
  /** Terminal.app (unmeasured parser; 20 fps if slow). */
  appleTerminal: { fps: 30, maxFps: 30, bytesPerFrame: 32 * 1024, hardCapBytes: 80 * 1024 },
  /** Inside tmux or zellij: every frame is drawn twice and gains a frame of latency. */
  mux: { fps: 30, maxFps: 30, bytesPerFrame: 32 * 1024, hardCapBytes: 64 * 1024 },
  /** Over SSH: 15–20 fps at 8–16 KB. */
  ssh: { fps: 20, maxFps: 20, bytesPerFrame: 16 * 1024, hardCapBytes: 32 * 1024 },
  /** conhost, the Linux console, GNU screen, mosh: 10–15 fps at 8 KB. */
  slow: { fps: 15, maxFps: 15, bytesPerFrame: 8 * 1024, hardCapBytes: 16 * 1024 },
  /**
   * Hub idle with an attract preview: ≤15 fps and ≤4 KB (only the preview region changes). An
   * unfocused or hidden hub has no budget of its own (DEC-13): it pauses the preview and draws only
   * when something changes. src/hub/game-host.preview-budget.test.ts holds every engine game's
   * preview to this budget.
   */
  hubIdle: { fps: 15, maxFps: 15, bytesPerFrame: 4 * 1024, hardCapBytes: 16 * 1024 },
} satisfies Record<string, FrameBudget>);

/** How the capability record was produced. */
export interface ProbeInfo {
  readonly source: CapsSource;
  /** The DA1 sentinel came back (false means Tier D-safe defaults). */
  readonly answered: boolean;
  /** Time from the first query to the sentinel (or the timeout). */
  readonly durationMs: number;
  /** Timeout used: 250 ms locally, 1500 ms over SSH or through a multiplexer. */
  readonly timeoutMs: number;
  /** DCS queries are safe to send (never on Terminal.app, conhost, screen, `TERM=linux`). */
  readonly dcsSafe: boolean;
  /** APC queries (kitty graphics) are safe to send. */
  readonly apcSafe: boolean;
}

/** Everything the engine knows about the terminal. Immutable; a late reply produces a new record. */
export interface TerminalCaps {
  readonly terminal: TerminalIdentity;
  /** Colours the terminal shows; the presenter quantizes to this. */
  readonly colorDepth: ColorDepth;
  readonly palette: PaletteCaps;
  readonly keyboard: KeyboardCaps;
  readonly mouse: MouseCaps;
  /** Focus reports (1004): pause on blur, clear held keys. */
  readonly focusEvents: boolean;
  /** Bracketed paste (2004). */
  readonly bracketedPaste: boolean;
  /** Synchronized output (DEC 2026). Unknown is treated as "wrap anyway" (it is harmless). */
  readonly syncOutput: Support;
  /** In-band resize reports with pixel sizes (2048). */
  readonly inBandResize: boolean;
  /** Colour-scheme change reports (2031). */
  readonly themeReports: boolean;
  /** Visibility reports (2033): the hub sleeps while hidden. */
  readonly visibilityReports: boolean;
  readonly graphics: GraphicsCaps;
  /** OSC 8 hyperlinks render. */
  readonly hyperlinks: boolean;
  readonly underline: UnderlineCaps;
  /** Supported notification sequences, best first. Always ends with 'bel'. */
  readonly notifications: readonly NotificationProtocol[];
  /** OSC 9;4 progress (allowlist only: elsewhere it shows as a notification). */
  readonly progress: boolean;
  /** OSC 52 clipboard **write** works (we never read the clipboard). */
  readonly clipboard: boolean;
  readonly unicode: UnicodeCaps;
  /** Highest safe glyph tier (see `deriveGlyphTier`). */
  readonly glyphTier: GlyphTier;
  /** Pixel modes that render correctly, coarsest first (see `availablePixelModes`). */
  readonly pixelModes: readonly PixelMode[];
  readonly env: EnvCaps;
  /**
   * Cell size in pixels (CSI 16 t, or 14 t ÷ grid, or a 2048 resize report), needed for 1016 and
   * aspect correction. Re-derived on every resize, since a font zoom changes it without changing the
   * cell count; a new record goes out through `TerminalSession.onCaps`.
   */
  readonly cellPx?: Size;
  /** Starting frame budget for this terminal. */
  readonly budget: FrameBudget;
  /**
   * How the presenter must paint: 'full' repaints every row each frame (ConPTY, where diffs leave
   * stale fragments; a profile's `fullRepaint` quirk; `CapsOverrides.repaint`, `SUDOCADE_FULL_REPAINT`),
   * 'diff' sends changed cells only. Absent means 'diff' (records built before this field existed).
   */
  readonly repaint?: 'diff' | 'full';
  readonly probe: ProbeInfo;
  /** Summary tier (see `deriveTier`), after any user override. */
  readonly tier: Tier;
}

/** The facts the tier depends on. */
export interface TierInputs {
  /** stdin and stdout are TTYs. */
  readonly isTty: boolean;
  /** The DA1 sentinel answered. */
  readonly answered: boolean;
  /** `TERM` is `dumb` (or the user forced minimal output). */
  readonly dumb: boolean;
  readonly colorDepth: ColorDepth;
  /** Key release events are honoured (kitty flags 2 and 8, or win32-input-mode). */
  readonly releaseEvents: boolean;
  /** SGR mouse (1006), and stdin delivers it (false when Windows input is not in VT mode). */
  readonly mouseSgr: boolean;
  /** Any-motion mouse (1003). */
  readonly mouseMotion: boolean;
  readonly syncOutput: Support;
  /**
   * The terminal is on the GPU-terminal allowlist kept in `term/`. It stands in for a sync reply
   * where DECRQM goes unanswered although 2026 works (Konsole ≥26.08).
   */
  readonly gpuTerminal: boolean;
}

/**
 * The tier rule (report 02 §4):
 * - **D** when there is no TTY, no DA1 reply, or `TERM=dumb`.
 * - **A** when truecolor + release events + SGR mouse with motion + sync (a 'yes' reply, or an
 *   'unknown' reply from an allowlisted GPU terminal).
 * - **B** when 256 or 24-bit colour + SGR mouse (whatever else is missing, usually release events).
 * - **C** otherwise.
 */
export function deriveTier(i: TierInputs): Tier {
  if (!i.isTty || !i.answered || i.dumb) return 'D';
  const sync = i.syncOutput === 'yes' || (i.syncOutput === 'unknown' && i.gpuTerminal);
  if (i.colorDepth === 'truecolor' && i.releaseEvents && i.mouseSgr && i.mouseMotion && sync) return 'A';
  if ((i.colorDepth === 'truecolor' || i.colorDepth === '256') && i.mouseSgr) return 'B';
  return 'C';
}

const TIER_RANK: Readonly<Record<Tier, number>> = { A: 3, B: 2, C: 1, D: 0 };

/** True when a terminal of tier `have` meets a game's `need` (A > B > C > D). */
export function meetsTier(have: Tier, need: Tier): boolean {
  return TIER_RANK[have] >= TIER_RANK[need];
}

/**
 * The lower of two tiers (a user override can only lower what the terminal supports). Not to be
 * confused with `GameMeta.minTier`, the tier a game needs.
 */
export function lowerTier(a: Tier, b: Tier): Tier {
  return TIER_RANK[a] <= TIER_RANK[b] ? a : b;
}

/** The facts the glyph tier depends on. */
export interface GlyphTierInputs {
  readonly tier: Tier;
  readonly ambiguousWide: boolean;
  /** The terminal draws braille or sextants itself (G2 allowlist). */
  readonly extendedBlocks: boolean;
  /** Emoji, VS16 and ZWJ all measured at their expected widths. */
  readonly emojiReliable: boolean;
}

/**
 * The glyph tier rule (report 02 §5): G0 on Tier D or in ambiguous-wide mode (box drawing and half
 * blocks would be two cells wide); G1 otherwise; G2 with built-in extended block drawing; G3 when
 * emoji widths are also reliable.
 */
export function deriveGlyphTier(i: GlyphTierInputs): GlyphTier {
  if (i.tier === 'D' || i.ambiguousWide) return 0;
  if (!i.extendedBlocks) return 1;
  return i.emojiReliable ? 3 : 2;
}

/**
 * Pixel modes a terminal renders correctly, coarsest first. 'cell' always works; the half-block
 * family needs G1 and narrow ambiguous glyphs; sextants and octants need G2 **and** the terminal's
 * own drawing of that block, so a user who caps glyphs at G1 never gets them.
 */
export function availablePixelModes(glyphTier: GlyphTier, unicode: Pick<UnicodeCaps, 'ambiguousWide' | 'sextants' | 'octants'>): readonly PixelMode[] {
  const modes: PixelMode[] = ['cell'];
  if (glyphTier < 1 || unicode.ambiguousWide) return modes;
  modes.push('half', 'quadrant');
  if (glyphTier < 2) return modes;
  if (unicode.sextants) modes.push('sextant');
  if (unicode.octants) modes.push('octant');
  return modes;
}

// ─── Terminal profiles ───────────────────────────────────────────────────────────────────────────

/** The name of a FRAME_BUDGETS preset. */
export type FrameBudgetName = keyof typeof FRAME_BUDGETS;

/**
 * Facts about a terminal that probing cannot learn or must not try (report 02 §2, §6). Every field is
 * optional: a profile lists only what differs from what the probe and the environment say.
 */
export interface TerminalQuirks {
  /**
   * Prints a letter for every DECRQM query (`CSI ? n $ p`) and answers none, so none is sent
   * (Terminal.app 2.15 shows a `p` for each).
   */
  readonly printsModeQueries?: boolean;
  /** DCS queries are safe (false for Terminal.app, conhost, screen, `TERM=linux`: they print them). */
  readonly dcsSafe?: boolean;
  /** APC queries (kitty graphics) are safe. */
  readonly apcSafe?: boolean;
  /** Synchronized output works although DECRQM goes unanswered (stands in for a sync reply). */
  readonly gpuTerminal?: boolean;
  /** Truecolor works although `COLORTERM` is not set (Windows Terminal). */
  readonly truecolor?: boolean;
  /** Blocks the terminal draws itself (tofu cannot be probed, so these are allowlisted). */
  readonly builtinGlyphs?: { readonly braille?: boolean; readonly sextants?: boolean; readonly octants?: boolean };
  /** Its font's block glyphs leave a gap at the top of the cell (`UnicodeCaps.blocksLeaveTopGap`). */
  readonly blocksLeaveTopGap?: boolean;
  /** Starting budget preset. */
  readonly budget?: FrameBudgetName;
  /** Needs full repaints instead of cell diffs. */
  readonly fullRepaint?: boolean;
  /**
   * Quirks that replace the ones above once the terminal answered the kitty keyboard query: for a
   * terminal that names no version anywhere, that reply is how a current one is told from an old one
   * (Windows Terminal: 1.25 brought the protocol).
   */
  readonly whenKitty?: Pick<TerminalQuirks, 'budget' | 'builtinGlyphs' | 'fullRepaint'>;
  /** Notification sequences that display, best first. */
  readonly notifications?: readonly NotificationProtocol[];
  /** OSC 9;4 progress is understood (and not shown as a notification). */
  readonly progress?: boolean;
  /** One-line fix-it tips `sudocade doctor` shows ("Set enable_kitty_keyboard = true for Tier A controls"). */
  readonly tips?: readonly string[];
  /** OSC 8 hyperlinks render (and are on by default). */
  readonly hyperlinks?: boolean;
  /** OSC 52 clipboard writes work without the user changing a setting. */
  readonly clipboard?: boolean;
  /** Styled (curly, dotted) underlines and underline colour (SGR 58) render. */
  readonly underline?: { readonly styles: boolean; readonly colors: boolean };
  /** Kitty graphics Unicode placeholders work (kitty, Ghostty, iTerm2 3.7.10). */
  readonly kittyPlaceholders?: boolean;
  /** iTerm2 inline images (OSC 1337). */
  readonly itermImages?: boolean;
  /** False when the terminal has no xterm mouse reporting at all (the Linux console uses gpm). */
  readonly mouse?: boolean;
  /**
   * Highest tier the terminal can reach whatever it answers (screen, conhost, the Linux console:
   * 'C'). A console that answers DA1 is Tier C by `deriveTier`, capped here; only one that does not
   * answer is Tier D.
   */
  readonly maxTier?: Tier;
  /**
   * What an environment-only estimate (no probe: `sudocade doctor --json` off a TTY, CI) may assume
   * about the terminal this profile names.
   */
  readonly expect?: { readonly kittyKeyboard?: boolean; readonly sync?: boolean };
}

/**
 * A terminal adapter: how to recognise one terminal and what to assume about it. `term/` ships the
 * built-in profiles (Ghostty, kitty, iTerm2, Terminal.app, WezTerm, Alacritty, foot, Konsole, VTE,
 * Windows Terminal, conhost, Warp, VS Code, tmux, zellij, screen) in a registry (registry.ts), and the
 * first registered profile that matches wins. Window opening and focusing for the hub (report 07) are
 * a separate adapter outside the engine.
 */
export interface TerminalProfile {
  /** The normalized id the profile assigns (`TerminalIdentity.name`), e.g. 'ghostty'. */
  readonly id: string;
  /**
   * True when this profile describes the terminal. Called with the raw identity (XTVERSION text, DA1,
   * `$TERM`; `name` may still be 'unknown') and the environment (`TERM_PROGRAM`, `WT_SESSION`, …).
   */
  matches(identity: TerminalIdentity, env: Readonly<Record<string, string | undefined>>): boolean;
  readonly quirks: TerminalQuirks;
}
