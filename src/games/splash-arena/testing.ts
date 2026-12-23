/**
 * Helpers for Splash Arena's tests: states set up by hand, and stepping with one byte per duck.
 * Not part of the game module (engine.ts never imports this file).
 */

import type { BotLevel, SeatInfo } from '../../engine/contracts/index.js';
import { inPond } from './arena.js';
import { CMD_HELP, CMD_PAUSE, COUNTDOWN_TICKS, FUSE_TICKS, GRID_H, GRID_W, Item, Phase, Tile, cellAt, type SplashInput, type SplashState } from './rules.js';
import { initSplash, stepSplash } from './sim.js';

/** `n` seats: seat 0 a person, the rest bots at `level`. */
export function seatList(n: number, level: BotLevel = 'normal'): SeatInfo[] {
  const out: SeatInfo[] = [];
  for (let i = 0; i < n; i++) out.push(i === 0 ? { kind: 'local', name: 'You' } : { kind: 'bot', name: `Bot ${i}`, level });
  return out;
}

export interface TestMatch {
  readonly seed?: number;
  /** Ducks in the match (2..4). Default 2. */
  readonly ducks?: number;
  readonly mode?: 'classic' | 'party';
  readonly bestOf?: 1 | 3 | 5;
  /** 0 random, 1..5 a layout. */
  readonly arena?: number;
  readonly level?: BotLevel;
  /** Round clock in seconds (120 by default). */
  readonly roundSeconds?: number;
}

/** A match that has left the setup card and stands at the start of the countdown. */
export function startedMatch(m: TestMatch = {}): SplashState {
  const ducks = m.ducks ?? 2;
  return initSplash(m.seed ?? 1, {
    mode: 'vs-ai',
    seats: seatList(ducks, m.level ?? 'normal'),
    options: {
      quickStart: true,
      rivals: ducks - 1,
      mode: m.mode ?? 'classic',
      bestOf: m.bestOf ?? 3,
      arena: m.arena ?? 0,
      level: m.level ?? 'normal',
      roundSeconds: m.roundSeconds ?? 120,
    },
  });
}

/** Steps `n` ticks with the given byte per duck (0, a pad at rest, where none is given). */
export function tick(state: SplashState, bytes: readonly SplashInput[] = [], n = 1): void {
  for (let k = 0; k < n; k++) {
    const inputs = [];
    for (let i = 0; i < state.ducksN; i++) inputs.push({ player: i, input: bytes[i] ?? 0 });
    stepSplash(state, inputs);
  }
}

/** Steps one tick per entry of `script`; each entry is the bytes of that tick. */
export function run(state: SplashState, script: readonly (readonly SplashInput[])[]): void {
  for (const bytes of script) tick(state, bytes);
}

/** A started match in play, past the countdown. */
export function playing(m: TestMatch = {}): SplashState {
  const state = startedMatch(m);
  tick(state, [], COUNTDOWN_TICKS);
  if (state.phase !== Phase.Play) throw new Error('the countdown did not end in play');
  return state;
}

/** Empties the pond: open water everywhere inside the bank, nothing hidden, nothing lying about. */
export function clearPond(state: SplashState): void {
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const c = cellAt(x, y);
      state.tiles[c] = inPond(x, y) ? Tile.Floor : Tile.Stone;
      state.hidden[c] = Item.None;
      state.items[c] = Item.None;
      state.wet[c] = 0;
      state.wetBy[c] = 0;
      state.wetAx[c] = 0;
    }
  }
  state.seeds = [];
}

/** A match in play on an empty pond: the table tests build their case on it. */
export function openPond(m: TestMatch = {}): SplashState {
  const state = playing(m);
  clearPond(state);
  return state;
}

/** Stands duck `i` in cell (x, y). */
export function place(state: SplashState, i: number, x: number, y: number): void {
  const d = state.ducks[i]!;
  d.x = d.fx = x;
  d.y = d.fy = y;
  d.moveT = 0;
  d.moved = 0;
}

export function setTile(state: SplashState, x: number, y: number, tile: number, hidden = 0): void {
  const c = cellAt(x, y);
  state.tiles[c] = tile;
  state.hidden[c] = hidden;
}

/** Puts a seed in the pond without anyone dropping it. */
export function plant(state: SplashState, x: number, y: number, owner: number, fuse: number, range = 2): void {
  state.seeds.push({ x, y, owner, fuse, range, dir: 0, slid: 0, link: 0, root: owner });
}

/** The wet cells as a sorted list of "x,y". */
export function wetCells(state: SplashState): string[] {
  const out: string[] = [];
  for (let y = 0; y < GRID_H; y++) for (let x = 0; x < GRID_W; x++) if (state.wet[cellAt(x, y)]! > 0) out.push(`${x},${y}`);
  return out.sort();
}

/** The pond as text, one character per cell (for failure messages and a quick look). */
export function sketch(state: SplashState): string {
  const rows: string[] = [];
  for (let y = 0; y < GRID_H; y++) {
    let row = '';
    for (let x = 0; x < GRID_W; x++) {
      const c = cellAt(x, y);
      let ch = '.';
      const tile = state.tiles[c];
      if (tile === Tile.Stone) ch = '#';
      else if (tile === Tile.Reed) ch = 'r';
      else if (tile === Tile.Deep) ch = '=';
      else if (state.wet[c]! > 0) ch = '~';
      else if (state.items[c] !== 0) ch = 'i';
      for (const s of state.seeds) if (s.x === x && s.y === y) ch = 'o';
      for (let i = 0; i < state.ducksN; i++) {
        const d = state.ducks[i]!;
        if (d.alive === 1 && d.x === x && d.y === y) ch = String(i + 1);
      }
      row += ch;
    }
    rows.push(row);
  }
  return rows.join('\n');
}

