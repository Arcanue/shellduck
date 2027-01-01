/**
 * Hangman's golden replays, with the state hash pinned every 10 simulated seconds.
 *
 * Bot runs: bots in both seats on fixed seeds, in attract mode (rounds follow one another and the
 * roles alternate) at each pair of levels. One scripted run: seat 0 plays a recorded hand against a
 * bot in a vs-ai match, through every kind of input the game takes: letters typed and clicked on the
 * on-screen keyboard, the pointer hovering, a repeated letter, the hint by key and by button, the
 * next round, a role swap, a redraw of the offers, the cursor and a pick. Same scheme and reasons as
 * cloud-hopper/golden.ts: a rules, word-list or bot change that alters a recorded match without
 * bumping `HM_SIM_ABI`, or a runtime that computes differently, shows up here. Re-pin deliberately
 * with `printGolden()`.
 */

import type { BotLevel, DemoInput, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { hangman } from './engine.js';
import { HM_SIM_ABI } from './meta.js';
import type { HmInput } from './module-state.js';
import { hmLayout } from './surface-layout.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  readonly mode: 'attract' | 'vs-ai';
  /** Levels of seat 0 and seat 1 (seat 0's is unused when `script` drives it). */
  readonly levels: readonly [BotLevel, BotLevel];
  /** Seat 0's recorded inputs; the seat is a person's when given. */
  readonly script?: readonly DemoInput<HmInput>[];
  /** Steps to run (at 30 Hz). */
  readonly steps: number;
  /** The sim ABI the hashes were recorded with. */
  readonly simAbi: string;
  /** `stateHash` after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
}

/** Steps between two pinned hashes: 10 simulated seconds at 30 Hz. */
export const CHECKPOINT_STEPS = 300;

const HZ = 30;

/** The view the scripted hand clicks in: an 80×24 terminal's game area under `sudocade play`. */
const VIEW = { w: 77, h: 23 } as const;

const at = (frame: number, input: HmInput): DemoInput<HmInput> => ({ frame, player: 0, input });

/** A click (or a hover) in the middle of a letter's key. */
function onKey(letter: string, press: boolean): HmInput {
  const r = hmLayout(VIEW.w, VIEW.h).keys[letter.charCodeAt(0) - 97]!;
  return { kind: 'point', x: r.x + Math.floor(r.width / 2), y: r.y, ...VIEW, press };
}

/** A click on an action button (slot 0: hint, new words or next round; slot 1: swap roles). */
function onAction(slot: number): HmInput {
  const r = hmLayout(VIEW.w, VIEW.h).actions[slot]!;
  return { kind: 'point', x: r.x + 1, y: r.y, ...VIEW, press: true };
}

/**
 * Seat 0's recorded hand. Round 1: it guesses (clicks, keys, a repeat, the hint twice, a miss on the
 * empty picture), until the round is over either way. Then the next round, a swap to setting the
 * word, a redraw, the cursor and a pick; the bot guesses that word, and seat 0 starts a third round.
 */
export const SCRIPTED_HAND: readonly DemoInput<HmInput>[] = Object.freeze([
  at(60, onKey('e', false)),
  at(62, onKey('e', true)),
  at(80, { kind: 'guess', letter: 'a' }),
  at(95, { kind: 'guess', letter: 'a' }),
  at(110, { kind: 'hint' }),
  at(130, onAction(0)),
  at(140, { kind: 'point', x: 2, y: 5, ...VIEW, press: true }),
  ...[...'toinsrhlducmpgbfywkv'].map((letter, i) => at(150 + i * 12, i % 3 === 0 ? onKey(letter, true) : { kind: 'guess', letter })),
  at(420, { kind: 'confirm' }),
  at(424, onAction(1)),
  at(440, { kind: 'shuffle' }),
  at(450, { kind: 'move', dir: 'down' }),
  at(452, { kind: 'move', dir: 'right' }),
  at(456, { kind: 'point', x: 40, y: 13, ...VIEW, press: false }),
  at(470, { kind: 'confirm' }),
  at(1100, { kind: 'next' }),
  at(1110, { kind: 'swap' }),
]);

/** The pinned runs. */
export const HM_GOLDEN: readonly GoldenRun[] = Object.freeze([
  {
    name: 'attract: normal vs easy, 60 s',
    seed: 0x3b,
    mode: 'attract',
    levels: ['normal', 'easy'],
    steps: 1800,
    simAbi: 'hangman/1',
    hashes: [1963400596, 276565843, 3200187144, 3750241049, 3361582245, 1927796583],
  },
  {
    name: 'attract: hard vs normal, 60 s',
    seed: 0x7c2,
    mode: 'attract',
    levels: ['hard', 'normal'],
    steps: 1800,
    simAbi: 'hangman/1',
    hashes: [1794375918, 762080729, 2833076601, 4003731756, 722122967, 2364807338],
  },
  {
    name: 'vs-ai: a scripted hand (keys, clicks, hint, swap, redraw) against a hard bot, 40 s',
    seed: 0x91,
    mode: 'vs-ai',
    levels: ['normal', 'hard'],
    script: SCRIPTED_HAND,
    steps: 1200,
    simAbi: 'hangman/1',
    hashes: [1108480286, 2118482241, 44544370, 3598017976],
  },
] satisfies GoldenRun[]);

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const seats: readonly SeatInfo[] = [run.script !== undefined ? { kind: 'local', name: 'Player' } : { kind: 'bot', name: 'Left', level: run.levels[0] }, { kind: 'bot', name: 'Right', level: run.levels[1] }];
  const r = runSimulation({ game: hangman, seed: run.seed, steps: run.steps, opts: { seats, mode: run.mode }, ...(run.script !== undefined ? { inputs: run.script } : {}), hashEvery: CHECKPOINT_STEPS });
  return r.hashes.map((h) => h.hash);
}

/** Where a replay left its pins. */
export interface GoldenMismatch {
  readonly name: string;
  /** Seconds into the run of the first differing checkpoint, or -1 for an ABI mismatch. */
  readonly atSeconds: number;
  readonly expected: number | string;
  readonly actual: number | string;
}

/** Every pinned run that no longer replays to its hashes (empty when all hold). */
export function checkGolden(runs: readonly GoldenRun[] = HM_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== HM_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: HM_SIM_ABI });
      continue;
    }
    const actual = replayGolden(run);
    const i = actual.findIndex((h, k) => h !== run.hashes[k]);
    if (i >= 0 || actual.length !== run.hashes.length) {
      const k = i >= 0 ? i : Math.min(actual.length, run.hashes.length);
      out.push({ name: run.name, atSeconds: ((k + 1) * CHECKPOINT_STEPS) / HZ, expected: run.hashes[k] ?? 'none', actual: actual[k] ?? 'none' });
    }
  }
  return out;
}

/** The current hashes of every pinned run, one line each (for re-pinning). */
export function printGolden(runs: readonly GoldenRun[] = HM_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
