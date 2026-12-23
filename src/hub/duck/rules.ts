/**
 * The duck's rules (synthesis §5, research 04 §6.3 and §6.8), as pure functions: the XP curve,
 * levels and life stages, what a finished game earns, the anti-farming rules, Prompt Return and
 * Zen mode. No clock, no randomness, no I/O: the caller passes the day, the counts and the times.
 *
 * - **Curve.** `xpToNext(L) = min(60 + 40·(L−1), 600)`: early levels come fast, and from level 15
 *   on every level costs 600 XP (level 25 at 10 480 XP, level 50 at 25 480).
 * - **Awards.** A loss earns 8 XP, a draw 15, a finished run 12, a win 30, a personal best 40 (in
 *   place of the smaller award of that run, never on top of it).
 * - **Anti-farming.** An abandoned run earns nothing, and so does a run that scored 0 or one the
 *   game itself rates at 0 (`GameEvents.xpFor`: a round nobody really played). From the 11th earning
 *   play of one game on one day, that game earns half until the day ends.
 * - **Prompt Return.** Jumping to a session within 60 s of its needs-you alert earns 5 XP, once
 *   per alert.
 * - **Coins.** A run that earns XP earns coins by the same rules, about a third as many: a loss 3, a
 *   finished run 4, a draw 5, a win 10, a personal best 13; every level reached adds 10. They buy
 *   clothes for the duck (shop.ts) and nothing else, and nothing else buys them.
 * - **Zen mode.** No XP, no levels, nothing celebrated. Coins still come in, quietly.
 */

import type { GameResultEvent } from '../../engine/contracts/index.js';

/** XP per kind of result. */
export const XP_AWARDS = Object.freeze({ loss: 8, draw: 15, finish: 12, win: 30, best: 40 });

/** Coins per kind of result. */
export const COIN_AWARDS = Object.freeze({ loss: 3, finish: 4, draw: 5, win: 10, best: 13 });

/** Coins for reaching a level (also those the welcome purse is counted from). */
export const LEVEL_COINS = 10;

/** The most coins a purse holds. */
export const MAX_COINS = 999_999;

/** The most XP one level costs. */
export const XP_LEVEL_CAP = 600;

/** Earning plays of one game per day at full XP; later ones earn half. */
export const DAILY_FULL_PLAYS = 10;

/** XP for jumping back to a session that needs you. */
export const PROMPT_RETURN_XP = 5;

/** How long after a needs-you alert a jump still counts as prompt. */
export const PROMPT_RETURN_WINDOW_MS = 60_000;

/** No duck is shown past this level (the stage stays Legend). */
export const MAX_LEVEL = 999;

/** XP needed to go from `level` to the next one. */
export function xpToNext(level: number): number {
  const l = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1));
  return Math.min(60 + 40 * (l - 1), XP_LEVEL_CAP);
}

/** The first level whose cost is the cap (15). */
const CAP_LEVEL = Math.ceil((XP_LEVEL_CAP - 60) / 40) + 1;

/** Total XP at which `level` starts (level 1 starts at 0). */
export function xpAtLevel(level: number): number {
  const l = Math.min(MAX_LEVEL, Math.max(1, Math.floor(Number.isFinite(level) ? level : 1)));
  const n = Math.min(l, CAP_LEVEL) - 1;
  // Levels below the cap: 60 + 100 + … (an arithmetic series); the rest cost the cap each.
  return 60 * n + 20 * n * (n - 1) + XP_LEVEL_CAP * Math.max(0, l - CAP_LEVEL);
}

/** Where a total XP stands: the level, the XP earned inside it and what the level costs. */
export interface LevelProgress {
  readonly level: number;
  /** XP earned inside the level. */
  readonly into: number;
  /** XP the level costs in total. */
  readonly need: number;
}

/** The level for a total XP. */
export function levelFor(totalXp: number): LevelProgress {
  const xp = Number.isFinite(totalXp) ? Math.max(0, Math.floor(totalXp)) : 0;
  let level: number;
  const capStart = xpAtLevel(CAP_LEVEL);
  if (xp >= capStart) level = Math.min(MAX_LEVEL, CAP_LEVEL + Math.floor((xp - capStart) / XP_LEVEL_CAP));
  else {
    level = 1;
    while (xp >= xpAtLevel(level + 1)) level++;
  }
  const need = xpToNext(level);
  return { level, into: Math.min(xp - xpAtLevel(level), level >= MAX_LEVEL ? need : need - 1), need };
}

