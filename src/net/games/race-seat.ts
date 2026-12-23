/**
 * The network seat for same-seed games (game model C, `src/net/session/race.ts`): each computer
 * plays the same game from the match's seed, alone, and the results are compared (a falling-block
 * sprint, a daily-seed run).
 *
 * The seat runs the game's OWN module locally: `init` with the match's seed (so both boards are the
 * same), `step` with the local player's inputs, and after each step it reads the game's progress
 * through the spec and streams it to the others; when the spec says the run is done, it sends the
 * final score with the number of steps it took. The other players' bars come from the race session.
 *
 * Nothing here is in step with the other computer, so the game needs nothing from the network but
 * the seed; a lossy link only makes the other bar move late.
 */

import type { GameModule, GameOpts } from '../../engine/contracts/index.js';
import { createRaceSession, type MatchLink, type RaceEntry, type RaceResult, type RaceSession } from '../session/index.js';

/** What a same-seed game adds to be played over LAN. */
export interface NetRaceSpec<S> {
  /** Version of what "the same game from the same seed" means: both computers must have the same. */
  readonly netAbi: string;
  /** How long a race may take, ms (the host's clock, not counting holds). Default: no limit. */
  readonly limitMs?: number;
  /** How the local run is doing: its score, how far along (0 … 1000) and whether it is over. */
  progress(state: S): { readonly score: number; readonly permille: number; readonly done: boolean };
}

/** The network seat of one computer in a same-seed race. */
export interface RaceSeat<S, I> {
  readonly link: MatchLink;
  readonly localSeat: number;
  /** The local run. Read it, never change it. */
  readonly state: S;
  /** Steps played locally. */
  readonly ticks: number;
  /** The local run is over (its final score was sent). */
  readonly done: boolean;
  readonly standings: readonly RaceEntry[];
  readonly result: RaceResult | undefined;
  /** One step of the local run with the local player's inputs. Nothing happens once it is done, held or over. */
  step(inputs: readonly I[]): void;
  onChange(listener: () => void): () => void;
  onResult(listener: (result: RaceResult) => void): () => void;
  dispose(): void;
}

/** Plays `module` from the match's seed on this computer and races it against the others on `link`. */
export function createRaceSeat<S, I>(module: GameModule<S, I>, spec: NetRaceSpec<S>, link: MatchLink): RaceSeat<S, I> {
  const opts: GameOpts = { mode: 'lan', seats: [{ kind: 'local', name: link.names[link.localSeat] ?? 'You' }], viewport: { width: module.meta.minCols, height: module.meta.minRows }, options: {}, perks: [] };
  const state = module.init(link.seed >>> 0, opts);
  module.events?.drain(state);
  const session: RaceSession = createRaceSession(link, spec.limitMs !== undefined ? { limitMs: spec.limitMs } : {});
  let ticks = 0;
  let done = false;
  let disposed = false;

  return {
    link,
    localSeat: link.localSeat,
    state,
    get ticks() {
      return ticks;
    },
    get done() {
      return done;
    },
    get standings() {
      return session.standings;
    },
    get result() {
      return session.result;
    },
    step(inputs) {
      if (disposed || done || link.held || link.ended !== undefined || session.result !== undefined) return;
      module.step(
        state,
        inputs.map((input) => ({ player: 0, input })),
        ticks,
      );
      ticks++;
      module.events?.drain(state);
      const p = spec.progress(state);
      if (p.done) {
        done = true;
        session.finish(p.score, ticks);
      } else session.report(p.score, p.permille);
    },
    onChange: (listener) => session.onChange(listener),
    onResult: (listener) => session.onResult(listener),
    dispose() {
      disposed = true;
      session.dispose();
    },
  };
}
