/**
 * What the hub's own events mean for a running match with a friend (one game at a time, synthesis §3.10):
 * - the match itself in the slot: it is held while its pause menu is open or it is not on screen, and
 *   goes on when it runs again;
 * - a jump to an agent session holds it as "away";
 * - a local game coming to the slot (started, or resumed) holds it as "away" too, and the player is
 *   told so: the friend never waits for somebody who plays something else.
 * Outside a match all of it does nothing.
 */

import type { HubNotice } from '../contracts/index.js';

/** The part of the hub's LAN service the notices drive. */
export interface LanAwayTarget {
  pause(paused: boolean): void;
  noteJump(): void;
  noteAway(): void;
  noteLocalGame(title: string): void;
}

/** A listener for the hub bus's notices. `titleOf` names a game id for the player. */
export function lanNoticeListener(lan: LanAwayTarget, titleOf: (gameId: string) => string): (notice: HubNotice) => void {
  let running = false;
  /** The slot held the match at the last notice. */
  let match = false;
  return (notice) => {
    if (notice.type === 'jump.started') {
      lan.noteJump();
      return;
    }
    if (notice.type !== 'game.changed') return;
    const slot = notice.slot;
    if (slot.status !== 'idle' && slot.match === true) {
      running = false;
      match = true;
      if (slot.over === true) return;
      if (slot.status === 'running') lan.pause(false);
      else if (slot.pausedBy === 'session-jump') lan.noteJump();
      else if (slot.pausedBy === 'host') lan.noteAway();
      else lan.pause(true);
      return;
    }
    // Its screen went away (an error in the game) and the match goes on.
    if (slot.status === 'idle' && match) lan.noteAway();
    match = false;
    const now = slot.status === 'running';
    if (now && !running) lan.noteLocalGame(titleOf(slot.gameId));
    running = now;
  };
}
