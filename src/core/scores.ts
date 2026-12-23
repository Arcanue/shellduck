import { SCORES_FILE, readJson, updateJson } from './paths.js';
import { awardXp } from './profile.js';

export interface GameRecord {
  best?: number;
  plays: number;
  wins: number;
  losses: number;
  draws: number;
}

type ScoreDb = Record<string, GameRecord>;

/** Per-difficulty sub-records written alongside a game's main record. */
const SUB_RECORD = /^(sudoku|bug-sweeper)-.+/;

const empty = (): GameRecord => ({ plays: 0, wins: 0, losses: 0, draws: 0 });

function load(): ScoreDb {
  return readJson<ScoreDb>(SCORES_FILE, {});
}

export function getRecord(gameId: string): GameRecord {
  return { ...empty(), ...load()[gameId] };
}

/**
 * Record a finished run with a score. Returns true if it is a new personal best.
 * Use lowerIsBetter for time-based games (e.g. sudoku/minesweeper seconds).
 */
export function recordScore(gameId: string, score: number, lowerIsBetter = false): boolean {
  let isBest = false;
  updateJson<ScoreDb>(SCORES_FILE, {}, (db) => {
    const rec = { ...empty(), ...db[gameId] };
    rec.plays += 1;
    isBest = rec.best === undefined || (lowerIsBetter ? score < rec.best : score > rec.best);
    if (isBest) rec.best = score;
    return { ...db, [gameId]: rec };
  });
  // Sub-records (e.g. "bug-sweeper-easy") are bookkeeping for the same game: no double XP.
  if (!SUB_RECORD.test(gameId)) awardXp(isBest && score > 0 ? 'best' : 'score');
  return isBest;
}

/** Record the outcome of a match against Claude. */
export function recordResult(gameId: string, result: 'win' | 'loss' | 'draw'): GameRecord {
  let rec = empty();
  updateJson<ScoreDb>(SCORES_FILE, {}, (db) => {
    rec = { ...empty(), ...db[gameId] };
    rec.plays += 1;
    if (result === 'win') rec.wins += 1;
    else if (result === 'loss') rec.losses += 1;
    else rec.draws += 1;
    return { ...db, [gameId]: rec };
  });
  awardXp(result);
  return rec;
}

export interface ScoreSummary {
  /** Games finished, all games together. */
  plays: number;
  /** Results against Claude, all vs-Claude games together. */
  wins: number;
  losses: number;
  draws: number;
  /** Games with a personal best on the board. */
  bests: number;
  /** Distinct games played at least once. */
  gamesTried: number;
}

/**
 * Totals over the given game ids. Pass the ids: some games also keep sub-records
 * (e.g. "bug-sweeper-easy") that would otherwise be counted twice.
 */
export function summarize(db: Record<string, Partial<GameRecord>>, gameIds: string[] = Object.keys(db)): ScoreSummary {
  const out: ScoreSummary = { plays: 0, wins: 0, losses: 0, draws: 0, bests: 0, gamesTried: 0 };
  for (const id of gameIds) {
    const r = db[id];
    if (!r) continue;
    out.plays += r.plays ?? 0;
    out.wins += r.wins ?? 0;
    out.losses += r.losses ?? 0;
    out.draws += r.draws ?? 0;
    if (r.best !== undefined) out.bests += 1;
    if ((r.plays ?? 0) > 0) out.gamesTried += 1;
  }
  return out;
}

/** Lifetime totals across every game, for the lobby. */
export function getSummary(gameIds: string[]): ScoreSummary {
  return summarize(load(), gameIds);
}
