/**
 * Byte Runner's static metadata, in a module that imports nothing but contracts so the catalog and
 * the picker can list the game (cards, tiers, modes, size) without loading its code (contracts/game.ts
 * `GameCatalogEntry`).
 */

import type { GameMeta } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

/** Stable game id: CLI argument, save key, catalog key (the legacy Ink game used the same id). */
export const BYTE_RUNNER_ID = 'byte-runner';

/**
 * Version tag of the simulation. Bump it whenever a recorded run would play out differently: the
 * physics in logic.ts (PHYS, collision, the deterministic trig in trig.ts), the four level maps, the
 * step length, the phase timings, the order inputs apply in, the pointer-to-world mapping (the
 * camera in surface-layout.ts), or anything the juice draws from the cosmetic stream.
 */
export const BYTE_RUNNER_SIM_ABI = 'byte-runner/1';

export const BYTE_RUNNER_META: GameMeta = Object.freeze({
  id: BYTE_RUNNER_ID,
  title: 'Byte Runner',
  tagline: 'Run, double-jump and stomp your way to the deploy portal.',
  description:
    'A side-scrolling platformer: a tiny robot hops gaps, stomps bugs, dodges firewalls and collects bits on its way to the deploy portal. Four levels, from the boot sector to the cloud.',
  kind: 'arcade' as const,
  pacing: 'realtime' as const,
  players: Object.freeze({ min: 1, max: 1 }),
  modes: Object.freeze(['solo'] as const),
  // The levels are fixed and the run is recordable (seed + inputs), so a same-seed ghost race is
  // possible later (synthesis §3.10 class C); there is no LAN mode yet, so it declares none.
  net: 'local' as const,
  // logic.ts was tuned at 30 steps a second (the legacy loop ran at 30 fps, the level solver in
  // reach.ts steps at 1/30 s), so the engine steps it at exactly that rate.
  simHz: 30,
  // Holds are inferred from key repeat where the terminal sends no releases (the legacy press-and-
  // repeat scheme in logic.ts), and the ASCII renderer covers 16-colour and monochrome terminals.
  minTier: 'C' as const,
  needsReleaseEvents: false,
  // One HUD row plus thirteen rows of world: the robot, two tiles of jump arc and the ground.
  minCols: 40,
  minRows: 14,
  simAbi: BYTE_RUNNER_SIM_ABI,
  saveVersion: 1,
  // The world is drawn with glyphs (quadrants, half blocks, box drawing), never blitted: the pixel
  // mode changes nothing, so the quality ladder should not spend a step on it.
  pixelModes: Object.freeze(['cell'] as const),
  // The robot's blue: the accent the legacy game framed itself with.
  accent: hex('#5B8DEF'),
  icon: Object.freeze({ g0: '^', g1: '▲' }),
});
