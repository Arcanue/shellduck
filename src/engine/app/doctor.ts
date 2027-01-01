/**
 * What `sudocade doctor` reports: the terminal's identity, tier and capabilities, how the probe went,
 * and fix-it tips, as a plain JSON-ready record (`--json`) and as aligned text for people.
 *
 * Pure: the command gathers the inputs (a probed session, or an environment-only estimate when stdout
 * is not a terminal) and prints the result, so every line here is unit-tested without a TTY.
 */

import type { Size, TerminalCaps, TerminalProfile, Tier } from '../contracts/index.js';
import { vtInputState, type ProbeFacts, type VtInputSource } from '../term/index.js';
import type { BenchReport } from './bench.js';

/** Bumped when a field of DoctorReport changes meaning, for scripts reading `--json`. */
export const DOCTOR_REPORT_VERSION = 1;

/** What each tier means for play (report 02 §4.4), for the summary line. */
export const TIER_MEANING: Readonly<Record<Tier, string>> = Object.freeze({
  A: 'full: key releases, synchronized output, fine pixels',
  B: 'good: holds are inferred from key repeats',
  C: 'basic: fewer colours or glyphs; every game still plays',
  D: 'text only: games need a richer terminal',
});

/** Glyph tiers (contracts/glyph.ts), for people. */
export const GLYPH_TIER_MEANING: readonly string[] = Object.freeze(['ASCII only', 'box drawing and blocks', 'symbols', 'emoji, sextants and octants']);

/** Width the text report wraps tips at (a terminal narrower than this wraps them itself). */
export const DOCTOR_WRAP = 100;

/** The `sudocade doctor` record. Field names are stable within a DOCTOR_REPORT_VERSION. */
export interface DoctorReport {
  readonly version: typeof DOCTOR_REPORT_VERSION;
  readonly sudocadeVersion: string;
  /** Where the facts came from: a live probe, the cache, or only the environment (not a TTY). */
  readonly source: TerminalCaps['probe']['source'];
  readonly terminal: TerminalCaps['terminal'] & { readonly profile?: string };
  readonly tier: Tier;
  readonly tierMeaning: string;
  readonly glyphTier: TerminalCaps['glyphTier'];
  readonly size?: Size;
  readonly cellPx?: Size;
  readonly colorDepth: TerminalCaps['colorDepth'];
  readonly pixelModes: TerminalCaps['pixelModes'];
  readonly keyboard: TerminalCaps['keyboard'];
  readonly mouse: TerminalCaps['mouse'];
  readonly output: {
    readonly syncOutput: TerminalCaps['syncOutput'];
    readonly repaint: 'diff' | 'full';
    readonly hyperlinks: boolean;
    readonly underline: TerminalCaps['underline'];
    readonly graphics: TerminalCaps['graphics'];
  };
  readonly events: {
    readonly focus: boolean;
    readonly bracketedPaste: boolean;
    readonly inBandResize: boolean;
    readonly themeReports: boolean;
    readonly visibilityReports: boolean;
  };
  readonly unicode: TerminalCaps['unicode'];
  readonly environment: TerminalCaps['env'];
  readonly budget: TerminalCaps['budget'];
  readonly probe: TerminalCaps['probe'] & {
    /** Probed DEC private modes and what the terminal said about each (DECRPM). */
    readonly modes?: Readonly<Record<string, number>>;
    /** Columns the terminal drew each measured width-test glyph in. */
    readonly widths?: ProbeFacts['widths'];
  };
  /**
   * Whether stdin carries VT input (mouse, focus, paste and kitty reports) and why (DEC-21:
   * `vtInputState`). Present when the command knows the platform and environment.
   */
  readonly vtInput?: VtInputReport;
  readonly tips: readonly string[];
  /** Present with `--bench`. */
  readonly bench?: BenchReport;
}

/** The VT-input part of the report. */
export interface VtInputReport {
  readonly on: boolean;
  readonly source: VtInputSource;
}

/** The VT-input state for a platform and environment (node-io.ts `vtInputState`). */
export function vtInputReport(platform: string, env: Readonly<Record<string, string | undefined>>): VtInputReport {
  return vtInputState(platform, env);
}

