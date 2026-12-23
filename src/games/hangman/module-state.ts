/**
 * Hangman on the engine: the match state and the pure `step`.
 *
 * Two seats. Each round one seat sets a secret word and the other guesses it letter by letter. The
 * guesser has seven balloons: a wrong letter pops one, and so does the one hint a round. The round
 * ends when the word is complete (the guesser wins) or the last balloon is gone (the setter wins),
 * with one result event from the step's neutral point of view: outcome 'win' with the winning seat.
 *
 * The setter never types a word: it picks one of six words drawn from the local list with the
 * match's seeded RNG (and may redraw them a few times). A person, the bot and a model seat all set
 * a word the same way, and no free text ever enters the simulation.
 *
 * Roles: seat 0 guesses first. Against the bot the roles stay until a seat swaps them (between
 * rounds, or before the first guess of a round); in LAN and attract matches they alternate by round.
 *
 * Hidden information: `secret`, `offers` and `rng` belong to the setter's side. Everything a guesser
 * may know is in the public round facts (`pattern`, `guessed`, `wrong`, `lost`, `category`, and
 * `reveal` once the round is over). `redactHm` returns the state as a seat may see it, so a LAN host
 * can keep the secret and send the guesser only that. The renderer, the guessing bot, `candidates`
 * and `publicState` read the public facts only.
 *
 * Every input names its seat and the step checks it: only the guesser guesses, only the setter picks.
 * Clicks arrive as a point with the view size and are resolved here through the pure layout, because
 * what a click means depends on the phase and the seat's role.
 */

import type { GameEvent, GameOpts, GameResultEvent, RngState, SeatInput } from '../../engine/contracts/index.js';
import { cloneRngState, createRng, seedRng } from '../../engine/contracts/index.js';
import { SECRETS } from './lexicon.js';
import { HM_ID } from './meta.js';
import { OFFER_SLOTS, T_ACTION, T_NONE, T_OFFER, hmLayout, targetAt, type BoardPanel } from './surface-layout.js';

/** Steps per second (meta.simHz). */
export const SIM_HZ = 30;
/** Balloons a guesser starts a round with (the classic game's seven lives). */
export const MAX_BALLOONS = 7;
/** Words a setter chooses from, and how often a round's offers may be redrawn. */
export const OFFER_COUNT = OFFER_SLOTS;
export const MAX_SHUFFLES = 3;
/** Steps a popped balloon's burst shows, the basket takes to settle lower, and a found letter flashes. */
export const POP_ANIM = 10;
export const SINK_ANIM = 16;
export const REVEAL_ANIM = 10;
/** Steps of the round's closing picture (the splash, or the lift-off). */
export const END_ANIM = 40;
/** Steps after a round ends before "next round" is accepted. */
export const NEXT_DELAY = 20;
/** Steps a note (why a key did nothing, what the last guess did) stays on the status line. */
export const NOTE_SHOW = 60;
/** Longest a bot thinks before it moves (bot.ts keeps under this). */
export const MAX_THINK = 45;
/** Timers stop counting here. */
const TIMER_MAX = 255;

/** Points: a solved word pays the guesser by the balloons kept; a sunk basket pays the setter. */
export const SOLVE_BASE = 40;
export const SOLVE_PER_BALLOON = 10;
export const SINK_POINTS = 60;

/** Cues (namespaced `hangman/<name>`). */
export const CUE = Object.freeze({
  hit: `${HM_ID}/hit`,
  pop: `${HM_ID}/pop`,
  pick: `${HM_ID}/pick`,
  hint: `${HM_ID}/hint`,
  solve: `${HM_ID}/solve`,
  splash: `${HM_ID}/splash`,
  round: `${HM_ID}/round`,
  bump: `${HM_ID}/bump`,
} as const);

export const CUES = Object.freeze(Object.values(CUE));

/** Kit stand-ins until the game has its own sounds. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.hit]: 'sfx.coin',
  [CUE.pop]: 'sfx.hurt',
  [CUE.pick]: 'sfx.step',
  [CUE.hint]: 'sfx.powerup',
  [CUE.solve]: 'sfx.win',
  [CUE.splash]: 'sfx.lose',
  [CUE.round]: 'sfx.countdown',
  [CUE.bump]: 'ui.error',
} as const);

/** Achievement ids. */
export const ACHIEVEMENT = Object.freeze({ fullFlight: 'full-flight', lastBalloon: 'last-balloon' } as const);

export type Dir = 'up' | 'down' | 'left' | 'right';

