/**
 * The hub-wide achievements (`ducky/<id>`): what the player does across games. Each one names a
 * measure the hub already has (the duck, the library's plays, finished runs, provider and LAN
 * matches, the medals themselves), so none needs a new signal.
 */

import type { Medal } from '../contracts/index.js';

/** What a hub-wide achievement is measured on. */
export interface HubSignals {
  readonly hatched: boolean;
  readonly level: number;
  readonly promptReturns: number;
  /** Different games of the catalog played, and how many the catalog has. */
  readonly gamesPlayed: number;
  readonly gamesInCatalog: number;
  /** Different days with a finished run. */
  readonly days: number;
  readonly claudeWins: number;
  readonly codexWins: number;
  readonly lanMatches: number;
  /** Achievements unlocked, hub-wide ones included. */
  readonly unlocked: number;
  /** Games with every achievement unlocked. */
  readonly fullSets: number;
}

export interface HubAchievementSpec {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly medal: Medal;
  /** How far it is, and what it takes. */
  readonly measure: (s: HubSignals) => { readonly have: number; readonly goal: number };
}

const upTo = (pick: (s: HubSignals) => number, goal: number): HubAchievementSpec['measure'] => (s) => ({ have: pick(s), goal });

export const HUB_ACHIEVEMENTS: readonly HubAchievementSpec[] = Object.freeze<HubAchievementSpec[]>([
  { id: 'out-of-the-shell', title: 'Out of the Shell', description: 'Hatch your duck.', medal: 'bronze', measure: upTo((s) => (s.hatched ? 1 : 0), 1) },
  { id: 'pond-hopper', title: 'Pond Hopper', description: 'Play 5 different games.', medal: 'bronze', measure: upTo((s) => s.gamesPlayed, 5) },
  { id: 'leaving-the-nest', title: 'Leaving the Nest', description: 'Reach level 5.', medal: 'bronze', measure: upTo((s) => s.level, 5) },
  { id: 'back-to-work', title: 'Back to Work', description: 'Earn a Prompt Return: jump to a session within a minute of it needing you.', medal: 'bronze', measure: upTo((s) => s.promptReturns, 1) },
  { id: 'same-pond', title: 'Same Pond', description: 'Finish a LAN match.', medal: 'bronze', measure: upTo((s) => s.lanMatches, 1) },
  { id: 'tourist', title: 'Tourist', description: 'Play 10 different games.', medal: 'silver', measure: upTo((s) => s.gamesPlayed, 10) },
  { id: 'pond-regular', title: 'Pond Regular', description: 'Finish a game on 7 different days.', medal: 'silver', measure: upTo((s) => s.days, 7) },
  { id: 'fully-feathered', title: 'Fully Feathered', description: 'Reach level 15.', medal: 'silver', measure: upTo((s) => s.level, 15) },
  { id: 'air-traffic-controller', title: 'Air Traffic Controller', description: 'Earn 10 Prompt Returns.', medal: 'silver', measure: upTo((s) => s.promptReturns, 10) },
  { id: 'model-behavior', title: 'Model Behavior', description: 'Win a match against Claude.', medal: 'silver', measure: upTo((s) => s.claudeWins, 1) },
  { id: 'cracked-the-codex', title: 'Cracked the Codex', description: 'Win a match against Codex.', medal: 'silver', measure: upTo((s) => s.codexWins, 1) },
  { id: 'shiny-things', title: 'Shiny Things', description: 'Unlock 50 achievements.', medal: 'silver', measure: upTo((s) => s.unlocked, 50) },
  { id: 'grand-tour', title: 'Grand Tour', description: 'Play every game in Ducky Games.', medal: 'gold', measure: (s) => ({ have: s.gamesPlayed, goal: Math.max(1, s.gamesInCatalog) }) },
  { id: 'full-set', title: 'Full Set', description: 'Unlock every achievement of one game.', medal: 'gold', measure: upTo((s) => s.fullSets, 1) },
  { id: 'permanent-resident', title: 'Permanent Resident', description: 'Finish a game on 30 different days.', medal: 'gold', measure: upTo((s) => s.days, 30) },
  { id: 'old-bird', title: 'Old Bird', description: 'Reach level 30.', medal: 'gold', measure: upTo((s) => s.level, 30) },
]);
