/**
 * Pond Stones: the smallest game a table can play, for the tests of the table and its messages. It is
 * not offered to players: it has no screen, only the plain `view` the tests read.
 *
 * A row of stones lies in the pond; a turn takes one, two or three, and whoever takes the last wins.
 * It runs on game model A (`src/net/session/turn.ts`). A move is one byte: how many stones.
 */

import { hash32 } from '../../../engine/contracts/index.js';
import type { LanPlayView } from '../../contracts/index.js';
import { createTurnSession, type MatchLink, type TurnGame } from '../../../net/session/index.js';
import type { LanGameAdapter, LanPlay } from '../games.js';

export interface StonesState {
  pile: number;
  /** What the pile started with, for the picture. */
  start: number;
  toMove: number;
  seats: number;
  /** Who took the last stone. */
  winner: number | undefined;
  /** The last move, for the status line: who took how many. */
  last: { seat: number; took: number } | undefined;
}

const PILES: Readonly<Record<string, number>> = { small: 12, medium: 21, large: 30 };
const MAX_PILE = 30;
const NONE = 255;

/** The rules. Pure: the same on both computers. */
export const STONES_RULES: TurnGame<StonesState> = {
  init({ seed, seats, round, options }) {
    const start = PILES[options['pile'] ?? ''] ?? PILES['medium']!;
    // The seed picks who begins; in a rematch the other player does.
    return { pile: start, start, toMove: ((seed >>> 0) + round) % seats, seats, winner: undefined, last: undefined };
  },
  turn: (s) => (s.pile === 0 ? undefined : s.toMove),
  legal: (s, seat, move) => s.pile > 0 && seat === s.toMove && move.length === 1 && move[0]! >= 1 && move[0]! <= 3 && move[0]! <= s.pile,
  apply(s, seat, move) {
    const took = move[0]!;
    s.pile -= took;
    s.last = { seat, took };
    if (s.pile === 0) s.winner = seat;
    else s.toMove = (s.toMove + 1) % s.seats;
  },
  hash: (s) => hash32(STONES_RULES.snapshot(s)),
  snapshot: (s) => Uint8Array.of(s.pile, s.start, s.toMove, s.seats, s.winner ?? NONE, s.last?.seat ?? NONE, s.last?.took ?? 0),
  restore(bytes) {
    if (bytes.length !== 7) throw new RangeError('stones: a snapshot is seven bytes');
    const [pile, start, toMove, seats, winner, lastSeat, lastTook] = bytes as unknown as [number, number, number, number, number, number, number];
    const ok =
      start >= 1 && start <= MAX_PILE && pile <= start && seats >= 2 && seats <= 8 && toMove < seats && (winner === NONE ? pile > 0 : winner < seats && pile === 0) && (lastSeat === NONE ? lastTook === 0 : lastSeat < seats && lastTook >= 1 && lastTook <= 3);
    if (!ok) throw new RangeError('stones: not a state');
    return { pile, start, toMove, seats, winner: winner === NONE ? undefined : winner, last: lastSeat === NONE ? undefined : { seat: lastSeat, took: lastTook } };
  },
  winner: (s) => s.winner,
};

/** The pile as a line of text: stones still there, then the gaps of those taken. */
export function stonesPicture(pile: number, start: number): string {
  return `${'o '.repeat(pile)}${'. '.repeat(Math.max(0, start - pile))}`.trimEnd();
}

function play(link: MatchLink): LanPlay {
  const session = createTurnSession(STONES_RULES, link, { maxMoveBytes: 1 });
  const me = link.localSeat;
  const name = (seat: number): string => (seat === me ? 'You' : (link.names[seat] ?? 'The other player'));
  let refused = false;
  const stopRefused = session.onChange((event) => {
    refused = event.kind === 'rejected';
  });
  return {
    view(): LanPlayView {
      const s = session.state;
      const last = s.last === undefined ? '' : `${name(s.last.seat)} took ${s.last.took}. `;
      let status: string;
      if (s.winner !== undefined) status = `${last}${s.winner === me ? 'You took the last stone: you win.' : `${name(s.winner)} took the last stone and wins.`}`;
      else if (!session.inStep) status = 'Catching up with the host…';
      else if (refused) status = 'The host did not take that move. Try again.';
      else if (session.myTurn) status = `${last}Your turn: take 1, 2 or 3.`;
      else status = `${last}Waiting for ${link.names[s.toMove] ?? 'the other player'}.`;
      const can = session.myTurn && !link.held && link.ended === undefined;
      return {
        status,
        board: [stonesPicture(s.pile, s.start), `${s.pile} of ${s.start} stones left`],
        actions: [1, 2, 3].map((n) => ({ id: `take-${n}`, label: `Take ${n}`, enabled: can && n <= s.pile })),
      };
    },
    act(id) {
      const n = id === 'take-1' ? 1 : id === 'take-2' ? 2 : id === 'take-3' ? 3 : 0;
      if (n > 0) session.play(Uint8Array.of(n));
    },
    onChange: (listener) => session.onChange(() => listener()),
    dispose() {
      stopRefused();
      session.dispose();
    },
  };
}

/** Pond Stones as a LAN game. */
export const STONES: LanGameAdapter = Object.freeze({
  id: 'pond-stones',
  title: 'Pond Stones',
  simAbi: 'stones-1',
  seats: Object.freeze({ min: 2, max: 2 }),
  options: Object.freeze([
    Object.freeze({
      key: 'pile',
      label: 'Stones',
      default: 'medium',
      values: Object.freeze([Object.freeze({ value: 'small', label: '12' }), Object.freeze({ value: 'medium', label: '21' }), Object.freeze({ value: 'large', label: '30' })]),
    }),
  ]),
  play,
});