/** The life stages, youngest first. An unhatched duck is an egg whatever XP waits for it. */
export const DUCK_STAGES = Object.freeze([
  Object.freeze({ id: 'egg', label: 'Egg', from: 0 }),
  Object.freeze({ id: 'duckling', label: 'Duckling', from: 1 }),
  Object.freeze({ id: 'fledgling', label: 'Fledgling', from: 5 }),
  Object.freeze({ id: 'grown', label: 'Grown', from: 15 }),
  Object.freeze({ id: 'seasoned', label: 'Seasoned', from: 30 }),
  Object.freeze({ id: 'legend', label: 'Legend', from: 50 }),
] as const);

/** A life stage id. */
export type DuckStage = (typeof DUCK_STAGES)[number]['id'];

/** The stage of a duck at `level` (`hatched` false: the egg). */
export function stageFor(level: number, hatched = true): DuckStage {
  if (!hatched) return 'egg';
  let stage: DuckStage = 'duckling';
  for (const s of DUCK_STAGES) if (s.from >= 1 && level >= s.from) stage = s.id;
  return stage;
}

/** A stage's name. */
export function stageLabel(stage: DuckStage): string {
  return DUCK_STAGES.find((s) => s.id === stage)!.label;
}

/** The stage after `stage` and the level it starts at (undefined for a Legend). */
export function nextStage(level: number, hatched = true): { readonly id: DuckStage; readonly label: string; readonly from: number } | undefined {
  if (!hatched) return DUCK_STAGES[1];
  return DUCK_STAGES.find((s) => s.from > level);
}

/** How a finished run went for the local player. */
export type PlayOutcome = 'win' | 'loss' | 'draw' | 'finish' | 'abandoned';

/**
 * A result from `player`'s side. Versus games report a round neutrally ('win' plus the winning
 * seat), so a 'win' naming another seat is this player's loss (contracts/game.ts GameResultEvent).
 */
export function playOutcome(result: Pick<GameResultEvent, 'outcome' | 'winner'>, player = 0): PlayOutcome {
  switch (result.outcome) {
    case 'win':
      return result.winner !== undefined && result.winner !== player ? 'loss' : 'win';
    case 'loss':
      return 'loss';
    case 'draw':
      return 'draw';
    case 'complete':
      return 'finish';
    case 'abandoned':
      return 'abandoned';
    default:
      // An outcome this build does not know earns what an abandoned run earns: nothing.
      return 'abandoned';
  }
}

/**
 * The score of a run that has one of its own. Against somebody, `scores` is the tally of the rounds so
 * far: 0 of them won is no reason to earn nothing for a lost round, and the first one won is no best.
 */
export function soloScore(result: Pick<GameResultEvent, 'outcome' | 'winner' | 'scores'>, player = 0): number | undefined {
  return result.winner !== undefined || result.outcome === 'draw' ? undefined : result.scores?.[player];
}

/** What `awardFor` is told about a finished run. */
export interface AwardInput {
  readonly outcome: PlayOutcome;
  /** The player's final score, when the game keeps one (never a tally of rounds against somebody: `soloScore`). */
  readonly score?: number;
  /** The score beat the player's best before this run. */
  readonly personalBest?: boolean;
  /** Earning plays of this game today, before this one. */
  readonly playsToday: number;
  readonly zen?: boolean;
  /** The game's own rating of the run (`GameEvents.xpFor`); 0 means it was not really played. */
  readonly gameRating?: number;
}

/** Why a run earned no XP (in Zen mode it may still have earned coins). */
export type NoAwardReason = 'zen' | 'abandoned' | 'zero-score' | 'not-played';

