/**
 * What the opponent has to say about Pond Push (`GameModule.talk`): who went into the water, and who
 * put them there. Everybody plans in secret, so `plans` is not read here.
 */

import type { TalkCue } from '../../engine/contracts/index.js';
import { AGAIN, DREW, GREET, LOST, THINKING, WON } from '../../engine/util/talk-lines.js';
import { CRACK_AT, ducksLeft, type PondState } from './module-state.js';
import { FALL_FRAMES } from './physics.js';

export const POND_LINES = Object.freeze({
  greet: [...GREET.slice(0, 2), 'Mind the edge. It moves.', 'My ducks have been practising.'],
  ready: ['Locked in. Hold on to something.', 'Ready. My ducks are not.', 'All set. Shall we?'],
  iPushed: ['Splash! That one was yours.', 'Enjoy the water!', 'Bye bye, duckling.', 'Oops. On purpose.'],
  iPushedMany: ['{many} at once! Somebody film this.', 'Bowling! {many} of them!'],
  youPushed: ['Hey! He could not swim. Yes he could.', 'My duck! You monster.', 'Cold! Cold! Cold!', 'That was a good shove. I hate it.'],
  youPushedMany: ['{many} of mine?! In one go?', 'You planned that. Did you plan that?'],
  both: ['One each. Everybody is wet.', 'Your duck, my duck. Same pond.'],
  iceYours: ['The ice did that. I saw everything.', 'Mind the edge, I said.', 'The floe is on my side.'],
  iceMine: ['The ice! It moved! You all saw it!', 'Betrayed by frozen water.'],
  dry: ['Nobody fell in. Boring.', 'All dry. For now.', 'We should push harder.'],
  onlyMe: ['One duck left. He is very brave.', 'Last duck. Tell him he is pretty.'],
  onlyYou: ['One duck left over there. Hello, duck.', 'Just one more. Come closer.'],
  out: ['I am out. The water is lovely.', 'All wet. I will cheer from here.'],
  others: ['Neither of us? Embarrassing.', 'Beaten by a duck I never looked at.'],
} satisfies Record<string, readonly string[]>);
const L = POND_LINES;

const THINK: readonly string[] = Object.freeze([...THINKING.slice(0, 5), 'Angles, ice, {n} bumps.', 'If he bumps him, and he bumps her… {n}.', 'Whispering to my ducks. They disagree.']);

const MANY = ['None', 'One', 'Two', 'Three', 'Four'] as const;

/** `GameModule.talk`. */
export function pondTalk(state: PondState, seat: number): TalkCue | undefined {
  if (!Number.isInteger(seat) || seat < 0 || seat >= state.players || state.setup !== null) return undefined;
  const you = seat === 0 ? 1 : 0;
  const words = { mine: String(state.wins[seat]), yours: String(state.wins[you]), round: String(state.match + 1) };
  if (state.phase === 'over') {
    const id = `${state.match}:end`;
    if (state.winner === seat) return { id, mood: 'win', big: true, lines: WON, words };
    if (state.winner === you) return { id, mood: 'loss', big: true, lines: LOST, words };
    return { id, mood: 'draw', big: true, lines: state.winner < 0 ? DREW.slice(0, 1).concat(DREW.slice(2)) : L.others };
  }
  const [mine, yours] = [ducksLeft(state, seat), ducksLeft(state, you)];
  const at = `${state.match}:${state.round}`;
  if (state.phase === 'plan') {
    if (mine === 0) return { id: `${state.match}:out`, mood: 'lost', big: true, lines: L.out };
    if (state.locked[seat] === true) return { id: `${at}:set`, mood: 'calm', lines: L.ready };
    const thinking = { lines: THINK, from: 16 * 5 * mine, pace: 40_000 * mine };
    const id = `${at}:plan`;
    if (state.round === 0) return { id, mood: 'greet', big: true, lines: state.match === 0 ? L.greet : AGAIN, words, thinking };
    const lines = mine === 1 ? L.onlyMe : yours === 1 ? L.onlyYou : [];
    return { id, mood: mine === 1 ? 'threatened' : 'threat', lines, thinking };
  }
  // The slide decides half of it: the crack that follows takes the ducks near the edge.
  if (state.phase !== 'shrink' || state.phaseFrames <= CRACK_AT) return { id: `${at}:slide`, mood: 'calm', lines: [] };
  // Who touched a duck last is wiped at every launch: what is still there is this round's.
  const pushed = (owner: number, by: number): number => state.ducks.filter((d) => d.owner === owner && !d.alive && d.lastHit === by).length;
  const [gone, lost] = [pushed(you, seat), pushed(seat, you)];
  const id = `${at}:slid`;
  if (gone > 0 && lost > 0) return { id, mood: 'took', big: true, lines: L.both };
  if (gone > 0) return { id, mood: 'took', big: true, lines: gone > 1 ? L.iPushedMany : L.iPushed, words: { many: MANY[gone] ?? String(gone) } };
  if (lost > 0) return { id, mood: 'lost', big: true, lines: lost > 1 ? L.youPushedMany : L.youPushed, words: { many: MANY[lost] ?? String(lost) } };
  // Ducks that are still sinking now went with the ice.
  const sinking = (owner: number): boolean => state.ducks.some((d) => d.owner === owner && !d.alive && d.fall < FALL_FRAMES);
  if (sinking(you)) return { id, mood: 'took', big: true, lines: L.iceYours };
  if (sinking(seat)) return { id, mood: 'lost', big: true, lines: L.iceMine };
  return { id, mood: 'calm', lines: state.ducks.some((d) => !d.alive) ? [] : L.dry };
}
