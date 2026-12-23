/**
 * Who sits at the table, for the quick chat (`GameModule.talk`). The ducks here have lines and bubbles
 * of their own, so a moment has no words to choose from: the only thing said this way is the answer to
 * what the player said, which the renderer puts in that duck's bubble.
 */

import type { TalkCue } from '../../engine/contracts/index.js';
import type { QbGame } from './state.js';

const NONE: readonly string[] = Object.freeze([]);

/** `GameModule.talk`. Says only what the whole table sees: never a die, never a chance. */
export function qbTalk(state: QbGame, seat: number): TalkCue | undefined {
  if (!Number.isInteger(seat) || seat < 0 || seat >= state.n || state.setup !== null) return undefined;
  if (state.phase === 'over') return { id: `${state.match}:end`, mood: state.winner === seat ? 'win' : 'loss', lines: NONE };
  return { id: `${state.match}:${state.round}`, mood: 'calm', lines: NONE };
}
