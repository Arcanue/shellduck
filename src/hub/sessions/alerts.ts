/**
 * The needs-you alert path (synthesis §3.4 "Rules", research 02 §10, 07 §6.4, hub.md §9.4): when a
 * session enters needs-permission or needs-input, the hub's terminal tells the player, as loudly as
 * the settings ask. The in-app toast is the shell's own (src/hub/app/alerts.ts); this module writes
 * only terminal sequences:
 *
 * | `notifications.needsYou` | On the hub's screen               | While a classic game owns the TTY  |
 * | ---                      | ---                               | ---                                |
 * | off, badge               | nothing                           | nothing                            |
 * | toast                    | nothing (the shell's toast)       | BEL                                |
 * | loud                     | a desktop notification while the  | BEL; the desktop notification is   |
 * |                          | window is unfocused and `osNotify`| held and sent once the child exits |
 * |                          | is on (OSC 99 → 777 → 9), else BEL| (if it would still be one)         |
 *
 * A classic game hides the hub (no toast, no sidebar), so a BEL is the only signal that reaches the
 * player then. `whilePlaying: false` holds every alert back while any game runs (engine or classic);
 * `releaseHeld()` sends them once the slot stops running. Only transitions into needs-* alert (never
 * error, done or a replayed old event: store.ts), several sessions at once make one alert, and
 * terminal alerts are rate-limited (ALERT_MIN_INTERVAL_MS). The sequences go to the hub's own
 * terminal, never to another session's TTY. Where the terminal shows no notification of its own
 * (Windows Terminal), the host passes `desktop` and the system shows it instead. Every text in them is cleaned (controls, `;`), and
 * OSC 99 carries it base64-encoded.
 */

import { Buffer } from 'node:buffer';
import type { NotificationProtocol } from '../../engine/contracts/index.js';
import type { SessionChange, SessionRegistry } from '../contracts/session-registry.js';
import { needsYou, projectName, type SessionView } from '../contracts/sessions.js';
import type { AlertLevel, HubSettings } from '../contracts/settings.js';
import { cleanUntrustedText } from '../contracts/text.js';

/** The ladder, best first. */
export const NOTIFICATION_LADDER: readonly NotificationProtocol[] = Object.freeze(['osc99', 'osc777', 'osc9', 'bel']);

/** Terminal alerts at most this often. */
export const ALERT_MIN_INTERVAL_MS = 3_000;

const BEL = '\x07';

const ST = '\x1b\\';

/** The best protocol of the ladder that the terminal supports (BEL when none). */
export function pickNotificationProtocol(supported: readonly NotificationProtocol[] | undefined): NotificationProtocol {
  if (supported === undefined) return 'bel';
  return NOTIFICATION_LADDER.find((p) => supported.includes(p)) ?? 'bel';
}

/** Text safe inside an OSC string: cleaned, no `;` (a field separator), capped. */
export function oscSafe(text: string, max = 120): string {
  return cleanUntrustedText(text, max).replace(/;/g, ',');
}

/**
 * The bytes of one notification. OSC 99 (kitty, foot) is sent as two base64 chunks with
 * `o=unfocused`, so the terminal itself drops it while the window has focus; OSC 9 never starts with
 * digits (`9;4;…` is a progress report).
 */
export function encodeNotification(protocol: NotificationProtocol, title: string, body: string, id = 'sudocade'): string {
  const t = oscSafe(title, 60);
  const b = oscSafe(body);
  switch (protocol) {
    case 'osc99': {
      const nid = id.replace(/[^A-Za-z0-9_+.-]/g, '').slice(0, 32) || 'sudocade';
      const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');
      return `\x1b]99;i=${nid}:d=0:o=unfocused:e=1;${b64(t)}${ST}\x1b]99;i=${nid}:d=1:p=body:e=1;${b64(b)}${ST}`;
    }
    case 'osc777':
      return `\x1b]777;notify;${t};${b}${ST}`;
    case 'osc9': {
      const text = `${t}: ${b}`;
      return `\x1b]9;${/^\d/.test(text) ? `Sudocade ${text}` : text}${ST}`;
    }
    case 'bel':
      return BEL;
  }
}

