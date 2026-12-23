/**
 * Every plug-in registry of the hub (app.ts `HubRegistries`, decision O11): the engine's (games,
 * themes, terminal profiles, audio sinks, AI providers) plus window adapters and session sources.
 * Built-ins are registered here exactly the way a plugin registers its own; the window chain and the
 * session registry register their built-in adapters and sources into the same registries when they
 * start.
 */

import type { AudioSinkProvider, GameCatalogEntry, OpponentProvider, TerminalProfile, Theme } from '../engine/contracts/index.js';
import { registerBuiltinTerminalProfiles } from '../engine/term/index.js';
import { createRegistry } from '../engine/util/index.js';
import { ENGINE_GAMES } from '../games/catalog.js';
import { BUILTIN_THEMES } from '../tui/index.js';
import type { HubRegistries, SessionSource, WindowAdapter } from './contracts/index.js';

/** New registries holding the built-in games, themes and terminal profiles. */
export function createHubRegistries(): HubRegistries {
  const registries: HubRegistries = {
    games: createRegistry<GameCatalogEntry>('game', (g) => g.meta.id),
    themes: createRegistry<Theme>('theme', (t) => t.id),
    terminals: createRegistry<TerminalProfile>('terminal profile', (p) => p.id),
    audioSinks: createRegistry<AudioSinkProvider>('audio sink', (s) => s.id),
    providers: createRegistry<OpponentProvider>('provider', (p) => p.id),
    windowAdapters: createRegistry<WindowAdapter>('window adapter', (a) => a.id),
    sessionSources: createRegistry<SessionSource>('session source', (s) => s.id),
  };
  for (const game of ENGINE_GAMES) registries.games.register(game);
  for (const theme of BUILTIN_THEMES) registries.themes.register(theme);
  registerBuiltinTerminalProfiles(registries.terminals);
  return registries;
}
