/**
 * The sessions side of the hub bus (app.ts HubCommand / HubNotice), ready for the host to attach:
 *
 * - `session.jump` / `session.jump-urgent`: first `pauseForJump()` (the host pauses the live game
 *   with 'session-jump' and opens its pause menu: one game live, and `/play` returns to it paused,
 *   O3), then `jump.started`, the jump, `jump.result`. `jump-urgent` with nobody waiting shows an
 *   info toast instead and pauses nothing. A session that has ended (gone, DEC-1) pauses nothing
 *   either: there is no window to go to, and `jump.result` says so.
 * - `session.seen` / `session.hide` / `session.unhide`: straight to the registry.
 * - Every registry change becomes a `sessions.changed` notice (counts + alerts).
 *
 * The host uses this instead of handling those commands itself; the game slot stays the host's.
 */

import type { HubBus, HubCommand } from '../contracts/app.js';
import { TOAST_TTL_MS } from '../contracts/app.js';
import type { SessionRegistry } from '../contracts/session-registry.js';

/** What the handler needs. */
export interface SessionCommandDeps {
  readonly bus: HubBus;
  readonly registry: SessionRegistry;
  /**
   * Pauses the live game for a jump and opens its pause menu. Called before the window chain runs.
   * Default: `bus.command({ type: 'game.pause', reason: 'session-jump' })`.
   */
  readonly pauseForJump?: () => void;
  readonly now: () => number;
}

/** Attaches the handler; returns the function that detaches it. */
export function attachSessionCommands(deps: SessionCommandDeps): () => void {
  const { bus, registry } = deps;
  const pause = deps.pauseForJump ?? (() => bus.command({ type: 'game.pause', reason: 'session-jump' }));

  const jumpTo = (key: string): void => {
    // The registry answers a gone session with directions only: no reason to pause the game.
    const view = registry.get(key);
    if (view === undefined || (view.shown !== 'gone' && view.record.state !== 'gone')) pause();
    bus.notify({ type: 'jump.started', key });
    void registry.jump(key).then((result) => bus.notify({ type: 'jump.result', key, result }));
  };

  const offCommand = bus.onCommand((cmd: HubCommand) => {
    switch (cmd.type) {
      case 'session.jump':
        jumpTo(cmd.key);
        return;
      case 'session.jump-urgent': {
        const urgent = registry.mostUrgent();
        if (urgent !== undefined) jumpTo(urgent.key);
        else bus.notify({ type: 'toast', toast: { id: 'sessions.nobody-waiting', level: 'info', text: 'No session needs you right now.', createdAt: deps.now(), ttlMs: TOAST_TTL_MS } });
        return;
      }
      case 'session.seen':
        registry.markSeen(cmd.key);
        return;
      case 'session.hide':
        registry.hide(cmd.key);
        return;
      case 'session.unhide':
        registry.unhide(cmd.key);
        return;
      default:
        return;
    }
  });

  const offChange = registry.subscribe((change) => {
    bus.notify({ type: 'sessions.changed', counts: registry.counts(), alerts: change.alerts });
  });

  return () => {
    offCommand();
    offChange();
  };
}
