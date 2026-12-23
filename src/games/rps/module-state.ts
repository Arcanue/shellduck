/**
 * Rock Paper Scissors on the engine: the match state and the pure `step`.
 *
 * A match is a race to WIN_TARGET round wins; matches follow one another with a running tally. Each
 * round goes through four phases, each with its own state, so commit-reveal LAN play can slot in
 * without a redesign:
 *
 * 1. **choose**: each seat locks one blind throw. `locked[seat]` is public (the other side sees
 *    "locked in"); `hidden[seat]` is the throw itself and is private to that seat. Over LAN the peer
 *    would send a commitment (SHA-256 over round, throw and nonce) instead: `locked` turns true and
 *    `hidden` stays unknown (-1) on the other computer until step 3.
 * 2. **count**: both seats are locked; the count runs (three beats). Nothing can change any more.
 * 3. **reveal**: `revealRound` moves the hidden throws into `shown` and judges them, only once every
 *    seat's throw is known (`canReveal`; over LAN, once both reveals arrived and matched their
 *    commitments). `shown` is the only throw the rest of the game reads: the bots, the agent seats
 *    (`publicState`) and the renderer for the other seat never look at `hidden`.
 * 4. **over**: one seat reached the target; a result event names it. "Next" starts a new match.
 *
 * Throws are 0 rock, 1 paper, 2 scissors (logic.ts `MOVES` order). Every input names its seat, and
 * the step checks it, so replays and relays cannot throw for the other side or throw twice.
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { WIN_TARGET } from './logic.js';
import { RPS_ID } from './meta.js';

/** Steps per second (meta.simHz). */
export const SIM_HZ = 30;
/** Steps per count beat ("ROCK", "PAPER", "SCISSORS"); the throws show on the fourth ("SHOOT!"). */
export const BEAT = 10;
export const COUNT_BEATS = 3;
export const COUNT_FRAMES = BEAT * COUNT_BEATS;
/** Steps after a reveal before "next round" is accepted, and before the next round starts by itself. */
export const REVEAL_MIN = 15;
export const REVEAL_AUTO = 90;
/** Steps after a match ends before "next match" is accepted. */
export const NEXT_DELAY = 20;
/** Steps a finished match animates for (the host may idle after). */
export const OVER_SETTLE = 60;
/** Longest a bot thinks before it locks a throw (bot.ts keeps under this). */
export const MAX_THINK = 40;
/** Revealed throws kept per seat for the bots' pattern reading (and saves). */
export const HISTORY_CAP = 48;
/** Rounds needed to win a match. */
export const TARGET = WIN_TARGET;
/** Draws in a row that earn the "mirror minds" achievement. */
export const DRAW_STREAK = 3;

/** Cues (namespaced `rps/<name>`). */
export const CUE = Object.freeze({
  lock: `${RPS_ID}/lock`,
  beat: `${RPS_ID}/beat`,
  shoot: `${RPS_ID}/shoot`,
  point: `${RPS_ID}/point`,
  tie: `${RPS_ID}/tie`,
  match: `${RPS_ID}/match`,
  round: `${RPS_ID}/round`,
  bump: `${RPS_ID}/bump`,
} as const);

export const CUES = Object.freeze(Object.values(CUE));

/** Kit stand-ins until the game has its own sounds. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.lock]: 'ui.confirm',
  [CUE.beat]: 'sfx.countdown',
  [CUE.shoot]: 'sfx.hit',
  [CUE.point]: 'sfx.coin',
  [CUE.tie]: 'sfx.land',
  [CUE.match]: 'sfx.win',
  [CUE.round]: 'sfx.step',
  [CUE.bump]: 'ui.error',
} as const);

/** Achievement ids. */
export const ACHIEVEMENT = Object.freeze({ mirror: 'mirror-minds' } as const);

/**
 * What a step can be told (every input belongs to a seat):
 * - `throw`: lock `move` (0 rock, 1 paper, 2 scissors). After a reveal it starts the next round
 *   first, so a player can keep throwing without pressing Enter in between.
 * - `move`: step the seat's keyboard cursor left (-1) or right (+1) over the three throws.
 * - `confirm`: throw the cursor's move, or go on (next round, next match).
 * - `next`: go on after a reveal or a finished match.
 */
export type RpsInput =
  | { readonly kind: 'throw'; readonly move: number }
  | { readonly kind: 'move'; readonly dir: -1 | 1 }
  | { readonly kind: 'confirm' }
  | { readonly kind: 'next' };

export type Phase = 'choose' | 'count' | 'reveal' | 'over';

