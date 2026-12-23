/**
 * Which session events become toasts, when they show, and how the toast layer groups them
 * (synthesis §4.6, settings › Notifications). Pure: the shell feeds it the registry's change, the
 * sessions before and after, the settings and what is on screen.
 *
 * - needs-permission / needs-input → `notifications.needsYou`; error → `notifications.error`;
 *   a session that just became done → `notifications.done`.
 * - 'off' and 'badge' never toast (the header strip and the sidebar still count them).
 * - 'loud' toasts stay until dismissed (or until the session leaves the state).
 * - Toast ids are `alert:<session key>`, so a session never stacks two toasts.
 * - Held, not lost (`holdToasts`): while a classic game owns the terminal nobody can see a toast,
 *   and while an engine game runs with `whilePlaying` off the player asked for quiet. Those toasts
 *   wait (one per session) and show once the player is back, fresh, and only for sessions that
 *   still need it (`releasable`).
 * - Grouped (`toastItems`): over a running game every needs-you toast folds into ONE compact row
 *   ("3 sessions need you ↗"); elsewhere needs-you toasts that arrived in the same flush fold into
 *   one box with a count.
 */

import type { GameSlot, HubSettings, SessionView, Toast, ToastLevel } from '../contracts/index.js';
import { MAX_TOASTS, needsYou, projectName, TOAST_TTL_MS } from '../contracts/index.js';
import type { ShellView } from './state.js';

/** How long a loud toast stays (until dismissed, in practice). */
export const LOUD_TTL_MS = 60 * 60_000;

/** The toast id for a session's alert. */
export function alertId(key: string): string {
  return `alert:${key}`;
}

export interface AlertInput {
  /** Keys the registry reported as just entering needs-* or error. */
  readonly alerts: readonly string[];
  /** Sessions now. */
  readonly views: readonly SessionView[];
  /** Each session's shown state at the previous change. */
  readonly previous: ReadonlyMap<string, SessionView['shown']>;
  readonly settings: HubSettings;
  readonly now: number;
}

/** The toasts a registry change raises (whether they show now is `holdToasts`'s call). */
export function alertToasts(input: AlertInput): Toast[] {
  const n = input.settings.notifications;
  const out: Toast[] = [];
  const byKey = new Map(input.views.map((v) => [v.key, v]));
  const make = (v: SessionView, level: Toast['level'], text: string, loud: boolean): Toast => ({
    id: alertId(v.key),
    level,
    text,
    createdAt: input.now,
    ttlMs: loud ? LOUD_TTL_MS : TOAST_TTL_MS,
    sessionKey: v.key,
  });
  for (const key of input.alerts) {
    const v = byKey.get(key);
    if (v === undefined) continue;
    const project = projectName(v.record.cwd);
    if (needsYou(v.shown)) {
      if (n.needsYou === 'toast' || n.needsYou === 'loud') out.push(make(v, 'needs-you', `${project} needs you${v.record.waitingFor !== undefined ? `: ${v.record.waitingFor}` : ''}`, n.needsYou === 'loud'));
    } else if (v.shown === 'error') {
      if (n.error === 'toast' || n.error === 'loud') out.push(make(v, 'error', `${project} stopped with an error`, n.error === 'loud'));
    }
  }
  if (n.done === 'toast' || n.done === 'loud') {
    for (const v of input.views) {
      const before = input.previous.get(v.key);
      if (v.shown === 'done' && before !== undefined && before !== 'done' && !v.seen) {
        out.push(make(v, 'success', `${projectName(v.record.cwd)} is done${v.record.title !== undefined ? `: ${v.record.title}` : ''}`, n.done === 'loud'));
      }
    }
  }
  return out;
}

/** What the toast policy needs to know about the screen. */
export interface HoldInput {
  readonly slot: GameSlot;
  readonly view: ShellView;
  readonly whilePlaying: boolean;
}

/**
 * Whether new toasts are kept back now: a classic game owns the terminal (any toast would expire
 * unseen under it), or an engine game runs on screen and `notifications.whilePlaying` is off.
 */
export function holdToasts(input: HoldInput): boolean {
  const s = input.slot;
  if (s.status === 'running' && s.runtime === 'classic') return true;
  return !input.whilePlaying && input.view === 'play' && s.status === 'running' && s.runtime === 'engine';
}

/**
 * The held toasts worth showing now, with a fresh `createdAt`: a session's alert only while the
 * session is still in the state it was about (needs you, error, an unseen done); other toasts as
 * they are.
 */
export function releasable(held: readonly Toast[], views: readonly SessionView[], now: number): Toast[] {
  const byKey = new Map(views.map((v) => [v.key, v]));
  const out: Toast[] = [];
  for (const t of held) {
    if (t.sessionKey !== undefined && t.id.startsWith('alert:')) {
      const v = byKey.get(t.sessionKey);
      if (v === undefined) continue;
      if (t.level === 'needs-you' && !needsYou(v.shown)) continue;
      if (t.level === 'error' && v.shown !== 'error') continue;
      if (t.level === 'success' && (v.shown !== 'done' || v.seen)) continue;
    }
    out.push({ ...t, createdAt: now });
  }
  return out;
}

