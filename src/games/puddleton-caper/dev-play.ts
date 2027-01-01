/**
 * Plays Puddleton Caper straight from source, for the pty harness and for development
 * (`sudocade play puddleton-caper` is the player's way in):
 *
 *   node --import tsx src/games/puddleton-caper/dev-play.ts [--seed N] [--story N] [--clock MINUTES]
 *        [--at PLACE] [--drive KIND] [--heat N] [--crumbs N] [--auto] [--debug] [--sidebar] [--attract]
 *
 * `--story`, `--clock`, `--at`, `--drive`, `--heat` and `--crumbs` set the scene a run starts in.
 * `--auto` lets the autopilot play. `--debug` writes where the player is on the last row, which is
 * how the pty harness test drives by reading the screen.
 *
 * Never run it on a terminal you are using for something else: it takes over the screen like any
 * game (the harness gives it its own pty).
 */

import { seedRng } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { caperBot } from './bot.js';
import { cityOf } from './city.js';
import { puddletonCaper } from './engine.js';
import { initCaper } from './module-state.js';
import { bringTo } from './sim-jobs.js';
import { addHeat } from './sim-patrol.js';
import { newCar } from './sim-traffic.js';
import { MODE, WHO, type CaperState } from './sim-types.js';
import { DEV } from './surface-render.js';

const argv = process.argv.slice(2);
const text = (flag: string): string | undefined => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};
const number = (flag: string): number | undefined => {
  const n = Number(text(flag) ?? Number.NaN);
  return Number.isFinite(n) ? n : undefined;
};
DEV.debugHud = argv.includes('--debug');

function scene(state: CaperState): CaperState {
  const city = cityOf(state.seed);
  const story = number('--story');
  const clock = number('--clock');
  const place = city.places[text('--at') ?? ''];
  const kind = number('--drive');
  const heat = number('--heat');
  const crumbs = number('--crumbs');
  if (story !== undefined) state.story = story;
  if (clock !== undefined) state.clock = clock;
  if (crumbs !== undefined) state.crumbs = crumbs;
  if (place !== undefined || kind !== undefined || heat !== undefined) {
    state.mode = MODE.PLAY;
    if (place !== undefined) bringTo(state, city, place.ax, place.ay);
    if (kind !== undefined) {
      const c = newCar(state, kind, 1, state.player.x, state.player.y, 0, WHO.PLAYER);
      state.player.car = c.id;
    }
    if (heat !== undefined) addHeat(state, heat);
  }
  return state;
}

const seed = number('--seed');
const botRng = createRng(seedRng(1));
let live: CaperState | undefined;
const game = {
  ...puddletonCaper,
  init: (s: number, opts: Parameters<typeof puddletonCaper.init>[1]) => (live = scene(initCaper(s, opts))),
  ...(argv.includes('--auto') ? { sample: () => (live === undefined ? null : caperBot(live, 0, 'normal', botRng)) } : {}),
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
