/**
 * From probe facts to TerminalCaps (report 02 §3.5, §4): the one place every capability axis is
 * decided. Pure, so the same rules apply to a fresh probe, a cached record and an environment-only
 * estimate, and every terminal in report 02 can be checked from recorded replies.
 *
 * Rules worth knowing:
 * - A missing DECRQM reply is "unknown", never "no" (report 02 §3.1 #5). Harmless modes (SGR mouse,
 *   motion, focus, paste, sync) are used anyway; risky ones (1016 pixels, 2031, 2033, 2048) need a
 *   positive reply.
 * - Key releases need the kitty read-back with flags 2 and 8 honoured (or win32-input-mode). Before
 *   anything was read back, a terminal that answered the kitty query is predicted to honour all
 *   game flags, except inside zellij, which forwards only flag 1 (report 02 §0 #2).
 * - Everything typed by the user arrives on stdin, so on Windows without VT input (`vtInput`) there
 *   is no mouse, focus, paste or kitty input whatever the terminal could do.
 * - The tier is a summary (contracts/caps.ts `deriveTier`). When something caps it (a user
 *   override, mosh, a profile's `maxTier`), the axes are lowered to match, so a forced Tier B
 *   really plays with Tier B controls.
 */

import {
  FRAME_BUDGETS,
  KITTY_FLAGS_GAME,
  KittyFlags,
  availablePixelModes,
  deriveGlyphTier,
  deriveTier,
  lowerTier,
  meetsTier,
} from '../contracts/index.js';
import type {
  CapsOverrides,
  CapsSource,
  ColorDepth,
  FrameBudget,
  FrameBudgetName,
  GlyphTier,
  GraphicsCaps,
  KeyboardCaps,
  MouseCaps,
  NotificationProtocol,
  Size,
  TerminalCaps,
  TerminalIdentity,
  TerminalProfile,
  TerminalQuirks,
  Tier,
  UnicodeCaps,
} from '../contracts/index.js';
import type { EnvFingerprint } from './env.js';
import { WIN32_INPUT_MODE, luminance, modeSupport, type ProbeFacts } from './probe.js';
import { extendedQuirks, type ExtendedQuirks } from './profiles.js';

/** Everything the caps depend on. */
export interface DeriveInput {
  readonly env: EnvFingerprint;
  readonly facts: ProbeFacts;
  readonly identity: TerminalIdentity;
  readonly profile: TerminalProfile | undefined;
  readonly overrides: CapsOverrides;
  /** Current size in cells (turns a text-area pixel size into a cell size). */
  readonly size: Size;
  readonly source: CapsSource;
  /**
   * Treat the terminal as answering although nothing was asked (environment-only estimates for a
   * TTY whose terminal a profile recognised). `probe.answered` still reports false.
   */
  readonly assumeAnswered?: boolean;
}

/** The profile's quirks, with its `whenKitty` ones on top when the terminal answered the kitty query. */
function quirksFor(profile: TerminalProfile | undefined, kittyAnswered: boolean): ExtendedQuirks {
  const quirks = extendedQuirks(profile);
  return kittyAnswered && quirks.whenKitty !== undefined ? { ...quirks, ...quirks.whenKitty } : quirks;
}

const GAME_RELEASE_BITS = KittyFlags.EventTypes | KittyFlags.AllKeysAsEscapes;

const COLOR_RANK: Readonly<Record<ColorDepth, number>> = { mono: 0, '16': 1, '256': 2, truecolor: 3 };

function minColor(a: ColorDepth, b: ColorDepth): ColorDepth {
  return COLOR_RANK[a] <= COLOR_RANK[b] ? a : b;
}

function colorDepthOf(input: DeriveInput, quirks: ExtendedQuirks): ColorDepth {
  const { env, facts, profile } = input;
  if (env.dumb) return 'mono';
  let depth: ColorDepth;
  if (facts.rgb === true || env.colorterm || quirks.truecolor === true) depth = 'truecolor';
  else if (env.termColors !== undefined) depth = env.termColors;
  // A recognised GUI terminal without a colour hint (TERM unset, as on Windows) does 256 at least.
  else if (profile !== undefined || env.caps.platform === 'win32') depth = '256';
  else depth = '16';
  // GNU screen passes 24-bit only after `truecolor on`, which no probe can see.
  if (env.caps.isScreen) depth = minColor(depth, '256');
  return depth;
}

