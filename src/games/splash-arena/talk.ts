/**
 * What the opponent has to say about Splash Arena (`GameModule.talk`): before the first round, when it
 * is soaked, and at the end of a round and of the match. In between it swims.
 */

import type { TalkCue } from '../../engine/contracts/index.js';
import { LOST, WON } from '../../engine/util/talk-lines.js';
import { Mode, Phase, winsNeeded, type SplashState } from './rules.js';

/** At most 18 characters each: the panel of an 80-column window has one row for them. */
export const SPLASH_LINES = Object.freeze({
  greet: ['Mind the splash.', 'I brought a towel.', 'Stay dry. Try it.', 'Not behind me!'],
  out: ['Soaked. Carry on.', 'I am out. And wet.', 'Towel, please.'],
  wonRound: ['That one is mine.', 'One dot for me.', 'Did you see that?'],
  lostRound: ['Well splashed.', 'Fine. Your round.', 'Nice swimming.'],
  others: ['Neither of us!', 'We both watched.'],
  nobody: ['We all got wet.', 'A wet draw.'],
} satisfies Record<string, readonly string[]>);
const L = SPLASH_LINES;

/** `GameModule.talk`. Says only what everybody at the pond sees: not what a reed hides, nor where a bot is going. */
export function splashTalk(state: SplashState, seat: number): TalkCue | undefined {
  const me = Number.isInteger(seat) && seat >= 0 && seat < state.ducksN ? state.ducks[seat] : undefined;
  if (me === undefined || state.attract !== 0 || state.phase === Phase.Setup) return undefined;
  const you = seat === 0 ? 1 : 0;
  const at = `${state.matchNo}:${state.round}`;
  if (state.phase === Phase.MatchOver) {
    const end = { id: `${state.matchNo}:end`, big: true, words: { mine: String(me.wins), yours: String(state.ducks[you]!.wins), round: String(state.round) } } as const;
    if (state.matchWinner === seat) return { ...end, mood: 'win', lines: WON };
    return state.matchWinner === you ? { ...end, mood: 'loss', lines: LOST } : { ...end, mood: 'draw', lines: L.others };
  }
  // The round that ends the match has the match's own line, a moment later.
  if (state.phase === Phase.RoundOver && !state.ducks.some((d) => d.on === 1 && d.wins >= winsNeeded(state))) {
    const id = `${at}:over`;
    if (state.roundWinner === seat) return { id, mood: 'took', big: true, lines: L.wonRound };
    if (state.roundWinner === you) return { id, mood: 'lost', big: true, lines: L.lostRound };
    return { id, mood: 'calm', lines: state.roundWinner < 0 ? L.nobody : L.others };
  }
  if (state.phase === Phase.Countdown && state.round === 1) return { id: `${at}:greet`, mood: 'greet', big: true, lines: L.greet };
  // In Party a soaked duck is back in a moment.
  if (state.phase === Phase.Play && state.mode === Mode.Classic && me.alive === 0) return { id: `${at}:out`, mood: 'lost', big: true, lines: L.out };
  return { id: at, mood: 'calm', lines: [] };
}
