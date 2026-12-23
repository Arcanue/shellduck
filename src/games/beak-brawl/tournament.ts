/**
 * Bot against bot, headless: whole matches stepped as fast as the machine goes. The tests use it to
 * show that the three levels differ and that no fighter is dominated, and the golden replays are
 * matches played this way. Everything is seeded: the same arguments give the same result anywhere.
 */

import { botButtons } from './bot.js';
import { INTRO_FRAMES, KO_FRAMES, ROUND_FRAMES } from './data.js';
import { FIGHTERS } from './fighters.js';
import { fightOver, stepFight } from './sim.js';
import { newFight, type Fight, type FightSetup } from './state.js';

/** No match is longer: three rounds to the clock, with intros, knockouts and every freeze frame. */
export const MATCH_FRAME_LIMIT = 3 * (INTRO_FRAMES + 2 * ROUND_FRAMES + KO_FRAMES);

/** Plays a match between the two bots to its end. `onFrame` sees every frame after it is stepped. */
export function playMatch(setup: FightSetup, onFrame?: (f: Fight) => void): Fight {
  const f = newFight(setup);
  while (!fightOver(f) && f.frame < MATCH_FRAME_LIMIT) {
    stepFight(f, botButtons(f, 0), botButtons(f, 1));
    if (onFrame !== undefined) onFrame(f);
  }
  return f;
}

/** Wins of each fighter against each other one: `wins[a][b]` out of `games[a][b]`, drawn matches left out of `wins`. */
export interface WinTable {
  readonly wins: number[][];
  readonly games: number[][];
  /** Each fighter's share of its matches against the others, in percent. */
  readonly share: number[];
}

/**
 * A round robin at one bot level: every ordered pair of different fighters meets `rounds` times,
 * so every pairing is played from both seats and on both stages.
 */
export function roundRobin(level: number, rounds: number, seed: number): WinTable {
  const n = FIGHTERS.length;
  const wins = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const games = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      if (a === b) continue;
      for (let r = 0; r < rounds; r++) {
        const f = playMatch({ seed: seed + ((a * n + b) * 1000 + r) * 7, stage: r & 1, fighters: [a, b], levels: [level, level] });
        games[a]![b]!++;
        games[b]![a]!++;
        if (f.winner === 0) wins[a]![b]!++;
        else if (f.winner === 1) wins[b]![a]!++;
      }
    }
  }
  const share = wins.map((row, a) => {
    const won = row.reduce((sum, w) => sum + w, 0);
    const played = games[a]!.reduce((sum, g) => sum + g, 0);
    return Math.round((won * 100) / played);
  });
  return { wins, games, share };
}

/** One level against another over every pairing from both seats: matches won by `high`, by `low`, and drawn. */
export function levelDuel(high: number, low: number, rounds: number, seed: number): { readonly high: number; readonly low: number; readonly drawn: number } {
  const n = FIGHTERS.length;
  let won = 0;
  let lost = 0;
  let drawn = 0;
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      for (let r = 0; r < rounds; r++) {
        // Odd rounds swap the seats, so neither level owns a side.
        const swap = (r & 1) === 1;
        const f = playMatch({ seed: seed + ((a * n + b) * 1000 + r) * 13, stage: (r >> 1) & 1, fighters: swap ? [b, a] : [a, b], levels: swap ? [low, high] : [high, low] });
        const highSeat = swap ? 1 : 0;
        if (f.winner === highSeat) won++;
        else if (f.winner === 1 - highSeat) lost++;
        else drawn++;
      }
    }
  }
  return { high: won, low: lost, drawn };
}

/** A win table as text, for the notes. */
export function formatWinTable(table: WinTable): string {
  const names = FIGHTERS.map((f) => f.name);
  const lines = [`${''.padEnd(7)}${names.map((n) => n.padStart(7)).join('')}   share`];
  table.wins.forEach((row, a) => {
    const cells = row.map((w, b) => (a === b ? '-' : `${w}/${table.games[a]![b]!}`).padStart(7)).join('');
    lines.push(`${names[a]!.padEnd(7)}${cells}   ${table.share[a]}%`);
  });
  return lines.join('\n');
}
