/** The cards between the waves. A run keeps what it picked. */

import type { Rng } from '../../engine/contracts/index.js';
import { HULL_MAX } from './tuning.js';
import type { BeamState } from './types.js';

export const Up = Object.freeze({ Twin: 0, Quick: 1, Wide: 2, Long: 3, Ducklings: 4, Fork: 5, Battery: 6, Patch: 7 } as const);

export interface Upgrade {
  readonly name: string;
  /** One line of at most 22 characters: it has to fit a card in a small window. */
  readonly does: string;
  readonly most: number;
}

export const UPGRADES: readonly Upgrade[] = Object.freeze([
  { name: 'Twin barrel', does: 'One more shot at once', most: 2 },
  { name: 'Quick trigger', does: 'The gun fires faster', most: 3 },
  { name: 'Wide shield', does: 'Catches further out', most: 2 },
  { name: 'Long shield', does: 'Stays up longer', most: 2 },
  { name: 'Ducklings', does: 'A wingmate that shoots', most: 2 },
  { name: 'Forked blast', does: 'Side beams on a blast', most: 2 },
  { name: 'Deep battery', does: 'Catches charge more', most: 2 },
  { name: 'Patch the hull', does: 'One more hit to take', most: Number.POSITIVE_INFINITY },
]);

/** What can still be offered. */
export function openUpgrades(state: Pick<BeamState, 'ups' | 'hull'>): number[] {
  const out: number[] = [];
  UPGRADES.forEach((u, i) => {
    if (i === Up.Patch ? state.hull < HULL_MAX : state.ups[i]! < u.most) out.push(i);
  });
  return out;
}

/** Up to three different cards. */
export function drawCards(state: Pick<BeamState, 'ups' | 'hull'>, rng: Rng): number[] {
  return rng.shuffle(openUpgrades(state)).slice(0, 3);
}

export function takeUpgrade(state: BeamState, i: number): void {
  if (i === Up.Patch) state.hull = Math.min(HULL_MAX, state.hull + 1);
  else state.ups[i]!++;
}