/** What a finished run earns. */
export interface Award {
  /** XP earned (after the daily halving). */
  readonly xp: number;
  /** XP before the daily halving. */
  readonly base: number;
  /** Coins earned (after the daily halving). */
  readonly coins: number;
  /** Which award applied. */
  readonly kind: keyof typeof XP_AWARDS | 'none';
  /** The daily soft cap halved it. */
  readonly halved: boolean;
  /** Why it earned no XP. */
  readonly why?: NoAwardReason;
  /** It counts as one of today's plays of the game. */
  readonly counts: boolean;
}

const NOTHING = (why: NoAwardReason): Award => ({ xp: 0, base: 0, coins: 0, kind: 'none', halved: false, why, counts: false });

/** The XP and the coins a finished run earns. */
export function awardFor(input: AwardInput): Award {
  if (input.outcome === 'abandoned' || !(input.outcome in XP_AWARDS)) return NOTHING('abandoned');
  if (input.score !== undefined && !(input.score > 0)) return NOTHING('zero-score');
  if (input.gameRating !== undefined && !(input.gameRating > 0)) return NOTHING('not-played');
  const plain = XP_AWARDS[input.outcome];
  const best = input.personalBest === true && XP_AWARDS.best > plain;
  const base = best ? XP_AWARDS.best : plain;
  const halved = Math.max(0, Math.floor(input.playsToday)) >= DAILY_FULL_PLAYS;
  const cut = (n: number): number => (halved ? Math.floor(n / 2) : n);
  const coins = cut(COIN_AWARDS[best ? 'best' : input.outcome]);
  // Zen mode counts no XP, but the play counts: the soft cap on coins holds there too.
  if (input.zen === true) return { ...NOTHING('zen'), coins, halved, counts: true };
  return { xp: cut(base), base, coins, kind: best ? 'best' : input.outcome, halved, counts: true };
}

/** Today's earning plays per game. */
export interface DayPlays {
  /** The local day (YYYY-MM-DD) the counts are for. */
  readonly day: string;
  readonly plays: Readonly<Record<string, number>>;
}

/** Earning plays of `gameId` on `day` so far (0 once the day has changed). */
export function playsOn(today: DayPlays, day: string, gameId: string): number {
  return today.day === day ? (today.plays[gameId] ?? 0) : 0;
}

/** `today` after one more earning play of `gameId` on `day` (a new day starts from zero). */
export function countPlay(today: DayPlays, day: string, gameId: string): DayPlays {
  const plays = today.day === day ? today.plays : {};
  return { day, plays: { ...plays, [gameId]: (plays[gameId] ?? 0) + 1 } };
}

