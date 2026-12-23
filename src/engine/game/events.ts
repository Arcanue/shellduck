/**
 * What the host does with the events a step drains (contracts/game.ts GameEvent): sound goes to the
 * AudioPort, results become base XP for progression, everything is offered to the embedder.
 *
 * Games never hold an AudioPort; these helpers are the only place cue events turn into sound, so a
 * muted preview, a replay and a headless test need nothing but a different port (or none).
 */

import type { AudioPort, CueOptions, GameEvent, GameModule, GameResultEvent, HubCueId, KitCueId } from '../contracts/index.js';

/** The kit or hub cue to play for a game's namespaced cue (GameEvents.cueFallbacks). */
export type CueFallbacks = Readonly<Record<string, KitCueId | HubCueId>>;

/**
 * Cue options from a cue event, with absent fields left out (not set to undefined), plus the game's
 * fallback for the cue when it has one.
 */
export function cueOptionsOf(event: Extract<GameEvent, { type: 'cue' }>, fallbacks?: CueFallbacks): CueOptions {
  const options: { volume?: number; pan?: number; pitch?: number; fallback?: KitCueId | HubCueId } = {};
  if (event.volume !== undefined) options.volume = event.volume;
  if (event.pan !== undefined) options.pan = event.pan;
  if (event.pitch !== undefined) options.pitch = event.pitch;
  const fallback = fallbacks !== undefined && Object.hasOwn(fallbacks, event.cue) ? fallbacks[event.cue] : undefined;
  if (fallback !== undefined) options.fallback = fallback;
  return options;
}

/**
 * Plays a cue or music event on `audio`. Returns the music track the event selected (null for "stop"),
 * or undefined when the event was not a music event, so the host knows whether to stop music when the
 * session ends. `fallbacks` is the game's `events.cueFallbacks`.
 */
export function forwardToAudio(audio: AudioPort, event: GameEvent, fallbacks?: CueFallbacks): string | null | undefined {
  if (event.type === 'cue') {
    audio.cue(event.cue, cueOptionsOf(event, fallbacks));
    return undefined;
  }
  if (event.type === 'music') {
    audio.music(event.track);
    return event.track;
  }
  return undefined;
}

/** Fallback base XP for score-less versus results (tuned by progression in Phase 1). */
export const VERSUS_XP = Object.freeze({ win: 20, draw: 8 });

/**
 * Base XP for a result, before the hub's curve, caps and diminishing returns (progression owns
 * those). The game's own `events.xpFor` wins; otherwise the local player's score, floored and never
 * negative, and 0 for an abandoned run (risk R15: zero effort earns zero XP). Versus games without a
 * score fall back to a small fixed amount for a win or draw, so a chess win is never worth nothing.
 */
export function baseXpFor<S>(game: Pick<GameModule<S, unknown>, 'events'>, result: GameResultEvent, player: number): number {
  if (result.outcome === 'abandoned') return 0;
  const custom = game.events?.xpFor?.(result, player);
  if (custom !== undefined) return Number.isFinite(custom) ? Math.max(0, Math.floor(custom)) : 0;
  const score = result.scores?.[player];
  if (score !== undefined && Number.isFinite(score)) return Math.max(0, Math.floor(score));
  // `outcome` is the local player's view; a `winner` naming another seat overrides a stray 'win'.
  if (result.outcome === 'win') return result.winner === undefined || result.winner === player ? VERSUS_XP.win : 0;
  if (result.outcome === 'draw') return VERSUS_XP.draw;
  return 0;
}