function keyboardOf(input: DeriveInput, answered: boolean): KeyboardCaps {
  const { env, facts, overrides } = input;
  const usable = env.caps.isTty && env.caps.vtInput && answered && overrides.keyboard !== 'legacy';
  const kitty = usable && (facts.kittyFlags !== undefined || facts.kittyHonoured !== undefined);
  const predicted = env.caps.isZellij ? KittyFlags.Disambiguate : KITTY_FLAGS_GAME;
  const flags = kitty ? (facts.kittyHonoured ?? predicted) : 0;
  const win32Input = usable && env.caps.platform === 'win32' && modeSupport(facts, WIN32_INPUT_MODE) === 'yes';
  return {
    kitty,
    flags,
    releaseEvents: (kitty && (flags & GAME_RELEASE_BITS) === GAME_RELEASE_BITS) || win32Input,
    baseLayoutKeys: (kitty && (flags & KittyFlags.AlternateKeys) !== 0) || win32Input,
    win32Input,
  };
}

/** The cell size: `CSI 16 t` if answered, else the text area divided by the grid. */
export function cellSizeOf(facts: Pick<ProbeFacts, 'cellPx' | 'textPx'>, size: Size): Size | undefined {
  if (facts.cellPx !== undefined) return facts.cellPx;
  if (facts.textPx === undefined || size.width <= 0 || size.height <= 0) return undefined;
  const width = Math.floor(facts.textPx.width / size.width);
  const height = Math.floor(facts.textPx.height / size.height);
  return width > 0 && height > 0 ? { width, height } : undefined;
}

function budgetName(input: DeriveInput, quirks: ExtendedQuirks): FrameBudgetName {
  const env = input.env.caps;
  if (env.isMosh || env.isScreen) return 'slow';
  if (env.isSsh) return 'ssh';
  if (env.mux.length > 0) return 'mux';
  if (quirks.budget !== undefined) return quirks.budget;
  // Unknown local terminals get the conservative no-sync preset.
  return 'noSync';
}

function notificationsOf(quirks: ExtendedQuirks): readonly NotificationProtocol[] {
  const list = (quirks.notifications ?? []).filter((p, i, all) => p !== 'bel' && all.indexOf(p) === i);
  return Object.freeze([...list, 'bel']);
}

/** The lowest tier something other than the terminal's own answers imposes, if any. */
function tierCap(input: DeriveInput, quirks: ExtendedQuirks): Tier | undefined {
  let cap: Tier | undefined = quirks.maxTier;
  if (input.env.caps.isMosh) cap = cap === undefined ? 'C' : lowerTier(cap, 'C');
  if (input.overrides.tier !== undefined) cap = cap === undefined ? input.overrides.tier : lowerTier(cap, input.overrides.tier);
  return cap;
}

/**
 * Derives the capability record. Order: raw axes from the facts, the tier from the axes, tier caps
 * (which lower the axes to match), then the remaining user overrides.
 */