/** How VT input came to be on or off, and how to change it, for people. */
export const VT_INPUT_MEANING: Readonly<Record<VtInputSource, string>> = Object.freeze({
  posix: 'yes',
  'windows-terminal': 'yes (Windows Terminal; SUDOCADE_VT_INPUT=0 turns it off)',
  conhost: 'no (classic console: no mouse, focus or paste; SUDOCADE_VT_INPUT=1 turns it on)',
  'env-on': 'yes (SUDOCADE_VT_INPUT=1; unset it for the default)',
  'env-off': 'no (SUDOCADE_VT_INPUT=0: no mouse, focus or paste; unset it for the default)',
});

/** Inputs for `doctorReport`. */
export interface DoctorInputs {
  readonly caps: TerminalCaps;
  readonly sudocadeVersion: string;
  readonly profile?: TerminalProfile | undefined;
  readonly facts?: ProbeFacts;
  readonly size?: Size;
  readonly repaint?: 'diff' | 'full';
  readonly bench?: BenchReport;
  readonly vtInput?: VtInputReport;
}

/** Tips for this terminal: the profile's own, then generic ones for what is missing. */
export function doctorTips(caps: TerminalCaps, profile: TerminalProfile | undefined, vtInput?: VtInputReport): string[] {
  const own = profile?.quirks.tips ?? [];
  const tips = [...own];
  if (vtInput?.source === 'conhost') tips.push('This console sends no VT input, so the mouse, focus pause and paste do not work. Play in Windows Terminal, or set SUDOCADE_VT_INPUT=1 to try them here.');
  if (vtInput?.source === 'env-off') tips.push('SUDOCADE_VT_INPUT=0 turns off the mouse, focus pause and paste. Unset it to get them back.');
  if (!caps.env.isTty) tips.push('Run `sudocade doctor` in the terminal you play in: this output is not a terminal, so nothing was probed.');
  if (caps.env.isTty && caps.probe.source === 'probe' && !caps.probe.answered) tips.push('The terminal did not answer queries in time; results are estimates. Over SSH, try again once the connection settles.');
  if (caps.env.isTmux) tips.push('Inside tmux: add `set -g allow-passthrough on` and `set -as terminal-features ",*:sync"` for smoother frames.');
  // A profile's own tips already say what to do about its keyboard; the generic one is for the rest.
  if (own.length === 0 && caps.env.isTty && !caps.keyboard.releaseEvents && caps.tier !== 'D') tips.push('Key releases are not reported, so holds are inferred. Ghostty, kitty, WezTerm, foot and iTerm2 report them (Tier A).');
  if (caps.colorDepth === '16' || caps.colorDepth === 'mono') tips.push('Few colours: set COLORTERM=truecolor if your terminal supports 24-bit colour.');
  return [...new Set(tips)];
}

/** Builds the report. */
export function doctorReport(inputs: DoctorInputs): DoctorReport {
  const { caps, facts, profile } = inputs;
  const modes = facts !== undefined && Object.keys(facts.modes).length > 0 ? Object.fromEntries(Object.entries(facts.modes).map(([k, v]) => [k, Number(v)])) : undefined;
  return {
    version: DOCTOR_REPORT_VERSION,
    sudocadeVersion: inputs.sudocadeVersion,
    source: caps.probe.source,
    terminal: { ...caps.terminal, ...(profile !== undefined ? { profile: profile.id } : {}) },
    tier: caps.tier,
    tierMeaning: TIER_MEANING[caps.tier],
    glyphTier: caps.glyphTier,
    ...(inputs.size !== undefined ? { size: inputs.size } : {}),
    ...(caps.cellPx !== undefined ? { cellPx: caps.cellPx } : {}),
    colorDepth: caps.colorDepth,
    pixelModes: caps.pixelModes,
    keyboard: caps.keyboard,
    mouse: caps.mouse,
    output: {
      syncOutput: caps.syncOutput,
      repaint: inputs.repaint ?? caps.repaint ?? (caps.env.isConpty ? 'full' : 'diff'),
      hyperlinks: caps.hyperlinks,
      underline: caps.underline,
      graphics: caps.graphics,
    },
    events: {
      focus: caps.focusEvents,
      bracketedPaste: caps.bracketedPaste,
      inBandResize: caps.inBandResize,
      themeReports: caps.themeReports,
      visibilityReports: caps.visibilityReports,
    },
    unicode: caps.unicode,
    environment: caps.env,
    budget: caps.budget,
    probe: {
      ...caps.probe,
      ...(modes !== undefined ? { modes } : {}),
      ...(facts?.widths !== undefined ? { widths: facts.widths } : {}),
    },
    ...(inputs.vtInput !== undefined ? { vtInput: inputs.vtInput } : {}),
    tips: doctorTips(caps, profile, inputs.vtInput),
    ...(inputs.bench !== undefined ? { bench: inputs.bench } : {}),
  };
}

