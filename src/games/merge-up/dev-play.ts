/**
 * Plays the engine Merge Up straight from source, for the pty harness and for development before the
 * catalog lists it (then `sudocade play merge-up` does the same):
 *
 *   node --import tsx src/games/merge-up/dev-play.ts [--seed N] [--sidebar] [--attract] [--board 2,4,…]
 *
 * `--board` (16 comma-separated tiles, row by row) starts the first run from that board instead of
 * the dealt one, so a test can reach the goal or the end in a few moves. It is a development aid only.
 * Never run it on a terminal you are using for something else: it takes over the screen like any game
 * (the harness gives it its own pty).
 */

import type { GameModule } from '../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { mergeUp } from './engine.js';
import { SIZE } from './logic.js';
import type { MergeInput } from './module-keymap.js';
import type { MergeGame } from './module-state.js';
import { MAX_TILE } from './module-save.js';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const seed = arg('--seed') === undefined ? undefined : Number(arg('--seed'));

function parseBoard(spec: string): number[][] {
  const v = spec.split(',').map((s) => Number(s.trim()));
  const ok = v.length === SIZE * SIZE && v.every((n) => n === 0 || (Number.isInteger(n) && n >= 2 && n <= MAX_TILE && (n & (n - 1)) === 0));
  if (!ok) throw new Error('--board needs 16 tiles: 0 or powers of two');
  return Array.from({ length: SIZE }, (_, r) => v.slice(r * SIZE, r * SIZE + SIZE));
}

const boardSpec = arg('--board');
const board = boardSpec === undefined ? undefined : parseBoard(boardSpec);
const game: GameModule<MergeGame, MergeInput> =
  board === undefined
    ? mergeUp
    : {
        ...mergeUp,
        init: (s, opts) => {
          const st = mergeUp.init(s, opts);
          st.board = board.map((row) => [...row]);
          st.anim = { tracks: [], merged: [], spawned: [], age: 99 };
          return st;
        },
      };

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
