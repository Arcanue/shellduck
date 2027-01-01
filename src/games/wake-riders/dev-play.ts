/**
 * Plays Wake Riders straight from source, for the pty harness and for development before the catalog
 * lists it (then `sudocade play wake-riders` does the same):
 *
 *   node --import tsx src/games/wake-riders/dev-play.ts [--seed N] [--sidebar] [--attract]
 *        [--scheme latch|cruise] [--autopilot easy|normal|hard]
 *
 * `--scheme` picks the control scheme (default: what the terminal calls for). `--autopilot` lets a
 * bot steer the local seat during races while the keys keep working, so a harness run can show a
 * won match. Never run it on a terminal you are using for something else: it takes over the screen
 * like any game (the harness gives it its own pty).
 */

import { createNodeTermIO, playGame, signalExitCode } from '../../engine/index.js';
import { createRng, type BotLevel, type GameModule } from '../../engine/contracts/index.js';
import { bindControls } from '../../engine/input/schemes/bind.js';
import { isControlScheme } from '../../engine/input/schemes/choose.js';
import { createControls } from '../../engine/input/schemes/controls.js';
import { decide } from './bot.js';
import { wakeRiders } from './engine.js';
import type { WakeInput } from './module-input.js';
import { LEVELS, type WakeState } from './module-state.js';

/** Seed of the autopilot's own dice (the easy skill hesitates by them). */
const AUTOPILOT_RNG_SEED = 0xd0c;

const argv = process.argv.slice(2);
const valueOf = (flag: string): string | undefined => {
  const at = argv.indexOf(flag);
  return at >= 0 ? argv[at + 1] : undefined;
};
const seed = valueOf('--seed') !== undefined ? Number(valueOf('--seed')) : undefined;
const named = valueOf('--scheme');
const scheme = isControlScheme(named) ? named : 'auto';
const pilot = valueOf('--autopilot');
const pilotLevel: BotLevel | undefined = pilot === 'easy' || pilot === 'normal' || pilot === 'hard' ? pilot : undefined;

/** The game with the local seat's race steering taken from the bot (keys are still read). */
function withAutopilot(game: GameModule<WakeState, WakeInput>, level: BotLevel): GameModule<WakeState, WakeInput> {
  let current: WakeState | undefined;
  const rng = createRng(AUTOPILOT_RNG_SEED);
  const skill = Math.max(0, LEVELS.indexOf(level));
  return {
    ...game,
    init(s, opts) {
      current = game.init(s, opts);
      return current;
    },
    sample(ctx) {
      const keys = game.sample?.(ctx) ?? 0;
      // `decide` and not `bot`: a person's seat has no skill of its own in the state, the flag gives it one.
      return current === undefined ? keys : keys | decide(current, ctx.player, skill, rng);
    },
  };
}

const base = pilotLevel !== undefined ? withAutopilot(wakeRiders, pilotLevel) : wakeRiders;
const game = bindControls(base, (spec, caps) => createControls(spec, { caps, simHz: wakeRiders.meta.simHz, scheme }));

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