const yes = (b: boolean): string => (b ? 'yes' : 'no');

function list(items: readonly string[]): string {
  return items.length === 0 ? 'none' : items.join(', ');
}

function row(label: string, value: string): string {
  return `  ${label.padEnd(18)}${value}`;
}

/** The report as text for people: a summary line, then sections. Plain ASCII, no colour. */
export function formatDoctorReport(report: DoctorReport): string[] {
  const t = report.terminal;
  const name = t.version !== undefined ? `${t.name} ${t.version}` : t.name;
  const lines: string[] = [];
  lines.push(`Sudocade ${report.sudocadeVersion} doctor`);
  lines.push('');
  lines.push(row('Terminal', `${name} (identified via ${t.via}${t.profile !== undefined ? `, profile ${t.profile}` : ''})`));
  if (t.xtversion !== undefined) lines.push(row('XTVERSION', t.xtversion));
  if (t.term !== undefined) lines.push(row('TERM', t.term));
  if (t.da1 !== undefined) lines.push(row('DA1', t.da1.join(';')));
  if (t.da2 !== undefined) lines.push(row('DA2', t.da2.join(';')));
  lines.push(row('Tier', `${report.tier} (${report.tierMeaning})`));
  lines.push(row('Glyph tier', `G${report.glyphTier} (${GLYPH_TIER_MEANING[report.glyphTier] ?? 'unknown'})`));
  if (report.size !== undefined) lines.push(row('Size', `${report.size.width}x${report.size.height} cells${report.cellPx !== undefined ? `, cell ${report.cellPx.width}x${report.cellPx.height} px` : ''}`));
  lines.push(row('Colour', report.colorDepth === 'truecolor' ? '24-bit' : report.colorDepth === 'mono' ? 'monochrome' : `${report.colorDepth} colours`));
  lines.push(row('Pixel modes', list(report.pixelModes)));
  lines.push('');
  lines.push('Input');
  const k = report.keyboard;
  lines.push(row('Keyboard', k.kitty ? `kitty protocol (flags ${k.flags})` : k.win32Input ? 'win32-input-mode' : 'legacy'));
  lines.push(row('Key releases', yes(k.releaseEvents)));
  lines.push(row('Base layout keys', yes(k.baseLayoutKeys)));
  if (report.vtInput !== undefined) lines.push(row('VT input', VT_INPUT_MEANING[report.vtInput.source]));
  lines.push(row('Mouse', report.mouse.sgr ? `SGR${report.mouse.motion ? ', motion' : ''}${report.mouse.pixels ? ', pixels' : ''}` : 'no'));
  lines.push(row('Focus events', yes(report.events.focus)));
  lines.push(row('Bracketed paste', yes(report.events.bracketedPaste)));
  lines.push(row('In-band resize', yes(report.events.inBandResize)));
  lines.push('');
  lines.push('Output');
  lines.push(row('Sync output', report.output.syncOutput));
  lines.push(row('Repaint', report.output.repaint));
  lines.push(row('Hyperlinks', yes(report.output.hyperlinks)));
  lines.push(row('Underline', report.output.underline.styles ? `styles${report.output.underline.colors ? ' and colours' : ''}` : 'plain'));
  const g = report.output.graphics;
  const graphics = [g.kitty ? 'kitty' : '', g.sixel ? 'sixel' : '', g.iterm ? 'iTerm2' : ''].filter((x) => x !== '');
  lines.push(row('Images', list(graphics)));
  const u = report.unicode;
  lines.push(row('Unicode', `emoji ${u.emojiWide ? 'wide' : 'narrow'}, ambiguous ${u.ambiguousWide ? 'wide' : 'narrow'}, VS16 ${u.vs16Wide ? 'wide' : 'narrow'}, ZWJ ${u.zwjJoined ? 'joined' : 'split'}`));
  lines.push(row('Frame budget', `${report.budget.fps} fps (max ${report.budget.maxFps}), ${Math.round(report.budget.bytesPerFrame / 1024)} KiB/frame, cap ${Math.round(report.budget.hardCapBytes / 1024)} KiB`));
  lines.push('');
  lines.push('Probe');
  const p = report.probe;
  lines.push(row('Source', p.source));
  lines.push(row('Answered', yes(p.answered)));
  lines.push(row('Time', `${p.durationMs.toFixed(1)} ms (timeout ${p.timeoutMs} ms)`));
  lines.push(row('DCS / APC safe', `${yes(p.dcsSafe)} / ${yes(p.apcSafe)}`));
  const env = report.environment;
  const where = [env.platform, env.isSsh ? 'ssh' : '', env.isMosh ? 'mosh' : '', ...env.mux, env.isConpty ? 'conpty' : '', env.isCi ? 'ci' : ''].filter((x) => x !== '');
  lines.push(row('Environment', where.join(', ')));
  if (report.bench !== undefined) {
    lines.push('');
    lines.push(...formatBenchLines(report.bench));
  }
  if (report.tips.length > 0) {
    lines.push('');
    lines.push('Tips');
    for (const tip of report.tips) lines.push(...hangingWrap(tip, DOCTOR_WRAP, '  - ', '    '));
  }
  return lines;
}

