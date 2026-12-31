/**
 * Who comes, and when. Three chapters of five waves, the fifth a flagship; after that the Long Night
 * makes up its own flocks from the seed and brings the flagships back, tougher each time.
 *
 * A flock is written as rows of letters: k kite, l lantern, d diver, m mirror barge, t tinker,
 * n nest, a dot an empty place.
 */

import type { Rng } from '../../engine/contracts/index.js';
import { Kind } from './types.js';

export const WAVES_PER_CHAPTER = 5;
/** The waves of the three chapters. */
export const STORY_WAVES = 15;

export const CHAPTERS: readonly string[] = Object.freeze(['Dusk', 'Midnight', 'Storm', 'The Long Night']);
export const BOSS_NAMES: readonly string[] = Object.freeze(['The Lamplighter', 'The Mirror Count', 'The Crown Nest']);

export const chapterOf = (wave: number): number => Math.min(3, Math.floor(wave / WAVES_PER_CHAPTER));
export const isBossWave = (wave: number): boolean => wave % WAVES_PER_CHAPTER === WAVES_PER_CHAPTER - 1;
/** Which flagship ends the chapter `wave` is in. */
export const bossOf = (wave: number): number => Kind.Lamplighter + (Math.floor(wave / WAVES_PER_CHAPTER) % 3);

const LETTERS: Readonly<Record<string, number>> = Object.freeze({ k: Kind.Kite, l: Kind.Lantern, d: Kind.Diver, m: Kind.Mirror, t: Kind.Tinker, n: Kind.Nest });

const STORY: readonly (readonly string[])[] = Object.freeze([
  // Dusk
  ['.kkkkk.', '..kkk..'],
  ['.k.l.k.', 'kkkkkkk'],
  ['k.d.d.k', 'kkkkkkk', '..k.k..'],
  ['.l.d.l.', 'kkkkkkk', '.kkkkk.'],
  [],
  // Midnight
  ['..m.m..', 'kkkkkkk', '.kdkdk.'],
  ['l.t.t.l', 'kkkkkkkk', '.kkkkkk.'],
  ['.d.l.d.', 'k.m.m.k', 'kkkkkkk'],
  ['.l.m.l.', 'd.t.t.d', 'kkkkkkkk'],
  [],
  // Storm
  ['...n...', 'kkk.kkk', 'l.d.d.l'],
  ['m.m.m.m', 'l.t.t.l', '.d.d.d.', 'kkkkkkk'],
  ['..n.n..', '.d.d.d.', 'k.l.l.k', 'kkkkkkk'],
  ['t.n.n.t', 'l.m.m.l', 'd.d.d.d', 'kkkkkkkk'],
  [],
]);

/** A place in a flock: kind, offset from the middle in columns, and row. */
export interface Place {
  readonly k: number;
  readonly col: number;
  readonly row: number;
}

function read(rows: readonly string[]): Place[] {
  const out: Place[] = [];
  rows.forEach((line, row) => {
    [...line].forEach((ch, i) => {
      const k = LETTERS[ch];
      if (k !== undefined) out.push({ k, col: i - (line.length - 1) / 2, row });
    });
  });
  return out;
}

/** The flock of `wave` (not for a flagship's wave). Draws from `rng` only in the Long Night. */
export function flockOf(wave: number, rng: Rng): Place[] {
  if (wave < STORY_WAVES) return read(STORY[wave]!);
  const deep = wave - STORY_WAVES;
  const rows: string[] = [];
  const heavy = ['n.m.n', 'm.t.m', 'l.n.l', 'm.l.m.l', 't.n.t'];
  const middle = ['l.d.d.l', 'd.l.l.d', 'd.d.d.d', 'l.l.l.l', 'd.m.m.d'];
  const crowd = ['kkkkkkk', 'kkdkdkk', 'kkkkkkkk', 'kdkkkkdk'];
  rows.push(rng.pick(heavy), rng.pick(middle), rng.pick(crowd));
  if (deep >= 3) rows.splice(1, 0, rng.pick(middle));
  return read(rows);
}