/** Each session's shown state, for the next `alertToasts` call. */
export function shownStates(views: readonly SessionView[]): Map<string, SessionView['shown']> {
  return new Map(views.map((v) => [v.key, v.shown]));
}

/** Alert toasts whose session left the alerting state (answered elsewhere): drop them early. */
export function staleAlerts(toasts: readonly Toast[], views: readonly SessionView[]): string[] {
  const byKey = new Map(views.map((v) => [v.key, v]));
  return toasts
    .filter((t) => t.id.startsWith('alert:') && t.sessionKey !== undefined)
    .filter((t) => {
      const v = byKey.get(t.sessionKey!);
      if (v === undefined) return true;
      if (t.level === 'needs-you') return !needsYou(v.shown);
      if (t.level === 'error') return v.shown !== 'error';
      return false;
    })
    .map((t) => t.id);
}

// ─── Result toasts (DEC-23) ──────────────────────────────────────────────────────────────────────

/** A game result's outcome, from the player's side. */
export type ResultOutcome = 'win' | 'loss' | 'draw' | 'complete' | 'abandoned';

/**
 * The outcome of a `game.result` notice: its `outcome` when the host sent one, else read from the
 * summary the host writes (game-host `resultSummary`: "you won", "you lost", "a draw", "run over",
 * "abandoned"; a run that only has a score is its number).
 */
export function resultOutcome(notice: { readonly summary: string; readonly outcome?: ResultOutcome }): ResultOutcome {
  if (notice.outcome !== undefined) return notice.outcome;
  const s = notice.summary;
  if (/: you won\b/.test(s)) return 'win';
  if (/: you lost\b/.test(s)) return 'loss';
  if (/: a draw\b/.test(s)) return 'draw';
  if (/: abandoned\b/.test(s)) return 'abandoned';
  return 'complete';
}

/** The toast level for an outcome: ✓ (success) only for a win; a loss is a plain note. */
export function resultLevel(outcome: ResultOutcome): ToastLevel {
  switch (outcome) {
    case 'win':
      return 'success';
    case 'loss':
      return 'neutral';
    default:
      return 'info';
  }
}

// ─── Grouping for the toast layer ────────────────────────────────────────────────────────────────

/** One box (or compact row) of the toast layer. */
export interface ToastItem {
  /** React key. */
  readonly key: string;
  readonly level: ToastLevel;
  readonly text: string;
  /** The toasts it stands for (a right click dismisses them all). */
  readonly ids: readonly string[];
  /** Their sessions (a click jumps: to the one session, or to the most urgent of several). */
  readonly sessionKeys: readonly string[];
  /** One row, no border (needs-you over a running game). */
  readonly compact: boolean;
  /** A shorter text for a row too narrow for `text` (the count over a 19-column sidebar). */
  readonly short?: string;
  /** The newest `createdAt` among its toasts. */
  readonly at: number;
}

/** "3 sessions need you"; `short`: "3 need you" (a compact row over the narrow sidebar). */
export function needsYouCountText(n: number, short = false): string {
  return short ? `${n} need you` : `${n} sessions need you`;
}

/**
 * The toast layer's items, newest first, at most MAX_TOASTS (needs-you items are kept over others).
 * `collapse` (a game on screen): every needs-you toast becomes one compact item, first. Otherwise
 * needs-you toasts created in the same flush (same `createdAt`) become one item with a count.
 */
export function toastItems(toasts: readonly Toast[], collapse: boolean): ToastItem[] {
  const items: ToastItem[] = [];
  const groups = new Map<string, Toast[]>();
  for (const t of toasts) {
    if (t.level !== 'needs-you') {
      items.push({ key: t.id, level: t.level, text: t.text, ids: [t.id], sessionKeys: t.sessionKey !== undefined ? [t.sessionKey] : [], compact: false, at: t.createdAt });
      continue;
    }
    const g = collapse ? 'needs-you' : `needs-you@${t.createdAt}`;
    const list = groups.get(g);
    if (list === undefined) groups.set(g, [t]);
    else list.push(t);
  }
  const grouped: ToastItem[] = [];
  for (const [g, list] of groups) {
    const one = list.length === 1 ? list[0]! : undefined;
    const keys = list.flatMap((t) => (t.sessionKey !== undefined ? [t.sessionKey] : []));
    const text = one !== undefined ? (collapse && one.sessionKey !== undefined ? one.text.replace(/: .*$/s, '') : one.text) : needsYouCountText(list.length);
    grouped.push({ key: g, level: 'needs-you', text, ids: list.map((t) => t.id), sessionKeys: keys, compact: collapse, at: Math.max(...list.map((t) => t.createdAt)), ...(one === undefined ? { short: needsYouCountText(list.length, true) } : {}) });
  }
  const byNewest = (a: ToastItem, b: ToastItem): number => b.at - a.at;
  grouped.sort(byNewest);
  items.sort(byNewest);
  // Needs-you first (never pushed out by results or notes), then the rest, newest first.
  return [...grouped, ...items].slice(0, MAX_TOASTS);
}
