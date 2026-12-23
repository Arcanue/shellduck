/**
 * What the opponent has to say about a round of Hangman (`GameModule.talk`): as the one who set the
 * word, or as the one who guesses it. It only ever speaks of what both can see. The secret stays in
 * `secret`; this file reads `reveal`, which is empty until the round is over.
 */

import type { TalkCue } from '../../engine/contracts/index.js';
import { GREET, THINKING } from '../../engine/util/talk-lines.js';
import { balloonsLeft, setterOf, type HmGame } from './module-state.js';

/** `{L}`: the letter just tried. `{n}` how often it is in the word. `{left}` balloons left. `{word}` the word, once it is out. */
export const HM_LINES = Object.freeze({
  choosing: [...GREET, 'Let me find a good word. A mean good word.'],
  choosingAgain: ['Another word? I have so many.', 'Next word. This one is personal.', 'Hold on. Looking for something nasty.'],
  set: ['I have a word. It is a good one.', '{length} letters. Take your time.', '{category}. That is all you get.', 'Easy one today. I am lying.', 'Seven balloons. How bad can it be?'],
  hit: ['Yes! {n} of them.', '"{L}" is in there. Hmpf.', 'Nice, "{L}" fits.', 'Ding! Letter found.', 'You are good at this. I am not happy.'],
  hitOne: ['"{L}" is in there. Hmpf.', 'Nice, "{L}" fits.', 'Ding! Letter found.', 'One "{L}". Do not get cocky.'],
  miss: ['Nope! Pop goes a balloon.', 'No "{L}". The basket wobbles…', 'Oof, not that one. Careful!', 'Ha, no! Another one gone.', 'No "{L}" in my word. Sorry. Not sorry.'],
  hinted: ['"{L}". That cost you a balloon.', 'A hint! We tell nobody.'],
  low: ['Last balloon. Do not look down.', 'One more slip and… splash.', 'The duck is looking at you. No pressure.'],
  close: ['One letter to go. I cannot watch.', 'You have it. Oh, you have it.'],
  sunk: ['Splash! It was "{word}".', '"{word}"! So close. Well. Close.', 'The word was "{word}". I am very proud of it.'],
  solved: ['"{word}"! You got me.', 'You read my mind. Get out of there.', 'Well played. I need longer words.'],

  /** The other way round: you set the word, it guesses. */
  waiting: ["Pick a secret word. No peeking, I promise.", 'Pick a mean one. I can take it.', 'Take your time. I am stretching.'],
  start: ['{length} letters. I already have a feeling.', '{category}? I know things about that.', 'Okay. Vowels first. Always vowels.'],
  gotOne: ['Ha! "{L}" it is.', 'Told you so.', 'Calculated. Mostly.', '"{L}"! I am on fire. Not literally.'],
  lostOne: ['No "{L}"? Noted. Ow.', 'Hm. That was my best letter.', 'Okay, that one stung.', 'Pop. I liked that balloon.'],
  sweating: ['One balloon. I have wings. Why am I scared?', 'Last balloon. Tell my eggs I love them.'],
  guessed: ['"{word}"! I knew it. Since just now.', 'Solved! Next time use more letters.'],
  beaten: ['"{word}"?! Who says "{word}"?', 'Splash. "{word}". Of course it was.', 'You win. I am wet and impressed.'],
} satisfies Record<string, readonly string[]>);
const L = HM_LINES;

const CHOOSE: readonly string[] = Object.freeze(['{n} words, and all of them mean.', 'Dictionary, page {n}. So many vowels.', 'Too easy. Too easy. {n} words too easy.', ...THINKING.slice(0, 3)]);
const GUESS: readonly string[] = Object.freeze(['{n} words left. None of them pretty.', 'Is it a vowel? {n} vowels tried. In my head.', 'Do not blink. I am reading your face.', ...THINKING]);

/** `GameModule.talk`. */
export function hmTalk(state: HmGame, seat: number): TalkCue | undefined {
  if (seat !== 0 && seat !== 1) return undefined;
  const setter = setterOf(state) === seat;
  const at = `${state.round}:${state.guesser}`;
  if (state.phase === 'pick') {
    const id = `${at}:pick`;
    if (!setter) return { id, mood: 'greet', big: true, lines: L.waiting };
    return { id, mood: 'greet', big: true, lines: state.round === 0 ? L.choosing : L.choosingAgain, thinking: { lines: CHOOSE, from: 171, pace: 12_000 } };
  }
  const words = {
    L: state.lastLetter.toUpperCase(),
    n: String(state.lastCount),
    length: String(state.pattern.length),
    category: state.category,
    word: state.reveal,
  };
  if (state.phase === 'over') {
    const won = state.winner === seat;
    return { id: `${at}:end`, mood: won ? 'win' : 'loss', big: true, lines: setter ? (won ? L.sunk : L.solved) : won ? L.guessed : L.beaten, words };
  }
  const left = balloonsLeft(state);
  const found = state.lastCount > 0;
  const hidden = [...state.pattern].filter((c) => c === '_').length;
  const said = ((): Pick<TalkCue, 'mood' | 'lines' | 'big'> => {
    if (state.guessed === '') return { mood: 'calm', big: true, lines: setter ? L.set : L.start };
    if (!setter) return left === 1 && !found ? { mood: 'threatened', big: true, lines: L.sweating } : found ? { mood: 'took', lines: L.gotOne } : { mood: 'lost', lines: L.lostOne };
    if (state.hinted !== '' && state.guessed.endsWith(state.hinted)) return { mood: 'took', big: true, lines: L.hinted };
    if (left === 1 && !found) return { mood: 'threat', big: true, lines: L.low };
    if (hidden === 1) return { mood: 'threatened', big: true, lines: L.close };
    return found ? { mood: 'lost', lines: state.lastCount > 1 ? L.hit : L.hitOne } : { mood: 'took', lines: L.miss };
  })();
  return { id: `${at}:${state.guessed}`, words, ...said, ...(setter ? {} : { thinking: { lines: GUESS, from: 26 * 26, pace: 40_000 } }) };
}
