/**
 * What the opponent has to say about Rock Paper Scissors (`GameModule.talk`): your habits, the round,
 * the match. A throw is a secret until both hands are out, so nothing here looks at `hidden`.
 */

import type { TalkCue } from '../../engine/contracts/index.js';
import { AGAIN, GREET, LOST, THINKING, WON } from '../../engine/util/talk-lines.js';
import { TARGET, type RpsGame } from './module-state.js';

export const RPS_LINES = Object.freeze({
  greet: [...GREET, 'I can read minds. Yours has a lot of rock in it.', 'Hands ready? Mine are wings. It is complicated.'],
  chosen: ['I have chosen. You will never guess it.', 'Locked in. My wing is steady.', 'Ready. Are you?', 'My mind is made up. All of it.', 'I know what I am doing. This time.'],
  /** Said only when one throw makes up at least half of the last ones. */
  loveRock: ["You love rock, don't you?", 'Rock again? I am taking notes.'],
  lovePaper: ['Paper again? Cute. Predictable, but cute.', 'So much paper. Are you filing a complaint?'],
  loveScissors: ['Scissors, always scissors. I see you.', 'Careful with all those scissors.'],
  streak: ['Three times {throw}. I count on a fourth.', '{throw}, {throw}, {throw}. I see a pattern.'],
  myPoint: ['One more and the match is mine. No pressure.', 'Match point. I can hear the crowd. All of it.'],
  yourPoint: ['One more and you have me. Gulp.', 'Match point for you. My wing is shaking.'],
  bothPoint: ['Everything on this one. Deep breath.', 'Last round. Whoever wins gets the pond.'],
  iWin: ['Read you like a book.', 'Predictable. Thank you.', 'Point for the duck.', 'I felt that one coming.', 'That is what practice in the mirror does.'],
  iWinRock: ['Rock. Simple. Honest. Mine.', 'Scissors never stood a chance.'],
  iWinPaper: ['All wrapped up. You are welcome.', 'Paper. Never argue with paperwork.'],
  iWinScissors: ['Paper-thin strategy on your part.', 'Snip. Sorry about your paper.'],
  youWin: ['Ugh. Fine, that one is yours.', 'Lucky. Do not get used to it.', 'Okay, I did not see that coming.', 'My wing slipped.', 'Good one. I will remember that.'],
  tie: ['Great minds throw alike.', 'A tie. Suspicious, honestly.', 'Stop copying me. Or keep going.', 'Same! Shall we call it fate?'],
  ties: ['{ties} ties in a row. Are we related?', '{ties} ties. Now it is getting weird.'],
} satisfies Record<string, readonly string[]>);
const L = RPS_LINES;

const THROW = ['Rock', 'Paper', 'Scissors'] as const;
const LOVE = [L.loveRock, L.lovePaper, L.loveScissors] as const;
const WITH = [L.iWinRock, L.iWinPaper, L.iWinScissors] as const;

const THINK: readonly string[] = Object.freeze([...THINKING, 'Reading your mind. {n} pages in.', 'Rock? Paper? {n} duels in my head.', 'You think that I think… {n} times over.']);

/** `GameModule.talk`. */
export function rpsTalk(state: RpsGame, seat: number): TalkCue | undefined {
  if (seat !== 0 && seat !== 1) return undefined;
  const you = 1 - seat;
  const words = { mine: String(state.matches[seat]), yours: String(state.matches[you]), round: String(state.match + 1), ties: String(state.drawStreak) };
  const at = `${state.match}:${state.round}`;
  if (state.phase === 'over') {
    const won = state.matchWinner === seat;
    return { id: `${state.match}:end`, mood: won ? 'win' : 'loss', big: true, lines: won ? WON : LOST, words };
  }
  if (state.phase === 'reveal') {
    const id = `${at}:shown`;
    if (state.roundWinner < 0) return { id, mood: 'calm', big: true, lines: state.drawStreak >= 3 ? L.ties : L.tie, words };
    if (state.roundWinner !== seat) return { id, mood: 'lost', big: true, lines: L.youWin };
    return { id, mood: 'took', big: true, lines: [...L.iWin, ...(WITH[state.shown[seat]!] ?? [])] };
  }
  if (state.locked[seat]) return { id: `${at}:set`, mood: 'calm', ...(state.round === 0 ? { lines: [] } : ready(state, you)) };
  const thinking = { lines: THINK, from: 3 ** 5, pace: 90_000 };
  const id = `${at}:choose`;
  if (state.round === 0) return { id, mood: 'greet', big: true, lines: state.match === 0 ? L.greet : AGAIN, words, thinking };
  const point = [state.score[seat] === TARGET - 1, state.score[you] === TARGET - 1];
  // Only the first time a side stands there: after a tie it is no news.
  if (state.drawStreak === 0 && (point[0] || point[1])) return { id, mood: point[0] ? 'threat' : 'threatened', lines: point[0] && point[1] ? L.bothPoint : point[0] ? L.myPoint : L.yourPoint, thinking };
  return { id, mood: 'calm', lines: [], thinking };
}

/** It has thrown and waits: what it makes of the throws you showed so far. */
function ready(state: RpsGame, you: 0 | 1 | number): Pick<TalkCue, 'lines' | 'words'> {
  const shown = state.history[you as 0 | 1];
  const last = shown[shown.length - 1];
  if (last !== undefined && shown.length >= 3 && shown.slice(-3).every((m) => m === last)) return { lines: L.streak, words: { throw: THROW[last] ?? '' } };
  if (shown.length >= 4) {
    for (const m of [0, 1, 2]) if (shown.filter((x) => x === m).length * 2 >= shown.length && m === last) return { lines: [...LOVE[m]!, ...L.chosen] };
  }
  return { lines: L.chosen };
}
