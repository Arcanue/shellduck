import { describe, expect, it } from 'vitest';
import { FRAME_BUDGETS, KITTY_FLAGS_GAME, type CapsOverrides, type TerminalCaps } from '../contracts/index.js';
import { cellSizeOf, deriveCaps, estimatedFacts, repaintMode, sameCaps, type DeriveInput } from './derive.js';
import { fingerprintEnvironment, type Env } from './env.js';
import type { ProbeFacts } from './probe.js';
import { BUILTIN_TERMINAL_PROFILES, resolveIdentity } from './profiles.js';

const MODERN: ProbeFacts['modes'] = { '1003': 2, '1004': 2, '1006': 2, '1016': 2, '2004': 2, '2026': 2, '2031': 2, '2033': 2, '2048': 2 };

/** Facts for a modern answering terminal; a field set to undefined is removed. */
function facts(over: { readonly [K in keyof ProbeFacts]?: ProbeFacts[K] | undefined } = {}): ProbeFacts {
  const out: Record<string, unknown> = { answered: true, durationMs: 5, timeoutMs: 250, modes: MODERN, kittyFlags: 0, kittyHonoured: KITTY_FLAGS_GAME, cellPx: { width: 8, height: 16 }, ...over };
  for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
  return out as unknown as ProbeFacts;
}

function derive(
  env: Env,
  f: ProbeFacts,
  options: { overrides?: CapsOverrides; platform?: string; isTTY?: boolean; vtInput?: boolean; assume?: boolean } = {},
): TerminalCaps {
  const fp = fingerprintEnvironment({ env, isTTY: options.isTTY ?? true, platform: options.platform ?? 'linux', vtInput: options.vtInput ?? true });
  const { identity, profile } = resolveIdentity({ xtversion: f.xtversion, da1: f.da1, da2: f.da2, term: fp.term }, env);
  const input: DeriveInput = {
    env: fp,
    facts: f,
    identity,
    profile,
    overrides: options.overrides ?? {},
    size: { width: 100, height: 30 },
    source: 'probe',
    ...(options.assume !== undefined ? { assumeAnswered: options.assume } : {}),
  };
  return deriveCaps(input);
}

