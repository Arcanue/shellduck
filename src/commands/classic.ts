/**
 * `sudocade classic <game>`: runs a classic (legacy Ink) game in this terminal. The hub starts it as a
 * child process with the terminal handed over (src/hub/classic), and anyone can run it by hand.
 *
 * It runs the legacy CLI in this same process: the legacy entry sits next to this one (`cli.js`
 * beside `main.js` in a build, `cli.mjs` beside `sudocade.mjs` in the plugin, `cli.tsx` beside
 * `main.ts` from source), `process.argv` is set to what
 * the legacy CLI expects, and the module is imported by a computed path, so neither tsc nor the
 * bundler pulls the Ink app into the new code's graph. The legacy CLI checks the id itself
 * ("Unknown game …", exit 1) and owns the process from there (it exits when the game is closed).
 *
 * With SUDOCADE_CLASSIC=1 (set by the hub's hand-over) the legacy app runs in single-game mode: quitting
 * the game exits instead of returning to the legacy menu, so the hub is one Q away.
 */

import { existsSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { ClassicArgs } from './dispatch.js';
import type { CommandContext } from './io.js';

/** Game ids the command accepts (the catalog's rule: kebab-case, at most 32 characters). */
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** What `runClassic` needs besides the context (injected in tests). */
export interface ClassicCommandDeps {
  readonly exists: (path: string) => boolean;
  readonly isTTY: () => boolean;
  /** Runs the legacy CLI at `cliPath` for `legacyId` (production: argv swap + dynamic import). */
  readonly runLegacy: (cliPath: string, legacyId: string) => Promise<void>;
  /** The hub catalog's legacy id for a hub id (production: src/games/catalog.ts, loaded lazily). */
  readonly legacyIdFor: (id: string) => Promise<string | undefined>;
}

/** The legacy CLI next to the running entry script, or undefined when there is none. */
export function legacyCliPath(self: readonly string[], exists: (path: string) => boolean): string | undefined {
  const script = self[self.length - 1];
  if (script === undefined) return undefined;
  const dir = dirname(script);
  const ext = extname(script);
  const stem = basename(script, ext);
  // `main` in a build or from source; `sudocade` in the plugin bundle (plugin/game/sudocade.mjs + cli.mjs).
  if (stem !== 'main' && stem !== 'sudocade') return undefined;
  const candidates = ext === '.ts' || ext === '.mts' ? [join(dir, 'cli.tsx'), join(dir, 'cli.ts')] : [join(dir, `cli${ext === '' ? '.js' : ext}`), join(dir, 'cli.js')];
  return candidates.find((p) => exists(p));
}

export function defaultClassicDeps(): ClassicCommandDeps {
  return {
    exists: existsSync,
    isTTY: () => process.stdin.isTTY === true && process.stdout.isTTY === true,
    runLegacy: async (cliPath, legacyId) => {
      process.argv = [process.execPath, cliPath, legacyId];
      // A computed specifier on purpose: the legacy Ink app stays out of the strict type graph and
      // the new entry's bundle. Its top level runs the CLI.
      const url = pathToFileURL(cliPath).href;
      await import(url);
    },
    legacyIdFor: async (id) => {
      const { findHubGame } = await import('../games/catalog.js');
      const entry = findHubGame(id);
      return entry?.runtime.kind === 'classic' ? entry.runtime.legacyId : undefined;
    },
  };
}

/** Runs `sudocade classic`; resolves to the exit code (the legacy CLI usually exits the process itself). */
export async function runClassic(args: ClassicArgs, ctx: CommandContext, deps: ClassicCommandDeps = defaultClassicDeps()): Promise<number> {
  const id = args.gameId;
  if (!ID.test(id)) {
    ctx.io.err(`sudocade classic: "${id}" is not a game id. Try: sudocade list`);
    return 2;
  }
  if (args.args.length > 0) {
    ctx.io.err(`sudocade classic: unexpected ${args.args.join(' ')}. Usage: sudocade classic <game>`);
    return 2;
  }
  if (!deps.isTTY()) {
    ctx.io.err('sudocade classic: needs a terminal (stdin and stdout must be a TTY).');
    return 1;
  }
  const cli = legacyCliPath(ctx.self, deps.exists);
  if (cli === undefined) {
    ctx.io.err('sudocade classic: the classic games are not installed next to this sudocade (no cli.js beside main.js).');
    return 1;
  }
  // Hub ids map to legacy ids through the catalog; anything else (an engine port's legacy original,
  // say `snake`) goes to the legacy CLI as is, which rejects unknown ids itself.
  let legacyId = id;
  try {
    legacyId = (await deps.legacyIdFor(id)) ?? id;
  } catch {
    // A catalog that fails to load must not stop a classic game: the id is still worth a try.
  }
  await deps.runLegacy(cli, legacyId);
  return 0;
}
