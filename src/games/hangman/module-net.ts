/**
 * Hangman with a friend: the game's network seat spec (`NetSecretSpec`, src/net/games/secret-screen.ts).
 *
 * One round is a match: one sets the word, the other guesses, and the rematch swaps them.
 * - The six words on offer come from chance only the setter's computer has, and the word is sealed
 *   before the first guess. The guesser's computer learns its length and category, and after every
 *   letter where that letter is. In its state the word is '?' wherever nothing is known.
 * - When the round is over the word is opened and checked against every answer given: a setter
 *   cannot change the word, and cannot lie about a letter without ending the match.
 */

import { seedRng } from '../../engine/contracts/index.js';
import { MAX_WORD, MIN_WORD, SECRETS, secretIndex } from './lexicon.js';
import { CUE, END_ANIM, balloonsLeft, setterOf, stepHm, type HmGame, type HmInput } from './module-state.js';

const CATEGORIES = [...new Set(SECRETS.map((s) => s.category))];
const HINT = 0;
const PHASES = ['pick', 'guess', 'over'] as const;
const A = 97;

const letterOf = (code: number): string => String.fromCharCode(code);
const isLetter = (code: number | undefined): code is number => code !== undefined && code >= A && code < A + 26;
/** The places of `letter` in `word`, one bit each. */
const placesOf = (word: string, letter: string): number => [...word].reduce((m, c, i) => (c === letter ? m | (1 << i) : m), 0);
const rngOf = (seed: Uint8Array): Uint32Array => new Uint32Array(seed.slice(0, 16).buffer);

/** The state after `input`, on a copy. */
function after(s: HmGame, seat: number, input: HmInput): HmGame {
  const copy = structuredClone(s);
  stepHm(copy, [{ player: seat, input }]);
  return copy;
}
const answered = (answer: Uint8Array): { readonly letter: string; readonly places: number } => ({ letter: letterOf(answer[0]!), places: answer[1]! | (answer[2]! << 8) });
/** The word as far as the guesser knows it once `letter` is at `places`. */
const known = (pattern: string, letter: string, places: number): string => [...pattern].map((c, i) => ((places >> i) & 1 ? letter : c === '_' ? '?' : c)).join('');

