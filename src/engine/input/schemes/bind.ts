/**
 * Binds a controls runtime to a game: the game's `input` and `sample` then see `ctx.controls`.
 *
 * Games import only contracts, and the game host (`game/`) may not import `input/`, so the runtime is
 * attached where both are visible (the composition root `app/`, and the hub) by wrapping the module
 * for one session:
 *
 *   const bound = bindControls(game, (spec, caps) =>
 *     createControls(spec, { caps, simHz: game.meta.simHz, scheme: schemeFor(settings, game.meta.id) }));
 *   // pass `bound` to the session instead of `game`
 *
 * The runtime is made on the first event or step, from that step's `ctx.caps`, so the embedder needs
 * no terminal caps up front. A wrapper is per session (the runtime is its only state): never share one
 * between a preview and a match. Nothing else changes: meta, step, render, snapshots and the codec are
 * the game's own, so replays and LAN peers see exactly the inputs the game produced. The wrapper also
 * sets `controlsHelp` (the active scheme's help lines), which `sudocade play`'s pause menu draws.
 */

import type { AnyGameModule, ControlsSpec, GameModule, InputCaps, InputCtx } from '../../contracts/index.js';
import { schemeHelp } from './choose.js';
import type { Controls } from './controls.js';

/** Makes the runtime for a game's spec and the terminal's input caps. */
export type ControlsFactory = (spec: ControlsSpec, caps: InputCaps) => Controls;

/** The game with `ctx.controls` filled from `controls`. */
export function withControls<S, I>(game: GameModule<S, I>, controls: Controls): GameModule<S, I> {
  return wrap(game, () => controls, () => controls);
}

/**
 * For a module that declares `controls`: a wrapper that makes its runtime with `make` on first use.
 * Modules without `controls` are returned unchanged. `onCreate` sees the runtime once made (the host
 * keeps it to switch schemes from its menu, show help, and save the learned repeat timing).
 */
export function bindControls<S, I>(game: GameModule<S, I>, make: ControlsFactory, onCreate?: (controls: Controls) => void): GameModule<S, I>;
export function bindControls(game: AnyGameModule, make: ControlsFactory, onCreate?: (controls: Controls) => void): AnyGameModule {
  const spec = game.controls;
  if (spec === undefined) return game;
  let made: Controls | undefined;
  return wrap(
    game,
    (ctx) => {
      if (made === undefined) {
        made = make(spec, ctx.caps);
        onCreate?.(made);
      }
      return made;
    },
    () => made,
  );
}

/** The help lines for the active scheme; none before the runtime exists (no caps known yet). */
export function controlsHelpOf(controls: Controls | undefined, keymap: GameModule<unknown, unknown>['keymap']): readonly string[] {
  if (controls === undefined) return [];
  return schemeHelp(controls.scheme, controls.spec, { releaseEvents: !controls.inferred }, keymap !== undefined ? { keymap } : {});
}

function wrap<S, I>(inner: GameModule<S, I>, get: (ctx: InputCtx) => Controls, peek: () => Controls | undefined): GameModule<S, I> {
  return {
    ...inner,
    controlsHelp: () => controlsHelpOf(peek(), inner.keymap),
    controlsCycle: () => {
      peek()?.cycle();
    },
    input(ev, ctx) {
      const controls = get(ctx);
      controls.observe(ev, ctx.actions);
      return inner.input(ev, { ...ctx, controls: controls.frame });
    },
    sample(ctx) {
      const frame = get(ctx).update(ctx);
      return inner.sample !== undefined ? inner.sample({ ...ctx, controls: frame }) : null;
    },
  };
}
