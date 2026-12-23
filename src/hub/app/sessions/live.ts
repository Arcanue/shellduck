/**
 * What the Sessions screen and the play sidebar share beyond the views themselves:
 *
 * - `useSessionsOnScreen`: holds "sessions are on screen" on the registry while mounted, so
 *   `claude agents --json` polls only while one of them is shown and the hub window is focused
 *   (DEC-11; the registry also needs the focus, see HubSessionRegistry.setFocused).
 * - `useAgeTicker`: re-renders when a shown age label ("12s", "4m", "2 h ago") would change, and never
 *   while no age is shown, so a still screen costs nothing.
 * - `endedNotice`: what a click on a gone session does: an info toast saying the session has ended (no
 *   pause, no window chain).
 * - `stateWords`, `sessionAsk`: how both say what a session does.
 */

import { useEffect, useReducer } from 'react';

import type { HubServices, SessionRegistry, SessionView } from '../../contracts/index.js';
import { needsYou, SESSION_STATE_LABELS, TOAST_TTL_MS } from '../../contracts/index.js';
import { agentLabel, sessionProject } from '../format.js';

/** True for a session that has ended (kept on its row, dimmed, until the registry drops it). */
export function isGone(view: SessionView): boolean {
  return view.shown === 'gone';
}

/** An age in a word and a number: '31 s', '4 min', '2 h', '3 days'. */
export function ageWords(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h` : `${Math.floor(h / 24)} days`;
}

/** A session's state in at most three words: 'needs you', 'working 4 min', 'done'. */
export function stateWords(view: SessionView, now: number): string {
  if (needsYou(view.shown)) return 'needs you';
  switch (view.shown) {
    case 'error':
      return 'stopped';
    case 'gone':
      return 'ended';
    case 'working':
    case 'idle':
      return `${view.shown} ${ageWords(now - view.record.since)}`;
    default:
      return SESSION_STATE_LABELS[view.shown];
  }
}

/** The one line about a session: what it asks, why it stopped, or what it is on. */
export function sessionAsk(view: SessionView): string {
  const r = view.record;
  if (needsYou(view.shown)) return r.waitingFor ?? (view.shown === 'needs-permission' ? 'Waits for your permission.' : 'Waits for your answer.');
  if (view.shown === 'error') return r.waitingFor ?? r.title ?? 'Stopped with an error.';
  if (view.shown === 'gone') return 'This session has ended.';
  return r.title ?? (view.shown === 'working' ? 'At work.' : view.shown === 'done' ? 'Finished.' : 'Nothing going on.');
}

/** Holds "sessions are on screen" on `reg` (counted where the registry supports it); returns the release. */
export function holdSessionsVisible(reg: SessionRegistry): () => void {
  if (typeof reg.holdVisible === 'function') return reg.holdVisible();
  reg.setVisible(true);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    reg.setVisible(false);
  };
}

/** Holds "sessions are on screen" while the calling component is mounted. */
export function useSessionsOnScreen(reg: SessionRegistry): void {
  useEffect(() => holdSessionsVisible(reg), [reg]);
}

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Milliseconds until the age label of something `ageMs` old changes (format.ts `shortAge` and
 * `longAge` count whole seconds under a minute, minutes under an hour, hours under two days, then days).
 */
export function nextAgeChange(ageMs: number): number {
  const age = Math.max(0, ageMs);
  const unit = age < MINUTE ? SECOND : age < HOUR ? MINUTE : age < 48 * HOUR ? HOUR : DAY;
  return unit - (age % unit);
}

/** The delay `useAgeTicker` waits for these ages, or undefined (no age shown: no timer). */
export function ageTickDelay(ages: readonly number[], minMs = 0): number | undefined {
  if (ages.length === 0) return undefined;
  let next = Number.POSITIVE_INFINITY;
  for (const a of ages) next = Math.min(next, nextAgeChange(a));
  return Math.max(minMs, next);
}

/**
 * Re-renders the calling component once the first of `ages` (ms, as shown now) would change its
 * label, but not sooner than `minMs` (the play sidebar ticks coarsely). No ages, no timer.
 */
export function useAgeTicker(ages: readonly number[], minMs = 0): void {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const delay = ageTickDelay(ages, minMs);
  useEffect(() => {
    if (delay === undefined) return undefined;
    // A few ms late, so the label has surely turned over when the component reads the clock.
    const id = setTimeout(bump, delay + 20);
    return () => clearTimeout(id);
  });
}

/** What a click on a gone session says (the registry's jump says the same: sessions/jump.ts endedDirections). */
export function endedText(view: SessionView): string {
  const project = sessionProject(view);
  return `${agentLabel(view.record.agent)}${project !== '' ? ` in ${project}` : ''} has ended; there is no window to switch to.`;
}

/** Tells the user a gone session has ended (a click or Enter on it): a toast, no jump, no pause. */
export function endedNotice(services: Pick<HubServices, 'bus' | 'now'>, view: SessionView): void {
  services.bus.notify({ type: 'toast', toast: { id: `jump:${view.key}`, level: 'info', text: endedText(view), createdAt: services.now(), ttlMs: TOAST_TTL_MS } });
}
