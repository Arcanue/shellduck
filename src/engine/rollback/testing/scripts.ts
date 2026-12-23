/**
 * Shared set-up for the rollback tests: scripted player inputs and a bumpers swarm with every
 * report switched on.
 */

import { createRng, type Rng } from '../../contracts/index.js';
import { compareSwarm, createSwarm, replayConfirmed, type Swarm, type SwarmOptions } from '../harness.js';
import type { RollbackEvent } from '../types.js';
import { bumperCodec, bumperEventKey, createBumpers, type BumperEvent } from './toy-sims.js';

export type BumperSwarm = Swarm<number, BumperEvent, Int32Array>;

/**
 * Inputs the way people make them: a combination of buttons held for a while, then another. One
 * generator per player, advanced once per tick, so a run is reproducible.
 */
export function heldInputs(seed: number, change = 0.15): (player: number) => number {
  const rngs = new Map<number, Rng>();
  const held = new Map<number, number>();
  return (player) => {
    let rng = rngs.get(player);
    if (rng === undefined) {
      rng = createRng(seed * 101 + player);
      rngs.set(player, rng);
    }
    if (rng.chance(change)) held.set(player, rng.int(32));
    return held.get(player) ?? 0;
  };
}

/** The seed every bumpers peer starts from in these tests. */
export const SIM_SEED = 7;

/** A bumpers swarm: hashes compared on every frame, cues delivered at once. */
export function bumperSwarm(players: number, over: Partial<SwarmOptions<number, BumperEvent, Int32Array>> = {}): BumperSwarm {
  return createSwarm<number, BumperEvent, Int32Array>({
    players,
    createSim: () => createBumpers(players, SIM_SEED),
    codec: bumperCodec,
    input: heldInputs(3),
    seed: 1,
    immediateKey: (event) => (event.type === 'cue' ? bumperEventKey(event) : null),
    ...over,
    config: (player) => ({ checksumInterval: 1, ...(typeof over.config === 'function' ? over.config(player) : over.config) }),
  });
}

/** The events of one kind a peer reported. */
export function eventsOf<T extends RollbackEvent['type']>(swarm: BumperSwarm, player: number, type: T): Extract<RollbackEvent, { type: T }>[] {
  return swarm.peer(player).events.filter((e): e is Extract<RollbackEvent, { type: T }> => e.type === type);
}

/**
 * What is wrong with a finished run, as readable lines (empty when the peers are in sync): peers
 * that disagree about a confirmed frame, a peer whose hashes differ from a straight run of the
 * inputs it confirmed, and desyncs the sessions reported themselves.
 */
export function syncProblems(swarm: BumperSwarm, among?: readonly number[]): string[] {
  const problems: string[] = [];
  const report = compareSwarm(swarm, among);
  if (report.mismatch !== undefined) problems.push(`peers ${report.mismatch.players.join(' and ')} disagree about the ${report.mismatch.what} of frame ${report.mismatch.frame}`);
  for (const peer of swarm.peers) {
    if (among !== undefined && !among.includes(peer.player)) continue;
    const bad = replayConfirmed(createBumpers(swarm.players, SIM_SEED), peer);
    if (bad !== undefined) problems.push(`peer ${peer.player}: the state after ${bad} frames is not what its confirmed inputs give`);
    if (peer.session.stats.desyncs > 0) problems.push(`peer ${peer.player} reported ${peer.session.stats.desyncs} desyncs`);
  }
  return problems;
}
