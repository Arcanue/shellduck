/**
 * The seat for game model C (same seed) with a small fixture game, on two whole tables on the
 * simulated network, clean and under NetSim's hostile profile.
 */

import { describe, expect, it } from 'vitest';

import type { GameModule } from '../../engine/contracts/index.js';
import { NETSIM_PROFILES } from '../sim/conditions.js';
import type { TableGame } from '../session/index.js';
import { simMatch } from '../session/testkit.js';
import { createRaceSeat, type NetRaceSpec, type RaceSeat } from './race-seat.js';

interface Sprint {
  score: number;
  steps: number;
  readonly target: number;
}
/** A fixture game: each step adds the pressed number to the score; the run is over after `target` steps. The seed sets the target. */
const SPRINT = {
  meta: { id: 'sprint', title: 'Sprint', simAbi: 'sprint/1', minCols: 40, minRows: 10, players: { min: 1, max: 1 } },
  init: (seed: number): Sprint => ({ score: 0, steps: 0, target: 10 + (seed % 5) }),
  step: (s: Sprint, inputs: readonly { player: number; input: number }[]) => {
    for (const i of inputs) s.score += i.input;
    s.steps++;
  },
} as unknown as GameModule<Sprint, number>;
const SPRINT_SPEC: NetRaceSpec<Sprint> = { netAbi: 'sprint-net-1', progress: (s) => ({ score: s.score, permille: Math.floor((s.steps / s.target) * 1000), done: s.steps >= s.target }) };
const SPRINT_GAME: TableGame = { id: 'sprint', simAbi: 'sprint/1+sprint-net-1', seats: { min: 2, max: 2 } };

describe('the same-seed seat (model C)', () => {
  for (const [label, conditions] of [['a clean link', undefined], ['a hostile link', NETSIM_PROFILES['hostile']]] as const) {
    it(`both computers play the same run from the match seed and the better score wins on ${label}`, () => {
      const m = simMatch({ hostGames: [SPRINT_GAME], guestGames: [SPRINT_GAME], ...(conditions !== undefined ? { conditions, seed: 41 } : {}) });
      const [host, guest] = m.links.map((link) => createRaceSeat(SPRINT, SPRINT_SPEC, link)) as [RaceSeat<Sprint, number>, RaceSeat<Sprint, number>];
      // The same seed, the same run.
      expect(host.state.target).toBe(guest.state.target);
      const steps = host.state.target;
      for (let i = 0; i < steps; i++) {
        host.step([2]);
        guest.step([3]);
        m.run(60);
      }
      expect(host.done && guest.done).toBe(true);
      expect(m.runUntil(() => host.result !== undefined && guest.result !== undefined, 30_000)).toBe(true);
      expect(host.result!.winner).toBe(1);
      expect(guest.result).toMatchObject({ winner: 1, disputed: false });
      expect(m.runUntil(() => m.links.every((l) => l.ended !== undefined), 30_000)).toBe(true);
      expect(m.links[0]!.ended).toMatchObject({ reason: 'finished', winner: 1 });
      // Nothing more happens after the end.
      host.step([5]);
      expect(host.ticks).toBe(steps);
    });
  }
});