export const HM_NET = Object.freeze({
  netAbi: 'hm-net-1',
  maxActBytes: 3,
  start(state: HmGame, setup: { readonly round: number; readonly me: number; readonly chance: Uint8Array }): void {
    state.round = setup.round;
    state.guesser = setup.round % 2;
    // Fresh words from the setter's own chance: the ones `init` drew are known to both.
    state.rng = rngOf(setup.chance);
    stepHm(state, [{ player: setterOf(state), input: { kind: 'shuffle' } }]);
    state.shuffles = 0;
    if (setup.me === state.guesser) state.offers = [];
  },
  waits: (s: HmGame, deals: number): 'deal' | number | undefined => (deals === 0 ? 'deal' : s.phase === 'guess' ? s.guesser : undefined),
  winner: (s: HmGame) => (s.phase === 'over' ? s.winner : undefined),
  secret(s: HmGame, seat: number, input: HmInput | undefined): { readonly secret: Uint8Array; readonly shown?: Uint8Array } | undefined {
    if (seat === s.guesser) return { secret: Uint8Array.of(0) };
    const word = input === undefined ? '' : after(s, seat, input).secret;
    const index = secretIndex(word);
    if (index < 0) return undefined;
    return { secret: Uint8Array.of(index & 255, index >> 8), shown: Uint8Array.of(word.length, CATEGORIES.indexOf(SECRETS[index]!.category)) };
  },
  fits: (shown: Uint8Array, s: HmGame, seat: number): boolean => (seat === s.guesser ? shown.length === 0 : shown.length === 2 && shown[0]! >= MIN_WORD && shown[0]! <= MAX_WORD && shown[1]! < CATEGORIES.length),
  deal(s: HmGame, seat: number, dealt: { readonly secret: Uint8Array; readonly seed: Uint8Array; readonly shown: readonly Uint8Array[] }): HmInput | undefined {
    if (seat !== s.guesser) {
      s.rng = rngOf(dealt.seed);
      s.offers = [dealt.secret[0]! | (dealt.secret[1]! << 8)];
      return { kind: 'pick', index: 0 };
    }
    const [length, category] = dealt.shown[setterOf(s)]!;
    s.pattern = '_'.repeat(length!);
    s.secret = '?'.repeat(length!);
    s.category = CATEGORIES[category!]!;
    s.phase = 'guess';
    s.turnFrames = 0;
    s.events.push({ type: 'cue', cue: CUE.pick });
    return undefined;
  },
  act(input: HmInput, s: HmGame, seat: number): Uint8Array | undefined {
    // A click means what the board makes of it, so try it.
    const next = after(s, seat, input);
    if (next.guessed.length === s.guessed.length) return undefined;
    return Uint8Array.of(next.hinted !== s.hinted ? HINT : next.lastLetter.charCodeAt(0));
  },
  legal(act: Uint8Array, s: HmGame, seat: number): boolean {
    if (act.length !== 1 || s.phase !== 'guess' || seat !== s.guesser) return false;
    if (act[0] === HINT) return after(s, seat, { kind: 'hint' }).hinted !== s.hinted;
    return isLetter(act[0]) && !s.guessed.includes(letterOf(act[0]));
  },
  /** Which letter, and where. */
  answer(act: Uint8Array, s: HmGame): Uint8Array {
    const letter = act[0] === HINT ? after(s, s.guesser, { kind: 'hint' }).hinted : letterOf(act[0]!);
    const places = placesOf(s.secret, letter);
    return Uint8Array.of(letter.charCodeAt(0), places & 255, places >> 8);
  },
  plausible(answer: Uint8Array, act: Uint8Array, s: HmGame): boolean {
    if (answer.length !== 3 || !isLetter(answer[0])) return false;
    const { letter, places } = answered(answer);
    if (act[0] === HINT ? places === 0 || s.guessed.includes(letter) : answer[0] !== act[0]) return false;
    return places >> s.pattern.length === 0 && [...s.pattern].every((c, i) => c === '_' || ((places >> i) & 1) === 0);
  },
  opens(act: Uint8Array, answer: Uint8Array | undefined, s: HmGame): boolean {
    const { letter, places } = answered(answer!);
    return !known(s.pattern, letter, places).includes('?') || (places === 0 && act[0] !== HINT && balloonsLeft(s) === 1);
  },
  honest(opened: { readonly secrets: readonly Uint8Array[] }, seat: number, last: { readonly answer: Uint8Array | undefined }, s: HmGame): boolean {
    const secret = opened.secrets[seat]!;
    if (seat === s.guesser) return secret.length === 1;
    const word = secret.length === 2 ? SECRETS[secret[0]! | (secret[1]! << 8)] : undefined;
    if (word === undefined || word.word.length !== s.pattern.length || word.category !== s.category) return false;
    const { letter, places } = answered(last.answer!);
    // Every letter asked for stands where it was said to be, and nowhere else.
    return placesOf(word.word, letter) === places && [...word.word].every((c, i) => (s.pattern[i] === '_' ? !s.guessed.includes(c) : s.pattern[i] === c));
  },
  play(s: HmGame, seat: number, act: Uint8Array, answer: Uint8Array | undefined, opened: { readonly secrets: readonly Uint8Array[] } | undefined): HmInput {
    const { letter, places } = answered(answer!);
    if (s.secret.includes('?')) {
      const word = opened?.secrets[setterOf(s)];
      s.secret = word !== undefined ? SECRETS[word[0]! | (word[1]! << 8)]!.word : known(s.pattern, letter, places);
      // The step draws the hinted letter from those still hidden: here '?' and the one the setter's computer drew.
      if (act[0] === HINT) for (let i = 0; after(s, seat, { kind: 'hint' }).hinted !== letter; i++) s.rng = seedRng(i);
    }
    return act[0] === HINT ? { kind: 'hint' } : { kind: 'guess', letter };
  },
  ending: (s: HmGame): string | undefined => (s.phase === 'over' && s.winner !== s.guesser ? `The word was ${s.reveal.toUpperCase()}.` : undefined),
  shown: (s: HmGame): boolean => s.overFrames > END_ANIM,
  snapshot(s: HmGame): Uint8Array {
    const text = [s.pattern, s.category, s.guessed, s.wrong, s.hinted].join('|');
    return Uint8Array.from([PHASES.indexOf(s.phase), s.guesser, s.lost, s.winner + 2, ...text.split('').map((c) => c.charCodeAt(0) & 255)]);
  },
});