/**
 * What a step can be told (every input belongs to a seat):
 * - `guess`: the guesser tries a letter (a–z).
 * - `hint`: the guesser pays a balloon for one letter of the word.
 * - `pick`: the setter chooses offer `index` (0–5) as the secret.
 * - `shuffle`: the setter draws six new offers.
 * - `move`, `confirm`: the setter's cursor over the offers; confirm picks at the cursor, and starts
 *   the next round once one has ended.
 * - `next`: start the next round once one has ended.
 * - `swap`: swap the two roles (see `canSwap`).
 * - `point`: the pointer at view cell (x, y) of a `w × h` view; `press` is a click, else a hover.
 */
export type HmInput =
  | { readonly kind: 'guess'; readonly letter: string }
  | { readonly kind: 'hint' }
  | { readonly kind: 'pick'; readonly index: number }
  | { readonly kind: 'shuffle' }
  | { readonly kind: 'move'; readonly dir: Dir }
  | { readonly kind: 'confirm' }
  | { readonly kind: 'next' }
  | { readonly kind: 'swap' }
  | { readonly kind: 'point'; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly press: boolean };

/** 'pick': the setter is choosing. 'guess': the guesser is guessing. 'over': the round has ended. */
export type Phase = 'pick' | 'guess' | 'over';

/** Why the last key did nothing, or what the last guess did (shown for NOTE_SHOW steps). */
export type Note = '' | 'hit' | 'miss' | 'repeat' | 'hint' | 'hint-used' | 'hint-last' | 'hint-solo' | 'no-shuffle' | 'no-swap';

/** The whole match. Plain data: hashed, saved and replayed by the host. */
export interface HmGame {
  readonly seed: number;
  /** The match's own random stream: word offers and hints. Setter's side. */
  rng: RngState;
  /** Rounds started before this one (round number = round + 1). */
  round: number;
  /** The seat guessing this round; the other one sets the word. */
  guesser: number;
  phase: Phase;
  /** The setter's choice: indexes into the word list (lexicon.ts `SECRETS`). Setter's side. */
  offers: number[];
  /** Redraws of the offers used this round. */
  shuffles: number;
  /** The secret word, '' until it is picked. Setter's side: never drawn for or sent to the guesser. */
  secret: string;
  // ── Public round facts ──
  /** The word as the guesser sees it: '_' for a hidden letter, '' until a word is picked. */
  pattern: string;
  /** The word's category (the guesser's clue), '' until a word is picked. */
  category: string;
  /** Letters tried so far, in order (a hinted letter included). */
  guessed: string;
  /** The tried letters that are not in the word, in order. */
  wrong: string;
  /** The letter the hint gave away, or ''. */
  hinted: string;
  /** Balloons popped: the misses plus one for the hint. */
  lost: number;
  /** Winning seat of the round, -2 while it is played. */
  winner: number;
  /** The secret, public once the round is over ('' before). */
  reveal: string;
  // ── Match ──
  /** Points per seat, and rounds won per seat. */
  points: [number, number];
  tally: [number, number];
  /** Words already offered this match, so offers do not repeat (cleared when the list runs low). */
  used: number[];
  // ── Per-seat interface state ──
  /** Each seat's cursor over the offers. */
  cursor: [number, number];
  /** The target under each seat's pointer (surface-layout.ts target codes), `T_NONE` for none. */
  hover: [number, number];
  // ── Timers (steps) ──
  /** Since the phase's last move (bots think; the host idles once a person's turn has settled). */
  turnFrames: number;
  /** Since the round ended. */
  overFrames: number;
  /** Since the last balloon popped and since the last letter was found (255 = long ago). */
  popFrames: number;
  hitFrames: number;
  /** The last letter tried and how often it is in the word. */
  lastLetter: string;
  lastCount: number;
  note: Note;
  noteFrames: number;
  // ── Fixed for the match ──
  /** An attract-mode match (picker preview). */
  readonly attract: boolean;
  /** Roles alternate every round (LAN and attract); otherwise a seat swaps them. */
  readonly alternate: boolean;
  /** Seat 0's best points to beat (GameOpts.best outside LAN and attract), -1 for none. */
  readonly best: number;
  bestBeaten: boolean;
  musicOn: boolean;
  events: GameEvent[];
}

/** The seat that sets the word this round. */
export function setterOf(state: Pick<HmGame, 'guesser'>): number {
  return 1 - state.guesser;
}

