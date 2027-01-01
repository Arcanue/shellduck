/**
 * Plays the engine Sudoku straight from source, for the pty harness and for development before the
 * catalog lists it (then `sudocade play sudoku` does the same):
 *
 *   node --import tsx src/games/sudoku/dev-play.ts [--seed N] [--level easy|medium|hard|expert] [--hints N] [--hide-mistakes] [--sidebar] [--attract]
 *
 * `--level` skips the difficulty menu, `--hints` sets the hints per puzzle and `--hide-mistakes`
 * starts with mistakes hidden (match options, as an Options screen would set them). Never run it on
 * a terminal you are using for something else: it takes over the screen like any game (the harness
 * gives it its own pty).
 */

import type { GameModule, OptionValue } from '../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { sudoku } from './engine.js';
import { chosenDifficulty, type SudokuGame, type SudokuInput } from './module-state.js';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const seed = arg('--seed') === undefined ? undefined : Number(arg('--seed'));
const level = arg('--level');
const hints = arg('--hints') === undefined ? undefined : Number(arg('--hints'));
const extra: Record<string, OptionValue> = {};
if (level !== undefined && chosenDifficulty({ difficulty: level }) >= 0) extra['difficulty'] = level;
if (hints !== undefined && Number.isInteger(hints) && hints >= 0) extra['hints'] = hints;
if (argv.includes('--hide-mistakes')) extra['mistakes'] = 'hide';
const game: GameModule<SudokuGame, SudokuInput> =
  Object.keys(extra).length > 0 ? { ...sudoku, init: (s, opts) => sudoku.init(s, { ...opts, options: { ...opts.options, ...extra } }) } : sudoku;

const outcome = await playGame({
  game,
  io: createNodeTermIO(),
  ...(seed !== undefined && Number.isSafeInteger(seed) ? { seed } : {}),
  ...(argv.includes('--sidebar') ? { sidebar: 'expanded' as const } : {}),
  ...(argv.includes('--attract') ? { attract: true } : {}),
  onSignal: (signal) => {
    setTimeout(() => process.exit(signalExitCode(signal)), 1500).unref();
  },
});
if (outcome.message !== undefined) process.stderr.write(`${outcome.message}\n`);
process.exitCode = outcome.exitCode;
