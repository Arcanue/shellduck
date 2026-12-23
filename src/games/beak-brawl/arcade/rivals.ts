/**
 * The Arcade ladder's rivals: who they are, what they say, and how their bot plays.
 *
 * Each rival is one of the four fighters with a personality, and the last rung is a mirror of the
 * player's own fighter. A personality is a change to the plain bot (bot.ts `BotLevel`): how often its
 * reflexes fire, how long it rests, and how much it likes each neutral option (`bias`). The ladder
 * climbs four tiers of strength, from Easy to Hard, and every personality exists at every tier.
 *
 * A seat's bot level is one byte of the fight (`Fight.level`): 0 to 2 are the plain levels, and
 * `RIVAL_LEVEL_BASE + persona × RIVAL_TIERS + tier` is a rival's. Append personalities; never
 * reorder them (saves and replays hold the index).
 *
 * This file imports nothing from bot.ts at run time (bot.ts imports it): the plain levels come in
 * as an argument.
 */

import type { BotBias, BotLevel } from '../bot.js';

/** The personalities. */
export const Persona = Object.freeze({ ZONER: 0, WALL: 1, RUSH: 2, READER: 3, ECHO: 4 } as const);
export const PERSONA_COUNT = 5;
/** Tiers of strength the ladder climbs: Easy, Normal, between Normal and Hard, Hard. */
export const RIVAL_TIERS = 4;
/** The first rival level (after Easy, Normal, Hard). */
export const RIVAL_LEVEL_BASE = 3;
export const RIVAL_LEVEL_COUNT = PERSONA_COUNT * RIVAL_TIERS;

/** How a personality changes a plain level. Chances are added (and kept within 0..100). */
interface PersonaSpec {
  readonly name: string;
  /** One line on how it plays, for the ladder screen. */
  readonly style: string;
  readonly add: Partial<Record<'guard' | 'perfect' | 'punish' | 'antiAir' | 'combo' | 'wild' | 'burst' | 'oki' | 'wakeGuard', number>>;
  /** Rest between decisions, in percent of the tier's. */
  readonly rest: number;
  /** Learns the opponent's habits at least this much (bot.ts `BotLevel.learn`). */
  readonly learn: number;
  readonly bias: BotBias;
}

const PERSONAS: readonly PersonaSpec[] = Object.freeze([
  // Keeps its distance and throws things across it.
  Object.freeze({
    name: 'Zoner',
    style: 'Keeps you at arm\'s length and fills the gap with crumbs.',
    add: { antiAir: 15, guard: 5 },
    rest: 100,
    learn: 0,
    bias: { zone: 320, out: 240, in: 45, jump: 50, approach: 50, close: 60 },
  }),
  // Stands its ground, Braces, and grabs whoever comes close.
  Object.freeze({
    name: 'Wall',
    style: 'Waits behind its Brace and grabs whatever comes close.',
    add: { guard: 12, perfect: 15, punish: 20, oki: -10, wakeGuard: 25 },
    rest: 125,
    learn: 0,
    bias: { brace: 320, wait: 190, in: 45, throw: 230, close: 180, jump: 30, heavy: 130 },
  }),
  // Never stops coming.
  Object.freeze({
    name: 'Rush',
    style: 'Never stops coming. Never.',
    add: { guard: -15, oki: 25, combo: 10, wakeGuard: -10 },
    rest: 45,
    learn: 0,
    bias: { in: 280, out: 20, wait: 25, light: 150, jump: 150, brace: 30, approach: 160 },
  }),
  // Watches, learns, and punishes the habit.
  Object.freeze({
    name: 'Reader',
    style: 'Watches what you do twice and punishes it the third time.',
    add: { punish: 15, perfect: 8, wild: -20 },
    rest: 120,
    learn: 2,
    bias: { wait: 190, brace: 150, close: 160, in: 75, jump: 60 },
  }),
  // Your own fighter, played crooked: jumps, throws and dashes from anywhere.
  Object.freeze({
    name: 'Echo',
    style: 'Your own moves, thrown back from strange angles.',
    add: { wild: 6, burst: 15, antiAir: -10 },
    rest: 80,
    learn: 1,
    bias: { jump: 280, throw: 240, approach: 190, sweep: 170, wait: 60 },
  }),
]);

/** A rival on the ladder. */
export interface Rival {
  readonly id: string;
  /** The fighter it plays (an index into FIGHTERS), or -1 for the player's own fighter. */
  readonly fighter: number;
  /** Its name on the ladder. */
  readonly title: string;
  readonly persona: number;
  /** Said before the fight. */
  readonly intro: string;
  /** Said when it wins. */
  readonly gloat: string;
  /** Said when it loses. */
  readonly concede: string;
}