/** Balloons the guesser has left. */
export function balloonsLeft(state: Pick<HmGame, 'lost'>): number {
  return Math.max(0, MAX_BALLOONS - state.lost);
}

/**
 * A fresh match. Deterministic in its arguments. Only `mode`, `best` and the `role` option are read
 * (never the peer-relative seat fields); `best` only outside LAN, where both peers' options agree.
 * `options.role: 'set'` starts with seat 0 setting the word.
 */
export function initHm(seed: number, opts: Partial<Pick<GameOpts, 'mode' | 'best' | 'options'>>): HmGame {
  const attract = opts.mode === 'attract';
  const lan = opts.mode === 'lan';
  const best = !attract && !lan && opts.best !== undefined && Number.isFinite(opts.best) ? Math.max(0, Math.floor(opts.best)) : -1;
  const state: HmGame = {
    seed: seed >>> 0,
    rng: seedRng(seed >>> 0),
    round: 0,
    guesser: opts.options?.['role'] === 'set' ? 1 : 0,
    phase: 'pick',
    offers: [],
    shuffles: 0,
    secret: '',
    pattern: '',
    category: '',
    guessed: '',
    wrong: '',
    hinted: '',
    lost: 0,
    winner: -2,
    reveal: '',
    points: [0, 0],
    tally: [0, 0],
    used: [],
    cursor: [0, 0],
    hover: [T_NONE, T_NONE],
    turnFrames: 0,
    overFrames: 0,
    popFrames: TIMER_MAX,
    hitFrames: TIMER_MAX,
    lastLetter: '',
    lastCount: 0,
    note: '',
    noteFrames: TIMER_MAX,
    attract,
    alternate: attract || lan,
    best,
    bestBeaten: false,
    musicOn: false,
    events: [],
  };
  state.offers = drawOffers(state);
  return state;
}

/** Six words nobody has been offered yet this match, in the order the RNG drew them. */
function drawOffers(state: HmGame): number[] {
  const total = SECRETS.length;
  if (state.used.length > total - OFFER_COUNT * 2) state.used = [];
  const rng = createRng(state.rng);
  const out: number[] = [];
  while (out.length < OFFER_COUNT) {
    const i = rng.int(total);
    if (out.includes(i) || state.used.includes(i)) continue;
    out.push(i);
  }
  state.used.push(...out);
  return out;
}

/** Clears the round's facts and deals the setter a fresh set of offers. */
function setupRound(state: HmGame): void {
  state.phase = 'pick';
  state.offers = drawOffers(state);
  state.shuffles = 0;
  state.secret = '';
  state.pattern = '';
  state.category = '';
  state.guessed = '';
  state.wrong = '';
  state.hinted = '';
  state.lost = 0;
  state.winner = -2;
  state.reveal = '';
  state.cursor = [0, 0];
  state.hover = [T_NONE, T_NONE];
  state.turnFrames = 0;
  state.overFrames = 0;
  state.popFrames = TIMER_MAX;
  state.hitFrames = TIMER_MAX;
  state.lastLetter = '';
  state.lastCount = 0;
  state.note = '';
  state.noteFrames = TIMER_MAX;
}

/** `GameModule.step`. */
export function stepHm(state: HmGame, inputs: readonly SeatInput<HmInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.calm' });
  }
  for (const si of inputs) apply(state, si.player, si.input);
  if (state.phase === 'over') state.overFrames = Math.min(state.overFrames + 1, 0x7fff);
  else state.turnFrames = Math.min(state.turnFrames + 1, 0x7fff);
  if (state.popFrames < TIMER_MAX) state.popFrames++;
  if (state.hitFrames < TIMER_MAX) state.hitFrames++;
  if (state.noteFrames < TIMER_MAX) state.noteFrames++;
}

