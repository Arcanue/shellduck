/**
 * `sudocade achievements [game] [--json]`: what is unlocked, read from the stores the hub writes
 * (achievements, duck, library) without a hub and without changing them. Alone it prints one line per
 * game; with a game (or `sudocade` for the hub-wide set) every achievement of it. `--json` prints one
 * object: the totals, and per game its totals and achievements. What a hub credits from earlier games
 * shows here once a hub has run. A locked secret stays a secret in both forms.
 */

import { GAME_ACHIEVEMENTS } from '../games/achievements.js';
import { HUB_GAMES } from '../games/catalog.js';
import { HUB_TITLE, createAchievements, memoryAchievementsStore } from '../hub/achievements/index.js';
import { HUB_ACHIEVEMENTS_ID, HUB_ACHIEVEMENTS_WORD, sudocadePaths, type AchievementTotals, type AchievementView } from '../hub/contracts/index.js';
import { createDuckProgress, memoryDuckStore } from '../hub/duck/index.js';
import { currentUid, homeEnvOf, homeWarningOf, importOldHome, type HomeHost } from '../hub/home/index.js';
import { wantsUnicode } from '../hub/ipc/index.js';
import { LIBRARY_FILE, LIBRARY_SPEC } from '../hub/library.js';
import { readAchievementsFile, readDuckFile, readStoreFile } from '../hub/store/index.js';
import { join } from 'node:path';
import type { CommandContext } from './io.js';

/** What `runAchievements` lets tests replace. */
export interface AchievementsCommandDeps {
  readonly uid?: number;
  readonly homedir?: string;
}

/** One set as `--json` prints it. */
export interface AchievementsReportSet {
  readonly id: string;
  readonly title: string;
  readonly totals: AchievementTotals;
  readonly achievements: readonly AchievementView[];
}

const medalsOf = (t: AchievementTotals): string =>
  (['gold', 'silver', 'bronze'] as const)
    .filter((m) => t[m] > 0)
    .map((m) => `${t[m]} ${m}`)
    .join(', ');

/** The hub-wide set under the word a person types instead of the id in the files. */
function withWord(set: AchievementsReportSet): AchievementsReportSet {
  if (set.id !== HUB_ACHIEVEMENTS_ID) return set;
  const id = HUB_ACHIEVEMENTS_WORD;
  return { ...set, id, achievements: set.achievements.map((a) => ({ ...a, gameId: id, key: a.key.replace(HUB_ACHIEVEMENTS_ID, id) })) };
}

/** Runs `sudocade achievements`; resolves to the exit code. */
export async function runAchievements(args: { readonly game?: string; readonly json: boolean }, ctx: CommandContext, deps: AchievementsCommandDeps = {}): Promise<number> {
  const uid = deps.uid ?? currentUid();
  const host: HomeHost = { env: ctx.env, platform: ctx.platform, ...(deps.homedir !== undefined ? { homedir: deps.homedir } : {}), ...(uid !== undefined ? { uid } : {}) };
  const homeEnv = homeEnvOf(host);
  const paths = sudocadePaths(homeEnv);
  const warning = homeWarningOf(homeEnv);
  if (warning !== undefined) ctx.io.err(warning);
  const imported = await importOldHome(homeEnv);
  if (imported.kind === 'failed') {
    ctx.io.err(imported.message);
    return 1;
  }

  const [file, duckFile, library] = await Promise.all([readAchievementsFile(paths), readDuckFile(paths), readStoreFile(join(paths.store, LIBRARY_FILE), LIBRARY_SPEC)]);
  for (const [what, read] of [['achievements', file], ['duck', duckFile], ['library', library]] as const) {
    if (read.origin === 'newer') ctx.io.err(`The ${what} file was written by a newer Sudocade; some of it may be missing here.`);
    else if (read.origin === 'unusable') ctx.io.err(`The ${what} file could not be read.`);
  }
  const games = HUB_GAMES.map((g) => ({ id: g.info.id, title: g.info.title }));
  // A read-only store: the service shows what is there and changes nothing.
  const service = createAchievements({
    store: memoryAchievementsStore(file.value, 'read only'),
    games: () => games,
    sets: GAME_ACHIEVEMENTS,
    duck: createDuckProgress({ store: memoryDuckStore(duckFile.value, 'read only'), now: Date.now }),
    library: { stats: (id) => library.value.stats[id], subscribe: () => () => undefined },
    onUnlock: () => undefined,
    now: Date.now,
  });
  const setOf = (id: string, title: string): AchievementsReportSet => ({ id, title, totals: service.totals(id), achievements: service.list(id) });
  const all = [...games, { id: HUB_ACHIEVEMENTS_ID, title: HUB_TITLE }];
  const only = args.game === HUB_ACHIEVEMENTS_WORD ? HUB_ACHIEVEMENTS_ID : args.game;
  const sets = all.filter((g) => only === undefined || g.id === only).map((g) => setOf(g.id, g.title));

  if (args.json) {
    ctx.io.out(JSON.stringify({ totals: service.totals(only), sets: sets.map(withWord) }));
    return 0;
  }
  const unicode = wantsUnicode(ctx.env, ctx.platform);
  if (args.game !== undefined) {
    for (const set of sets) {
      const medals = medalsOf(set.totals);
      ctx.io.out(`${set.title}: ${set.totals.unlocked} of ${set.totals.total} unlocked${medals !== '' ? ` (${medals})` : ''}`);
      const width = Math.max(0, ...set.achievements.map((a) => a.title.length));
      for (const a of set.achievements) {
        const mark = a.unlockedAt !== undefined ? (unicode ? '★' : '*') : unicode ? '·' : '-';
        const count = a.unlockedAt === undefined && a.have !== undefined && a.goal !== undefined ? ` (${a.have} of ${a.goal})` : '';
        ctx.io.out(`  ${mark} ${a.title.padEnd(width)}  ${a.medal.padEnd(6)}  ${a.description}${count}`);
      }
    }
    return 0;
  }
  const totals = service.totals();
  const medals = medalsOf(totals);
  ctx.io.out(`${totals.unlocked} of ${totals.total} achievements unlocked${medals !== '' ? ` (${medals})` : ''}`);
  const width = Math.max(0, ...sets.map((s) => s.title.length));
  for (const s of sets) ctx.io.out(`  ${s.title.padEnd(width)}  ${String(s.totals.unlocked).padStart(2)} of ${s.totals.total}`);
  const next = service.nearest();
  if (next !== undefined) ctx.io.out(`Closest: ${next.title} in ${all.find((g) => g.id === next.gameId)?.title ?? next.gameId}, ${next.have} of ${next.goal}. ${next.description}`);
  ctx.io.out('`sudocade achievements <game>` lists one game.');
  return 0;
}
