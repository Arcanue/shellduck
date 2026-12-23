/** What the opponent has to say about a round of Bread Lobbers (`GameModule.talk`): every throw, once it has landed. */

import type { TalkCue } from '../../engine/contracts/index.js';
import { AGAIN, DREW, GREET, LOST, THINKING, WON } from '../../engine/util/talk-lines.js';
import { WEAPONS } from './rules.js';
import { IN_PLAY, OUT_SOAKED, type LobGame, type ShotRecord } from './types.js';

/** A hit that took this much health is worth more than a shrug. */
const HEAVY = 30;

export const LOB_LINES = Object.freeze({
  greet: [...GREET.slice(0, 2), 'I baked all morning for this.', 'Nice bank. Shame about the holes in it soon.'],
  throwing: ['Catch!', 'Mind your head!', 'Fresh from the oven!', 'Incoming carbs!'],
  iHit: ['Crumbs! In a good way.', 'Bread is good for you.', 'You had something on your beak. Bread.'],
  iHitHard: ['Boom. Whole grain.', 'That one had seeds in it.', 'And that is why we bake.'],
  youHit: ['Ow. Was that sourdough?', 'Hey, watch the feathers.', 'I felt that. I also ate some.'],
  youHitHard: ['OW. Who taught you that?', 'My ears are ringing. Toast. I hear toast.', 'That was a whole loaf!'],
  youMiss: ['The fish say thank you.', 'Close! To something else.', 'Was that aimed at the sun?', 'You have to feed ME, not the pond.'],
  iMiss: ['I was testing the wind.', 'Hm. In my head that was perfect.', 'The pond had it coming.'],
  youSelf: ['Did you just throw bread at yourself?', 'I could help, but this is more fun.'],
  iSelf: ['Do not. Say. Anything.', 'That was a tactical self-toasting.'],
  soaked: ['Glug. I meant to swim.', 'I am out. And wet. And impressed.'],
  gone: ['I am done for. Avenge my bread.', 'I will watch from here. With snacks.'],
  others: ['Neither of us? Embarrassing.', 'We were both beaten by a side character.'],
} satisfies Record<string, readonly string[]>);
const L = LOB_LINES;

const THINK: readonly string[] = Object.freeze([...THINKING.slice(0, 5), 'Wind, angle, crust. {n} ways to throw.', 'Licking a wing. Feeling the wind.', 'Doing sums. {n} of them wrong.']);

/** `GameModule.talk`. */
export function lobTalk(state: LobGame, seat: number): TalkCue | undefined {
  const me = state.ducks[seat];
  if (me === undefined || seat >= state.seats || state.phase === 'ready') return undefined;
  const you = seat === 0 ? 1 : 0;
  const words = { mine: String(state.wins[seat]), yours: String(state.wins[you]), round: String(state.round + 1) };
  if (state.phase === 'over') {
    const id = `${state.round}:end`;
    if (state.winner === seat) return { id, mood: 'win', big: true, lines: WON, words };
    if (state.winner === you) return { id, mood: 'loss', big: true, lines: LOST, words };
    return { id, mood: 'draw', big: true, lines: state.winner < 0 ? DREW.slice(0, 1).concat(DREW.slice(2)) : L.others };
  }
  // With nobody left to play on, the round ends in a moment and has a line of its own.
  if (me.out !== IN_PLAY && state.ducks.filter((d) => d.out === IN_PLAY).length > 1) return { id: `${state.round}:out`, mood: 'lost', big: true, lines: me.out === OUT_SOAKED ? L.soaked : L.gone };
  const at = `${state.round}:${state.turnCount}`;
  const mine = state.turn === seat;
  if (state.phase !== 'aim') return { id: `${at}:fly`, mood: 'calm', lines: mine ? L.throwing : [] };
  const thinking = mine ? { thinking: { lines: THINK, from: 360, pace: 60_000 } } : {};
  const id = `${at}:aim`;
  const { last } = state;
  if (last === null) return state.turnCount <= 1 ? { id, mood: 'greet', big: true, lines: state.round === 0 ? L.greet : AGAIN, words, ...thinking } : { id, mood: 'calm', lines: [], ...thinking };
  // The one whose turn it is did not throw last, unless the turn before ran out: that throw was talked about already.
  return { id, mood: 'calm', lines: [], ...(last.seat === state.turn ? {} : about(last, seat, you)), ...thinking };
}

function about(last: ShotRecord, me: number, you: number): Partial<Pick<TalkCue, 'mood' | 'lines' | 'big'>> {
  const [mine, yours] = [last.damage[me] ?? 0, last.damage[you] ?? 0];
  const others = last.damage.some((v, i) => v > 0 && i !== last.seat);
  const harmless = last.warped || (WEAPONS[last.weapon]?.damage ?? 0) === 0;
  if (last.seat === me) {
    if (yours >= HEAVY) return { mood: 'took', big: true, lines: L.iHitHard };
    if (yours > 0) return { mood: 'took', big: true, lines: L.iHit };
    if (mine > 0) return { mood: 'lost', big: true, lines: L.iSelf };
    return others || harmless ? {} : { mood: 'lost', lines: L.iMiss };
  }
  if (last.seat !== you) return {};
  if (mine >= HEAVY) return { mood: 'lost', big: true, lines: L.youHitHard };
  if (mine > 0) return { mood: 'lost', big: true, lines: L.youHit };
  if (yours > 0) return { mood: 'took', big: true, lines: L.youSelf };
  return others || harmless ? {} : { mood: 'took', lines: L.youMiss };
}
