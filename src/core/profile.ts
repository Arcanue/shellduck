import { inHub } from './mode.js';
import { PROFILE_FILE, readJson, updateJson } from './paths.js';

/*
 * Meta-progression: every finished game earns XP, XP fills levels, levels unlock rank titles,
 * and playing on consecutive days builds a streak. Stored in ~/.claude-game/profile.json.
 */

export interface ProfileData {
  xp: number;
  /** Local date (YYYY-MM-DD) of the last finished game. */
  lastDay?: string;
  /** Consecutive days with at least one finished game, ending at lastDay. */
  streak: number;
  bestStreak: number;
}

export type Outcome = 'win' | 'loss' | 'draw' | 'score' | 'best';

/** XP per outcome. Every finished game earns something, so a loss still moves the bar. */
export const XP: Record<Outcome, number> = { loss: 8, draw: 15, score: 12, win: 30, best: 40 };

export const RANKS = [
  'Prompt Rookie',
  'Token Tinkerer',
  'Context Juggler',
  'Diff Wrangler',
  'Merge Maestro',
  'Agentic Ace',
  'Refactor Ronin',
  'Stack Sorcerer',
  'Kernel Knight',
  'Opus Overlord',
];

/** XP needed to go from `level` to `level + 1`. Grows gently so early levels come fast. */
export const xpForLevel = (level: number): number => 60 + (level - 1) * 40;

export interface Level {
  level: number;
  /** XP earned inside the current level. */
  into: number;
  /** XP the current level needs in total. */
  need: number;
  rank: string;
}

export function levelFor(xp: number): Level {
  let level = 1;
  let left = Math.max(0, Math.floor(xp));
  while (left >= xpForLevel(level)) {
    left -= xpForLevel(level);
    level++;
  }
  return { level, into: left, need: xpForLevel(level), rank: RANKS[Math.min(RANKS.length - 1, Math.floor((level - 1) / 3))]! };
}

export function dayKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysBetween(a: string, b: string): number {
  const pa = a.split('-').map(Number);
  const pb = b.split('-').map(Number);
  const ta = Date.UTC(pa[0]!, pa[1]! - 1, pa[2]!);
  const tb = Date.UTC(pb[0]!, pb[1]! - 1, pb[2]!);
  return Math.round((tb - ta) / 86_400_000);
}

/** Pure update: apply one finished game on `today`. */
export function applyGame(p: ProfileData, gained: number, today: string): ProfileData {
  let streak = p.streak;
  if (!p.lastDay) streak = 1;
  else {
    const gap = daysBetween(p.lastDay, today);
    if (gap === 1) streak += 1;
    else if (gap > 1 || gap < 0) streak = 1;
    else streak = Math.max(1, streak);
  }
  return { xp: p.xp + gained, lastDay: today, streak, bestStreak: Math.max(p.bestStreak, streak) };
}

const empty = (): ProfileData => ({ xp: 0, streak: 0, bestStreak: 0 });

export function loadProfile(): ProfileData {
  return { ...empty(), ...readJson<Partial<ProfileData>>(PROFILE_FILE, {}) };
}

/** Streak as seen today: it is still alive if the last game was today or yesterday. */
export function liveStreak(p: ProfileData, today = dayKey()): { streak: number; playedToday: boolean } {
  if (!p.lastDay) return { streak: 0, playedToday: false };
  const gap = daysBetween(p.lastDay, today);
  if (gap === 0) return { streak: p.streak, playedToday: true };
  if (gap === 1) return { streak: p.streak, playedToday: false };
  return { streak: 0, playedToday: false };
}

export interface Award {
  gained: number;
  before: Level;
  after: Level;
  leveledUp: boolean;
  streak: number;
  at: number;
}

let last: Award | undefined;

/** Grant XP for a finished game. Remembered briefly so the result screen can show it. */
export function awardXp(outcome: Outcome): Award {
  const gained = XP[outcome];
  let p = loadProfile();
  let next = applyGame(p, gained, dayKey());
  try {
    updateJson<Partial<ProfileData>>(PROFILE_FILE, {}, (raw) => {
      p = { ...empty(), ...raw };
      next = applyGame(p, gained, dayKey());
      return next;
    });
  } catch {
    // Progress is a bonus; never break a game over it.
  }
  const before = levelFor(p.xp);
  const after = levelFor(next.xp);
  last = { gained, before, after, leveledUp: after.level > before.level, streak: next.streak, at: Date.now() };
  return last;
}

/**
 * The award from a game that just ended (within the last few seconds), if any, for the result screen.
 * Never in a classic game the hub runs: there the duck's progression (src/hub/duck) is the one level the
 * player sees, and a classic game earns it nothing (Profile says so), so no award of this older profile
 * is shown either. The XP is still written here; the hub imports this file only once (the 0.2 import),
 * so what a classic game earns after that counts nowhere until the game is ported to the engine.
 */
export function recentAward(maxAgeMs = 8000, env: Readonly<Record<string, string | undefined>> = process.env): Award | undefined {
  if (inHub(env)) return undefined;
  return last && Date.now() - last.at < maxAgeMs ? last : undefined;
}
