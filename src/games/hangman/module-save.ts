/**
 * Continue-shelf saves for Hangman, format version 1 (meta.ts `HM_SAVE_VERSION`).
 *
 * A save holds what cannot be derived: the seed and the random stream, the round and the roles, the
 * offers, the secret (as its index in the word list, so the file does not spell it out), the letters
 * tried in order, the hint, the scores and the timers. The pattern, the misses, the balloons and the
 * outcome are worked out again from those by replaying the guesses, so a save can never describe a
 * round the game could not have reached. The restored match is the saved one step for step; only the
 * pointer highlights and the pending events start clean.
 *
 * Nothing is saved before the first guess of the first round (there is nothing to lose yet), nor in
 * attract matches. `deserialize` checks every field: saves come from disk.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { RNG_STATE_WORDS } from '../../engine/contracts/index.js';
import { SECRETS, secretIndex } from './lexicon.js';
import { HM_SAVE_VERSION } from './meta.js';
import { MAX_BALLOONS, MAX_SHUFFLES, OFFER_COUNT, initHm, setterOf, type HmGame, type Note, type Phase } from './module-state.js';

type Json = { readonly [key: string]: JsonValue };

const U32 = 0xffffffff;
const NOTES: readonly Note[] = Object.freeze(['', 'hit', 'miss', 'repeat', 'hint', 'hint-used', 'hint-last', 'hint-solo', 'no-shuffle', 'no-swap']);

/** `GameModule.serialize`: the match, or null when nothing has happened yet. */
export function serializeHm(state: HmGame): JsonValue | null {
  if (state.attract) return null;
  if (state.round === 0 && state.guessed === '' && state.phase !== 'over') return null;
  return {
    v: HM_SAVE_VERSION,
    seed: state.seed,
    rng: Array.from(state.rng),
    round: state.round,
    guesser: state.guesser,
    phase: state.phase,
    offers: [...state.offers],
    shuffles: state.shuffles,
    secret: state.secret === '' ? -1 : secretIndex(state.secret),
    guessed: state.guessed,
    hinted: state.hinted,
    points: [...state.points],
    tally: [...state.tally],
    used: [...state.used],
    cursor: [...state.cursor],
    turnFrames: state.turnFrames,
    overFrames: state.overFrames,
    popFrames: state.popFrames,
    hitFrames: state.hitFrames,
    lastLetter: state.lastLetter,
    lastCount: state.lastCount,
    note: state.note,
    noteFrames: state.noteFrames,
    alternate: state.alternate,
    best: state.best,
    bestBeaten: state.bestBeaten,
  };
}

/** `GameModule.deserialize`. Throws on a malformed, impossible or other-version save. */
export function deserializeHm(data: JsonValue): HmGame {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('save: not an object');
  const o = data as Json;
  if (o['v'] !== HM_SAVE_VERSION) throw new Error('save: wrong version');
  const alternate = bool(o, 'alternate');
  const best = int(o, 'best', -1, 1_000_000_000);
  // `initHm` gives the fixed fields their shape; 'lan' is the mode whose roles alternate.
  const st: HmGame = { ...initHm(int(o, 'seed', 0, U32), { mode: alternate ? 'lan' : 'vs-ai' }), best };
  st.rng = Uint32Array.from(ints(o['rng'], 'rng', RNG_STATE_WORDS, 0, U32));
  st.round = int(o, 'round', 0, 1_000_000);
  st.guesser = int(o, 'guesser', 0, 1);
  const phase = o['phase'];
  if (phase !== 'pick' && phase !== 'guess' && phase !== 'over') throw new Error('save: bad phase');
  st.phase = phase;
  st.offers = distinct(ints(o['offers'], 'offers', OFFER_COUNT, 0, SECRETS.length - 1), 'offers');
  st.shuffles = int(o, 'shuffles', 0, MAX_SHUFFLES);
  const used = o['used'];
  if (!Array.isArray(used) || used.length > SECRETS.length) throw new Error('save: bad used');
  st.used = distinct(ints(used, 'used', used.length, 0, SECRETS.length - 1), 'used');
  const points = ints(o['points'], 'points', 2, 0, 1_000_000_000);
  const tally = ints(o['tally'], 'tally', 2, 0, 1_000_000);
  const cursor = ints(o['cursor'], 'cursor', 2, 0, OFFER_COUNT - 1);
  st.points = [points[0]!, points[1]!];
  st.tally = [tally[0]!, tally[1]!];
  st.cursor = [cursor[0]!, cursor[1]!];
  st.turnFrames = int(o, 'turnFrames', 0, 0x7fff);
  st.overFrames = int(o, 'overFrames', 0, 0x7fff);
  st.popFrames = int(o, 'popFrames', 0, 255);
  st.hitFrames = int(o, 'hitFrames', 0, 255);
  st.noteFrames = int(o, 'noteFrames', 0, 255);
  st.lastCount = int(o, 'lastCount', 0, 12);
  const lastLetter = o['lastLetter'];
  if (typeof lastLetter !== 'string' || !/^[a-z]?$/.test(lastLetter)) throw new Error('save: bad lastLetter');
  st.lastLetter = lastLetter;
  const note = o['note'];
  if (typeof note !== 'string' || !(NOTES as readonly string[]).includes(note)) throw new Error('save: bad note');
  st.note = note as Note;
  st.bestBeaten = bool(o, 'bestBeaten');
  round(st, phase, int(o, 'secret', -1, SECRETS.length - 1), o['guessed'], o['hinted']);
  return st;
}

