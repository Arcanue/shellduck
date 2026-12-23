/**
 * A running match of an engine game as the LAN service hands it to the hub: the game's own screen
 * (src/net/games/screen.ts) and, in words, who holds the match and how it ended. The hub's game host
 * plays it in its slot (src/hub/match.ts).
 */

import type { DuckFace } from '../../engine/contracts/index.js';
import type { NetScreen } from '../../net/games/index.js';
import type { MatchEnd, MatchLink, TableState } from '../../net/session/index.js';
import type { LanMatchCard } from '../contracts/index.js';

/** The friend across the table: the picture of their duck, and the quick chat both ways (numbers of `QUICK_SAYS`, never text). */
export interface LanMatchFriend {
  /** Their duck, once their computer told of it. */
  duck(): DuckFace | undefined;
  /** Says something, during the match and while its end is on screen. */
  send(what: number): void;
  /** They said something this build knows. While nobody listens it goes to the table instead. */
  onSay(listener: (what: number) => void): () => void;
}

export interface LanMatch {
  readonly gameId: string;
  readonly title: string;
  readonly screen: NetScreen<unknown, unknown>;
  /** Left out: their Shellduck is too old for ducks and quick chat. */
  readonly friend?: LanMatchFriend;
  /** The card over the picture now: somebody else holds the match, or it ended. */
  card(): LanMatchCard | undefined;
}

/** How a match ended, short: who won, and why. `played`: the game's own words for a match that was played out. */
export function endCard(end: MatchEnd, names: readonly string[], you: number, played?: string): LanMatchCard {
  const name = (seat: number | undefined): string => (seat === undefined ? '' : names[seat]) || 'Your friend';
  const outcome = end.winner === undefined ? 'none' : end.winner === 'draw' ? 'draw' : end.winner === you ? 'win' : 'loss';
  const mine = end.seat === you;
  const line = ((): string | undefined => {
    switch (end.reason) {
      case 'finished':
        return played;
      case 'forfeit':
        return mine ? 'You gave up.' : `${name(end.seat)} gave up.`;
      case 'peer-left':
        return mine ? 'You left.' : `${name(end.seat)} left.`;
      case 'peer-timeout':
        // The same on both screens: the computer that slept cannot tell that it was the one that went.
        return 'The connection was lost.';
      case 'turn-timeout':
        return mine ? 'You ran out of time.' : `${name(end.seat)} ran out of time.`;
      case 'table-closed':
        return `${name(0)} closed the table.`;
      case 'desync':
      case 'misbehaved':
        return 'The two games did not match.';
    }
  })();
  const title = outcome === 'win' ? 'You won' : outcome === 'draw' ? 'A draw' : outcome === 'loss' ? `${name(end.winner as number)} won` : end.reason === 'desync' || end.reason === 'misbehaved' ? 'Match stopped' : 'Match over';
  return { kind: 'end', title, outcome, ...(line !== undefined ? { line } : {}) };
}

/** Who holds the match, when it is not this player alone. */
export function heldCard(table: Pick<TableState, 'held' | 'givingUp' | 'seats'>): LanMatchCard | undefined {
  if (!table.held) return undefined;
  // The host's computer says how it ended; that is a moment away.
  if (table.givingUp) return { kind: 'held', title: 'Giving up' };
  const silent = table.seats.find((s) => s.taken && s.liveness === 'waiting');
  const left = (ms: number | undefined): Pick<LanMatchCard, 'leftMs'> => (ms !== undefined ? { leftMs: ms } : {});
  if (silent !== undefined) return { kind: 'held', title: silent.you ? 'No connection' : `Waiting for ${silent.name}`, ...left(silent.graceLeftMs) };
  const other = table.seats.find((s) => s.taken && s.paused && !s.you);
  if (other === undefined) return undefined;
  return { kind: 'held', title: other.away ? `${other.name} stepped away` : `${other.name} paused`, ...left(other.pauseLeftMs) };
}

/** The match on `link`, for the hub. `table`: the table as this end sees it now. `friend`: left out for one who knows no quick chat. */
export function lanMatch(game: { readonly id: string; readonly title: string }, link: MatchLink, screen: NetScreen<unknown, unknown>, table: () => TableState | undefined, friend?: LanMatchFriend): LanMatch {
  return {
    gameId: game.id,
    title: game.title,
    screen,
    ...(friend !== undefined ? { friend } : {}),
    card() {
      if (link.ended !== undefined) return endCard(link.ended, link.names, link.localSeat, screen.ending?.());
      const now = table();
      return now === undefined || !link.held ? undefined : heldCard(now);
    },
  };
}