export function deriveCaps(input: DeriveInput): TerminalCaps {
  const { env, facts, overrides } = input;
  const quirks = quirksFor(input.profile, facts.kittyFlags !== undefined || facts.kittyHonoured !== undefined);
  const isTty = env.caps.isTty;
  const answered = isTty && !env.dumb && (facts.answered || input.assumeAnswered === true);
  const vtInput = env.caps.vtInput;
  const inputOk = isTty && answered && vtInput;

  let colorDepth = colorDepthOf(input, quirks);
  let keyboard = keyboardOf(input, answered);
  const cellPx = cellSizeOf(facts, input.size);
  const sgr = inputOk && quirks.mouse !== false && modeSupport(facts, 1006) !== 'no';
  let mouse: MouseCaps = {
    sgr,
    motion: sgr && modeSupport(facts, 1003) !== 'no',
    pixels: sgr && modeSupport(facts, 1016) === 'yes' && cellPx !== undefined,
  };
  const syncOutput = answered ? modeSupport(facts, 2026) : 'unknown';
  const ambiguousWide = facts.widths !== undefined && facts.widths.ambiguous === 2;
  const unicode: UnicodeCaps = {
    ambiguousWide,
    emojiWide: facts.widths === undefined || facts.widths.emoji === 2,
    vs16Wide: facts.widths !== undefined && facts.widths.vs16 === 2,
    zwjJoined: facts.widths !== undefined && facts.widths.zwj === 2,
    graphemeClustering: facts.modes['2027'] === 1 || facts.modes['2027'] === 3,
    braille: quirks.builtinGlyphs?.braille === true,
    sextants: quirks.builtinGlyphs?.sextants === true,
    octants: quirks.builtinGlyphs?.octants === true,
    ...(quirks.blocksLeaveTopGap === true ? { blocksLeaveTopGap: true } : {}),
  };
  let graphics: GraphicsCaps = {
    kitty: facts.kittyGraphics === true && quirks.apcSafe === true,
    kittyPlaceholders: facts.kittyGraphics === true && quirks.apcSafe === true && quirks.kittyPlaceholders === true,
    sixel: answered && facts.da1?.includes(4) === true,
    iterm: answered && quirks.itermImages === true,
    localTransfer: !env.caps.isSsh && !env.caps.isMosh,
  };

  const derivedTier = deriveTier({
    isTty,
    answered,
    dumb: env.dumb,
    colorDepth,
    releaseEvents: keyboard.releaseEvents,
    mouseSgr: mouse.sgr,
    mouseMotion: mouse.motion,
    syncOutput,
    gpuTerminal: quirks.gpuTerminal === true,
  });
  const cap = tierCap(input, quirks);
  const tier = cap === undefined ? derivedTier : lowerTier(derivedTier, cap);

  // Lower the axes to the tier, so the summary and the axes never disagree after a cap.
  if (!meetsTier(tier, 'A')) keyboard = { ...keyboard, releaseEvents: false, win32Input: false };
  if (!meetsTier(tier, 'B')) {
    colorDepth = minColor(colorDepth, '256');
    mouse = { ...mouse, pixels: false };
    graphics = { ...graphics, kitty: false, kittyPlaceholders: false, sixel: false, iterm: false };
  }
  if (!meetsTier(tier, 'C')) {
    colorDepth = minColor(colorDepth, '16');
    mouse = { sgr: false, motion: false, pixels: false };
    keyboard = { kitty: false, flags: 0, releaseEvents: false, baseLayoutKeys: false, win32Input: false };
  }

  // Remaining user overrides.
  if (overrides.colorDepth !== undefined) colorDepth = overrides.colorDepth;
  if (overrides.graphics === 'cells') graphics = { ...graphics, kitty: false, kittyPlaceholders: false, sixel: false, iterm: false };
  else if (overrides.graphics === 'kitty') graphics = { ...graphics, sixel: false, iterm: false };
  else if (overrides.graphics === 'sixel') graphics = { ...graphics, kitty: false, kittyPlaceholders: false, iterm: false };

  let glyphTier: GlyphTier = deriveGlyphTier({
    tier,
    ambiguousWide,
    extendedBlocks: unicode.braille || unicode.sextants,
    emojiReliable: facts.widths !== undefined && unicode.emojiWide && unicode.vs16Wide && unicode.zwjJoined,
  });
  if (!meetsTier(tier, 'B') && glyphTier > 1) glyphTier = 1;
  if (overrides.glyphTier !== undefined && overrides.glyphTier < glyphTier) glyphTier = overrides.glyphTier;

  const preset = FRAME_BUDGETS[budgetName(input, quirks)];
  const fpsCap = overrides.fpsCap !== undefined && overrides.fpsCap > 0 ? overrides.fpsCap : undefined;
  const budget: FrameBudget =
    fpsCap === undefined ? preset : { ...preset, fps: Math.min(preset.fps, fpsCap), maxFps: Math.min(preset.maxFps, fpsCap) };

  const dcsSafe = isTty && answered && input.profile !== undefined && quirks.dcsSafe === true && !env.caps.isScreen && !env.caps.isTmux;
  const apcSafe = isTty && answered && input.profile !== undefined && quirks.apcSafe === true && !env.caps.isScreen && !env.caps.isTmux;
  const focusOk = inputOk && meetsTier(tier, 'C');

  return {
    terminal: input.identity,
    colorDepth,
    palette: {
      ...(facts.fg !== undefined ? { defaultFg: facts.fg } : {}),
      ...(facts.bg !== undefined ? { defaultBg: facts.bg } : {}),
      dark: facts.bg !== undefined ? luminance(facts.bg) < 0.5 : (env.darkHint ?? true),
    },
    keyboard,
    mouse,
    focusEvents: focusOk && modeSupport(facts, 1004) !== 'no',
    bracketedPaste: focusOk && modeSupport(facts, 2004) !== 'no',
    syncOutput,
    inBandResize: focusOk && modeSupport(facts, 2048) === 'yes',
    themeReports: focusOk && modeSupport(facts, 2031) === 'yes',
    visibilityReports: focusOk && modeSupport(facts, 2033) === 'yes',
    graphics,
    hyperlinks: answered && meetsTier(tier, 'C') && quirks.hyperlinks === true,
    underline: answered && quirks.underline !== undefined ? quirks.underline : { styles: false, colors: false },
    notifications: answered ? notificationsOf(quirks) : Object.freeze<NotificationProtocol[]>(['bel']),
    progress: answered && quirks.progress === true,
    clipboard: answered && quirks.clipboard === true,
    unicode,
    glyphTier,
    pixelModes: availablePixelModes(glyphTier, unicode),
    env: env.caps,
    ...(cellPx !== undefined ? { cellPx } : {}),
    budget,
    repaint: repaintOf(env.caps.isConpty, overrides, quirks),
    probe: {
      source: input.source,
      answered: facts.answered,
      durationMs: facts.durationMs,
      timeoutMs: facts.timeoutMs,
      dcsSafe,
      apcSafe,
    },
    tier,
  };
}