/** Title and body for sessions that need the player. */
export function needsYouText(views: readonly SessionView[]): { readonly title: string; readonly body: string } {
  const first = views[0];
  if (first === undefined) return { title: 'Sudocade', body: 'A session needs you.' };
  if (views.length > 1) return { title: 'Sudocade', body: `${views.length} sessions need you.` };
  const agent = first.record.agent === 'claude' ? 'Claude' : first.record.agent === 'codex' ? 'Codex' : first.record.agent;
  const where = first.record.cwd !== '' ? ` in ${projectName(first.record.cwd)}` : '';
  const what = first.record.state === 'needs-permission' ? 'needs permission' : 'needs input';
  return { title: 'Sudocade', body: `${agent}${where} ${what}.` };
}

/** What runs in the game slot (not paused): an engine game in the hub, or a classic child. */
export type PlayingKind = 'engine' | 'classic';

/** What one alert does. */
export interface AlertPlan {
  /** Bytes for the hub's terminal (BEL, or a desktop notification). */
  readonly sequence?: string;
  /** The desktop notification `sequence` had to be a BEL for: the terminal shows none (AlertDispatcherDeps.desktop). */
  readonly notice?: { readonly title: string; readonly body: string };
  /**
   * Hold the alert until the slot stops running: 'all' (nothing went out: `whilePlaying` is off),
   * or 'notice' (a classic game runs: the BEL went out, the desktop notification waits).
   */
  readonly hold?: 'all' | 'notice';
}

/** Everything `planNeedsYouAlert` looks at. */
export interface AlertInput {
  readonly views: readonly SessionView[];
  readonly level: AlertLevel;
  readonly osNotify: boolean;
  /** Alerts may interrupt a running game (`notifications.whilePlaying`; default true). */
  readonly whilePlaying?: boolean;
  /** A game is running in the slot (undefined: none, or it is paused). */
  readonly playing?: PlayingKind;
  /** The hub window has focus (undefined: unknown, treated as focused). */
  readonly focused: boolean | undefined;
  readonly protocols: readonly NotificationProtocol[] | undefined;
  readonly now: number;
  /** Terminal alerts are still rate-limited (an alert went out less than ALERT_MIN_INTERVAL_MS ago). */
  readonly limited: boolean;
}

/** The desktop notification for `views`, or BEL when the window has focus or `osNotify` is off. */
function loudAlert(input: AlertInput): { readonly sequence: string; readonly notice?: { readonly title: string; readonly body: string } } {
  if (input.focused !== false || !input.osNotify) return { sequence: BEL };
  const { title, body } = needsYouText(input.views);
  const protocol = pickNotificationProtocol(input.protocols);
  return { sequence: encodeNotification(protocol, title, body), ...(protocol === 'bel' ? { notice: { title, body } } : {}) };
}

/** Decides one alert (pure; see the table in the file comment). */
export function planNeedsYouAlert(input: AlertInput): AlertPlan {
  if (input.views.length === 0 || input.level === 'off' || input.level === 'badge') return {};
  if (input.playing !== undefined && input.whilePlaying === false) return { hold: 'all' };
  if (input.playing === 'classic') {
    // The hub's own screen is hidden: ring the bell now; a desktop notification waits for the exit.
    const notice = input.level === 'loud' && input.osNotify;
    return { ...(input.limited ? {} : { sequence: BEL }), ...(notice ? { hold: 'notice' as const } : {}) };
  }
  if (input.level === 'toast' || input.limited) return {};
  return loudAlert(input);
}

/** What the dispatcher needs from the hub (the host wires it). */
export interface AlertDispatcherDeps {
  readonly registry: Pick<SessionRegistry, 'subscribe' | 'get'>;
  readonly settings: () => HubSettings['notifications'];
  /** Notification sequences the hub's terminal shows (engine caps `notifications`). */
  readonly protocols: () => readonly NotificationProtocol[] | undefined;
  /** The hub window has focus (DECSET 1004), when known. */
  readonly focused: () => boolean | undefined;
  /** What runs in the slot: 'engine', 'classic', or undefined when nothing runs (idle, paused). */
  readonly playing: () => PlayingKind | undefined;
  /** Writes to the hub's own terminal (the presenter's `writeRaw`). */
  readonly writeRaw: (bytes: string) => void;
  /**
   * Rings the bell straight on the TTY while a classic child owns it (the presenter is stopped
   * then). Default: `writeRaw(BEL)`.
   */
  readonly bell?: () => void;
  /** Shows a desktop notification through the system, for a terminal that shows none. Default: BEL. */
  readonly desktop?: (title: string, body: string) => void;
  readonly now: () => number;
}