/** The local day of an epoch time, as YYYY-MM-DD (`offsetMinutes`: minutes east of UTC). */
export function dayKey(epochMs: number, offsetMinutes: number): string {
  const d = new Date(epochMs + offsetMinutes * 60_000);
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** What `promptReturn` is told. */
export interface PromptReturnInput {
  /** When the session's needs-you alert was raised (undefined: there was none). */
  readonly alertAt: number | undefined;
  /** When the jump to that session succeeded. */
  readonly jumpAt: number;
  /** This alert already paid out. */
  readonly awarded?: boolean;
  readonly zen?: boolean;
}

/** XP for a jump to a session that needed you: 5 within the window, once per alert, never in Zen mode. */
export function promptReturn(input: PromptReturnInput): number {
  if (input.zen === true || input.awarded === true || input.alertAt === undefined) return 0;
  const waited = input.jumpAt - input.alertAt;
  return waited >= 0 && waited <= PROMPT_RETURN_WINDOW_MS ? PROMPT_RETURN_XP : 0;
}

/** What happened to the level when XP was added. */
export interface XpGain {
  readonly xp: number;
  readonly before: LevelProgress;
  readonly after: LevelProgress;
  /** Levels gained (0 when none). */
  readonly levels: number;
  /** The stage the duck grew into, when the gain crossed a stage boundary. */
  readonly newStage?: DuckStage;
}

/** Adds `gained` XP to `totalXp`. */
export function gainXp(totalXp: number, gained: number, hatched = true): XpGain {
  const start = Number.isFinite(totalXp) ? Math.max(0, Math.floor(totalXp)) : 0;
  const xp = Math.min(xpAtLevel(MAX_LEVEL) + xpToNext(MAX_LEVEL), start + Math.max(0, Math.floor(Number.isFinite(gained) ? gained : 0)));
  const before = levelFor(start);
  const after = levelFor(xp);
  const grew = stageFor(after.level, hatched) !== stageFor(before.level, hatched);
  return { xp, before, after, levels: after.level - before.level, ...(grew ? { newStage: stageFor(after.level, hatched) } : {}) };
}

// ─── The 0.2 curve (for the one-time import) ─────────────────────────────────────────────────────

/** The 0.2 cost of a level (`src/core/profile.ts` xpForLevel): 60 + 40·(L−1), never capped. */
export function legacyXpToNext(level: number): number {
  return 60 + 40 * (Math.max(1, Math.floor(level)) - 1);
}

/** The 0.2 level of a 0.2 XP total. */
export function legacyLevelFor(xp: number): LevelProgress {
  let level = 1;
  let left = Number.isFinite(xp) ? Math.max(0, Math.floor(xp)) : 0;
  while (level < MAX_LEVEL && left >= legacyXpToNext(level)) {
    left -= legacyXpToNext(level);
    level++;
  }
  return { level, into: left, need: legacyXpToNext(level) };
}

/**
 * A 0.2 XP total on the new curve (DECISIONS D10): the level is kept, and the progress inside it
 * keeps its share of the level (half way stays half way), never rounding up into the next level.
 */
export function rebaseLegacyXp(legacyXp: number): number {
  const old = legacyLevelFor(legacyXp);
  const need = xpToNext(old.level);
  const into = Math.min(need - 1, Math.floor((old.into / old.need) * need));
  return xpAtLevel(old.level) + Math.max(0, into);
}

// ─── Identity ────────────────────────────────────────────────────────────────────────────────────

/** The breeds a duck can be: real duck breeds, a look and nothing else (research 04 §6.2). */
export const BREEDS = Object.freeze([
  Object.freeze({ id: 'pekin', label: 'Pekin', note: 'Cream white, orange bill' }),
  Object.freeze({ id: 'mallard', label: 'Mallard', note: 'Green head, chestnut chest' }),
  Object.freeze({ id: 'rouen', label: 'Rouen', note: 'Mallard colours on a big frame' }),
  Object.freeze({ id: 'khaki-campbell', label: 'Khaki Campbell', note: 'Warm khaki all over' }),
  Object.freeze({ id: 'cayuga', label: 'Cayuga', note: 'Black with a green sheen' }),
  Object.freeze({ id: 'indian-runner', label: 'Indian Runner', note: 'Fawn, and always in a hurry' }),
  Object.freeze({ id: 'call', label: 'Call duck', note: 'Small, round and loud' }),
  Object.freeze({ id: 'muscovy', label: 'Muscovy', note: 'Black and white, red mask' }),
  Object.freeze({ id: 'swedish-blue', label: 'Swedish Blue', note: 'Slate blue with a white bib' }),
] as const);

/** A breed id. */
export type BreedId = (typeof BREEDS)[number]['id'];

/** The breed a duck has when none was picked. */
export const DEFAULT_BREED: BreedId = 'pekin';

/** True for a known breed id. */
export function isBreed(value: unknown): value is BreedId {
  return typeof value === 'string' && BREEDS.some((b) => b.id === value);
}

/** The breed offered at the hatch for a random number in [0, 1). */
export function offeredBreed(random: number): BreedId {
  const r = Number.isFinite(random) ? Math.min(0.999999, Math.max(0, random)) : 0;
  return BREEDS[Math.floor(r * BREEDS.length)]!.id;
}

/** The name suggested at the hatch (DECISIONS D7: the player names the duck; Pip is only a suggestion). */
export const SUGGESTED_NAME = 'Pip';

/** The longest name, in characters. */
export const NAME_MAX = 16;

/**
 * A name as the store keeps it: control characters and line breaks removed, runs of blanks joined,
 * trimmed, at most NAME_MAX characters. Undefined when nothing is left.
 */
export function cleanName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  const cut = [...text].slice(0, NAME_MAX).join('').trim();
  return cut === '' ? undefined : cut;
}