/** The whole match. Plain data: hashed, saved and replayed by the host. */
export interface RpsGame {
  readonly seed: number;
  phase: Phase;
  /** Steps since the phase began. */
  phaseFrames: number;
  /** Seat has committed to a throw this round (public). */
  locked: [boolean, boolean];
  /** The committed throw, -1 when none or not known here (private to its seat until the reveal). */
  hidden: [number, number];
  /** The revealed throws of this round, -1 before the reveal. */
  shown: [number, number];
  /** Steps since each seat locked, for the lock-in pop (255 = settled). */
  lockFrames: [number, number];
  /** The round's winner after the reveal: a seat, -1 for a draw, -2 before. */
  roundWinner: number;
  /** Rounds revealed in this match. */
  round: number;
  /** Round wins in this match. */
  score: [number, number];
  /** Drawn rounds in this match, and in a row. */
  draws: number;
  drawStreak: number;
  /** Every seat's revealed throws, oldest first, at most HISTORY_CAP. */
  history: [number[], number[]];
  /** Matches started before this one. */
  match: number;
  /** Matches won by each seat. */
  matches: [number, number];
  /** The match winner once over, else -2. */
  matchWinner: number;
  /** Each seat's keyboard cursor (0–2). */
  cursor: [number, number];
  /** Seat 0's best match tally to beat (GameOpts.best outside LAN and attract), -1 for none. */
  readonly best: number;
  bestBeaten: boolean;
  /** An attract-mode match (picker preview). */
  readonly attract: boolean;
  musicOn: boolean;
  events: GameEvent[];
}

/** True when throw `a` beats throw `b` (paper covers rock, scissors cut paper, rock blunts scissors). */
export function beatsMove(a: number, b: number): boolean {
  return (a - b + 3) % 3 === 1;
}

/** The winner of a round: 0 or 1, or -1 for a draw. */
export function judgeThrows(a: number, b: number): -1 | 0 | 1 {
  if (a === b) return -1;
  return beatsMove(a, b) ? 0 : 1;
}

/** A fresh match. Deterministic in its arguments; only `mode` and `best` are read. */
export function initRps(seed: number, opts: Partial<Pick<GameOpts, 'mode' | 'best'>>): RpsGame {
  const attract = opts.mode === 'attract';
  const best = !attract && opts.mode !== 'lan' && opts.best !== undefined && Number.isFinite(opts.best) ? Math.max(0, Math.floor(opts.best)) : -1;
  return {
    seed: seed >>> 0,
    phase: 'choose',
    phaseFrames: 0,
    locked: [false, false],
    hidden: [-1, -1],
    shown: [-1, -1],
    lockFrames: [255, 255],
    roundWinner: -2,
    round: 0,
    score: [0, 0],
    draws: 0,
    drawStreak: 0,
    history: [[], []],
    match: 0,
    matches: [0, 0],
    matchWinner: -2,
    cursor: [0, 0],
    best,
    bestBeaten: false,
    attract,
    musicOn: false,
    events: [],
  };
}

/** `GameModule.step`. */
export function stepRps(state: RpsGame, inputs: readonly SeatInput<RpsInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.calm' });
  }
  for (const si of inputs) apply(state, si.player, si.input);
  for (const s of [0, 1] as const) if (state.lockFrames[s] < 255) state.lockFrames[s]++;
  state.phaseFrames = Math.min(state.phaseFrames + 1, 0x7fff);
  if (state.phase === 'choose' && state.locked[0] && state.locked[1]) {
    state.phase = 'count';
    state.phaseFrames = 0;
    state.events.push({ type: 'cue', cue: CUE.beat, pitch: 0 });
  } else if (state.phase === 'count') {
    if (state.phaseFrames >= COUNT_FRAMES) {
      if (canReveal(state)) revealRound(state);
    } else if (state.phaseFrames % BEAT === 0) {
      state.events.push({ type: 'cue', cue: CUE.beat, pitch: 2 * (state.phaseFrames / BEAT) });
    }
  } else if (state.phase === 'reveal' && state.phaseFrames >= REVEAL_AUTO) {
    nextRound(state);
  }
}