/** One rival per fighter, in fighter order (Quill, Bruna, Zip, Mandy), then the mirror at the top. */
export const RIVALS: readonly Rival[] = Object.freeze([
  Object.freeze({
    id: 'quill',
    fighter: 0,
    title: 'Quill, Crumb Sniper',
    persona: Persona.ZONER,
    intro: 'You will have to get through the crumbs first. Nobody gets through the crumbs.',
    gloat: 'Told you. Nobody gets through the crumbs.',
    concede: 'Fine. You got through the crumbs. Take a few for the road.',
  }),
  Object.freeze({
    id: 'bruna',
    fighter: 1,
    title: 'Bruna, the Dock Wall',
    persona: Persona.WALL,
    intro: 'I do not move for anyone. You move for me, or you go in the pond.',
    gloat: 'The pond is cold this time of year. Dry off and try again.',
    concede: 'Hm. You moved me. Nobody has moved me since spring.',
  }),
  Object.freeze({
    id: 'zip',
    fighter: 2,
    title: 'Zip, Blue Streak',
    persona: Persona.RUSH,
    intro: 'Blink and it is over. Try not to blink. Too late, you blinked.',
    gloat: 'Was that a round? It felt like a warm-up.',
    concede: 'Okay, okay. You are fast. Not as fast as me. But fast.',
  }),
  Object.freeze({
    id: 'mandy',
    fighter: 3,
    title: 'Mandy, the Parasol Reader',
    persona: Persona.READER,
    intro: 'I have watched you climb. You Brace a little early. Shall we see?',
    gloat: 'Early, every time. Fix that, and come back.',
    concede: 'You changed your timing halfway. How very rude. Well played.',
  }),
  Object.freeze({
    id: 'mirror',
    fighter: -1,
    title: 'The Pond Mirror',
    persona: Persona.ECHO,
    intro: 'The water shows you yourself. It fights dirtier than you do.',
    gloat: 'The pond keeps what it wins. Come and take it back.',
    concede: 'The ripples settle. The face in the water is yours again.',
  }),
]);

/** The mirror rival (the last rung). */
export const MIRROR = RIVALS.length - 1;

export function personaName(persona: number): string {
  return PERSONAS[persona]?.name ?? '';
}

export function personaStyle(persona: number): string {
  return PERSONAS[persona]?.style ?? '';
}

/** The bot level index of a personality at a tier. */
export function rivalLevelIndex(persona: number, tier: number): number {
  return RIVAL_LEVEL_BASE + persona * RIVAL_TIERS + tier;
}

/** The plain level a tier starts from (0 Easy, 1 Normal, 3 Hard; 2 is between Normal and Hard). */
export function tierLevel(tier: number): number {
  return tier <= 0 ? 0 : tier === 1 ? 1 : 2;
}

const pct = (v: number): number => Math.max(0, Math.min(100, v));
const mid = (a: number, b: number): number => Math.trunc((a + b) / 2);

/** The plain level a tier starts from, before the personality: tier 2 is half way from Normal to Hard. */
function tierBase(tier: number, plain: readonly BotLevel[]): BotLevel {
  const easy = plain[0]!;
  const normal = plain[1]!;
  const hard = plain[2]!;
  if (tier <= 0) return easy;
  if (tier === 1) return normal;
  if (tier >= 3) return hard;
  return {
    name: 'normal+',
    react: mid(normal.react, hard.react),
    jitter: mid(normal.jitter, hard.jitter),
    guard: mid(normal.guard, hard.guard),
    perfect: mid(normal.perfect, hard.perfect),
    punish: mid(normal.punish, hard.punish),
    tools: normal.tools,
    antiAir: mid(normal.antiAir, hard.antiAir),
    combo: mid(normal.combo, hard.combo),
    confirm: normal.confirm,
    sense: mid(normal.sense, hard.sense),
    wild: mid(normal.wild, hard.wild),
    idleMin: mid(normal.idleMin, hard.idleMin),
    idleMax: mid(normal.idleMax, hard.idleMax),
    burst: mid(normal.burst, hard.burst),
    oki: mid(normal.oki, hard.oki),
    learn: normal.learn,
    wakeGuard: mid(normal.wakeGuard, hard.wakeGuard),
  };
}

const MADE = new Map<number, BotLevel>();

/**
 * The bot level of rival level `i` (counted from RIVAL_LEVEL_BASE), built from the plain levels once
 * and kept. Out of range: undefined.
 */
export function rivalLevel(i: number, plain: readonly BotLevel[]): BotLevel | undefined {
  if (!Number.isInteger(i) || i < 0 || i >= RIVAL_LEVEL_COUNT) return undefined;
  const known = MADE.get(i);
  if (known !== undefined) return known;
  const persona = PERSONAS[Math.trunc(i / RIVAL_TIERS)]!;
  const tier = i % RIVAL_TIERS;
  const base = tierBase(tier, plain);
  const add = (key: keyof PersonaSpec['add']): number => pct(base[key] + (persona.add[key] ?? 0));
  const idleMin = Math.max(0, Math.trunc((base.idleMin * persona.rest) / 100));
  const level: BotLevel = Object.freeze({
    ...base,
    name: `${persona.name.toLowerCase()}-${tier}`,
    guard: add('guard'),
    perfect: add('perfect'),
    punish: add('punish'),
    antiAir: add('antiAir'),
    combo: add('combo'),
    wild: add('wild'),
    burst: add('burst'),
    oki: add('oki'),
    wakeGuard: add('wakeGuard'),
    idleMin,
    idleMax: Math.max(idleMin, Math.trunc((base.idleMax * persona.rest) / 100)),
    learn: Math.max(base.learn, persona.learn),
    bias: persona.bias,
  });
  MADE.set(i, level);
  return level;
}