/** `GameEvents.drain`. */
export function drainHm(state: HmGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * `GameModule.idle`: nothing will change without input once the animations are done and the turn has
 * lasted longer than any bot thinks (so it is a person's turn), or once a round's end has settled.
 * Attract matches never idle.
 */
export function hmIdle(state: HmGame): boolean {
  if (state.attract) return false;
  if (state.popFrames < Math.max(POP_ANIM, SINK_ANIM) || state.hitFrames < REVEAL_ANIM || state.noteFrames <= NOTE_SHOW) return false;
  if (state.phase === 'over') return state.overFrames > Math.max(END_ANIM, NEXT_DELAY);
  return state.turnFrames > MAX_THINK + 2;
}

/** Hidden places left in a pattern. */
function hiddenPlaces(pattern: string): number {
  let n = 0;
  for (let i = 0; i < pattern.length; i++) if (pattern[i] === '_') n++;
  return n;
}

/**
 * Why the guesser cannot take the hint right now, or '' when it can. Decided from public facts
 * alone, so the hint button shows exactly when the hint works: once a round, never with the last
 * balloon (the hint costs one), and never for the last hidden place (finish the word yourself).
 */
export function hintBlock(state: Pick<HmGame, 'phase' | 'hinted' | 'lost' | 'pattern'>): Note {
  if (state.phase !== 'guess' || state.hinted !== '') return 'hint-used';
  if (balloonsLeft(state) < 2) return 'hint-last';
  if (hiddenPlaces(state.pattern) < 2) return 'hint-solo';
  return '';
}

/** The distinct letters of `secret` still hidden in `pattern`, in alphabetical order. */
function hiddenLetters(secret: string, pattern: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < secret.length; i++) {
    const c = secret[i]!;
    if (pattern[i] === '_' && !out.includes(c)) out.push(c);
  }
  return out.sort();
}

/** True when a seat may swap the roles now: between rounds, or before the round's first guess. */
export function canSwap(state: Pick<HmGame, 'alternate' | 'phase' | 'overFrames' | 'guessed'>): boolean {
  if (state.alternate) return false;
  if (state.phase === 'over') return state.overFrames >= NEXT_DELAY;
  return state.guessed === '';
}

/** What an action slot under the keyboard does for `seat` right now, or undefined for nothing. */
export type SlotAction = 'hint' | 'shuffle' | 'next' | 'swap';
export function slotAction(state: HmGame, seat: number, slot: number): SlotAction | undefined {
  if (slot === 1) return canSwap(state) ? 'swap' : undefined;
  if (slot !== 0) return undefined;
  if (state.phase === 'over') return state.overFrames >= NEXT_DELAY ? 'next' : undefined;
  if (state.phase === 'guess') return seat === state.guesser && hintBlock(state) === '' ? 'hint' : undefined;
  return seat === setterOf(state) && state.shuffles < MAX_SHUFFLES ? 'shuffle' : undefined;
}

/** What the keyboard block shows for `seat`: the offers while it picks, else the keyboard. */
export function panelFor(state: Pick<HmGame, 'phase' | 'guesser'>, seat: number): BoardPanel {
  if (state.phase === 'pick') return seat === setterOf(state) ? 'offers' : 'none';
  return 'keys';
}

function apply(state: HmGame, seat: number, input: HmInput): void {
  if (seat !== 0 && seat !== 1) return;
  switch (input.kind) {
    case 'guess':
      guess(state, seat, input.letter);
      return;
    case 'hint':
      hint(state, seat);
      return;
    case 'pick':
      pick(state, seat, input.index);
      return;
    case 'shuffle':
      shuffle(state, seat);
      return;
    case 'move':
      move(state, seat, input.dir);
      return;
    case 'confirm':
      if (state.phase === 'over') next(state);
      else if (state.phase === 'pick') pick(state, seat, state.cursor[seat]!);
      return;
    case 'next':
      next(state);
      return;
    case 'swap':
      swap(state);
      return;
    case 'point':
      point(state, seat, input);
      return;
    default:
      return;
  }
}

function setNote(state: HmGame, note: Note): void {
  state.note = note;
  state.noteFrames = 0;
}

function bump(state: HmGame, note: Note): void {
  setNote(state, note);
  state.events.push({ type: 'cue', cue: CUE.bump, volume: 0.6 });
}

/** Shows every place of `letter` in the pattern and returns how many there are. */
function uncover(state: HmGame, letter: string): number {
  let count = 0;
  let pattern = '';
  for (let i = 0; i < state.secret.length; i++) {
    const c = state.secret[i]!;
    if (c === letter) count++;
    pattern += c === letter ? c : state.pattern[i]!;
  }
  state.pattern = pattern;
  return count;
}

function guess(state: HmGame, seat: number, letter: string): void {
  if (state.phase !== 'guess' || seat !== state.guesser) return;
  if (typeof letter !== 'string' || !/^[a-z]$/.test(letter)) return;
  if (state.guessed.includes(letter)) {
    state.lastLetter = letter;
    bump(state, 'repeat');
    return;
  }
  state.guessed += letter;
  state.turnFrames = 0;
  state.lastLetter = letter;
  const count = uncover(state, letter);
  state.lastCount = count;
  if (count > 0) {
    state.hitFrames = 0;
    setNote(state, 'hit');
    // Each found letter a step higher, so a run of hits climbs.
    state.events.push({ type: 'cue', cue: CUE.hit, pitch: Math.min(12, state.guessed.length - state.wrong.length - 1) });
    if (!state.pattern.includes('_')) end(state, state.guesser);
    return;
  }
  state.wrong += letter;
  state.lost++;
  state.popFrames = 0;
  setNote(state, 'miss');
  state.events.push({ type: 'cue', cue: CUE.pop, pitch: -state.lost });
  if (state.lost >= MAX_BALLOONS) end(state, setterOf(state));
}

function hint(state: HmGame, seat: number): void {
  if (state.phase !== 'guess' || seat !== state.guesser) return;
  const block = hintBlock(state);
  if (block !== '') {
    bump(state, block);
    return;
  }
  const letter = createRng(state.rng).pick(hiddenLetters(state.secret, state.pattern));
  state.hinted = letter;
  state.guessed += letter;
  state.lastLetter = letter;
  state.lastCount = uncover(state, letter);
  state.lost++;
  state.popFrames = 0;
  state.hitFrames = 0;
  state.turnFrames = 0;
  setNote(state, 'hint');
  state.events.push({ type: 'cue', cue: CUE.hint });
  // One letter in several places can be all that was hidden: then the hint finished the word.
  if (!state.pattern.includes('_')) end(state, state.guesser);
}

function pick(state: HmGame, seat: number, index: number): void {
  if (state.phase !== 'pick' || seat !== setterOf(state)) return;
  if (!Number.isInteger(index) || index < 0 || index >= state.offers.length) return;
  const word = SECRETS[state.offers[index]!];
  if (word === undefined) return;
  state.cursor[seat] = index;
  state.secret = word.word;
  state.category = word.category;
  state.pattern = '_'.repeat(word.word.length);
  state.phase = 'guess';
  state.turnFrames = 0;
  state.note = '';
  state.noteFrames = TIMER_MAX;
  state.events.push({ type: 'cue', cue: CUE.pick });
}

function shuffle(state: HmGame, seat: number): void {
  if (state.phase !== 'pick' || seat !== setterOf(state)) return;
  if (state.shuffles >= MAX_SHUFFLES) {
    bump(state, 'no-shuffle');
    return;
  }
  state.offers = drawOffers(state);
  state.shuffles++;
  state.cursor[seat] = 0;
  state.turnFrames = 0;
  state.events.push({ type: 'cue', cue: CUE.pick, pitch: 3 });
}

function move(state: HmGame, seat: number, dir: Dir): void {
  if (state.phase !== 'pick' || seat !== setterOf(state)) return;
  // The offers sit in two columns and three rows, row-major (surface-layout.ts).
  const c = state.cursor[seat]!;
  const col = c % 2;
  const row = Math.floor(c / 2);
  const rows = OFFER_COUNT / 2;
  const nc = dir === 'left' || dir === 'right' ? 1 - col : col;
  const nr = dir === 'up' ? (row + rows - 1) % rows : dir === 'down' ? (row + 1) % rows : row;
  state.cursor[seat] = nr * 2 + nc;
}

function swap(state: HmGame): void {
  if (!canSwap(state)) {
    // In alternating matches the key simply is not offered; elsewhere say why it did nothing.
    if (!state.alternate && state.phase !== 'over') bump(state, 'no-swap');
    return;
  }
  if (state.phase === 'over') state.round++;
  state.guesser = 1 - state.guesser;
  setupRound(state);
  state.events.push({ type: 'cue', cue: CUE.round, pitch: 2 });
}

/** Starts the next round, once the closing picture has had its moment. */
function next(state: HmGame): void {
  if (state.phase !== 'over' || state.overFrames < NEXT_DELAY) return;
  state.round++;
  if (state.alternate) state.guesser = 1 - state.guesser;
  setupRound(state);
  state.events.push({ type: 'cue', cue: CUE.round });
}

function point(state: HmGame, seat: number, input: Extract<HmInput, { kind: 'point' }>): void {
  const { x, y, w, h } = input;
  for (const v of [x, y, w, h]) if (!Number.isInteger(v) || v < -1 || v > 4096) return;
  if (w < 1 || h < 1) return;
  const target = targetAt(hmLayout(w, h), panelFor(state, seat), x, y);
  if (input.press !== true) {
    state.hover[seat] = isLive(state, seat, target) ? target : T_NONE;
    return;
  }
  if (target === T_NONE) return;
  if (target >= T_ACTION) {
    const action = slotAction(state, seat, target - T_ACTION);
    if (action === 'hint') hint(state, seat);
    else if (action === 'shuffle') shuffle(state, seat);
    else if (action === 'next') next(state);
    else if (action === 'swap') swap(state);
    return;
  }
  if (target >= T_OFFER) pick(state, seat, target - T_OFFER);
  else guess(state, seat, String.fromCharCode(97 + target));
}

/** True when a press on `target` would do something for `seat` (so hovering it lights it up). */
export function isLive(state: HmGame, seat: number, target: number): boolean {
  if (target === T_NONE) return false;
  if (target >= T_ACTION) return slotAction(state, seat, target - T_ACTION) !== undefined;
  if (target >= T_OFFER) return state.phase === 'pick' && seat === setterOf(state) && target - T_OFFER < state.offers.length;
  return state.phase === 'guess' && seat === state.guesser && !state.guessed.includes(String.fromCharCode(97 + target));
}

function end(state: HmGame, winner: number): void {
  const solved = winner === state.guesser;
  const left = balloonsLeft(state);
  state.phase = 'over';
  state.winner = winner;
  state.reveal = state.secret;
  state.overFrames = 0;
  const gained = solved ? SOLVE_BASE + SOLVE_PER_BALLOON * left : SINK_POINTS;
  state.points[winner] = state.points[winner]! + gained;
  state.tally[winner] = state.tally[winner]! + 1;
  state.events.push({ type: 'cue', cue: solved ? CUE.solve : CUE.splash }, { type: 'score', player: winner, score: state.points[winner]! }, { type: 'stat', key: 'rounds', delta: 1 });
  if (solved) {
    state.events.push({ type: 'stat', key: 'words', delta: 1 });
    if (state.lost === 0) state.events.push({ type: 'achievement', id: ACHIEVEMENT.fullFlight });
    if (left === 1) state.events.push({ type: 'achievement', id: ACHIEVEMENT.lastBalloon });
  }
  if (winner === 0 && state.best >= 0 && !state.bestBeaten && state.points[0] > state.best) {
    state.bestBeaten = true;
    state.events.push({ type: 'best', player: 0, score: state.points[0], previous: state.best });
  }
  state.events.push({
    type: 'result',
    outcome: 'win',
    winner,
    scores: [state.points[0], state.points[1]],
    stats: { round: state.round + 1, guesser: state.guesser, guesses: state.guessed.length, misses: state.wrong.length, balloons: left },
  });
}

/** Base XP of a finished round, by role and how it went for the local seat. */
export const HM_XP = Object.freeze({ solved: 14, sunk: 3, setWin: 8, setLoss: 2 });

/**
 * `GameEvents.xpFor`: a round won or lost by `player` (the local seat; results are neutral, naming
 * the `winner`). Guessing a word out earns the most; setting one earns less, since it is one choice.
 * An abandoned round earns nothing (risk R15).
 */
export function hmXp(result: GameResultEvent, player = 0): number {
  if (result.outcome === 'abandoned') return 0;
  const won = result.outcome === 'win' ? result.winner === undefined || result.winner === player : false;
  const guesser = result.stats?.['guesser'];
  if (guesser !== undefined && guesser !== player) return won ? HM_XP.setWin : HM_XP.setLoss;
  return won ? HM_XP.solved : HM_XP.sunk;
}

/**
 * The state as `seat` may see it: the setter's own side keeps everything, the guesser's copy has no
 * secret, no offers and no random stream (the stream would give away the next offers). A LAN host
 * sends the guesser this; the renderer draws either the same way.
 */
export function redactHm(state: HmGame, seat: number): HmGame {
  const copy: HmGame = {
    ...state,
    rng: cloneRngState(state.rng),
    offers: [...state.offers],
    points: [state.points[0], state.points[1]],
    tally: [state.tally[0], state.tally[1]],
    used: [...state.used],
    cursor: [state.cursor[0], state.cursor[1]],
    hover: [state.hover[0], state.hover[1]],
    events: [...state.events],
  };
  if (seat === setterOf(state)) return copy;
  copy.secret = '';
  copy.offers = [];
  copy.used = [];
  copy.rng = new Uint32Array(state.rng.length);
  // The setter's cursor and pointer say which offer it is looking at.
  const setter = setterOf(state);
  copy.cursor[setter] = 0;
  copy.hover[setter] = T_NONE;
  return copy;
}
