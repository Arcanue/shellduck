import type { SessionStatus } from '../core/status.js';

export interface Alert {
  kind: 'done' | 'attention';
  session: SessionStatus;
}

/**
 * New alerts for one poll: sessions that just became done / needing you. A session we have never
 * seen that is already waiting on you also counts; one that was already done when we opened doesn't.
 */
export function newAlerts(before: Map<string, SessionStatus['state']>, next: SessionStatus[]): Alert[] {
  const out: Alert[] = [];
  for (const s of next) {
    const was = before.get(s.sessionId);
    if (was === s.state) continue;
    if (s.state === 'attention' || (s.state === 'done' && was !== undefined)) out.push({ kind: s.state, session: s });
  }
  return out;
}

/** Keep queued alerts that still hold: answering Claude in its own terminal clears them here. */
export function pruneAlerts(alerts: Alert[], next: SessionStatus[]): Alert[] {
  return alerts.filter((a) => next.some((s) => s.sessionId === a.session.sessionId && s.state === a.kind));
}
