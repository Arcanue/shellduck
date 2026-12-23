/**
 * Small text helpers the screens share: relative times, agent names, numbers.
 * Pure and locale-free, so snapshots are stable.
 */

import type { SessionState, SessionView } from '../contracts/index.js';
import { projectName } from '../contracts/index.js';

/** "12s ago", "4 min ago", "2 h ago" for longer sentences. */
export function longAge(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}

/** 'Claude', 'Codex', or the agent id capitalised. */
export function agentLabel(agent: string): string {
  if (agent === 'claude') return 'Claude';
  if (agent === 'codex') return 'Codex';
  const tail = agent.slice(agent.lastIndexOf('.') + 1);
  return tail.charAt(0).toUpperCase() + tail.slice(1);
}

/** The project name of a session (last cwd segment). */
export function sessionProject(view: SessionView): string {
  return projectName(view.record.cwd);
}

/** The theme token of a session state. */
export function stateToken(state: SessionState): 'session.needsYou' | 'session.working' | 'session.done' | 'session.idle' | 'session.error' {
  switch (state) {
    case 'needs-permission':
    case 'needs-input':
      return 'session.needsYou';
    case 'working':
      return 'session.working';
    case 'done':
      return 'session.done';
    case 'error':
      return 'session.error';
    default:
      return 'session.idle';
  }
}

/** Upper-cases a title for pane headers ("FEATHERSTORM"). */
export function headline(text: string): string {
  return text.toUpperCase();
}

/** A number with thin grouping ("12 400"). */
export function groupDigits(n: number): string {
  const s = String(Math.trunc(n));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** Pads or cuts `text` to exactly `width` code points (for fixed table columns of ASCII-ish text). */
export function fit(text: string, width: number): string {
  const chars = [...text];
  if (chars.length > width) return width <= 1 ? chars.slice(0, width).join('') : `${chars.slice(0, width - 1).join('')}…`;
  return text + ' '.repeat(width - chars.length);
}
