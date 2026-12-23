/**
 * What the other fighter has to say (`GameModule.talk`): a word before the first round, one after each
 * round and one at the end. Nothing during a round: nobody reads while they duck.
 */

import type { TalkCue } from '../../engine/contracts/index.js';
import { DREW, LOST, WON } from '../../engine/util/talk-lines.js';
import { Phase, ROUNDS_TO_WIN } from './data.js';
import { Screen, modeOf, type BrawlState } from './module-state.js';

export const BRAWL_LINES = Object.freeze({
  greet: ['Wings up. Let us dance.', 'I warmed up for this.', 'May the better beak win.', 'No biting. Mostly.'],
  wonRound: ['One for me.', 'Down you go.', 'Take a breath. Then again.', 'That was my good wing.'],
  lostRound: ['Ow. One to you.', 'You hit hard for a duck.', 'I felt that in my tail.', 'Fine. Now I am awake.'],
  bothDown: ['Both down? Embarrassing.', 'We even fall together.'],
} satisfies Record<string, readonly string[]>);
const L = BRAWL_LINES;

/** The modes with a rival. In the training room and the lesson there is a dummy, which does not talk. */
const RIVALS: readonly string[] = ['versus', 'arcade', 'tactics'];

/** `GameModule.talk`. */
export function brawlTalk(s: BrawlState, seat: number): TalkCue | undefined {
  if ((seat !== 0 && seat !== 1) || s.attract === 1 || (s.screen !== Screen.FIGHT && s.screen !== Screen.RESULT) || !RIVALS.includes(modeOf(s).id)) return undefined;
  const f = s.fight;
  const mine = f.p[seat]!.wins;
  const yours = f.p[1 - seat]!.wins;
  if (mine >= ROUNDS_TO_WIN || yours >= ROUNDS_TO_WIN) {
    const end = { id: `${s.matches}:end`, big: true, words: { mine: String(mine), yours: String(yours), round: String(f.round) } } as const;
    return mine === yours ? { ...end, mood: 'draw', lines: DREW } : mine > yours ? { ...end, mood: 'win', lines: WON } : { ...end, mood: 'loss', lines: LOST };
  }
  if (f.phase === Phase.INTRO && f.round === 1) return { id: `${s.matches}:greet`, mood: 'greet', big: true, lines: L.greet };
  if (f.phase === Phase.KO) {
    const id = `${s.matches}:${f.round}:down`;
    if (f.roundWinner === 2) return { id, mood: 'calm', big: true, lines: L.bothDown };
    return f.roundWinner === seat ? { id, mood: 'took', big: true, lines: L.wonRound } : { id, mood: 'lost', big: true, lines: L.lostRound };
  }
  return { id: `${s.matches}:${f.round}`, mood: 'calm', lines: [] };
}