/** `GameEvents.drain`. */
export function drainRps(state: RpsGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * `GameModule.idle`: nothing will change without input once a round has waited longer than any bot
 * thinks (so the seat still to throw is a person), or once a finished match has settled. Counts and
 * reveals always run on; attract matches never idle.
 */
export function rpsIdle(state: RpsGame): boolean {
  if (state.attract) return false;
  if (state.lockFrames[0] < 255 || state.lockFrames[1] < 255) return false;
  if (state.phase === 'choose') return state.phaseFrames > MAX_THINK + 2;
  if (state.phase === 'over') return state.phaseFrames > OVER_SETTLE;
  return false;
}

function apply(state: RpsGame, player: number, input: RpsInput): void {
  if (player !== 0 && player !== 1) return;
  const seat = player as 0 | 1;
  switch (input.kind) {
    case 'throw':
      if (!isMove(input.move)) return;
      if (state.phase === 'reveal' || state.phase === 'over') {
        if (!goOn(state)) return;
      }
      lock(state, seat, input.move);
      return;
    case 'move':
      if (input.dir !== -1 && input.dir !== 1) return;
      state.cursor[seat] = (state.cursor[seat] + input.dir + 3) % 3;
      return;
    case 'confirm':
      if (state.phase === 'choose') lock(state, seat, state.cursor[seat]);
      else goOn(state);
      return;
    case 'next':
      goOn(state);
      return;
    default:
      return;
  }
}

function isMove(m: unknown): m is number {
  return m === 0 || m === 1 || m === 2;
}

/**
 * Step 1, choosing: `seat` commits to `move`. A seat locks once per round; a second throw, or one
 * during the count, only bumps.
 */
function lock(state: RpsGame, seat: 0 | 1, move: number): void {
  if (state.phase !== 'choose' || state.locked[seat]) {
    state.events.push({ type: 'cue', cue: CUE.bump, volume: 0.5 });
    return;
  }
  state.locked[seat] = true;
  state.hidden[seat] = move;
  state.cursor[seat] = move;
  state.lockFrames[seat] = 0;
  state.events.push({ type: 'cue', cue: CUE.lock, pan: seat === 0 ? -0.5 : 0.5 });
}

/** True when every seat's throw is known, so the reveal may run (over LAN: both reveals checked). */
export function canReveal(state: Pick<RpsGame, 'locked' | 'hidden'>): boolean {
  return state.locked[0] && state.locked[1] && isMove(state.hidden[0]) && isMove(state.hidden[1]);
}

/** Step 3, revealing: the hidden throws become public and are judged. */
export function revealRound(state: RpsGame): void {
  const a = state.hidden[0];
  const b = state.hidden[1];
  state.shown = [a, b];
  state.hidden = [-1, -1];
  state.round++;
  state.phaseFrames = 0;
  for (const [seat, m] of [
    [0, a],
    [1, b],
  ] as const) {
    const h = state.history[seat];
    h.push(m);
    if (h.length > HISTORY_CAP) h.shift();
  }
  const w = judgeThrows(a, b);
  state.roundWinner = w;
  state.events.push({ type: 'cue', cue: CUE.shoot }, { type: 'stat', key: 'rounds', delta: 1 });
  if (w === -1) {
    state.draws++;
    state.drawStreak++;
    state.events.push({ type: 'cue', cue: CUE.tie }, { type: 'stat', key: 'draws', delta: 1 });
    if (state.drawStreak === DRAW_STREAK) state.events.push({ type: 'achievement', id: ACHIEVEMENT.mirror });
  } else {
    state.drawStreak = 0;
    state.score[w]++;
    state.events.push({ type: 'cue', cue: CUE.point, pan: w === 0 ? -0.5 : 0.5 }, { type: 'score', player: w, score: state.score[w] });
  }
  if (w !== -1 && state.score[w] >= TARGET) endMatch(state, w);
  else state.phase = 'reveal';
}

function endMatch(state: RpsGame, w: 0 | 1): void {
  state.phase = 'over';
  state.matchWinner = w;
  state.matches[w]++;
  state.events.push({ type: 'cue', cue: CUE.match }, { type: 'stat', key: 'matches', delta: 1 });
  if (w === 0 && state.best >= 0 && !state.bestBeaten && state.matches[0] > state.best) {
    state.bestBeaten = true;
    state.events.push({ type: 'best', player: 0, score: state.matches[0], previous: state.best });
  }
  state.events.push({
    type: 'result',
    outcome: 'win',
    winner: w,
    scores: [state.score[0], state.score[1]],
    stats: { rounds: state.round, draws: state.draws, match: state.match + 1 },
  });
}

/** Leaves a reveal or a finished match once it has had its moment. Returns whether it did. */
function goOn(state: RpsGame): boolean {
  if (state.phase === 'reveal' && state.phaseFrames >= REVEAL_MIN) {
    nextRound(state);
    return true;
  }
  if (state.phase === 'over' && state.phaseFrames >= NEXT_DELAY) {
    state.match++;
    state.score = [0, 0];
    state.round = 0;
    state.draws = 0;
    state.drawStreak = 0;
    state.matchWinner = -2;
    nextRound(state);
    return true;
  }
  return false;
}

function nextRound(state: RpsGame): void {
  state.phase = 'choose';
  state.phaseFrames = 0;
  state.locked = [false, false];
  state.hidden = [-1, -1];
  state.shown = [-1, -1];
  state.roundWinner = -2;
  state.events.push({ type: 'cue', cue: CUE.round });
}

/** Base XP of a finished match, by how it went for the local seat. */
export const RPS_XP = Object.freeze({ win: 10, loss: 3 });

/**
 * `GameEvents.xpFor`: a match won or lost by `player` (the local seat; results are neutral, naming
 * the `winner`). An abandoned match earns nothing (risk R15).
 */
export function rpsXp(result: GameResultEvent, player = 0): number {
  if (result.outcome === 'abandoned') return 0;
  if (result.outcome === 'loss') return RPS_XP.loss;
  if (result.outcome === 'win') return result.winner === undefined || result.winner === player ? RPS_XP.win : RPS_XP.loss;
  return 0;
}
