/**
 * The Providers section of `sudocade doctor`: whether Claude and Codex could be an opponent on this
 * machine. It runs each CLI's own version and sign-in commands (the same probe the Providers screen
 * runs), never a model request, and reads no credential file. The built-in bot is always ready.
 */

import type { OpponentProvider } from '../engine/contracts/index.js';
import { createClaudeProvider, type CliProviderOptions } from './claude.js';
import { createCodexProvider } from './codex.js';
import { createLocalProvider } from './local.js';
import { probeDetail, type ProviderState } from './types.js';

/** One provider in the report. */
export interface ProviderDoctorRow {
  readonly id: string;
  readonly name: string;
  readonly state: ProviderState;
  readonly version?: string;
  readonly reason?: string;
  readonly fix?: string;
  readonly models: readonly string[];
}

/** The Providers section (also under `providers` in `--json`). */
export interface ProvidersDoctorReport {
  readonly providers: readonly ProviderDoctorRow[];
}

/** Probes every built-in provider. Never throws and never spends tokens. */
export async function collectProvidersDoctor(options: CliProviderOptions, providers?: readonly OpponentProvider[]): Promise<ProvidersDoctorReport> {
  const list = providers ?? [createLocalProvider(), createClaudeProvider(options), createCodexProvider(options)];
  const rows: ProviderDoctorRow[] = [];
  for (const provider of list) {
    try {
      const probe = probeDetail(await provider.probe());
      rows.push({
        id: provider.id,
        name: provider.name,
        state: probe.state,
        ...(probe.version !== undefined ? { version: probe.version } : {}),
        ...(probe.reason !== undefined ? { reason: probe.reason } : {}),
        ...(probe.fix !== undefined ? { fix: probe.fix } : {}),
        models: probe.models.map((m) => m.id),
      });
    } catch (e) {
      rows.push({ id: provider.id, name: provider.name, state: 'error', reason: e instanceof Error ? e.message : String(e), models: [] });
    }
  }
  return { providers: rows };
}

const STATE_TEXT: Readonly<Record<ProviderState, string>> = { ready: 'ready', 'not-installed': 'not installed', 'not-signed-in': 'not signed in', error: 'problem' };

/** The report as the lines `sudocade doctor` prints. */
export function formatProvidersDoctor(report: ProvidersDoctorReport): string[] {
  const lines = ['Providers'];
  for (const p of report.providers) {
    const label = `  ${p.name}`.padEnd(16);
    lines.push(`${label}${STATE_TEXT[p.state]}${p.version !== undefined ? ` (version ${p.version})` : ''}${p.models.length > 0 ? `, ${p.models.length} model${p.models.length === 1 ? '' : 's'}` : ''}`);
    if (p.state !== 'ready' && p.reason !== undefined) lines.push(`${' '.repeat(16)}${p.reason}`);
    if (p.fix !== undefined && p.state !== 'ready') lines.push(`${' '.repeat(16)}Fix: ${p.fix}`);
  }
  lines.push('  A match against Claude or Codex sends one small model request per move; the built-in bot is free.');
  return lines;
}
