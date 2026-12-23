/**
 * What the opponent has to say about Wake Riders (`GameModule.talk`): before the first round, when it
 * is thrown, and at the end of a round and of the match. Nothing while it rides.
 */

import type { TalkCue } from '../../engine/contracts/index.js';
import { LOST, WON } from '../../engine/util/talk-lines.js';
import { MODE_ATTRACT, PHASE_COUNTDOWN, PHASE_MATCH_END, PHASE_RACE, PHASE_ROUND_END, PHASE_SETUP, type WakeState } from './module-state.js';

/** At most 14 characters each: they stand after the riders and a name in the row over the pond. */
export const WAKE_LINES = Object.freeze({
  greet: ['Mind my wake.', 'Can you swim?', 'Hold on tight.', 'Do keep up.'],
  out: ['Glug.', 'I meant that.', 'Swimming now.'],
  wonRound: ['My round.', 'Smooth, eh?', 'See my turn?'],
  lostRound: ['Nice riding.', 'Well ridden.', 'You ride well.'],
  others: ['Not us, then.', 'We swim home.'],
  nobody: ['Nobody left.', 'All wet.'],
} satisfies Record<string, readonly string[]>);
const L = WAKE_LINES;

/** `GameModule.talk`. */
export function wakeTalk(s: WakeState, seat: number): TalkCue | undefined {
  const me = Number.isInteger(seat) && seat >= 0 && seat < s.riders ? s.r[seat] : undefined;
  if (me === undefined || s.mode === MODE_ATTRACT || s.phase === PHASE_SETUP) return undefined;
  const you = seat === 0 ? 1 : 0;
  const at = `${s.matches}:${s.round}`;
  if (s.phase === PHASE_MATCH_END) {
    const end = { id: `${s.matches}:end`, big: true, words: { mine: String(me.points), yours: String(s.r[you]!.points), round: String(s.round) } } as const;
    if (s.matchWinner === seat) return { ...end, mood: 'win', lines: WON };
    return s.matchWinner === you ? { ...end, mood: 'loss', lines: LOST } : { ...end, mood: 'draw', lines: L.others };
  }
  // The round that ends the match has the match's own line, a moment later.
  if (s.phase === PHASE_ROUND_END && !s.r.some((r) => r.points >= s.target)) {
    const id = `${at}:over`;
    if (s.roundWinner === seat) return { id, mood: 'took', big: true, lines: L.wonRound };
    if (s.roundWinner === you) return { id, mood: 'lost', big: true, lines: L.lostRound };
    return { id, mood: 'calm', lines: s.roundWinner < 0 ? L.nobody : L.others };
  }
  if (s.phase === PHASE_COUNTDOWN && s.round <= 1) return { id: `${at}:greet`, mood: 'greet', big: true, lines: L.greet };
  if (s.phase === PHASE_RACE && !me.alive) return { id: `${at}:out`, mood: 'lost', big: true, lines: L.out };
  return { id: at, mood: 'calm', lines: [] };
}