/** A running dispatcher. */
export interface AlertDispatcher {
  /**
   * Releases alerts held back while a game ran (`whilePlaying: false`). The hub calls it whenever
   * the slot stops running: a pause, a game that ended or was replaced, a classic child that exited.
   */
  releaseHeld(): void;
  /** The same as `releaseHeld` (its first name). */
  onGamePaused(): void;
  dispose(): void;
}

/** Subscribes to the registry and raises needs-you alerts. */
export function createAlertDispatcher(deps: AlertDispatcherDeps): AlertDispatcher {
  /** key → `since` already alerted, so one transition alerts once. */
  const alerted = new Map<string, number>();
  /** Held whole (`whilePlaying` off). */
  const heldAll = new Set<string>();
  /** key → `since` whose desktop notification waits for a classic child to exit. */
  const heldNotice = new Map<string, number>();
  let lastTerminalAlert = Number.NEGATIVE_INFINITY;

  const current = (v: SessionView | undefined): v is SessionView => v !== undefined && needsYou(v.shown) && !v.hidden;

  const input = (views: readonly SessionView[], playing: PlayingKind | undefined, now: number): AlertInput => {
    const settings = deps.settings();
    return {
      views,
      level: settings.needsYou,
      osNotify: settings.osNotify,
      whilePlaying: settings.whilePlaying,
      ...(playing !== undefined ? { playing } : {}),
      focused: deps.focused(),
      protocols: deps.protocols(),
      now,
      limited: now - lastTerminalAlert < ALERT_MIN_INTERVAL_MS,
    };
  };

  const fire = (keys: readonly string[]): void => {
    const views = keys.map((k) => deps.registry.get(k)).filter((v): v is SessionView => current(v) && alerted.get(v.key) !== v.record.since);
    if (views.length === 0) return;
    const now = deps.now();
    const playing = deps.playing();
    const plan = planNeedsYouAlert(input(views, playing, now));
    if (plan.hold === 'all') {
      for (const v of views) heldAll.add(v.key);
      return;
    }
    for (const v of views) alerted.set(v.key, v.record.since);
    if (plan.hold === 'notice') for (const v of views) heldNotice.set(v.key, v.record.since);
    if (plan.sequence === undefined) return;
    lastTerminalAlert = now;
    if (plan.notice !== undefined && deps.desktop !== undefined) deps.desktop(plan.notice.title, plan.notice.body);
    else if (playing === 'classic' && plan.sequence === BEL) (deps.bell ?? (() => deps.writeRaw(BEL)))();
    else deps.writeRaw(plan.sequence);
  };

  const unsubscribe = deps.registry.subscribe((change: SessionChange) => {
    if (change.kind === 'removed')
      for (const k of change.keys) {
        alerted.delete(k);
        heldNotice.delete(k);
      }
    if (change.alerts.length > 0) fire(change.alerts);
  });

  const releaseHeld = (): void => {
    if (heldAll.size > 0) {
      const keys = [...heldAll];
      heldAll.clear();
      fire(keys);
    }
    if (heldNotice.size === 0) return;
    const notices = [...heldNotice];
    heldNotice.clear();
    // Only transitions that still need the player, and only a real desktop notification: the BEL
    // already rang while the classic game ran.
    const views = notices.map(([k, since]) => {
      const v = deps.registry.get(k);
      return current(v) && v.record.since === since ? v : undefined;
    }).filter((v): v is SessionView => v !== undefined);
    if (views.length === 0) return;
    const now = deps.now();
    const { sequence, notice } = loudAlert(input(views, undefined, now));
    const system = notice !== undefined ? deps.desktop : undefined;
    if (sequence === BEL && system === undefined) return;
    lastTerminalAlert = now;
    if (system !== undefined) system(notice!.title, notice!.body);
    else deps.writeRaw(sequence);
  };

  return {
    releaseHeld,
    onGamePaused: releaseHeld,
    dispose() {
      unsubscribe();
      heldAll.clear();
      heldNotice.clear();
    },
  };
}