/** The pending event quads of `code`, as [a, b, c] triples, without draining them. */
export function eventsOf(state: SplashState, code: number): number[][] {
  const out: number[][] = [];
  for (let k = 0; k < state.ev.length; k += 4) if (state.ev[k] === code) out.push([state.ev[k + 1]!, state.ev[k + 2]!, state.ev[k + 3]!]);
  return out;
}

/** Steps with seat 0 at rest and every other duck played by its bot, taking the events as a host would. */
export function playOn(state: SplashState, n: number, byte: SplashInput = 0): void {
  for (let k = 0; k < n; k++) {
    stepSplash(state, [{ player: 0, input: byte }]);
    state.ev.length = 0;
  }
}

/** Opens a run of cells: floor, nothing hidden. */
function clearCells(state: SplashState, cells: readonly (readonly [number, number])[]): void {
  for (const [x, y] of cells) setTile(state, x, y, Tile.Floor);
}

/**
 * A pond with everything in it at once: four ducks, every power-up lying on a pad, seeds at every
 * stage of their fuse, a burst that has just gone off and a shielded duck. For looking at and for
 * the renderer's tests.
 */
export function showcase(seed = 11): SplashState {
  const state = startedMatch({ seed, ducks: 4 });
  playOn(state, COUNTDOWN_TICKS + 1);
  const row1: [number, number][] = [];
  for (let x = 1; x <= 9; x++) row1.push([x, 1]);
  clearCells(state, row1);
  for (let k = 1; k <= 5; k++) state.items[cellAt(2 + k, 1)] = k;
  const row5: [number, number][] = [];
  for (let x = 1; x <= 11; x++) row5.push([x, 5]);
  clearCells(state, row5);
  const d = state.ducks[0]!;
  d.shield = 1;
  d.kick = 1;
  d.flippers = 1;
  d.range = 4;
  d.cap = 3;
  plant(state, 3, 5, 0, FUSE_TICKS, 2);
  plant(state, 5, 5, 0, 20, 2);
  plant(state, 7, 5, 0, 12, 2);
  plant(state, 9, 5, 0, 4, 2);
  plant(state, 11, 5, 1, 1, 2);
  playOn(state, 2);
  return state;
}

/** Five seeds in a row and two below, the first about to go: `ticks` later the chain is rippling. */
export function chainScene(ticks: number, seed = 11): SplashState {
  const state = startedMatch({ seed, ducks: 4 });
  playOn(state, COUNTDOWN_TICKS + 1);
  const cells: [number, number][] = [];
  for (let x = 2; x <= 12; x++) cells.push([x, 5]);
  for (let y = 2; y <= 10; y++) cells.push([7, y]);
  clearCells(state, cells);
  [3, 5, 7, 9, 11].forEach((x, k) => plant(state, x, 5, 0, k === 0 ? 2 : FUSE_TICKS, 2));
  plant(state, 7, 7, 0, FUSE_TICKS, 3);
  plant(state, 7, 9, 0, FUSE_TICKS, 3);
  playOn(state, ticks);
  return state;
}

/** Sudden death under way: deep water closing in, the next cells marked. */
export function tideScene(seed = 11): SplashState {
  const state = startedMatch({ seed, ducks: 4, roundSeconds: 20 });
  playOn(state, COUNTDOWN_TICKS + 1);
  state.tick = state.clock - 2;
  place(state, 0, 7, 6);
  setTile(state, 7, 6, Tile.Floor);
  playOn(state, 150);
  return state;
}

/** Every screen the game has, by name: the states the render, contrast and budget tests draw. */
export function scenes(): [string, SplashState][] {
  const setup = initSplash(11, { mode: 'vs-ai', seats: seatList(2), options: { rivals: 3 } });
  const howto = initSplash(11, { mode: 'vs-ai', seats: seatList(2) });
  playOn(howto, 1, CMD_HELP);
  const countdown = startedMatch({ seed: 11, ducks: 4 });
  playOn(countdown, 8);
  const paused = startedMatch({ seed: 12, ducks: 3 });
  playOn(paused, 200);
  playOn(paused, 1, CMD_PAUSE);
  const round = startedMatch({ seed: 11, ducks: 4, roundSeconds: 20 });
  for (let k = 0; k < 20_000 && round.phase !== Phase.RoundOver; k++) playOn(round, 1);
  const match = startedMatch({ seed: 11, ducks: 4, roundSeconds: 20 });
  for (let k = 0; k < 40_000 && match.phase !== Phase.MatchOver; k++) playOn(match, 1);
  const party = startedMatch({ seed: 11, ducks: 4, mode: 'party' });
  playOn(party, 400);
  return [
    ['setup', setup],
    ['how to play', howto],
    ['countdown', countdown],
    ['showcase', showcase()],
    ['chain', chainScene(8)],
    ['tide', tideScene()],
    ['paused', paused],
    ['round card', round],
    ['match card', match],
    ['party', party],
  ];
}
