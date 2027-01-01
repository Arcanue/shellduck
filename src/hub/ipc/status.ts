/**
 * `sudocade status`: the hub's state and every agent session, from the hub when one answers, else
 * straight from the files (the sessions module's read-only `readSessionSnapshot`: it folds the inbox
 * in memory and writes nothing). The result is the contract's `StatusReport` either way, so
 * `--json` has one shape.
 *
 * Text output is for people at a shell: every untrusted string (titles, `waitingFor`, project names)
 * is cleaned again before it is printed, so a title cannot fake a second line or move the cursor.
 */

import { pickGlyph, type GlyphTier } from '../../engine/contracts/index.js';
import type { SudocadePaths } from '../contracts/home.js';
import { capSessionSummaries, toSessionSummary, type StatusReport } from '../contracts/ipc.js';
import type { ReadSessionSnapshot } from '../contracts/session-registry.js';
import { countSessions, SESSION_STATE_GLYPHS, SESSION_STATE_LABELS, SESSION_STATES, type SessionCounts, type SessionState } from '../contracts/sessions.js';
import { cleanUntrustedText } from '../contracts/text.js';
import type { DirOwner } from '../home/index.js';
import { callHub } from './client.js';

/** What collecting the status needs. */
export interface StatusDeps {
  readonly paths: SudocadePaths;
  readonly owner: DirOwner;
  /** Epoch ms. */
  now(): number;
  /** The sessions module's snapshot reader (undefined: sessions cannot be read without a hub). */
  readonly readSnapshot?: ReadSessionSnapshot;
  readonly connectTimeoutMs?: number;
  readonly timeoutMs?: number;
}

/** A status report and where it came from. */
export interface StatusOutcome {
  readonly report: StatusReport;
  /** 'hub': the hub answered; 'files': read from the session files; 'none': nothing could be read. */
  readonly source: 'hub' | 'files' | 'none';
  /** One line each, safe to print ("The hub is not answering."). */
  readonly notes: readonly string[];
  /** Something holds the endpoint but did not answer, or it is not ours: `sudocade status` exits 1. */
  readonly problem: boolean;
}

const EMPTY_COUNTS: SessionCounts = countSessions([]);

/** Collects the status. Never throws. */
export async function collectStatus(deps: StatusDeps): Promise<StatusOutcome> {
  const call = await callHub('status', {}, {
    paths: deps.paths,
    owner: deps.owner,
    ...(deps.connectTimeoutMs !== undefined ? { connectTimeoutMs: deps.connectTimeoutMs } : {}),
    ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
  });
  if (call.kind === 'ok') return { report: call.result, source: 'hub', notes: [], problem: false };

  const notes: string[] = [];
  let problem = false;
  if (call.kind === 'unreachable') {
    if (call.reason === 'timeout') {
      notes.push('The hub is not answering. Close its window, or run `sudocade doctor`.');
      problem = true;
    } else if (call.reason === 'denied') {
      notes.push('The hub socket belongs to someone else (permission denied). Run `sudocade doctor`.');
      problem = true;
    }
  } else {
    notes.push(`The hub did not answer the status request (${call.code}).`);
    problem = true;
  }

  if (deps.readSnapshot === undefined) {
    notes.push('Sessions cannot be read without the hub in this build.');
    return { report: { v: 1, hub: { running: false }, sessions: { counts: EMPTY_COUNTS, list: [] } }, source: 'none', notes, problem };
  }
  try {
    const views = await deps.readSnapshot(deps.paths, deps.now(), { foldInbox: true });
    const capped = capSessionSummaries(views.map(toSessionSummary));
    return {
      report: { v: 1, hub: { running: false }, sessions: { counts: countSessions(views), list: capped.list, ...(capped.truncated ? { truncated: true } : {}) } },
      source: 'files',
      notes,
      problem,
    };
  } catch {
    notes.push('The session files could not be read.');
    return { report: { v: 1, hub: { running: false }, sessions: { counts: EMPTY_COUNTS, list: [] } }, source: 'none', notes, problem };
  }
}

/** "4s", "12m", "3h", "2d". */
export function formatAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

/** True when the locale says the terminal takes UTF-8 (then G1 glyphs, else ASCII). */
export function wantsUnicode(env: Readonly<Record<string, string | undefined>>, platform: string): boolean {
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
  if (/utf-?8/i.test(locale)) return true;
  return platform === 'win32' && (env.WT_SESSION ?? '') !== '';
}

/** The counts as words, most urgent first: "1 needs you · 2 working · 1 idle". */
export function countsLine(counts: SessionCounts): string {
  const parts: string[] = [];
  if (counts.needsYou > 0) parts.push(`${counts.needsYou} need${counts.needsYou === 1 ? 's' : ''} you`);
  for (const s of SESSION_STATES) {
    if (s === 'needs-permission' || s === 'needs-input' || s === 'gone' || counts[s] === 0) continue;
    parts.push(`${counts[s]} ${SESSION_STATE_LABELS[s]}`);
  }
  return parts.join(' · ');
}

/** The status as lines for a person (no colour, no escape sequences); `glyphs` 0 is ASCII, 1 adds ▲ ● ○. */
export function formatStatus(outcome: StatusOutcome, options: { readonly now: number; readonly glyphs: GlyphTier }): string[] {
  const { report } = outcome;
  const g = (state: SessionState): string => pickGlyph(SESSION_STATE_GLYPHS[state], options.glyphs);
  const dot = options.glyphs >= 1 ? '·' : '-';
  const lines: string[] = [];
  const hub = report.hub;
  if (hub.running) {
    const game = hub.game.status === 'idle' || hub.game.gameId === undefined ? 'no game running' : `${hub.game.status === 'paused' ? 'paused' : 'playing'} ${cleanUntrustedText(hub.game.gameId, 32)}`;
    const where = hub.terminal !== undefined ? ` ${dot} ${cleanUntrustedText(hub.terminal, 32)}` : '';
    lines.push(`Hub       running ${dot} pid ${hub.pid} ${dot} ${cleanUntrustedText(hub.version, 32)}${where} ${dot} ${game}`);
  } else {
    lines.push('Hub       not running (`sudocade` opens it)');
  }
  const counts = report.sessions.counts;
  if (outcome.source === 'none') {
    lines.push('Sessions  unknown');
  } else if (counts.total === 0) {
    lines.push('Sessions  none');
  } else {
    lines.push(`Sessions  ${counts.total}: ${countsLine(counts)}`);
    const list = report.sessions.list;
    const projects = list.map((s) => cleanUntrustedText(s.project, 24) || '?');
    const agents = list.map((s) => cleanUntrustedText(s.agent, 12));
    const pw = Math.max(...projects.map((p) => p.length), 7);
    const aw = Math.max(...agents.map((a) => a.length), 6);
    list.forEach((s, i) => {
      const label = SESSION_STATE_LABELS[s.state] ?? s.state;
      const detailRaw = s.state === 'needs-permission' || s.state === 'needs-input' ? (s.waitingFor ?? s.title) : s.title;
      const detail = detailRaw !== undefined ? cleanUntrustedText(detailRaw, 72) : '';
      const age = formatAge(options.now - s.since).padStart(4);
      lines.push(`  ${g(s.state)} ${label.padEnd(16)} ${projects[i]!.padEnd(pw)}  ${agents[i]!.padEnd(aw)} ${age}${detail !== '' ? `  ${detail}` : ''}`);
    });
    if (report.sessions.truncated === true) lines.push(`  … and ${counts.total - list.length} more`);
  }
  for (const note of outcome.notes) lines.push(note);
  return lines;
}
