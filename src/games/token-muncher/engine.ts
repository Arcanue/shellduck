/**
 * Token Muncher as an engine GameModule: the original game (a spark munching tokens through three
 * neon mazes while four bugs hunt it, the bug pen with its pink door, Debuggers that turn the
 * tables), solo, 60 Hz.
 *
 * The rules are the classic game's own `logic.ts` and `mazes.ts`, shared with the legacy Ink game
 * (index.tsx, still run by `sudocade classic`). The engine pieces live in small files next to this one:
 * - meta.ts            catalog metadata (importable without loading the game)
 * - module-state.ts    the state around the rules and the pure `step` (clock, title, pause, events)
 * - module-keymap.ts   actions, default keys, clicks, and the input type
 * - module-save.ts     Continue-shelf saves
 * - bot.ts             the autopilot (easy, normal, hard)
 * - demo.ts            the attract preview
 * - surface-*.ts       the renderer: the original's look on the engine Surface
 *
 * The catalog loads this file lazily: `import('./token-muncher/engine.js').then((m) => m.default)`.
 */

import type { CueId, GameModule } from '../../engine/contracts/index.js';
import { defineGame } from '../../engine/contracts/index.js';
import { ACHIEVEMENTS } from './achievements.js';
import { tokenMuncherBot } from './bot.js';
import { TOKEN_MUNCHER_DEMO } from './demo.js';
import { TOKEN_MUNCHER_META } from './meta.js';
import { TOKEN_MUNCHER_KEYMAP, tokenMuncherInput, type TmInput } from './module-keymap.js';
import { deserializeTokenMuncher, serializeTokenMuncher } from './module-save.js';
import { CUES, CUE_KIT_FALLBACK, drainTokenMuncher, initTokenMuncher, stepTokenMuncher, tokenMuncherIdle, tokenMuncherXp, type TmGame } from './module-state.js';
import { drawTokenMuncherTitleCard, renderTokenMuncher } from './surface-render.js';

export const tokenMuncher: GameModule<TmGame, TmInput> = defineGame<TmGame, TmInput>({
  meta: TOKEN_MUNCHER_META,
  keymap: TOKEN_MUNCHER_KEYMAP,
  init: (seed, opts) => initTokenMuncher(seed, opts),
  step: (state, inputs) => stepTokenMuncher(state, inputs),
  render: (state, view, ctx) => renderTokenMuncher(state, view, ctx),
  input: tokenMuncherInput,
  idle: tokenMuncherIdle,
  bot: tokenMuncherBot,
  serialize: serializeTokenMuncher,
  deserialize: deserializeTokenMuncher,
  demo: TOKEN_MUNCHER_DEMO,
  titleCard: drawTokenMuncherTitleCard,
  events: Object.freeze({
    drain: drainTokenMuncher,
    achievements: ACHIEVEMENTS,
    cues: CUES as readonly CueId[],
    cueFallbacks: CUE_KIT_FALLBACK,
    xpFor: tokenMuncherXp,
  }),
});

export default tokenMuncher;
