/**
 * What the opponent has to say about Splat Standoff (`GameModule.talk`). Both ducks plan in secret and
 * hide behind covers, so it reads only what the rules made public: that it has locked in, and the
 * record of a round once the reveal has played it. Never where anybody stands.
 */

import type { TalkCue } from '../../engine/contracts/index.js';
import { AGAIN, GREET, LOST, THINKING, WON } from '../../engine/util/talk-lines.js';
import { revealLength, type SplatGame } from './module-state.js';

export const SPLAT_LINES = Object.freeze({
  greet: [...GREET.slice(0, 2), 'I brought blue. It suits you.', 'Hide well. I am very good at guessing.'],
  newSet: ['New set. Clean feathers.', 'Fresh paint, fresh start.', 'I have a new hiding place. It is the same one.'],
  lastFeather: ['Last feather. Nobody sneeze.', 'One splat decides. I am calm. So calm.'],
  ready: ['Locked in. Are you?', 'My plan is perfect. Probably.', 'Ready. I am already smiling.', 'I know what you are thinking. Do I?'],
  iHit: ['Splat! Right on the beak.', 'That colour looks good on you.', 'Found you!', 'Peekaboo.', 'I aimed for that. Honestly.'],
  youHit: ['Hey! I just washed these.', 'Ow. Good shot.', 'Lucky splash.', 'How did you know?!', 'Blue was fine. Pink is not my colour.'],
  bothHit: ['We are both idiots. Colourful idiots.', 'Splat and splat. Fair.'],
  iBlock: ['Nice try. I have a wall.', 'Clonk. My cover says hello.', 'Not today!'],
  youBlock: ['You braced? Rude.', 'Good wall. I hate it.', 'My beautiful paint. Wasted.'],
  youMiss: ['Missed me!', 'Was that meant for me?', 'The grass did nothing to you.', 'So much paint. So little duck.'],
  iMiss: ['You were supposed to be there.', 'I was only warming up.', 'Hm. The wind. There is no wind.'],
  quiet: ['Awfully quiet over there.', 'Nobody shoots. Suspicious.', 'I can hear you breathing.'],
  setWon: ['That set is mine.', 'One for the blue corner.'],
  setLost: ['Your set. I was being polite.', 'Fine. Next one.'],
} satisfies Record<string, readonly string[]>);
const L = SPLAT_LINES;

const THINK: readonly string[] = Object.freeze([...THINKING.slice(0, 5), 'Left. No, right. {n} times over.', 'Where would I hide if I were you?', 'Mixing paint. {n} drops.']);

/** `GameModule.talk`. */
export function splatTalk(state: SplatGame, seat: number): TalkCue | undefined {
  // Nobody chats through the drill.
  if ((seat !== 0 && seat !== 1) || state.howto >= 0) return undefined;
  const you = 1 - seat;
  // (A set can go to Last Feather more than once.)
  const at = `${state.match}:${state.set}:${state.suddenDeaths}:${state.round}`;
  const words = { mine: String(state.sets[seat]), yours: String(state.sets[you]), round: String(state.match + 1) };
  if (state.phase === 'place' || state.phase === 'plan') {
    const locked = state.commits[seat] !== null || state.sealed[seat] === true;
    if (locked) return { id: `${at}:set`, mood: 'calm', lines: state.phase === 'plan' ? L.ready : [] };
    const thinking = { lines: THINK, from: 625, pace: 70_000 };
    const id = `${at}:plan`;
    if (state.phase === 'plan') return { id, mood: 'calm', lines: [], thinking };
    if (state.lastFeather) return { id, mood: 'threatened', big: true, lines: L.lastFeather, thinking };
    if (state.set > 0) return { id, mood: 'greet', lines: L.newSet, thinking };
    return { id, mood: 'greet', big: true, lines: state.match === 0 ? L.greet : AGAIN, words, thinking };
  }
  if (state.phase === 'match-over') {
    const won = state.matchWinner === seat;
    return { id: `${state.match}:end`, mood: won ? 'win' : 'loss', big: true, lines: won ? WON : LOST, words };
  }
  if (state.phase === 'set-over') return { id: `${at}:over`, mood: state.setWinner === seat ? 'took' : 'lost', big: true, lines: state.setWinner === seat ? L.setWon : L.setLost };
  // The reveal plays the round first; a word about it any sooner would give the end away.
  const { last } = state;
  if (last === null || state.phaseFrames < revealLength(last)) return { id: `${at}:act`, mood: 'calm', lines: [] };
  const [me, them] = [last.sides[seat as 0 | 1], last.sides[you as 0 | 1]];
  const id = `${at}:shown`;
  if (me.hurt && them.hurt) return { id, mood: 'lost', big: true, lines: L.bothHit };
  if (them.hurt) return { id, mood: 'took', big: true, lines: L.iHit };
  if (me.hurt) return { id, mood: 'lost', big: true, lines: L.youHit };
  if (them.result === 'blocked') return { id, mood: 'strong', lines: L.iBlock };
  if (me.result === 'blocked') return { id, mood: 'lost', lines: L.youBlock };
  // (A near miss counts as a miss here: how near it was is for the player to find out.)
  if (them.result === 'miss' || them.result === 'near') return { id, mood: 'took', lines: L.youMiss };
  if (me.result === 'miss' || me.result === 'near') return { id, mood: 'lost', lines: L.iMiss };
  return { id, mood: 'calm', lines: L.quiet };
}