/** Word-wraps `text` to `width` columns: `first` before the first line, `rest` before the others. */
export function hangingWrap(text: string, width: number, first: string, rest: string): string[] {
  const lines: string[] = [];
  let line = first;
  let empty = true;
  for (const word of text.split(/\s+/).filter((w) => w !== '')) {
    if (!empty && line.length + 1 + word.length > width) {
      lines.push(line);
      line = rest + word;
    } else {
      line += empty ? word : ` ${word}`;
    }
    empty = false;
  }
  lines.push(line);
  return lines;
}

/** The bench section. */
export function formatBenchLines(bench: BenchReport): string[] {
  const lines = [`Render benchmark (${bench.kind === 'live' ? 'this terminal' : 'headless, no terminal'}, ${bench.size.width}x${bench.size.height}, ${(bench.durationMs / 1000).toFixed(1)} s after a ${(bench.warmupMs / 1000).toFixed(1)} s warm-up, target ${bench.targetFps} fps)`];
  lines.push(row('Frames', `${bench.frames} presented, ${bench.skipped} skipped`));
  lines.push(row('Frame rate', `${bench.fps.toFixed(1)} fps`));
  lines.push(row('Encode', `${bench.encodeMs.mean.toFixed(3)} ms mean, ${bench.encodeMs.p95.toFixed(3)} ms p95, ${bench.encodeMs.max.toFixed(3)} ms max`));
  lines.push(row('Bytes per frame', `${Math.round(bench.bytesPerFrame.mean)} mean, ${bench.bytesPerFrame.max} max`));
  lines.push(row('Throughput', `${(bench.bytesPerSecond / 1024).toFixed(1)} KiB/s`));
  lines.push(row('Process CPU', `${bench.cpuPercent.toFixed(1)}% of one core (${bench.cpuUserMs.toFixed(0)} ms user, ${bench.cpuSystemMs.toFixed(0)} ms system)`));
  if (bench.fenceLatencyMs !== undefined) lines.push(row('Fence latency', `${bench.fenceLatencyMs.mean.toFixed(1)} ms mean, ${bench.fenceLatencyMs.max.toFixed(1)} ms max`));
  return lines;
}