/** Rebuilds the round's facts by replaying the guesses, and checks the phase agrees with them. */
function round(st: HmGame, phase: Phase, secretIndex: number, guessed: JsonValue | undefined, hinted: JsonValue | undefined): void {
  if (typeof guessed !== 'string' || !/^[a-z]{0,26}$/.test(guessed) || new Set(guessed).size !== guessed.length) throw new Error('save: bad guessed');
  if (typeof hinted !== 'string' || !/^[a-z]?$/.test(hinted)) throw new Error('save: bad hinted');
  if (phase === 'pick') {
    if (secretIndex !== -1 || guessed !== '' || hinted !== '') throw new Error('save: a word or guesses while picking');
    return;
  }
  const word = SECRETS[secretIndex];
  if (word === undefined) throw new Error('save: no secret');
  if (hinted !== '' && (!guessed.includes(hinted) || !word.word.includes(hinted))) throw new Error('save: bad hint');
  const pattern = new Array<string>(word.word.length).fill('_');
  const hidden = (): number => pattern.filter((c) => c === '_').length;
  let wrong = '';
  let lost = 0;
  for (const letter of guessed) {
    // No guess is ever made after the round has ended.
    if (hidden() === 0 || lost >= MAX_BALLOONS) throw new Error('save: guesses after the end');
    if (letter === hinted) {
      // The hint's own rules: it costs a balloon that must not be the last, and never the last place.
      if (MAX_BALLOONS - lost < 2 || hidden() < 2) throw new Error('save: impossible hint');
      lost++;
    }
    if (word.word.includes(letter)) {
      for (let i = 0; i < word.word.length; i++) if (word.word[i] === letter) pattern[i] = letter;
    } else {
      wrong += letter;
      lost++;
    }
  }
  const solved = hidden() === 0;
  const sunk = lost >= MAX_BALLOONS;
  if (phase === 'guess' && (solved || sunk)) throw new Error('save: finished round saved as in play');
  if (phase === 'over' && !solved && !sunk) throw new Error('save: unfinished round saved as over');
  st.secret = word.word;
  st.category = word.category;
  st.pattern = pattern.join('');
  st.guessed = guessed;
  st.wrong = wrong;
  st.hinted = hinted;
  st.lost = lost;
  if (phase === 'over') {
    st.winner = solved ? st.guesser : setterOf(st);
    st.reveal = word.word;
  }
}

function int(o: Json, key: string, min: number, max: number): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`save: bad ${key}`);
  return v;
}

function bool(o: Json, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw new Error(`save: bad ${key}`);
  return v;
}

function ints(v: JsonValue | undefined, what: string, n: number, min: number, max: number): number[] {
  if (!Array.isArray(v) || v.length !== n) throw new Error(`save: bad ${what}`);
  return (v as readonly JsonValue[]).map((x) => {
    if (typeof x !== 'number' || !Number.isInteger(x) || x < min || x > max) throw new Error(`save: bad ${what}`);
    return x;
  });
}

function distinct(values: number[], what: string): number[] {
  if (new Set(values).size !== values.length) throw new Error(`save: repeated ${what}`);
  return values;
}
