/**
 * Continue-shelf saves for Rock Paper Scissors: the whole match (phase and its timer, locks and
 * throws, scores, the revealed history the bots read, the tallies), so a restored match continues
 * exactly where it stopped, mid-count included. Worth saving once anything has happened (a throw
 * locked or a round revealed).
 *
 * The save is local (the player's own disk), so it keeps the round's hidden throws: they belong to
 * the same machine that will continue the match. `deserialize` checks every field (saves come from
 * disk) and that the phase agrees with the locks, throws and scores.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { HISTORY_CAP, TARGET, initRps, judgeThrows, type Phase, type RpsGame } from './module-state.js';

type Json = { readonly [key: string]: JsonValue };

/** `GameModule.serialize`: the match, or null when nothing has happened yet. */
export function serializeRps(state: RpsGame): JsonValue | null {
  const fresh = state.match === 0 && state.round === 0 && state.phase === 'choose' && !state.locked[0] && !state.locked[1];
  if (fresh) return null;
  return {
    seed: state.seed,
    phase: state.phase,
    phaseFrames: state.phaseFrames,
    locked: [state.locked[0], state.locked[1]],
    hidden: [...state.hidden],
    shown: [...state.shown],
    lockFrames: [...state.lockFrames],
    roundWinner: state.roundWinner,
    round: state.round,
    score: [...state.score],
    draws: state.draws,
    drawStreak: state.drawStreak,
    history: [[...state.history[0]], [...state.history[1]]],
    match: state.match,
    matches: [...state.matches],
    matchWinner: state.matchWinner,
    cursor: [...state.cursor],
    best: state.best,
    bestBeaten: state.bestBeaten,
  };
}

const PHASES: readonly Phase[] = ['choose', 'count', 'reveal', 'over'];
const BIG = 1_000_000;

/** `GameModule.deserialize`. Throws on a malformed or impossible save. */
export function deserializeRps(data: JsonValue): RpsGame {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('save: not an object');
  const o = data as Json;
  const phase = o['phase'];
  if (typeof phase !== 'string' || !PHASES.includes(phase as Phase)) throw new Error('save: bad phase');
  const best = int(o, 'best', -1, BIG);
  const st = initRps(int(o, 'seed', 0, 0xffffffff), { mode: 'vs-ai', ...(best >= 0 ? { best } : {}) });
  const locked = bools(o['locked'], 'locked');
  const hidden = ints(o['hidden'], 'hidden', 2, -1, 2);
  const shown = ints(o['shown'], 'shown', 2, -1, 2);
  const lockFrames = ints(o['lockFrames'], 'lockFrames', 2, 0, 255);
  const score = ints(o['score'], 'score', 2, 0, TARGET);
  const matches = ints(o['matches'], 'matches', 2, 0, BIG);
  const cursor = ints(o['cursor'], 'cursor', 2, 0, 2);
  const roundWinner = int(o, 'roundWinner', -2, 1);
  const matchWinner = int(o, 'matchWinner', -2, 1);
  const round = int(o, 'round', 0, BIG);
  const draws = int(o, 'draws', 0, BIG);
  const drawStreak = int(o, 'drawStreak', 0, BIG);
  const h = o['history'];
  if (!Array.isArray(h) || h.length !== 2) throw new Error('save: bad history');
  const history = (h as readonly JsonValue[]).map((x) => {
    if (!Array.isArray(x) || x.length > HISTORY_CAP) throw new Error('save: bad history');
    return ints(x, 'history', x.length, 0, 2);
  });
  if (history[0]!.length !== history[1]!.length) throw new Error('save: bad history');
  const bestBeaten = o['bestBeaten'];
  if (typeof bestBeaten !== 'boolean') throw new Error('save: bad bestBeaten');

  // The phase must agree with the round's locks, throws and the scores.
  const p = phase as Phase;
  for (const s of [0, 1] as const) {
    if (hidden[s]! >= 0 && !locked[s]) throw new Error('save: a throw without a lock');
    if (p === 'choose' && locked[s] && hidden[s]! < 0) throw new Error('save: a lock without a throw');
  }
  if (p === 'count' && !(locked[0] && locked[1] && hidden[0]! >= 0 && hidden[1]! >= 0)) throw new Error('save: count without both throws');
  if (p === 'choose' || p === 'count') {
    if (shown[0] !== -1 || shown[1] !== -1 || roundWinner !== -2) throw new Error('save: a reveal before the count');
  } else {
    if (shown[0]! < 0 || shown[1]! < 0 || hidden[0] !== -1 || hidden[1] !== -1) throw new Error('save: a reveal without throws');
    if (roundWinner !== judgeThrows(shown[0]!, shown[1]!)) throw new Error('save: wrong round winner');
  }
  const decided = score[0] === TARGET || score[1] === TARGET;
  if (score[0] === TARGET && score[1] === TARGET) throw new Error('save: two match winners');
  if ((p === 'over') !== decided) throw new Error('save: match end and scores disagree');
  if (p === 'over' ? matchWinner !== (score[0] === TARGET ? 0 : 1) : matchWinner !== -2) throw new Error('save: wrong match winner');
  if (score[0]! + score[1]! + draws !== round || drawStreak > draws) throw new Error('save: impossible scores');

  st.phase = p;
  st.phaseFrames = int(o, 'phaseFrames', 0, 0x7fff);
  st.locked = [locked[0]!, locked[1]!];
  st.hidden = [hidden[0]!, hidden[1]!];
  st.shown = [shown[0]!, shown[1]!];
  st.lockFrames = [lockFrames[0]!, lockFrames[1]!];
  st.roundWinner = roundWinner;
  st.round = round;
  st.score = [score[0]!, score[1]!];
  st.draws = draws;
  st.drawStreak = drawStreak;
  st.history = [history[0]!, history[1]!];
  st.match = int(o, 'match', 0, BIG);
  st.matches = [matches[0]!, matches[1]!];
  st.matchWinner = matchWinner;
  st.cursor = [cursor[0]!, cursor[1]!];
  st.bestBeaten = bestBeaten;
  return st;
}

function int(o: Json, key: string, min: number, max: number): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`save: bad ${key}`);
  return v;
}

function ints(v: JsonValue | undefined, what: string, n: number, min: number, max: number): number[] {
  if (!Array.isArray(v) || v.length !== n) throw new Error(`save: bad ${what}`);
  return (v as readonly JsonValue[]).map((x) => {
    if (typeof x !== 'number' || !Number.isInteger(x) || x < min || x > max) throw new Error(`save: bad ${what}`);
    return x;
  });
}

function bools(v: JsonValue | undefined, what: string): [boolean, boolean] {
  if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'boolean' || typeof v[1] !== 'boolean') throw new Error(`save: bad ${what}`);
  return [v[0], v[1]];
}
