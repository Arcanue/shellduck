/**
 * Entry point of the `sudocade` binary.
 *
 * Hub and engine commands are routed in src/commands (a bare `sudocade` opens or focuses the hub);
 * everything else (the classic games, their menu and settings) is handed to the legacy Ink CLI
 * (src/cli.tsx), loaded lazily so `sudocade --version`, `sudocade open` and `sudocade doctor` never pay for
 * React and Ink.
 * The legacy CLI stays reachable as dist/cli.js too, because hooks written by older installs point
 * at that file.
 */

import pkg from '../package.json' with { type: 'json' };
import { dispatch } from './commands/dispatch.js';
import { processHost, processIO } from './commands/io.js';
import { adoptOldSettings } from './commands/old-settings.js';
import { routeCommand } from './commands/router.js';
import { ENGINE_GAMES, HUB_GAMES } from './games/catalog.js';

// React in development mode leaks a performance measure per render. The legacy CLI sets this too,
// but only when it is the entry; set it before anything can load React through this entry.
process.env.NODE_ENV ??= 'production';
adoptOldSettings(process.env);

const route = routeCommand(process.argv.slice(2), {
  engineGames: new Set(ENGINE_GAMES.map((g) => g.meta.id)),
  hubGames: HUB_GAMES.map((g) => ({ id: g.info.id, engine: g.runtime.kind === 'engine', title: g.info.title })),
  env: process.env,
});

dispatch(route, {
  io: processIO,
  version: pkg.version,
  runLegacy: () => import('./cli.js'),
  host: processHost(),
}).then(
  (code) => {
    if (code !== undefined) process.exitCode = code;
  },
  (error: unknown) => {
    processIO.err(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
