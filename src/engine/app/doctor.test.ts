import { describe, expect, it } from 'vitest';
import type { TerminalCaps, TerminalProfile } from '../contracts/index.js';
import { NO_FACTS } from '../term/index.js';
import type { BenchReport } from './bench.js';
import { headlessBenchCaps } from './bench.js';
import { DOCTOR_REPORT_VERSION, DOCTOR_WRAP, doctorReport, doctorTips, formatDoctorReport, hangingWrap, vtInputReport } from './doctor.js';

const caps = headlessBenchCaps('darwin');

const bench: BenchReport = {
  kind: 'live',
  game: 'cloud-hopper',
  size: { width: 120, height: 40 },
  durationMs: 5000,
  warmupMs: 2000,
  targetFps: 30,
  frames: 150,
  skipped: 0,
  fps: 30,
  encodeMs: { mean: 0.4, p95: 0.9, max: 2.1 },
  bytesPerFrame: { mean: 21000, max: 110000 },
  bytesPerSecond: 630000,
  cpuPercent: 10.5,
  cpuUserMs: 480,
  cpuSystemMs: 45,
  fenceLatencyMs: { mean: 1.2, max: 3.4 },
};

describe('doctorReport', () => {
  it('carries identity, tiers, caps and probe facts', () => {
    const r = doctorReport({ caps, sudocadeVersion: '1.2.3', size: { width: 120, height: 40 }, repaint: 'diff', facts: { ...NO_FACTS, modes: { 2026: 2 } } });
    expect(r.version).toBe(DOCTOR_REPORT_VERSION);
    expect(r.sudocadeVersion).toBe('1.2.3');
    expect(r.terminal.name).toBe(caps.terminal.name);
    expect(r.tier).toBe(caps.tier);
    expect(r.glyphTier).toBe(caps.glyphTier);
    expect(r.size).toEqual({ width: 120, height: 40 });
    expect(r.output.repaint).toBe('diff');
    expect(r.probe.modes).toEqual({ 2026: 2 });
    expect(r.probe.durationMs).toBe(caps.probe.durationMs);
    expect(r.bench).toBeUndefined();
    // It is plain data: JSON round-trips it.
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  it('names the profile and includes the bench when given', () => {
    const profile: TerminalProfile = { id: 'ghostty', matches: () => true, quirks: { tips: ['Use the latest Ghostty.'] } };
    const r = doctorReport({ caps, sudocadeVersion: '1', profile, bench });
    expect(r.terminal.profile).toBe('ghostty');
    expect(r.tips).toContain('Use the latest Ghostty.');
    expect(r.bench).toBe(bench);
  });
});

describe('doctorTips', () => {
  const legacy: TerminalCaps = { ...caps, tier: 'B', keyboard: { ...caps.keyboard, releaseEvents: false, kitty: false } };

  it('explains a missing probe off a terminal', () => {
    const offTty: TerminalCaps = { ...caps, env: { ...caps.env, isTty: false } };
    expect(doctorTips(offTty, undefined).join(' ')).toContain('not a terminal');
  });

  it('adds the generic key-release tip only when the profile has none of its own', () => {
    expect(doctorTips(legacy, undefined).join(' ')).toContain('Key releases');
    const profile: TerminalProfile = { id: 'apple-terminal', matches: () => true, quirks: { tips: ['Terminal.app has no key-release events.'] } };
    const tips = doctorTips(legacy, profile);
    expect(tips).toEqual(['Terminal.app has no key-release events.']);
  });

  it('says when a live probe went unanswered', () => {
    const silent: TerminalCaps = { ...caps, probe: { ...caps.probe, source: 'probe', answered: false } };
    expect(doctorTips(silent, undefined).join(' ')).toContain('did not answer');
    expect(doctorTips({ ...silent, probe: { ...silent.probe, answered: true } }, undefined).join(' ')).not.toContain('did not answer');
  });

  it('mentions tmux settings and colour', () => {
    const tmux: TerminalCaps = { ...caps, colorDepth: '16', env: { ...caps.env, isTmux: true } };
    const text = doctorTips(tmux, undefined).join(' ');
    expect(text).toContain('tmux');
    expect(text).toContain('COLORTERM');
  });
});

describe('formatDoctorReport', () => {
  it('prints the sections people look for', () => {
    const text = formatDoctorReport(doctorReport({ caps, sudocadeVersion: '1.2.3', size: { width: 120, height: 40 }, bench })).join('\n');
    for (const label of ['Sudocade 1.2.3 doctor', 'Terminal', 'Tier', 'Glyph tier', 'Size', 'Keyboard', 'Mouse', 'Sync output', 'Probe', 'Time', 'Render benchmark', 'Frame rate', 'Encode', 'Bytes per frame', 'Process CPU', 'Fence latency']) {
      expect(text).toContain(label);
    }
    expect(text).toContain(`Tier              ${caps.tier} (`);
    expect(text).toContain('10.5% of one core');
    expect(text).toContain('120x40 cells');
  });

  it('is ASCII apart from the terminal name, so it reads anywhere', () => {
    const text = formatDoctorReport(doctorReport({ caps, sudocadeVersion: '1' })).join('\n');
    expect(/^[\x20-\x7e\n]*$/.test(text)).toBe(true);
  });

  it('wraps tips under their bullet', () => {
    const lines = formatDoctorReport(doctorReport({ caps: { ...caps, env: { ...caps.env, isTty: false } }, sudocadeVersion: '1' }));
    const at = lines.indexOf('Tips');
    expect(at).toBeGreaterThan(0);
    for (const line of lines.slice(at + 1)) {
      expect(line.length).toBeLessThanOrEqual(DOCTOR_WRAP);
      expect(line.startsWith('  - ') || line.startsWith('    ')).toBe(true);
    }
  });
});

describe('hangingWrap', () => {
  it('wraps words with a hanging indent', () => {
    expect(hangingWrap('one two three four', 12, '- ', '  ')).toEqual(['- one two', '  three four']);
    expect(hangingWrap('', 10, '- ', '  ')).toEqual(['- ']);
    expect(hangingWrap('supercalifragilistic', 5, '- ', '  ')).toEqual(['- supercalifragilistic']);
  });
});

// RT-05 (DEC-21): users were never told about VT input or SUDOCADE_VT_INPUT.
describe('the VT-input line', () => {
  it('says whether VT input is on, why, and how to change it', () => {
    const line = (platform: string, env: Record<string, string>) => formatDoctorReport(doctorReport({ caps, sudocadeVersion: '1', vtInput: vtInputReport(platform, env) })).find((l) => l.includes('VT input'));
    expect(line('darwin', {})).toMatch(/VT input\s+yes$/);
    expect(line('win32', { WT_SESSION: 'x' })).toMatch(/yes \(Windows Terminal; SUDOCADE_VT_INPUT=0 turns it off\)/);
    expect(line('win32', {})).toMatch(/no \(classic console: no mouse, focus or paste; SUDOCADE_VT_INPUT=1 turns it on\)/);
    expect(line('linux', { SUDOCADE_VT_INPUT: '0' })).toMatch(/no \(SUDOCADE_VT_INPUT=0/);
    const conhost = doctorReport({ caps, sudocadeVersion: '1', vtInput: vtInputReport('win32', {}) });
    expect(conhost.vtInput).toEqual({ on: false, source: 'conhost' });
    expect(conhost.tips.some((t) => t.includes('SUDOCADE_VT_INPUT=1'))).toBe(true);
    // Without the input (an old caller) there is no line and no field.
    expect(doctorReport({ caps, sudocadeVersion: '1' }).vtInput).toBeUndefined();
  });
});