/**
 * Facts an environment-only estimate may assume for a recognised terminal (`sudocade doctor --json`,
 * cached-less CI dry runs): the kitty protocol and sync where the profile says the terminal has them.
 * Never used to decide what to send.
 */
export function estimatedFacts(profile: TerminalProfile | undefined): ProbeFacts {
  const expect = extendedQuirks(profile).expect;
  return {
    answered: false,
    durationMs: 0,
    timeoutMs: 0,
    modes: expect?.sync === true ? { '2026': 2 } : {},
    ...(expect?.kittyKeyboard === true ? { kittyFlags: 0 } : {}),
  };
}

/**
 * `TerminalCaps.repaint`: the user override first, then ConPTY (decision O6) unless the profile says
 * its ConPTY keeps diffs intact (`fullRepaint: false`), then the profile.
 */
function repaintOf(isConpty: boolean, overrides: CapsOverrides | undefined, quirks: TerminalQuirks): 'diff' | 'full' {
  if (overrides?.repaint === 'full' || overrides?.repaint === 'diff') return overrides.repaint;
  if (isConpty && quirks.fullRepaint !== false) return 'full';
  return quirks.fullRepaint === true ? 'full' : 'diff';
}

/**
 * Cell diffs or full repaints for `PresenterOptions.repaint`, for callers holding a profile and
 * overrides separately (the same rule `deriveCaps` stores in `TerminalCaps.repaint`).
 */
export function repaintMode(caps: TerminalCaps, overrides: CapsOverrides | undefined, profile: TerminalProfile | undefined): 'diff' | 'full' {
  return repaintOf(caps.env.isConpty, overrides, quirksFor(profile, caps.keyboard.kitty));
}

/**
 * True when two records describe the same capabilities. `probe` (where the record came from, how
 * long the probe took) is metadata: a background confirmation that changes only it must not make
 * every consumer repaint, so it is ignored.
 */
export function sameCaps(a: TerminalCaps, b: TerminalCaps): boolean {
  const { probe: _pa, ...ra } = a;
  const { probe: _pb, ...rb } = b;
  return stableJson(ra) === stableJson(rb);
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));
    }
    return v;
  });
}
