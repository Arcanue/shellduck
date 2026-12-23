/**
 * The game models a match can run on, and the seam for the one that is not in this folder.
 *
 * | Model | Engine `NetClass` | Here | For |
 * | --- | --- | --- | --- |
 * | A | 'turn' | turn.ts `createTurnSession` | board games: the host referees, a state hash every move |
 * | B | 'commit-reveal' | commit.ts `createCommitSession` | simultaneous blind choices |
 * | - | 'host-secret' | secrets.ts `createSecretsSession` | each side has something to hide: sealed, answered for, opened at the end |
 * | C | 'same-seed' | race.ts `createRaceSession` | everybody plays the same seed, results compared |
 * | D | 'lockstep', 'rollback' | not here: `RealtimeMatchSeam` | real-time play (the realtime stream) |
 *
 * A turn game with hidden hands (Quack Bluff) plays on secrets.ts too: its spec says so, not its class.
 * No computer, the host included, is trusted with the other's secret. 'authoritative' games are a later model on the same seam.
 *
 * Every model is written against `MatchLink` (table.ts) and nothing else: the lobby starts a match,
 * hands each end its link, and carries the model's messages without reading them.
 */

import type { MatchLink } from './table.js';

/** The models the lobby can start a match on. */
export type NetModelId = 'turn' | 'commit-reveal' | 'secrets' | 'same-seed' | 'realtime';

/** The model a game of an engine `NetClass` plays on, or undefined for one that has no LAN play. */
export function modelFor(net: string): NetModelId | undefined {
  switch (net) {
    case 'turn':
      return 'turn';
    case 'host-secret':
      return 'secrets';
    case 'commit-reveal':
      return 'commit-reveal';
    case 'same-seed':
      return 'same-seed';
    case 'lockstep':
    case 'rollback':
      return 'realtime';
    default:
      return undefined;
  }
}

/**
 * THE SEAM FOR MODEL D (real-time lockstep and rollback, built by the realtime stream).
 *
 * A rollback session is one more model on a `MatchLink`, exactly like the three here. What it gets:
 * - `seed`, `round`, `options`, `names`, `localSeat`, `isHost`: both ends build the same simulation.
 *   The sim-ABI of every game was compared in the friend handshake and again by the host at start.
 * - `sendState` / `onMessage(…, 'state')`: the unreliable-sequenced channel for inputs (one
 *   datagram, at most 1000 bytes, newest wins; send the last few frames' inputs in each one).
 * - `send` / `onMessage(…, 'reliable')`: checksums, and a snapshot for a resync or a late join (up
 *   to 64 KiB, fragmented by the transport).
 * - `held` / `onHeld`: pause as a network input. The lobby already agrees on who holds the match
 *   (a player's pause, a session jump, a computer that went quiet), so the model only has to stop
 *   advancing frames while `held` is true and count down 3-2-1 when it clears.
 * - `abort('desync')` when checksums differ and a snapshot does not fix it; `finish(winner)` from
 *   the host when the simulation says the match is over.
 * - `clock`: the engine clock for the frame timer; never the wall clock.
 *
 * The lobby's per-link allowance (limits.ts `statePerSec`) is sized for turn games and progress
 * bars. A 60 Hz model asks the hub for a session with a larger one (`PeerSessionOptions.limits`).
 */
export type RealtimeMatchSeam = Pick<MatchLink, 'matchId' | 'round' | 'seed' | 'gameId' | 'options' | 'names' | 'localSeat' | 'isHost' | 'clock' | 'held' | 'ended' | 'send' | 'sendState' | 'onMessage' | 'onHeld' | 'onEnd' | 'finish' | 'abort'>;