const GHOSTTY: Env = { TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty', COLORTERM: 'truecolor' };

describe('deriveCaps: tiers', () => {
  it('gives a fully answering GPU terminal Tier A', () => {
    const caps = derive(GHOSTTY, facts({ xtversion: 'ghostty 1.4.0' }));
    expect(caps.tier).toBe('A');
    expect(caps.keyboard).toMatchObject({ kitty: true, flags: KITTY_FLAGS_GAME, releaseEvents: true, baseLayoutKeys: true });
    expect(caps.mouse).toEqual({ sgr: true, motion: true, pixels: true });
    expect(caps.syncOutput).toBe('yes');
    expect(caps.colorDepth).toBe('truecolor');
    expect(caps.budget).toBe(FRAME_BUDGETS.gpu);
    expect(caps.terminal).toMatchObject({ name: 'ghostty', via: 'xtversion', version: '1.4.0' });
  });

  it('is Tier B without key releases', () => {
    const caps = derive(GHOSTTY, facts({ kittyHonoured: 1 }));
    expect(caps.tier).toBe('B');
    expect(caps.keyboard.releaseEvents).toBe(false);
  });

  it('is Tier C with 16 colours', () => {
    expect(derive({ TERM: 'xterm' }, facts({ kittyFlags: undefined, kittyHonoured: undefined })).tier).toBe('C');
  });

  it('gives xterm, urxvt and st the 24-bit colour they paint, whatever TERM says', () => {
    const plain = { kittyFlags: undefined, kittyHonoured: undefined } as const;
    expect(derive({ TERM: 'xterm', XTERM_VERSION: 'XTerm(398)' }, facts(plain))).toMatchObject({ colorDepth: 'truecolor', tier: 'B' });
    expect(derive({ TERM: 'rxvt-unicode-256color' }, facts(plain)).colorDepth).toBe('truecolor');
    expect(derive({ TERM: 'st-256color' }, facts(plain)).colorDepth).toBe('truecolor');
  });

  it('is Tier D without a TTY, without an answer, or with TERM=dumb', () => {
    expect(derive(GHOSTTY, facts(), { isTTY: false }).tier).toBe('D');
    expect(derive(GHOSTTY, facts({ answered: false })).tier).toBe('D');
    expect(derive({ TERM: 'dumb' }, facts()).tier).toBe('D');
    expect(derive({ TERM: 'dumb' }, facts()).colorDepth).toBe('mono');
  });

  it('caps the Linux console at Tier C and gives it no mouse', () => {
    const caps = derive({ TERM: 'linux' }, facts({ da1: [6], modes: {}, kittyFlags: undefined, kittyHonoured: undefined }));
    expect(caps.tier).toBe('C');
    expect(caps.mouse.sgr).toBe(false);
    expect(caps.colorDepth).toBe('16');
    expect(caps.budget).toBe(FRAME_BUDGETS.slow);
  });

  it('caps mosh at Tier C', () => {
    expect(derive({ ...GHOSTTY, DUCKY_MOSH: '1' }, facts()).tier).toBe('C');
  });

  it('uses sync when the terminal does not answer DECRQM only on GPU terminals', () => {
    const konsole = derive({ TERM: 'xterm-256color', KONSOLE_VERSION: '261200', COLORTERM: 'truecolor' }, facts({ modes: {} }));
    expect(konsole.syncOutput).toBe('unknown');
    expect(konsole.tier).toBe('A');
    const unknown = derive({ TERM: 'xterm-256color', COLORTERM: 'truecolor' }, facts({ modes: {} }));
    expect(unknown.tier).toBe('B');
  });
});

describe('deriveCaps: keyboard', () => {
  it('predicts full game flags before the read-back, except in zellij', () => {
    expect(derive(GHOSTTY, facts({ kittyHonoured: undefined })).keyboard.flags).toBe(KITTY_FLAGS_GAME);
    const zellij = derive({ ...GHOSTTY, ZELLIJ: '0' }, facts({ kittyHonoured: undefined }));
    expect(zellij.keyboard.flags).toBe(1);
    expect(zellij.keyboard.releaseEvents).toBe(false);
  });

  it('has no kitty keyboard without a reply or with the legacy override', () => {
    expect(derive(GHOSTTY, facts({ kittyFlags: undefined, kittyHonoured: undefined })).keyboard.kitty).toBe(false);
    expect(derive(GHOSTTY, facts(), { overrides: { keyboard: 'legacy' } }).keyboard.kitty).toBe(false);
  });

  it('uses win32-input-mode for releases on Windows without kitty', () => {
    const caps = derive({ WT_SESSION: 'x' }, facts({ kittyFlags: undefined, kittyHonoured: undefined, modes: { ...MODERN, '9001': 2 } }), { platform: 'win32' });
    expect(caps.keyboard).toMatchObject({ kitty: false, win32Input: true, releaseEvents: true });
    expect(caps.tier).toBe('A');
    expect(caps.colorDepth).toBe('truecolor');
  });

  // RT-05 (DEC-21): under Windows Terminal stdin carries VT input, so the hub gets the mouse, the
  // focus pause and paste there (it had Tier C input on every Windows console).
  it('has the mouse, focus events and bracketed paste on Windows with VT input (Windows Terminal)', () => {
    const caps = derive({ WT_SESSION: 'x' }, facts(), { platform: 'win32', vtInput: true });
    expect(caps.mouse.sgr).toBe(true);
    expect(caps.focusEvents).toBe(true);
    expect(caps.bracketedPaste).toBe(true);
    expect(caps.tier).not.toBe('C');
    // The default for the platform argument alone is the same (VT input is assumed unless told off).
    expect(derive({ WT_SESSION: 'x' }, facts(), { platform: 'win32' }).mouse.sgr).toBe(true);
  });

  it('has no mouse, focus, paste or kitty input on Windows without VT input', () => {
    const caps = derive({ WT_SESSION: 'x' }, facts(), { platform: 'win32', vtInput: false });
    expect(caps.keyboard.kitty).toBe(false);
    expect(caps.mouse.sgr).toBe(false);
    expect(caps.focusEvents).toBe(false);
    expect(caps.bracketedPaste).toBe(false);
    expect(caps.tier).toBe('C');
  });
});

describe('deriveCaps: modes', () => {
  it('needs a positive answer for 1016, 2031, 2033 and 2048', () => {
    const caps = derive(GHOSTTY, facts({ modes: { '1006': 2 } }));
    expect(caps.mouse.pixels).toBe(false);
    expect(caps.themeReports).toBe(false);
    expect(caps.visibilityReports).toBe(false);
    expect(caps.inBandResize).toBe(false);
    expect(caps.focusEvents).toBe(true);
    expect(caps.bracketedPaste).toBe(true);
  });

  it('turns a mode off only on a negative answer', () => {
    const caps = derive(GHOSTTY, facts({ modes: { ...MODERN, '1003': 0, '1004': 4 } }));
    expect(caps.mouse.motion).toBe(false);
    expect(caps.focusEvents).toBe(false);
  });

  it('needs a cell size for pixel mouse reports', () => {
    expect(derive(GHOSTTY, facts({ cellPx: undefined })).mouse.pixels).toBe(false);
  });
});

describe('deriveCaps: overrides', () => {
  it('lowers every axis to a forced tier', () => {
    const b = derive(GHOSTTY, facts(), { overrides: { tier: 'B' } });
    expect(b.tier).toBe('B');
    expect(b.keyboard.releaseEvents).toBe(false);
    expect(b.keyboard.kitty).toBe(true);
    const c = derive(GHOSTTY, facts(), { overrides: { tier: 'C' } });
    expect(c.colorDepth).toBe('256');
    expect(c.mouse.pixels).toBe(false);
    expect(c.graphics.kitty).toBe(false);
    const d = derive(GHOSTTY, facts(), { overrides: { tier: 'D' } });
    expect(d.mouse.sgr).toBe(false);
    expect(d.keyboard.kitty).toBe(false);
    expect(d.colorDepth).toBe('16');
  });

  it('can never raise the tier', () => {
    expect(derive({ TERM: 'xterm' }, facts({ kittyFlags: undefined, kittyHonoured: undefined }), { overrides: { tier: 'A' } }).tier).toBe('C');
  });

  it('applies colour depth, graphics, glyph tier and fps overrides', () => {
    const caps = derive(GHOSTTY, facts({ kittyGraphics: true }), { overrides: { colorDepth: 'mono', graphics: 'cells', glyphTier: 0, fpsCap: 20 } });
    expect(caps.colorDepth).toBe('mono');
    expect(caps.graphics.kitty).toBe(false);
    expect(caps.glyphTier).toBe(0);
    expect(caps.budget.fps).toBeLessThanOrEqual(20);
    expect(caps.budget.maxFps).toBeLessThanOrEqual(20);
  });
});

describe('deriveCaps: environment', () => {
  it('picks the frame budget from SSH, multiplexers and the profile', () => {
    expect(derive({ ...GHOSTTY, SSH_TTY: '/dev/pts/0' }, facts()).budget).toBe(FRAME_BUDGETS.ssh);
    expect(derive({ TERM: 'tmux-256color', TMUX: 'x', COLORTERM: 'truecolor' }, facts()).budget).toBe(FRAME_BUDGETS.mux);
    expect(derive({ TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal' }, facts()).budget).toBe(FRAME_BUDGETS.appleTerminal);
    expect(derive({ TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal' }, facts()).unicode.blocksLeaveTopGap).toBe(true);
    expect(derive({ TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty' }, facts()).unicode.blocksLeaveTopGap).toBeUndefined();
    expect(derive({ TERM: 'xterm-256color' }, facts()).budget).toBe(FRAME_BUDGETS.noSync);
  });

  it('limits GNU screen to 256 colours', () => {
    expect(derive({ TERM: 'screen-256color', STY: '1.x', COLORTERM: 'truecolor' }, facts()).colorDepth).toBe('256');
  });

  it('gives a recognised terminal without TERM 256 colours, and a quirk truecolor', () => {
    expect(derive({ WT_SESSION: 'x' }, facts(), { platform: 'win32' }).colorDepth).toBe('truecolor');
    expect(derive({}, facts()).colorDepth).toBe('16');
  });

  it('allows DCS and APC only for answering, allowlisted terminals outside tmux and screen', () => {
    expect(derive(GHOSTTY, facts()).probe).toMatchObject({ dcsSafe: true, apcSafe: true });
    expect(derive({ TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal' }, facts()).probe).toMatchObject({ dcsSafe: false, apcSafe: false });
    expect(derive({ TERM: 'xterm-256color' }, facts()).probe).toMatchObject({ dcsSafe: false, apcSafe: false });
    expect(derive(GHOSTTY, facts({ answered: false })).probe).toMatchObject({ dcsSafe: false, apcSafe: false });
  });

  it('enables kitty graphics only where APC is safe', () => {
    expect(derive(GHOSTTY, facts({ kittyGraphics: true })).graphics.kitty).toBe(true);
    expect(derive({ TERM: 'xterm-256color', COLORTERM: 'truecolor' }, facts({ kittyGraphics: true })).graphics.kitty).toBe(false);
    expect(derive({ ...GHOSTTY, SSH_TTY: '/dev/pts/0' }, facts()).graphics.localTransfer).toBe(false);
  });

  it('reads sixel from DA1 attribute 4', () => {
    expect(derive({ TERM: 'foot', COLORTERM: 'truecolor' }, facts({ da1: [62, 4, 22] })).graphics.sixel).toBe(true);
  });

  it('decides dark from the background colour, then COLORFGBG, then assumes dark', () => {
    expect(derive(GHOSTTY, facts({ bg: 0xffffff })).palette).toMatchObject({ dark: false, defaultBg: 0xffffff });
    expect(derive({ ...GHOSTTY, COLORFGBG: '0;15' }, facts()).palette.dark).toBe(false);
    expect(derive(GHOSTTY, facts()).palette.dark).toBe(true);
  });

  it('always offers BEL notifications, last', () => {
    expect(derive(GHOSTTY, facts()).notifications.at(-1)).toBe('bel');
    expect(derive(GHOSTTY, facts({ answered: false })).notifications).toEqual(['bel']);
  });

  it('derives unicode facts and the glyph tier from measured widths', () => {
    const good = derive(GHOSTTY, facts({ widths: { ambiguous: 1, emoji: 2, vs16: 2, zwj: 2 } }));
    expect(good.unicode).toMatchObject({ ambiguousWide: false, emojiWide: true, vs16Wide: true, zwjJoined: true, sextants: true });
    expect(good.glyphTier).toBe(3);
    const cjk = derive(GHOSTTY, facts({ widths: { ambiguous: 2, emoji: 2, vs16: 2, zwj: 2 } }));
    expect(cjk.unicode.ambiguousWide).toBe(true);
    expect(cjk.glyphTier).toBeLessThan(good.glyphTier);
  });

  it('reports where the record came from', () => {
    const caps = derive(GHOSTTY, facts({ durationMs: 12, timeoutMs: 250 }));
    expect(caps.probe).toMatchObject({ source: 'probe', answered: true, durationMs: 12, timeoutMs: 250 });
  });
});

describe('estimates', () => {
  it('assumes what the profile expects for a recognised terminal', () => {
    const ghostty = BUILTIN_TERMINAL_PROFILES.find((p) => p.id === 'ghostty');
    const caps = derive(GHOSTTY, estimatedFacts(ghostty), { assume: true });
    expect(caps.tier).toBe('A');
    expect(caps.probe.answered).toBe(false);
    const apple = BUILTIN_TERMINAL_PROFILES.find((p) => p.id === 'apple-terminal');
    expect(estimatedFacts(apple)).toMatchObject({ modes: {} });
    expect(estimatedFacts(apple).kittyFlags).toBeUndefined();
    expect(estimatedFacts(undefined)).toMatchObject({ answered: false, modes: {} });
  });
});

describe('helpers', () => {
  it('computes the cell size from the text area when 16 t is unanswered', () => {
    expect(cellSizeOf({ cellPx: { width: 9, height: 18 } }, { width: 10, height: 10 })).toEqual({ width: 9, height: 18 });
    expect(cellSizeOf({ textPx: { width: 800, height: 480 } }, { width: 100, height: 30 })).toEqual({ width: 8, height: 16 });
    expect(cellSizeOf({ textPx: { width: 50, height: 10 } }, { width: 100, height: 30 })).toBeUndefined();
    expect(cellSizeOf({}, { width: 100, height: 30 })).toBeUndefined();
  });

  it('picks full repaints for ConPTY and profiles that ask for it, unless overridden', () => {
    const wt = BUILTIN_TERMINAL_PROFILES.find((p) => p.id === 'windows-terminal');
    const old = derive({ WT_SESSION: 'x' }, facts({ kittyFlags: undefined, kittyHonoured: undefined }), { platform: 'win32' });
    expect(old.repaint).toBe('full');
    expect(repaintMode(old, {}, wt)).toBe('full');
    expect(repaintMode(old, { repaint: 'diff' }, wt)).toBe('diff');
    const ghostty = derive(GHOSTTY, facts());
    expect(repaintMode(ghostty, undefined, undefined)).toBe('diff');
    expect(repaintMode(ghostty, { repaint: 'full' }, undefined)).toBe('full');
  });

  // Windows Terminal names no version; 1.25 is the first to answer the kitty query.
  it('drives a Windows Terminal that answers the kitty query like the other GPU terminals', () => {
    const wt = BUILTIN_TERMINAL_PROFILES.find((p) => p.id === 'windows-terminal');
    const now = derive({ WT_SESSION: 'x' }, facts(), { platform: 'win32' });
    const mac = derive(GHOSTTY, facts());
    expect(now.repaint).toBe('diff');
    expect(repaintMode(now, {}, wt)).toBe('diff');
    expect(repaintMode(now, { repaint: 'full' }, wt)).toBe('full');
    expect({ budget: now.budget, tier: now.tier, glyphTier: now.glyphTier, pixelModes: now.pixelModes }).toEqual({ budget: mac.budget, tier: mac.tier, glyphTier: mac.glyphTier, pixelModes: mac.pixelModes });
    const old = derive({ WT_SESSION: 'x' }, facts({ kittyFlags: undefined, kittyHonoured: undefined }), { platform: 'win32' });
    expect(old.budget).toBe(FRAME_BUDGETS.noSync);
    expect(old.unicode.sextants).toBe(false);
    // Another terminal behind ConPTY keeps full repaints: its profile says nothing about it.
    expect(derive({ TERM_PROGRAM: 'WezTerm' }, facts(), { platform: 'win32' }).repaint).toBe('full');
  });

  it('compares caps ignoring probe metadata and key order', () => {
    const a = derive(GHOSTTY, facts({ durationMs: 3 }));
    const b = derive(GHOSTTY, facts({ durationMs: 90 }));
    expect(sameCaps(a, b)).toBe(true);
    expect(sameCaps(a, { ...a, probe: { ...a.probe, source: 'cache' } })).toBe(true);
    expect(sameCaps(a, derive(GHOSTTY, facts({ kittyHonoured: 1 })))).toBe(false);
  });
});
