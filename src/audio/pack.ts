/**
 * The optional music pack (decision O7): loop files built from the separately licensed tracks by
 * `scripts/music/build-loops.mts`. The pack is never part of the repository or the npm package; when
 * its loops are on this machine the hub plays them, otherwise the procedural music plays.
 *
 * A pack folder holds `loops.json` and one 16-bit PCM WAV per track (no decoder is needed to play
 * them). It is looked for, in this order:
 *   1. `$SUDOCADE_MUSIC_DIR`
 *   2. `<sudocade home>/music/loops`      (where a downloaded pack is installed)
 *   3. `<package root>/assets/music/loops`   (where the builder writes in a checkout)
 * `SUDOCADE_MUSIC_DIR=none` looks nowhere: no pack, whatever this machine has installed (the gate tools
 * and harness suites use it so their result does not depend on a locally built pack).
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { PackTrack } from './units/engine.js';

/** `loops.json`, as the builder writes it. */
export interface PackManifest {
  readonly v: 1;
  /** Sample rate of every loop. */
  readonly rate: number;
  readonly loops: readonly {
    /** The track id of assets/music/manifest.json (`hub-theme`, `victory`, …). */
    readonly id: string;
    /** File name inside the pack folder. */
    readonly file: string;
    readonly loop: boolean;
    readonly frames: number;
    readonly seconds: number;
    readonly bars?: number;
    readonly bpm?: number;
  }[];
}

/**
 * The music tracks each pack track plays for (its role, from the `use` line of the pack manifest).
 * Game themes are namespaced under the game's id, ready for when those games exist.
 */
export const PACK_ROLES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'hub-theme': ['bgm.hub'],
  'arcade-loop': ['bgm.arcade', 'bgm.action'],
  'puzzle-chill': ['bgm.calm', 'bgm.pause'],
  'lobby-versus': ['bgm.lobby', 'bgm.party'],
  'splat-standoff': ['splat-standoff/theme'],
  'beak-brawl': ['beak-brawl/theme'],
  featherstorm: ['featherstorm/theme'],
  'puddleton-caper': ['puddleton-caper/theme'],
  victory: ['jingle/victory'],
  defeat: ['jingle/defeat'],
  'level-up': ['jingle/levelup'],
});

/**
 * The tracks of the pack manifest the loop builder makes files of: those some music plays for. A
 * track of a game that is not being built would stay in the manifest (it was generated and paid for)
 * but get no loop file; there is none at the moment.
 */
export function tracksToBuild<T extends PackTrackId>(tracks: readonly T[]): T[] {
  return tracks.filter((t) => Object.prototype.hasOwnProperty.call(PACK_ROLES, t.id));
}

/** What `tracksToBuild` needs of a manifest track. */
export interface PackTrackId {
  readonly id: string;
}

/** An installed pack. */
export interface MusicPack {
  readonly dir: string;
  readonly rate: number;
  /** Loop file by music track id. */
  readonly tracks: Readonly<Record<string, PackTrack>>;
  /** Pack track ids found, for `sudocade doctor audio`. */
  readonly ids: readonly string[];
}

/** Reads the pack in `dir`, or undefined when there is none (or it is not usable). Never throws. */
export function readPack(dir: string): MusicPack | undefined {
  let manifest: PackManifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'loops.json'), 'utf8')) as PackManifest;
  } catch {
    return undefined;
  }
  if (manifest === null || typeof manifest !== 'object' || manifest.v !== 1 || !Array.isArray(manifest.loops)) return undefined;
  const tracks: Record<string, PackTrack> = {};
  const ids: string[] = [];
  for (const entry of manifest.loops) {
    if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string' || typeof entry.file !== 'string') continue;
    // A file name, not a path: the pack cannot point outside its own folder.
    if (entry.file.includes('/') || entry.file.includes('\\') || entry.file.startsWith('.')) continue;
    const file = join(dir, entry.file);
    try {
      if (!statSync(file).isFile()) continue;
    } catch {
      continue;
    }
    ids.push(entry.id);
    for (const track of PACK_ROLES[entry.id] ?? []) tracks[track] = { file, loop: entry.loop !== false };
  }
  if (ids.length === 0) return undefined;
  return { dir, rate: typeof manifest.rate === 'number' ? manifest.rate : 48_000, tracks, ids };
}

/** The first pack found in the usual places, or undefined. */
export function findPack(where: { readonly env?: Readonly<Record<string, string | undefined>>; readonly sudocadeHome?: string; readonly packageRoot?: string }): MusicPack | undefined {
  const dirs: string[] = [];
  const fromEnv = where.env?.SUDOCADE_MUSIC_DIR;
  if (fromEnv === 'none') return undefined;
  if (fromEnv !== undefined && fromEnv !== '') dirs.push(fromEnv);
  if (where.sudocadeHome !== undefined) dirs.push(join(where.sudocadeHome, 'music', 'loops'));
  if (where.packageRoot !== undefined) dirs.push(join(where.packageRoot, 'assets', 'music', 'loops'));
  for (const dir of dirs) {
    const pack = readPack(dir);
    if (pack !== undefined) return pack;
  }
  return undefined;
}

/**
 * The package root above `from` (the folder with package.json): the source tree, the npm package, or
 * the plugin folder, whichever this code runs from. Undefined when there is none within a few levels.
 */
export function packageRootOf(from: string): string | undefined {
  let dir = from;
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
  return undefined;
}
