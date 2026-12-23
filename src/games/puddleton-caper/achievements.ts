/**
 * Puddleton Caper's achievements, as data the hub reads without loading the game (it imports contracts
 * only). engine.ts hands the same array to `events.achievements`. The simulation gives each one itself
 * (sim-awards.ts), in the order of this list, so none has a rule.
 */

import type { AchievementSpec } from '../../engine/contracts/index.js';

export const ACHIEVEMENTS: readonly AchievementSpec[] = Object.freeze<AchievementSpec[]>([
  { id: 'first-crust', title: 'First Crust', description: 'Finish a delivery for Nana.', medal: 'bronze' },
  { id: 'cold-trail', title: 'Cold Trail', description: 'Lose four geese in one chase.', medal: 'silver' },
  { id: 'butter-side-down', title: 'Butter Side Down', description: 'Hold one drift for two and a half seconds.', medal: 'bronze' },
  { id: 'upper-crust', title: 'Upper Crust', description: 'Finish all eight story jobs.', medal: 'gold' },
  { id: 'half-a-loaf', title: 'Half a Loaf', description: 'Find 25 Golden Crumbs.', medal: 'gold' },
  { id: 'market-day', title: 'Market Day', description: 'Make 150 crumbs of profit in one visit to a market.', medal: 'silver' },
  { id: 'not-a-scratch', title: 'Not a Scratch', description: 'Finish a story job without bumping into anything.', medal: 'silver' },
  { id: 'undercover-goose', title: 'Undercover Goose', description: 'Honk from inside a patrol cruiser.', medal: 'silver', hidden: true, tease: 'The patrol never looks twice at one of its own.' },
]);
